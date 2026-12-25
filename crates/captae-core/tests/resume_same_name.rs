//! 直链下到一半退出 Captae，保存位置里已经有下完的同名文件：重新打开、点继续，要接着写原来那个半截文件，不另起新名字从头下。
//! 用真的 aria2c 和本机的慢速服务器，不连外网。没装 ffmpeg / aria2c 时跳过。
use captae_core::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

fn have(bin: &str, arg: &str) -> bool {
    Command::new(bin).arg(arg).output().is_ok()
}

/// 支持 Range；fast 打开以前每 100 毫秒只给 8 KB
fn serve(data: Arc<Vec<u8>>, fast: Arc<AtomicBool>) -> u16 {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { continue };
            let (data, fast) = (data.clone(), fast.clone());
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                let n = s.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).to_string();
                let range = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("range: bytes=").map(str::to_string));
                let (a, b) = range.as_deref().and_then(|r| r.split_once('-')).map(|(a, b)| (a.trim().parse().unwrap_or(0), b.trim().parse().unwrap_or(data.len() - 1).min(data.len() - 1))).unwrap_or((0, data.len() - 1));
                let status = if range.is_some() { format!("206 Partial Content\r\nContent-Range: bytes {a}-{b}/{}", data.len()) } else { "200 OK".into() };
                let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", b + 1 - a);
                if head.starts_with("HEAD") {
                    return;
                }
                for c in data[a..=b].chunks(8192) {
                    if s.write_all(c).is_err() {
                        return;
                    }
                    if !fast.load(Ordering::SeqCst) {
                        std::thread::sleep(Duration::from_millis(100));
                    }
                }
            });
        }
    });
    port
}

async fn open(dir: &Path) -> Core {
    Core::open(Options { paths: Paths::portable(dir), sidecar_dir: None, restore: true }).await.unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn resumes_its_own_half_file() {
    if !(have("ffmpeg", "-version") && have("aria2c", "--version")) {
        eprintln!("skip: ffmpeg/aria2c not installed");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let src = tmp.path().join("src.mp4");
    let made = Command::new("ffmpeg").args(["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=8", "-c:v", "libx264", "-b:v", "4M", "-pix_fmt", "yuv420p"]).arg(&src).status().unwrap();
    assert!(made.success());
    let data = Arc::new(std::fs::read(&src).unwrap());
    let fast = Arc::new(AtomicBool::new(false));
    let port = serve(data.clone(), fast.clone());
    let home = tmp.path().join("home");
    let paths = Paths::portable(&home);
    paths.ensure().unwrap();
    Settings { threads: 2, auto_update: false, language: "zh-CN".into(), ..Default::default() }.save(&paths.settings()).unwrap();
    let out = tmp.path().join("out");
    std::fs::create_dir_all(&out).unwrap();
    std::fs::write(out.join("clip.mp4"), b"finished earlier").unwrap();

    let core = open(&home).await;
    let id = core.add(AddRequest { url: format!("http://127.0.0.1:{port}/clip.mp4"), output_dir: Some(out.clone()), ..Default::default() }).unwrap().id;
    let mut half = None;
    for _ in 0..200 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let j = core.job(id).unwrap();
        if j.got > 0.0 && j.path.as_ref().is_some_and(|p| Path::new(&format!("{}.aria2", p.display())).exists()) {
            half = j.path;
            break;
        }
    }
    let half = half.expect("要下到一半");
    assert_ne!(half, out.join("clip.mp4"), "不碰已经下完的同名文件");
    core.act(id, JobAction::Pause).unwrap();
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert!(Path::new(&format!("{}.aria2", half.display())).exists(), "暂停以后半截还在");
    drop(core);

    fast.store(true, Ordering::SeqCst);
    let core = open(&home).await;
    let j = core.jobs().into_iter().next().unwrap();
    assert_eq!(j.state, JobState::Pause);
    core.act(j.id, JobAction::Toggle).unwrap();
    let j = tokio::time::timeout(Duration::from_secs(40), core.wait(j.id)).await.unwrap().unwrap();
    assert_eq!(j.state, JobState::Done, "{:?}", j.log);
    assert_eq!(j.path.as_deref(), Some(half.as_path()), "接着写原来的文件");
    assert_eq!(std::fs::read(&half).unwrap(), *data, "内容完整");
    assert_eq!(std::fs::read(out.join("clip.mp4")).unwrap(), b"finished earlier");
    assert_eq!(std::fs::read_dir(&out).unwrap().count(), 2, "没有留下半截文件");
}
