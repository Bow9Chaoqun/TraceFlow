//! User-initiated workspace tools. Every file replacement is previewed before commit.
use super::{e, App, R};
use captae_core::{library_tools as tools, subtitle, tr};
use serde_json::{json, Value};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub fn library_workspace_task_id(app: State<App>) -> u64 {
    app.core.new_task_id()
}

#[tauri::command]
pub fn library_document(app: State<App>, id: i64) -> R<tools::Document> {
    tools::document(&app.core.lib, id).map_err(e)
}
#[tauri::command]
pub fn library_save_document(app: State<App>, id: i64, doc: tools::Document) -> R<tools::Document> {
    let r = tools::save_document(&app.core.lib, id, doc).map_err(e)?;
    app.core.emit_library();
    Ok(r)
}
#[tauri::command]
pub async fn library_duplicates(app: State<'_, App>, task_id: Option<u64>) -> R<Value> {
    let core = app.core.clone();
    let c = core.clone();
    core.run_task_as(
        task_id.unwrap_or_else(|| core.new_task_id()),
        "duplicates",
        tr!("查找重复素材"),
        None,
        |rep| async move {
            let token = rep.token();
            let groups =
                tokio::task::spawn_blocking(move || tools::duplicates(&c.lib, &token)).await??;
            Ok(json!(groups))
        },
    )
    .await
    .map_err(e)
}
#[tauri::command]
pub async fn library_relink_preview(
    handle: AppHandle,
    app: State<'_, App>,
    id: Option<i64>,
    task_id: Option<u64>,
) -> R<Option<Value>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let picker = handle.dialog().file();
    if id.is_some() {
        picker.set_title(tr!("选择素材文件")).pick_file(move |f| {
            let _ = tx.send(f);
        });
    } else {
        picker
            .set_title(tr!("选择要搜索的文件夹"))
            .pick_folder(move |f| {
                let _ = tx.send(f);
            });
    }
    let Some(f) = rx.await.map_err(e)? else {
        return Ok(None);
    };
    let path = f.into_path().map_err(e)?;
    let core = app.core.clone();
    let c = core.clone();
    let r = core
        .run_task_as(
            task_id.unwrap_or_else(|| core.new_task_id()),
            "relink",
            tr!("找回移动的素材"),
            id,
            |rep| async move {
                let token = rep.token();
                tokio::task::spawn_blocking(move || {
                    if let Some(id) = id {
                        let a = c
                            .lib
                            .get(id)?
                            .ok_or_else(|| anyhow::anyhow!(tr!("素材不存在")))?;
                        let candidate = tools::relink_file(&c.lib, id, &path, &token)?;
                        Ok(json!(tools::RelinkScan {
                            matches: vec![tools::RelinkMatch {
                                asset: a,
                                candidates: vec![candidate]
                            }],
                            scanned: 1,
                            truncated: false
                        }))
                    } else {
                        Ok(json!(tools::scan_relinks(&c.lib, &path, &token)?))
                    }
                })
                .await?
            },
        )
        .await
        .map_err(e)?;
    Ok(Some(r))
}
#[tauri::command]
pub async fn library_relink_commit(
    handle: AppHandle,
    app: State<'_, App>,
    candidate: tools::Candidate,
    allow_unverified: bool,
    task_id: Option<u64>,
) -> R<captae_core::library::Asset> {
    let core = app.core.clone();
    let c = core.clone();
    let r = core
        .run_task_as(
            task_id.unwrap_or_else(|| core.new_task_id()),
            "relink",
            tr!("重新关联文件"),
            Some(candidate.asset_id),
            |rep| async move {
                Ok(json!(
                    tools::commit_relink(&c, &candidate, allow_unverified, &rep.token()).await?
                ))
            },
        )
        .await
        .map_err(e)?;
    let a = serde_json::from_value(r).map_err(e)?;
    crate::asset_scope::allow_assets(&handle, std::iter::once(&a));
    Ok(a)
}
#[tauri::command]
pub async fn library_content_search(
    handle: AppHandle,
    app: State<'_, App>,
    query: String,
    ai: bool,
) -> R<tools::SearchResult> {
    let r = tools::search(&app.core, &query, ai).await.map_err(e)?;
    crate::asset_scope::allow_assets(&handle, r.hits.iter().map(|h| &h.asset));
    Ok(r)
}
#[tauri::command]
pub async fn library_index(app: State<'_, App>, ids: Vec<i64>, task_id: Option<u64>) -> R<Value> {
    let core = app.core.clone();
    let c = core.clone();
    core.run_task_as(
        task_id.unwrap_or_else(|| core.new_task_id()),
        "index",
        tr!("建立内容索引"),
        None,
        |rep| async move {
            let mut done = vec![];
            let mut failed = vec![];
            let mut unique = std::collections::HashSet::new();
            for id in ids.into_iter().filter(|id| unique.insert(*id)) {
                if rep.token().is_cancelled() {
                    anyhow::bail!(captae_core::tasks::CANCELLED)
                }
                let a = c
                    .lib
                    .get(id)?
                    .ok_or_else(|| anyhow::anyhow!(tr!("素材不存在")))?;
                if a.kind != "video" || !a.exists {
                    failed.push(json!({"id":id,"error":tr!("文件已经不在了")}));
                    continue;
                }
                let url = if a.page.is_empty() { &a.url } else { &a.page };
                match subtitle::run(&c, id, url, &a.path, &Default::default(), |p| rep.pct(p)).await
                {
                    Ok(_) => done.push(id),
                    Err(e) => failed.push(json!({"id":id,"error":e.to_string()})),
                };
            }
            Ok(json!({"indexed":done,"failed":failed}))
        },
    )
    .await
    .map_err(e)
}
#[tauri::command]
pub async fn library_export_package(
    handle: AppHandle,
    app: State<'_, App>,
    ids: Vec<i64>,
    task_id: Option<u64>,
) -> R<Option<Value>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    handle
        .dialog()
        .file()
        .set_title(tr!("导出素材包"))
        .set_file_name("TraceFlow-materials.zip")
        .add_filter("ZIP", &["zip"])
        .save_file(move |f| {
            let _ = tx.send(f);
        });
    let Some(f) = rx.await.map_err(e)? else {
        return Ok(None);
    };
    let path = f.into_path().map_err(e)?;
    let core = app.core.clone();
    let c = core.clone();
    core.run_task_as(
        task_id.unwrap_or_else(|| core.new_task_id()),
        "export",
        tr!("导出素材包"),
        None,
        |rep| async move {
            let token = rep.token();
            Ok(json!(
                tokio::task::spawn_blocking(move || tools::export_package(
                    &c.lib, &ids, &path, &token
                ))
                .await??
            ))
        },
    )
    .await
    .map(Some)
    .map_err(e)
}
