//! 下载前向浏览器插件要这个网站的登录状态：用户在浏览器里登录着就行，不用在 Captae 里再登录一次。
//!
//! Captae 没法主动联系插件，所以反过来：要用的时候登记一条「要这个网址的登录状态」，插件每 2 秒来问一次
//! （宿主的 `browser-login`），领到以后交回 cookies 和 User-Agent。几个浏览器都装了插件时每个都领，用登录着的那一份。
//! 插件那边按面板里「带上这个网站的登录状态」的开关决定交不交。
//!
//! cookies 只在内存里，交给这一次下载就丢：不写文件（交给 yt-dlp 的临时文件见 login.rs）、不进日志，`Debug` 不打印值。

use crate::login::{self, Cookie};
use crate::queue::Core;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/// 插件多久没来问就当它不在（插件每 2 秒问一次）
const ALIVE: Duration = Duration::from_secs(10);
/// 最多等多久：到了就用已经交来的，没有就不带
const WAIT: Duration = Duration::from_secs(8);

/// 一个浏览器交来的登录状态
#[derive(Clone)]
pub struct BrowserLogin {
    pub browser: String,
    pub cookies: Vec<Cookie>,
    pub user_agent: Option<String>,
}

struct Ask {
    root: PathBuf,
    url: String,
    page: Option<String>,
    given: HashSet<String>,
    replies: HashMap<String, BrowserLogin>,
}

#[derive(Default)]
struct State {
    asks: HashMap<String, Ask>,
    /// 哪些插件在来问：（数据目录，插件这次运行的编号）→ 上次来的时间
    seen: HashMap<(PathBuf, String), Instant>,
}

fn state() -> MutexGuard<'static, State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

struct Guard(String);
impl Drop for Guard {
    fn drop(&mut self) {
        state().asks.remove(&self.0);
    }
}

impl Core {
    /// 插件来问（`{from, browser}` → `{asks: [{token, url, page}]}`），或者交回一份（`{from, browser, token, cookies, user_agent}`）
    pub fn poll_browser_login(&self, v: &Value) -> Value {
        let id: String = v["from"].as_str().unwrap_or_default().chars().take(64).collect();
        if id.is_empty() {
            return json!({});
        }
        let root = self.paths.data.clone();
        let mut s = state();
        s.seen.insert((root.clone(), id.clone()), Instant::now());
        s.seen.retain(|_, at| at.elapsed() < ALIVE);
        if let Some(token) = v["token"].as_str() {
            if let Some(a) = s.asks.get_mut(token).filter(|a| a.root == root && a.given.contains(&id)) {
                let cookies = serde_json::from_value(v["cookies"].clone()).unwrap_or_default();
                let browser = v["browser"].as_str().unwrap_or_default().chars().take(40).collect();
                a.replies.insert(id, BrowserLogin { browser, cookies, user_agent: v["user_agent"].as_str().map(str::to_string) });
            }
            return json!({});
        }
        let asks: Vec<Value> = s.asks.iter_mut().filter(|(_, a)| a.root == root).filter_map(|(t, a)| a.given.insert(id.clone()).then(|| json!({"token": t, "url": a.url, "page": a.page}))).collect();
        json!({ "asks": asks })
    }

    /// 有没有浏览器插件在（能向它要登录状态）
    pub fn browser_login_ready(&self) -> bool {
        state().seen.iter().any(|((root, _), at)| *root == self.paths.data && at.elapsed() < ALIVE)
    }

    /// 向浏览器插件要这个网址的登录状态。没有插件在时马上回 None；交来的都没有 cookies 也是 None。
    /// 第二个值：这份里看得出登录着（内置了规则的网站才看得出）
    pub async fn browser_login(&self, url: &str, page: Option<&str>) -> Option<(BrowserLogin, bool)> {
        if login::host_of(url).is_none() || !self.browser_login_ready() {
            return None;
        }
        let token = format!("{:032x}", rand::random::<u128>());
        let root = self.paths.data.clone();
        state().asks.insert(token.clone(), Ask { root: root.clone(), url: url.into(), page: page.map(str::to_string), given: HashSet::new(), replies: HashMap::new() });
        let guard = Guard(token);
        let keys: Vec<String> = [Some(url), page].into_iter().flatten().filter_map(login::site_key).collect();
        let now = crate::util::now_ms() / 1000;
        let inside = |l: &BrowserLogin| keys.iter().any(|k| login::logged_in(k, &l.cookies, now));
        let start = Instant::now();
        loop {
            {
                let s = state();
                let ask = s.asks.get(&guard.0)?;
                if let Some(l) = ask.replies.values().find(|l| inside(l)) {
                    return Some((l.clone(), true));
                }
                let all = s.seen.iter().filter(|((r, _), at)| *r == root && at.elapsed() < ALIVE).all(|((_, id), _)| ask.replies.contains_key(id));
                if all || start.elapsed() > WAIT {
                    // 都看不出登录着：先用设置里选的那个浏览器的
                    let want = self.settings().cookies_from_browser;
                    let mut left: Vec<&BrowserLogin> = ask.replies.values().filter(|l| !l.cookies.is_empty()).collect();
                    left.sort_by_key(|l| (l.browser != want, l.browser.clone()));
                    return left.first().map(|l| ((*l).clone(), false));
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Paths;

    async fn core(d: &std::path::Path) -> Core {
        Core::open(crate::Options { paths: Paths::portable(d), sidecar_dir: None, restore: false }).await.unwrap()
    }
    fn cookie(name: &str, domain: &str) -> Value {
        json!({"name": name, "value": "secret-value", "domain": domain, "path": "/", "secure": true, "httpOnly": true, "hostOnly": false, "expirationDate": 4102444800.5})
    }
    /// 一个浏览器里的插件：来问，领到就交这些 cookies；回领到了几条
    fn browser(core: &Core, id: &str, cookies: Value) -> usize {
        let r = core.poll_browser_login(&json!({"from": id, "browser": id}));
        let asks = r["asks"].as_array().cloned().unwrap_or_default();
        for a in &asks {
            core.poll_browser_login(&json!({"from": id, "browser": id, "token": a["token"], "cookies": cookies, "user_agent": format!("UA {id}")}));
        }
        asks.len()
    }
    const REEL: &str = "https://www.instagram.com/reel/DhPgjUtOQZH/";

    #[tokio::test]
    async fn no_extension_no_waiting() {
        let d = tempfile::tempdir().unwrap();
        let core = core(d.path()).await;
        let t = Instant::now();
        assert!(core.browser_login(REEL, None).await.is_none());
        assert!(t.elapsed() < Duration::from_secs(1));
    }

    /// 两个浏览器都装了插件，只有一个登录着：不管谁先交，用登录着的那一份；每个只领一次
    #[tokio::test]
    async fn the_signed_in_browser_wins() {
        let d = tempfile::tempdir().unwrap();
        let core = core(d.path()).await;
        browser(&core, "chrome", json!([]));
        browser(&core, "edge", json!([]));
        let (c, run) = (core.clone(), async { core.browser_login(REEL, None).await });
        let feed = async move {
            while browser(&c, "chrome", json!([cookie("csrftoken", ".instagram.com")])) == 0 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert_eq!(browser(&c, "chrome", json!([])), 0);
            assert_eq!(browser(&c, "edge", json!([cookie("sessionid", ".instagram.com")])), 1);
        };
        let (got, _) = tokio::join!(run, feed);
        let (l, signed_in) = got.unwrap();
        assert!(signed_in && l.browser == "edge" && l.user_agent.as_deref() == Some("UA edge"));
        assert!(!format!("{:?}", l.cookies).contains("secret-value"));
        assert!(state().asks.values().all(|a| a.root != core.paths.data), "用完就丢");
    }

    /// 用户那 14 条失败的任务：AI 助手提交的，指定了保存位置和格式。引擎没有登录状态就报要登录；有插件在时带着浏览器的登录去读
    #[cfg(unix)]
    #[tokio::test]
    async fn jobs_with_a_folder_use_the_browser_login() {
        use crate::tools::testkit;
        let d = tempfile::tempdir().unwrap();
        let core = core(d.path()).await;
        let wall = "ERROR: [Instagram] DhPgjUtOQZH: Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in. If it is not, then use --cookies-from-browser";
        // 读得到 cookies 文件里的登录就往下走（报一个不是登录的错，好分辨）
        let yt = testkit::fake(d.path(), "yt-dlp", &format!("while [ $# -gt 0 ]; do if [ \"$1\" = \"--cookies\" ] && grep -q sessionid \"$2\"; then echo 'ERROR: [Instagram] x: HTTP Error 404: Not Found' >&2; exit 1; fi; shift; done; echo '{wall}' >&2; exit 1"), "");
        core.patch_settings(&json!({"ytdlpPath": yt, "autoUpdate": false})).unwrap();
        let add = || core.add(crate::AddRequest { url: REEL.into(), format: Some("mp4".into()), output_dir: Some(d.path().join("out")), raw_args: Some(vec!["--no-playlist".into()]), origin: Some("agent:test".into()), ..Default::default() }).unwrap().id;
        let code = |j: crate::Job| j.fail.unwrap().code;
        let wait = |id| tokio::time::timeout(Duration::from_secs(40), core.wait(id));
        assert_eq!(code(wait(add()).await.unwrap().unwrap()), crate::errors::ErrorCode::NeedLogin);
        let c = core.clone();
        let ext = tokio::spawn(async move {
            loop {
                browser(&c, "edge", json!([cookie("sessionid", ".instagram.com")]));
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        });
        while !core.browser_login_ready() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let j = wait(add()).await.unwrap().unwrap();
        ext.abort();
        assert!(!serde_json::to_string(&j).unwrap().contains("secret-value"));
        assert_ne!(code(j), crate::errors::ErrorCode::NeedLogin);
    }

    /// 都没登录：不等满，也不编造登录状态
    #[tokio::test]
    async fn nobody_signed_in() {
        let d = tempfile::tempdir().unwrap();
        let core = core(d.path()).await;
        browser(&core, "edge", json!([]));
        let c = core.clone();
        let t = Instant::now();
        let (got, _) = tokio::join!(core.browser_login(REEL, None), async move {
            while browser(&c, "edge", json!([])) == 0 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        });
        assert!(got.is_none() && t.elapsed() < Duration::from_secs(3));
    }
}
