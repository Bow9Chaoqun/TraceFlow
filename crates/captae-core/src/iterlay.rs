//! Opt-in authenticated loopback bridge to the user's existing Iterlay workspace.
//! The token never crosses the UI boundary; no automatic generation or retries.
use crate::queue::Core;
use anyhow::{anyhow, bail, Context, Result};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

const LIMIT: u64 = 20 * 1024 * 1024;
#[derive(Deserialize)]
struct Bridge {
    port: u16,
    token: String,
}
#[derive(Serialize, Deserialize)]
struct Connection {
    directory: PathBuf,
}
fn config(core: &Core) -> PathBuf {
    core.paths.data.join("iterlay-connection.json")
}
fn default_directory() -> Result<PathBuf> {
    let home = directories::BaseDirs::new()
        .ok_or_else(|| anyhow!("ITERLAY_HOME: Home directory unavailable"))?;
    if let Some(path) = std::env::var_os("ITERLAY_USER_DATA_PATH") {
        return Ok(path.into());
    }
    Ok(if cfg!(target_os = "macos") {
        home.home_dir().join("Library/Application Support/Iterlay")
    } else if cfg!(windows) {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.config_dir().into())
            .join("Iterlay")
    } else {
        home.config_dir().join("Iterlay")
    })
}
fn directory(core: &Core) -> Result<PathBuf> {
    if config(core).is_file() {
        return Ok(serde_json::from_slice::<Connection>(&std::fs::read(config(core))?)?.directory);
    }
    default_directory()
}
struct Client {
    root: PathBuf,
    bridge: Bridge,
    http: reqwest::Client,
}
impl Client {
    fn open(root: PathBuf) -> Result<Self> {
        let file = root.join("local-api.json");
        let meta = std::fs::metadata(&file)
            .context("ITERLAY_OFFLINE: Open Iterlay or choose its user data folder")?;
        if meta.len() > 4096 {
            bail!("ITERLAY_BRIDGE: Invalid connection file");
        }
        let bridge: Bridge = serde_json::from_slice(&std::fs::read(file)?)
            .context("ITERLAY_BRIDGE: Invalid connection file")?;
        if bridge.port == 0
            || !(20..=100).contains(&bridge.token.len())
            || !bridge
                .token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            bail!("ITERLAY_BRIDGE: Invalid connection file");
        }
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(45))
            .build()?;
        Ok(Self { root, bridge, http })
    }
    async fn call(&self, method: &str, args: Value) -> Result<Value> {
        let mut response = self.http.post(format!("http://127.0.0.1:{}/call",self.bridge.port))
            .bearer_auth(&self.bridge.token).json(&json!({"method":method,"args":args})).send().await
            .map_err(|_| anyhow!("ITERLAY_REQUEST: Local request failed; check task status before resubmitting generation"))?;
        let success = response.status().is_success();
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if bytes.len() + chunk.len() > 32 * 1024 * 1024 {
                bail!("ITERLAY_RESPONSE: Response too large");
            }
            bytes.extend_from_slice(&chunk);
        }
        let value: Value =
            serde_json::from_slice(&bytes).context("ITERLAY_RESPONSE: Invalid response")?;
        if !success {
            bail!(
                "ITERLAY_ERROR: {}",
                value["error"]
                    .as_str()
                    .unwrap_or("Local request was refused")
            );
        }
        value
            .get("result")
            .cloned()
            .ok_or_else(|| anyhow!("ITERLAY_RESPONSE: Missing result"))
    }
    async fn board(&self, id: &str) -> Result<Value> {
        valid_id(id)?;
        let board = self.call("get_board", json!({"boardId":id})).await?;
        if !board["nodes"].is_array() {
            bail!("ITERLAY_BOARD: Board is unavailable");
        }
        Ok(board)
    }
    fn managed_path(&self, node: &Value) -> Result<PathBuf> {
        let path = node["videoPath"]
            .as_str()
            .or_else(|| node["imagePath"].as_str())
            .ok_or_else(|| anyhow!("ITERLAY_MEDIA: This node is not an image or video"))?;
        let path = std::fs::canonicalize(path).context("ITERLAY_MISSING: Media file is missing")?;
        let root = std::fs::canonicalize(self.root.join("workspace"))?;
        let relative = path
            .strip_prefix(&root)
            .map_err(|_| anyhow!("ITERLAY_MEDIA: Media is outside the managed workspace"))?;
        let first = relative
            .components()
            .next()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .unwrap_or_default();
        if ![
            "outputs",
            "references",
            "derived",
            "video-outputs",
            "video-uploads",
        ]
        .contains(&first.as_str())
            || !path.is_file()
        {
            bail!("ITERLAY_MEDIA: Unsupported managed media path");
        }
        Ok(path)
    }
}
fn client(core: &Core) -> Result<Client> {
    Client::open(directory(core)?)
}
fn valid_id(s: &str) -> Result<()> {
    if s.is_empty() || s.len() > 200 || s.chars().any(|c| c.is_control()) {
        bail!("ITERLAY_ARGS: Invalid identifier");
    }
    Ok(())
}
fn media_type(path: &Path) -> Result<(&'static str, &'static str)> {
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    Ok(match ext.as_str() {
        "png" => ("image", "image/png"),
        "jpg" | "jpeg" => ("image", "image/jpeg"),
        "webp" => ("image", "image/webp"),
        "gif" => ("image", "image/gif"),
        "mp4" => ("video", "video/mp4"),
        "mov" => ("video", "video/quicktime"),
        "webm" => ("video", "video/webm"),
        _ => bail!("ITERLAY_MEDIA: Supported formats: PNG, JPEG, WebP, GIF, MP4, MOV, WebM"),
    })
}
pub async fn connect(core: &Core, path: Option<String>) -> Result<Value> {
    let root = match path {
        Some(p) if !p.trim().is_empty() => PathBuf::from(p.trim()),
        _ => directory(core)?,
    };
    let c = Client::open(root.clone())?;
    let boards = c.call("list_boards", json!({})).await?;
    // Save the directory only after successful authenticated communication.
    let file = config(core);
    let tmp = file.with_extension("json.tmp");
    std::fs::write(
        &tmp,
        serde_json::to_vec(&Connection {
            directory: root.clone(),
        })?,
    )?;
    #[cfg(windows)]
    if file.exists() {
        std::fs::remove_file(&file)?;
    }
    std::fs::rename(tmp, file)?;
    let image = c.call("list_providers", json!({"kind":"image"})).await?;
    let video = c.call("list_providers", json!({"kind":"video"})).await?;
    let boards: Vec<_> = boards
        .as_array()
        .into_iter()
        .flatten()
        .map(|b| json!({"id":b["id"],"name":b["name"]}))
        .collect();
    // Provider endpoint promises credential-free records; narrow them further.
    let providers:Vec<_>=[("image",image),("video",video)].into_iter().flat_map(|(kind,list)|list.as_array().cloned().unwrap_or_default().into_iter().map(move|p|json!({"id":p["id"],"name":p["name"],"kind":kind,"model":p["model"],"ready":p["authConfigured"]}))).collect();
    Ok(json!({"connected":true,"directory":root,"boards":boards,"providers":providers}))
}
pub fn local_assets(core: &Core, ids: Option<Vec<i64>>) -> Result<Value> {
    let assets = if let Some(ids) = ids {
        if ids.len() > 10 {
            bail!("ITERLAY_ARGS: Select at most 10 assets");
        }
        ids.into_iter()
            .map(|id| core.lib.get(id))
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .flatten()
            .collect()
    } else {
        core.lib
            .query(&crate::library::Query {
                limit: Some(100),
                ..Default::default()
            })?
            .0
    };
    Ok(Value::Array(
        assets
            .into_iter()
            .filter(|a| ["image", "video"].contains(&a.kind.as_str()))
            .map(|a| json!({"id":a.id,"title":a.title,"kind":a.kind,"exists":a.path.is_file()}))
            .collect(),
    ))
}
pub async fn board_items(core: &Core, id: &str) -> Result<Value> {
    let c = client(core)?;
    let b = c.board(id).await?;
    Ok(Value::Array(b["nodes"].as_array().unwrap().iter().filter(|n|n["imagePath"].is_string()||n["videoPath"].is_string()).map(|n|{
        let p=c.managed_path(n).ok();json!({"id":n["id"],"title":n["title"].as_str().filter(|s|!s.is_empty()).map(str::to_owned).or_else(||p.as_ref().and_then(|p|p.file_name()).map(|s|s.to_string_lossy().into_owned())).unwrap_or_else(||"Media".into()),"kind":if n["videoPath"].is_string(){"video"}else{"image"},"exists":p.is_some()})
    }).collect()))
}
pub async fn send(core: &Core, ids: Vec<i64>, board: &str) -> Result<Value> {
    if ids.is_empty() || ids.len() > 10 {
        bail!("ITERLAY_ARGS: Select 1 to 10 assets");
    }
    let c = client(core)?;
    c.board(board).await?;
    let mut sent = vec![];
    let mut failed = vec![];
    let mut seen = std::collections::HashSet::new();
    for id in ids {
        if !seen.insert(id) {
            continue;
        }
        let r = async {
            let asset = core
                .lib
                .get(id)?
                .ok_or_else(|| anyhow!("Asset not found"))?;
            let (kind, mime) = media_type(&asset.path)?;
            let size = tokio::fs::metadata(&asset.path).await?.len();
            if size == 0 || size > LIMIT {
                bail!("ITERLAY_SIZE: Each asset must be nonempty and at most 20 MiB");
            }
            use tokio::io::AsyncReadExt;
            let mut bytes = Vec::new();
            tokio::fs::File::open(&asset.path)
                .await?
                .take(LIMIT + 1)
                .read_to_end(&mut bytes)
                .await?;
            if bytes.is_empty() || bytes.len() as u64 > LIMIT {
                bail!("ITERLAY_SIZE: File size changed");
            }
            let data = format!(
                "data:{mime};base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            );
            c.call(
                if kind == "image" {
                    "import_image"
                } else {
                    "import_video"
                },
                json!({"boardId":board,"dataUrl":data}),
            )
            .await?;
            Ok::<_, anyhow::Error>(())
        }
        .await;
        match r {
            Ok(()) => sent.push(id),
            Err(e) => failed.push(json!({"id":id,"message":e.to_string()})),
        }
    }
    Ok(json!({"sent":sent,"failed":failed}))
}
static IMPORTS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
async fn copy_owned(source: &Path, destination: &Path) -> Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let size = tokio::fs::metadata(source).await?.len();
    if size == 0 || size > 512 * 1024 * 1024 {
        bail!("ITERLAY_SIZE: Managed media must be nonempty and at most 512 MiB");
    }
    let path = crate::util::unique_path(
        destination.with_extension(format!("{}.partial", crate::util::now_ms())),
    );
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    let temp = Temporary(path);
    let mut out = tokio::fs::File::from_std(file);
    let mut input = tokio::fs::File::open(source)
        .await?
        .take(512 * 1024 * 1024 + 1);
    let copied = tokio::io::copy(&mut input, &mut out).await?;
    if copied == 0 || copied > 512 * 1024 * 1024 {
        bail!("ITERLAY_SIZE: File size changed during import");
    }
    out.flush().await?;
    out.sync_all().await?;
    drop(out);
    // Atomic no-clobber publication on the same filesystem. The temporary name
    // is always removed, including when the destination already exists.
    match tokio::fs::hard_link(&temp.0, destination).await {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(e.into()),
    }
}
pub async fn import(core: &Core, board: &str, ids: Vec<String>) -> Result<Value> {
    let _guard = IMPORTS.lock().await;
    if ids.is_empty() || ids.len() > 10 {
        bail!("ITERLAY_ARGS: Select 1 to 10 nodes");
    }
    let c = client(core)?;
    let b = c.board(board).await?;
    let mut added = vec![];
    let mut failed = vec![];
    let mut seen = std::collections::HashSet::new();
    for id in ids {
        if !seen.insert(id.clone()) {
            continue;
        }
        let r = async {
            let n = b["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .find(|n| n["id"] == id)
                .ok_or_else(|| anyhow!("Node no longer exists"))?;
            let source = c.managed_path(n)?;
            let (kind, _) = media_type(&source)?;
            // Stable owned destination makes repeated imports idempotent; never link
            // the library to Iterlay's deletable temporary files.
            use sha2::{Digest, Sha256};
            let key = format!("{:x}", Sha256::digest(source.to_string_lossy().as_bytes()));
            let dir = (if kind == "image" {
                &core.paths.pictures
            } else {
                &core.paths.movies
            })
            .join("Iterlay");
            tokio::fs::create_dir_all(&dir).await?;
            let dst = dir.join(format!(
                "{}-{}",
                &key[..12],
                source.file_name().unwrap_or_default().to_string_lossy()
            ));
            if let Some(a) = core.lib.by_path(&dst)? {
                if dst.is_file() {
                    return Ok(a.id);
                }
            }
            copy_owned(&source, &dst).await?;
            core.import_file(
                &dst,
                None,
                n["title"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned),
            )
            .await
        }
        .await;
        match r {
            Ok(a) => added.push(a),
            Err(e) => failed.push(json!({"id":id,"message":e.to_string()})),
        }
    }
    Ok(json!({"added":added,"failed":failed}))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Generate {
    pub board_id: String,
    pub kind: String,
    pub provider_id: String,
    pub prompt: String,
}
pub async fn generate(core: &Core, q: Generate) -> Result<Value> {
    valid_id(&q.board_id)?;
    valid_id(&q.provider_id)?;
    if !["image", "video"].contains(&q.kind.as_str())
        || q.prompt.trim().is_empty()
        || q.prompt.chars().count() > 6000
    {
        bail!("ITERLAY_ARGS: Choose image/video and enter a prompt of at most 6000 characters");
    }
    let c = client(core)?;
    c.board(&q.board_id).await?;
    let providers = c.call("list_providers", json!({"kind":q.kind})).await?;
    if !providers
        .as_array()
        .into_iter()
        .flatten()
        .any(|p| p["id"] == q.provider_id && p["authConfigured"] == true)
    {
        bail!("ITERLAY_PROVIDER: Configure the selected provider in Iterlay first");
    }
    // textOnly avoids accidentally sending unrelated board images to providers.
    let mut args =
        json!({"boardId":q.board_id,"providerId":q.provider_id,"prompt":q.prompt.trim()});
    if q.kind == "video" {
        args["textOnly"] = json!(true);
        args["durationSeconds"] = json!(5);
    }
    c.call(
        if q.kind == "image" {
            "generate_image"
        } else {
            "generate_video"
        },
        args,
    )
    .await
}
pub async fn task(core: &Core, kind: &str, id: &str) -> Result<Value> {
    valid_id(id)?;
    let (method, key) = match kind {
        "image" => ("get_generation_status", "generationId"),
        "video" => ("get_video_generation_status", "videoGenerationId"),
        _ => bail!("ITERLAY_ARGS: Invalid task kind"),
    };
    client(core)?.call(method, json!({key:id})).await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn owned_copy_never_overwrites_existing_files() {
        let d = tempfile::tempdir().unwrap();
        let source = d.path().join("source.png");
        let dest = d.path().join("dest.png");
        std::fs::write(&source, b"new").unwrap();
        std::fs::write(&dest, b"old").unwrap();
        copy_owned(&source, &dest).await.unwrap();
        assert_eq!(std::fs::read(dest).unwrap(), b"old");
        assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 2);
    }
    #[tokio::test]
    #[ignore = "requires running Iterlay; readonly, directory supplied explicitly"]
    async fn installed_iterlay_readonly() {
        let root = std::env::var("TRACEFLOW_ITERLAY_TEST_DIRECTORY").unwrap();
        let d = tempfile::tempdir().unwrap();
        let paths = crate::config::Paths::portable(d.path());
        paths.ensure().unwrap();
        let core = Core::open(crate::Options {
            paths,
            sidecar_dir: None,
            restore: false,
        })
        .await
        .unwrap();
        let status = connect(&core, Some(root)).await.unwrap();
        assert_eq!(status["connected"], true);
        assert!(status["boards"].is_array());
        assert!(status["providers"].is_array());
        assert!(!status.to_string().contains("token"));
        if let Some(board) = status["boards"].as_array().unwrap().first() {
            assert!(board_items(&core, board["id"].as_str().unwrap())
                .await
                .unwrap()
                .is_array());
        }
    }
    #[tokio::test]
    async fn roundtrip_and_manual_generation_use_the_authenticated_local_protocol() {
        use axum::{extract::State, routing::post, Json};
        use std::sync::Arc;
        type Captures = Arc<tokio::sync::Mutex<Vec<Value>>>;
        async fn call(
            State(state): State<(PathBuf, Captures)>,
            headers: axum::http::HeaderMap,
            Json(q): Json<Value>,
        ) -> Json<Value> {
            assert_eq!(
                headers["authorization"],
                "Bearer aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            );
            state.1.lock().await.push(q.clone());
            Json(json!({"result":match q["method"].as_str().unwrap(){
                "list_boards"=>json!([{"id":"board","name":"Test"}]),
                "list_providers"=>json!([{"id":"provider","name":"Mock","authConfigured":true}]),
                "get_board"=>json!({"nodes":[{"id":"node","title":"Created result","imagePath":state.0}]}),
                "import_image"=>json!({"path":state.0}),
                "generate_image"=>json!({"generationId":"task"}),
                "get_generation_status"=>json!({"status":"succeeded"}),
                _=>panic!("Unexpected operation")
            }}))
        }
        let d = tempfile::tempdir().unwrap();
        let iter = d.path().join("iterlay");
        let outputs = iter.join("workspace/outputs");
        std::fs::create_dir_all(&outputs).unwrap();
        let source = outputs.join("result.png");
        let ffmpeg =
            crate::tools::which("ffmpeg").expect("ffmpeg required for media roundtrip test");
        assert!(std::process::Command::new(ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=red:s=32x32",
                "-frames:v",
                "1"
            ])
            .arg(&source)
            .status()
            .unwrap()
            .success());
        let captured: Captures = Default::default();
        let app = axum::Router::new()
            .route("/call", post(call))
            .with_state((source.clone(), captured.clone()));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        std::fs::write(
            iter.join("local-api.json"),
            json!({"port":port,"token":"a".repeat(32)}).to_string(),
        )
        .unwrap();
        let paths = crate::config::Paths::portable(&d.path().join("traceflow"));
        paths.ensure().unwrap();
        let core = Core::open(crate::Options {
            paths,
            sidecar_dir: None,
            restore: false,
        })
        .await
        .unwrap();
        connect(&core, Some(iter.to_string_lossy().into_owned()))
            .await
            .unwrap();
        let imported = import(&core, "board", vec!["node".into()]).await.unwrap();
        assert!(
            imported["failed"].as_array().unwrap().is_empty(),
            "{imported}"
        );
        let id = imported["added"][0].as_i64().unwrap();
        let asset = core.lib.get(id).unwrap().unwrap();
        assert_eq!(asset.title, "Created result");
        assert_ne!(asset.path, source);
        assert!(asset.path.is_file());
        let twice = import(&core, "board", vec!["node".into()]).await.unwrap();
        assert_eq!(twice["added"][0], id);
        let sent = send(&core, vec![id, id], "board").await.unwrap();
        assert_eq!(sent["sent"].as_array().unwrap().len(), 1);
        assert!(sent["failed"].as_array().unwrap().is_empty());
        let oversized = d.path().join("oversized.png");
        std::fs::File::create(&oversized)
            .unwrap()
            .set_len(LIMIT + 1)
            .unwrap();
        core.lib.set_path(id, &oversized).unwrap();
        let refused = send(&core, vec![id], "board").await.unwrap();
        assert_eq!(refused["sent"].as_array().unwrap().len(), 0);
        assert!(refused["failed"][0]["message"]
            .as_str()
            .unwrap()
            .contains("ITERLAY_SIZE"));
        assert!(generate(
            &core,
            Generate {
                board_id: "board".into(),
                kind: "image".into(),
                provider_id: "provider".into(),
                prompt: "".into()
            }
        )
        .await
        .is_err());
        // The fake provider handles this request; no paid provider is contacted.
        let created = generate(
            &core,
            Generate {
                board_id: "board".into(),
                kind: "image".into(),
                provider_id: "provider".into(),
                prompt: "test".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(created["generationId"], "task");
        assert_eq!(
            task(&core, "image", "task").await.unwrap()["status"],
            "succeeded"
        );
        let captures = captured.lock().await;
        assert_eq!(
            captures
                .iter()
                .filter(|q| q["method"] == "generate_image")
                .count(),
            1
        );
        assert_eq!(
            captures
                .iter()
                .filter(|q| q["method"] == "import_image")
                .count(),
            1
        );
        server.abort();
    }
    #[test]
    fn media_and_ids() {
        assert_eq!(media_type(Path::new("x.MP4")).unwrap().0, "video");
        assert!(media_type(Path::new("secret.txt")).is_err());
        assert!(valid_id("").is_err());
        assert!(valid_id("a\nb").is_err());
    }
    #[test]
    fn bridge_rejects_invalid_port_and_token() {
        let d = tempfile::tempdir().unwrap();
        for v in [
            json!({"port":0,"token":"a".repeat(40)}),
            json!({"port":1234,"token":"secret\nheader"}),
        ] {
            std::fs::write(d.path().join("local-api.json"), v.to_string()).unwrap();
            assert!(Client::open(d.path().into()).is_err());
        }
    }
    #[test]
    fn managed_paths_cannot_escape_or_read_secrets() {
        let d = tempfile::tempdir().unwrap();
        let w = d.path().join("workspace/outputs");
        std::fs::create_dir_all(&w).unwrap();
        std::fs::write(w.join("x.png"), b"x").unwrap();
        std::fs::write(d.path().join("secret"), b"x").unwrap();
        std::fs::write(
            d.path().join("local-api.json"),
            json!({"port":1234,"token":"a".repeat(40)}).to_string(),
        )
        .unwrap();
        let c = Client::open(d.path().into()).unwrap();
        assert!(c
            .managed_path(&json!({"imagePath":w.join("x.png")}))
            .is_ok());
        assert!(c
            .managed_path(&json!({"imagePath":d.path().join("secret")}))
            .is_err());
    }
}
