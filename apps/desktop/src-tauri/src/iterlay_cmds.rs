//! User-initiated local creative workspace integration. Not exposed as MCP tools.
use super::{e, App, R};
use captae_core::iterlay;
use serde_json::Value;
use tauri::State;
#[tauri::command]
pub async fn iterlay_connect(st: State<'_, App>, directory: Option<String>) -> R<Value> {
    iterlay::connect(&st.core, directory).await.map_err(e)
}
#[tauri::command]
pub async fn iterlay_local_assets(st: State<'_, App>, asset_ids: Option<Vec<i64>>) -> R<Value> {
    iterlay::local_assets(&st.core, asset_ids).map_err(e)
}
#[tauri::command]
pub async fn iterlay_board_items(st: State<'_, App>, board_id: String) -> R<Value> {
    iterlay::board_items(&st.core, &board_id).await.map_err(e)
}
#[tauri::command]
pub async fn iterlay_send(st: State<'_, App>, asset_ids: Vec<i64>, board_id: String) -> R<Value> {
    iterlay::send(&st.core, asset_ids, &board_id)
        .await
        .map_err(e)
}
#[tauri::command]
pub async fn iterlay_import(
    st: State<'_, App>,
    node_ids: Vec<String>,
    board_id: String,
) -> R<Value> {
    iterlay::import(&st.core, &board_id, node_ids)
        .await
        .map_err(e)
}
#[tauri::command]
pub async fn iterlay_generate(st: State<'_, App>, query: iterlay::Generate) -> R<Value> {
    iterlay::generate(&st.core, query).await.map_err(e)
}
#[tauri::command]
pub async fn iterlay_task(st: State<'_, App>, kind: String, id: String) -> R<Value> {
    iterlay::task(&st.core, &kind, &id).await.map_err(e)
}
