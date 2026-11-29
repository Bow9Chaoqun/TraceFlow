//! Read-only Agent-Reach adapter. Uses the user's existing installation; never
//! installs dependencies, imports credentials, changes channels or retries errors.
use anyhow::{anyhow, bail, Result};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{collections::HashSet, path::Path, process::Stdio, time::Duration};
use tokio::{io::{AsyncRead, AsyncReadExt}, process::Command, sync::Semaphore};

const OUTPUT_LIMIT: usize = 8 * 1024 * 1024;
const READ_ACTIONS: &[&str] = &["search", "read", "comments", "subtitle", "profile", "tweets", "thread", "hot", "node", "user", "quote", "hot_posts", "hot_stocks", "jobs", "subreddit", "posts"];
static QUERIES: Semaphore = Semaphore::const_new(2);
pub const PROJECT: &str = "https://github.com/Panniantong/Agent-Reach";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Query {
    pub channel: String,
    pub action: String,
    #[serde(default)]
    pub params: Map<String, Value>,
}

async fn bounded(mut stream: impl AsyncRead + Unpin, limit: usize) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 { return Ok(bytes); }
        if bytes.len() + n > limit {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "Agent-Reach output exceeds limit"));
        }
        bytes.extend_from_slice(&chunk[..n]);
    }
}

async fn run_at(exe: &Path, args: &[String], timeout: Duration) -> Result<Value> {
    let mut c = Command::new(exe);
    c.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    crate::tools::python_utf8(&mut c);
    // GUI applications start with a minimal PATH. Keep installed backend tools
    // discoverable without a shell or modifying the user's environment.
    let mut dirs = vec![];
    if let Some(parent) = exe.parent() { dirs.push(parent.to_path_buf()); }
    for tool in ["gh", "yt-dlp", "node", "opencli", "bili", "uv"] {
        if let Some(p) = crate::tools::which(tool).and_then(|p| p.parent().map(Path::to_path_buf)) {
            if !dirs.contains(&p) { dirs.push(p); }
        }
    }
    if let Some(p) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&p) { if !dirs.contains(&p) { dirs.push(p); } }
    }
    if let Ok(p) = std::env::join_paths(dirs) { c.env("PATH", p); }
    let mut child = crate::tools::spawn(&mut c).map_err(|_| anyhow!("REACH_START_FAILED: Agent-Reach could not be started"))?;
    let stdout = child.stdout.take().ok_or_else(|| anyhow!("REACH_START_FAILED: Missing stdout"))?;
    let stderr = child.stderr.take().ok_or_else(|| anyhow!("REACH_START_FAILED: Missing stderr"))?;
    let read = async {
        let (out, _err, status) = tokio::try_join!(bounded(stdout, OUTPUT_LIMIT), bounded(stderr, 256 * 1024), child.wait())?;
        Ok::<_, std::io::Error>((out, status.success()))
    };
    let (out, success) = tokio::time::timeout(timeout, read).await
        .map_err(|_| anyhow!("REACH_TIMEOUT: Agent-Reach timed out; no automatic retry was made"))?
        .map_err(|_| anyhow!("REACH_OUTPUT_FAILED: Could not read a bounded Agent-Reach response"))?;
    let value: Value = serde_json::from_slice(&out).map_err(|_| anyhow!("REACH_BAD_RESPONSE: Agent-Reach did not return valid JSON"))?;
    if value["schema_version"].as_u64() != Some(1) || value["ok"].as_bool().is_none() {
        bail!("REACH_BAD_RESPONSE: Unsupported Agent-Reach response schema");
    }
    if !success && value["ok"] == true { bail!("REACH_BAD_RESPONSE: Conflicting Agent-Reach exit status"); }
    // Keep structured platform errors and partial results intact. Never switch
    // accounts/backends, solve challenges, log in or install tools on failure.
    Ok(value)
}
fn executable() -> Result<std::path::PathBuf> {
    crate::tools::which("agent-reach").ok_or_else(|| anyhow!("REACH_NOT_INSTALLED: Install Agent-Reach from its official GitHub project"))
}
fn public_manifest(mut v: Value) -> Result<Value> {
    if v["ok"] != true || !v["channels"].is_array() { bail!("REACH_BAD_RESPONSE: Missing channel manifest"); }
    v.as_object_mut().unwrap().remove("commands");
    for channel in v["channels"].as_array_mut().unwrap() {
        if let Some(actions) = channel["actions"].as_array_mut() {
            actions.retain(|a| a["name"].as_str().is_some_and(|n| READ_ACTIONS.contains(&n)));
        }
    }
    Ok(v)
}
pub async fn channels() -> Result<Value> {
    let exe = executable()?;
    public_manifest(run_at(&exe, &["channels".into()], Duration::from_secs(15)).await?)
}
pub async fn status() -> Result<Value> {
    let Some(exe) = crate::tools::which("agent-reach") else {
        return Ok(json!({"installed": false, "project": PROJECT, "channels": []}));
    };
    let d = run_at(&exe, &["doctor".into()], Duration::from_secs(20)).await?;
    let manifest = public_manifest(run_at(&exe, &["channels".into()], Duration::from_secs(15)).await?)?;
    Ok(json!({"installed": true, "project": PROJECT, "version": d["result"]["version"], "channels": manifest["channels"], "health": d["result"]["channels"]}))
}

fn token(s: &str) -> bool {
    !s.is_empty() && s.len() <= 40 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_' || b == b'-') && !s.starts_with('-')
}
fn scalar(v: &Value, spec: &Value) -> Result<Option<String>> {
    match spec["type"].as_str() {
        Some("int") => {
            let n = v.as_u64().filter(|n| (1..=50).contains(n)).ok_or_else(|| anyhow!("REACH_BAD_ARGS: Numeric options must be integers from 1 to 50"))?;
            Ok(Some(n.to_string()))
        }
        Some("bool") => v.as_bool().map(|b| b.then(String::new)).ok_or_else(|| anyhow!("REACH_BAD_ARGS: Expected a boolean")),
        Some("str") => {
            let s = v.as_str().ok_or_else(|| anyhow!("REACH_BAD_ARGS: Expected text"))?;
            if s.trim().is_empty() || s.len() > 4096 || s.starts_with('-') || s.chars().any(|c| c.is_control()) {
                bail!("REACH_BAD_ARGS: Text must be nonempty, bounded, and not an option");
            }
            Ok(Some(s.to_owned()))
        }
        _ => bail!("REACH_BAD_ARGS: Unsupported parameter type"),
    }
}
fn arguments(q: &Query, manifest: &Value) -> Result<Vec<String>> {
    if !token(&q.channel) || !READ_ACTIONS.contains(&q.action.as_str()) { bail!("REACH_BAD_ARGS: Only declared read-only channel actions are allowed"); }
    if q.channel == "auto" && q.action == "read" {
        if q.params.len() != 1 { bail!("REACH_BAD_ARGS: Auto read requires only target"); }
        let target = q.params.get("target").and_then(Value::as_str).ok_or_else(|| anyhow!("REACH_BAD_ARGS: Missing target URL"))?;
        let u = url::Url::parse(target).map_err(|_| anyhow!("REACH_BAD_ARGS: Invalid URL"))?;
        if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none() || !u.username().is_empty() || u.password().is_some() || target.len() > 4096 {
            bail!("REACH_BAD_ARGS: Only HTTP(S) URLs without embedded credentials are allowed");
        }
        return Ok(vec!["read".into(), target.into()]);
    }
    let action = manifest["channels"].as_array().into_iter().flatten().find(|c| c["name"] == q.channel)
        .and_then(|c| c["actions"].as_array()).into_iter().flatten().find(|a| a["name"] == q.action)
        .ok_or_else(|| anyhow!("REACH_BAD_ARGS: The installed channel does not declare this action"))?;
    let params = action["params"].as_array().ok_or_else(|| anyhow!("REACH_BAD_RESPONSE: Missing parameter declarations"))?;
    let names: HashSet<_> = params.iter().filter_map(|s| s["name"].as_str()).collect();
    if q.params.keys().any(|k| !names.contains(k.as_str())) { bail!("REACH_BAD_ARGS: Unknown channel parameter"); }
    let mut args = vec![q.channel.clone(), q.action.clone()];
    for spec in params {
        let name = spec["name"].as_str().ok_or_else(|| anyhow!("REACH_BAD_RESPONSE: Invalid parameter name"))?;
        if !token(name) { bail!("REACH_BAD_RESPONSE: Invalid parameter name"); }
        let Some(value) = q.params.get(name) else {
            if spec["required"] == true { bail!("REACH_BAD_ARGS: A required channel parameter is missing"); }
            continue;
        };
        if let Some(value) = scalar(value, spec)? {
            if spec["required"] != true { args.push(format!("--{name}")); }
            if spec["type"] != "bool" { args.push(value); }
        }
    }
    Ok(args)
}
pub async fn query(q: Query) -> Result<Value> {
    let _permit = tokio::time::timeout(Duration::from_secs(2), QUERIES.acquire()).await
        .map_err(|_| anyhow!("REACH_BUSY: Two internet queries are already running"))??;
    let exe = executable()?;
    let manifest = public_manifest(run_at(&exe, &["channels".into()], Duration::from_secs(15)).await?)?;
    let args = arguments(&q, &manifest)?;
    run_at(&exe, &args, Duration::from_secs(150)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn manifest() -> Value { json!({"channels":[{"name":"github","actions":[{"name":"search","params":[{"name":"query","type":"str","required":true},{"name":"limit","type":"int","required":false}]}]}]}) }
    fn query_value(v: Value) -> Query { serde_json::from_value(v).unwrap() }
    #[test] fn allows_literal_queries_without_a_shell() {
        let q = query_value(json!({"channel":"github","action":"search","params":{"query":"a; $(touch /tmp/nope)","limit":5}}));
        assert_eq!(arguments(&q,&manifest()).unwrap(),vec!["github","search","a; $(touch /tmp/nope)","--limit","5"]);
    }
    #[test] fn rejects_writes_options_and_unknown_parameters() {
        for v in [json!({"channel":"github","action":"login"}),json!({"channel":"github","action":"search","params":{"query":"--help"}}),json!({"channel":"github","action":"search","params":{"query":"x","limit":51}}),json!({"channel":"github","action":"search","params":{"query":"x","backend":"browser"}}),json!({"channel":"setup","action":"read"})] {
            assert!(arguments(&query_value(v),&manifest()).is_err());
        }
    }
    #[test] fn auto_read_rejects_local_file_and_embedded_credentials() {
        for target in ["file:///etc/passwd","javascript:alert(1)","https://user:password@example.com/"] {
            assert!(arguments(&query_value(json!({"channel":"auto","action":"read","params":{"target":target}})),&manifest()).is_err());
        }
        assert_eq!(arguments(&query_value(json!({"channel":"auto","action":"read","params":{"target":"https://example.com/"}})),&manifest()).unwrap(),["read","https://example.com/"]);
    }
    #[test] fn removes_administration_and_paid_transcription_from_manifest() {
        let m=public_manifest(json!({"ok":true,"commands":["setup"],"channels":[{"actions":[{"name":"search"},{"name":"transcribe"},{"name":"login"}]}]})).unwrap();
        assert!(m.get("commands").is_none());assert_eq!(m["channels"][0]["actions"].as_array().unwrap().len(),1);
    }
    #[tokio::test] async fn output_is_bounded() {
        assert!(bounded(&b"12345"[..],4).await.is_err());
        assert_eq!(bounded(&b"1234"[..],4).await.unwrap(),b"1234");
    }
    // Opt-in integration test: local installation plus a public GitHub repository.
    #[tokio::test]
    #[ignore = "requires installed Agent-Reach and network access"]
    async fn installed_public_github_read() {
        let status = status().await.unwrap();
        assert_eq!(status["installed"], true);
        let result = query(query_value(json!({"channel":"github","action":"read","params":{"target":PROJECT}}))).await.unwrap();
        assert_eq!(result["ok"], true, "{}", result["error"]);
        let items = result["items"].as_array().unwrap();
        assert!(!items.is_empty());
        assert!(items.iter().any(|i| i["text"].as_str().is_some_and(|t| !t.is_empty())));
    }
    #[cfg(unix)]
    #[tokio::test] async fn process_errors_and_timeouts_are_reported_without_retry() {
        use std::os::unix::fs::PermissionsExt;
        let dir=tempfile::tempdir().unwrap();let exe=dir.path().join("reach");
        std::fs::write(&exe,"#!/bin/sh\nprintf '%s' '{\"schema_version\":1,\"ok\":false,\"items\":[],\"error\":{\"code\":\"NEED_LOGIN\"}}'\nexit 1\n").unwrap();
        std::fs::set_permissions(&exe,std::fs::Permissions::from_mode(0o700)).unwrap();
        let v=run_at(&exe,&[],Duration::from_secs(2)).await.unwrap();assert_eq!(v["error"]["code"],"NEED_LOGIN");
        std::fs::write(&exe,"#!/bin/sh\nprintf 'not json'\n").unwrap();assert!(run_at(&exe,&[],Duration::from_secs(2)).await.unwrap_err().to_string().contains("REACH_BAD_RESPONSE"));
        std::fs::write(&exe,"#!/bin/sh\nsleep 5\n").unwrap();assert!(run_at(&exe,&[],Duration::from_millis(50)).await.unwrap_err().to_string().contains("REACH_TIMEOUT"));
    }
}
