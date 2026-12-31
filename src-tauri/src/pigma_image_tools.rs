//! Pigma image tools integrated into Figma/Ligma's image action bar.
//!
//! Embeds single-source artifacts staged by `build.rs` into
//! `OUT_DIR/pigma-image-tools/`:
//! - `matting-core.js`: IIFE bundle of `tools/figma-tools/packages/image-matting`
//!   exposing `window.PigmaImageMatting` for the five native zero-popup tools
//!   (white-bg cutout, effect unmult, icon split, invert, outline).
//! - `image-matting-code.js` / `image-matting-ui.html`: built-in image-matting
//!   plugin launched with `command = "hollow"` for direct 720x720 hole cutout.
//! - `nine-slice-code.js` / `nine-slice-ui.html`: built-in Power-Slice plugin
//!   launched from the same tool strip.
//!
//! Launching a built-in plugin prefers any enabled local dev plugin with the
//! same manifest `id` (see `plugins::run_builtin`).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::{AppHandle, Url, Webview};

/// Origin of signal links opened by `pigma_image_tools.js` to launch built-in plugins.
pub const SIGNAL_HOST: &str = "pigma-image-tools.ligma.invalid";

const IMAGE_MATTING_PLUGIN_ID: &str = "figma-project-assets-image-matting";
const NINE_SLICE_PLUGIN_ID: &str = "figma-project-assets-nine-slice";

const MATTING_CORE_JS: &str = include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/matting-core.js"));
const IMAGE_MATTING_CODE: &str = include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/image-matting-code.js"));
const IMAGE_MATTING_UI: &str = include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/image-matting-ui.html"));
const NINE_SLICE_CORE_JS: &str = include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/nine-slice-core.js"));
const NINE_SLICE_PAGE_JS: &str = include_str!("pigma_nine_slice.js");
const NINE_SLICE_CODE: &str = include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/nine-slice-code.js"));
const NINE_SLICE_UI: &str = include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/nine-slice-ui.html"));
const PAGE_JS: &str = include_str!("pigma_image_tools.js");

/// Per-process secret embedded into `page_js()` so only the top-level Figma
/// page script can trigger built-in plugin launches.
fn token() -> &'static str {
    static TOKEN: OnceLock<String> = OnceLock::new();
    TOKEN.get_or_init(|| {
        use std::hash::{BuildHasher, Hasher};
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_nanos());
        (0..2)
            .map(|round| {
                let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
                hasher.write_u128(nanos + round + 17);
                format!("{:016x}", hasher.finish())
            })
            .collect()
    })
}

/// Initialization script injected into Figma tabs.
pub fn page_js() -> String {
    let page = PAGE_JS.replace("__PIGMA_IMAGE_TOOLS_TOKEN__", token());
    format!(
        "(() => {{\n  if (location.hostname !== \"www.figma.com\" || window.top !== window) return;\n{MATTING_CORE_JS}\n  if (typeof PigmaImageMatting !== \"undefined\") window.PigmaImageMatting = PigmaImageMatting;\n{page}\n}})();"
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LaunchTool {
    Hollow,
    NineSlice,
}

fn parse_launch_tool(url: &Url, expected_token: &str) -> Option<LaunchTool> {
    if url.host_str() != Some(SIGNAL_HOST) || url.path() != "/launch" {
        return None;
    }
    let param = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    if param("token").as_deref() != Some(expected_token) {
        return None;
    }
    match param("tool").as_deref() {
        Some("hollow") => Some(LaunchTool::Hollow),
        Some("nine-slice") => Some(LaunchTool::NineSlice),
        _ => None,
    }
}

/// Handles `/launch?tool=hollow|nine-slice&token=...` signals from a Figma tab.
pub fn on_signal(app: &AppHandle, tab: u32, url: &Url) {
    let Some(tool) = parse_launch_tool(url, token()) else {
        return;
    };
    match tool {
        LaunchTool::Hollow => crate::plugins::run_builtin(
            app,
            tab,
            IMAGE_MATTING_PLUGIN_ID,
            "图片工具箱",
            IMAGE_MATTING_CODE,
            IMAGE_MATTING_UI,
            Some("hollow".to_owned()),
        ),
        LaunchTool::NineSlice => crate::plugins::run_builtin(
            app,
            tab,
            NINE_SLICE_PLUGIN_ID,
            "Power-Slice",
            NINE_SLICE_CODE,
            NINE_SLICE_UI,
            None,
        ),
    }
}

fn eval_tab(app: &AppHandle, tab: u32, script: &str) -> Option<String> {
    let webview: Webview = crate::tabs::scriptable(app, tab)?;
    let (send, receive) = mpsc::channel();
    webview
        .eval_with_callback(script, move |result| {
            let _ = send.send(result);
        })
        .ok()?;
    receive.recv_timeout(Duration::from_secs(30)).ok()
}

fn nine_slice_runner() -> &'static str {
    static RUNNER: OnceLock<String> = OnceLock::new();
    RUNNER.get_or_init(|| {
        format!(
            r#"(() => {{
  if (window.__pigmaNineSlice) return;
  const answers = new Map();
  let coreLoaded = false;
  const loadCore = () => {{
    if (coreLoaded) return;
    coreLoaded = true;
    {NINE_SLICE_CORE_JS}
    if (typeof PigmaNineSliceCore !== "undefined") window.PigmaNineSliceCore = PigmaNineSliceCore;
    {NINE_SLICE_PAGE_JS}
  }};
  const getFigma = () => {{
    try {{
      if (window.figma && typeof window.figma.getNodeByIdAsync === "function") return window.figma;
      if (window.figma && typeof window.figma.getNodeById === "function") return window.figma;
    }} catch {{}}
    try {{
      const findHost = {find_host};
      if (typeof findHost === "function") {{
        const api = findHost();
        if (api) return api;
      }}
    }} catch {{}}
    return null;
  }};
  window.__pigmaNineSlice = {{
    start(req) {{
      try {{
        loadCore();
        const api = getFigma();
        if (!api) return "loading";
        const exec = globalThis.__pigmaExecuteNineSlice;
        if (typeof exec !== "function") return "missing";
        Promise.resolve(exec(api, window.PigmaNineSliceCore, req.params))
          .then((res) => answers.set(req.id, JSON.stringify(res)))
          .catch((err) => answers.set(req.id, JSON.stringify({{
            ok: false,
            code: "INTERNAL_ERROR",
            error: err?.message || String(err),
          }})));
        return "ok";
      }} catch (err) {{
        answers.set(req.id, JSON.stringify({{
          ok: false,
          code: "INTERNAL_ERROR",
          error: err?.message || String(err),
        }}));
        return "ok";
      }}
    }},
    take(id) {{
      if (!answers.has(id)) return null;
      const value = answers.get(id);
      answers.delete(id);
      return value;
    }},
  }};
}})();"#,
            find_host = crate::plugins::FIND_HOST_JS,
        )
    })
}

/// Runs Headless Nine-Slice directly on `window.figma` in the target tab
/// Shared by both the embedded Pi Panel (`pi_canvas`) and the external loopback bridge
pub(crate) fn run_nine_slice(
    app: &AppHandle,
    tab: u32,
    expected_file_key: &str,
    params: Value,
    timeout: Duration,
) -> Result<Result<Value, (String, String)>, String> {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    const ASLEEP: &str = "目标文件页签已休眠，请切回该页签后再试";
    let tab_matches = || crate::tabs::file_key_of(app, tab).as_deref() == Some(expected_file_key);
    if !tab_matches() {
        return Err("目标文件页签已关闭、重载或已切换文件，未改投其他文件".into());
    }
    let id = format!("pigma-ns-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
    let call = json!({
        "id": id,
        "params": params,
        "expectedFileKey": expected_file_key,
    });
    let start = format!("window.__pigmaNineSlice?.start({call}) ?? \"missing\"");
    let text = |raw: String| serde_json::from_str::<String>(&raw).ok();
    let loading_until = Instant::now() + Duration::from_secs(30).min(timeout);
    loop {
        if !tab_matches() {
            return Err("目标文件页签已关闭、重载或已切换文件，未改投其他文件".into());
        }
        let mut started = text(eval_tab(app, tab, &start).ok_or(ASLEEP)?);
        if started.as_deref() == Some("missing") {
            let script = format!("{}\n;{start}", nine_slice_runner());
            started = text(eval_tab(app, tab, &script).ok_or(ASLEEP)?);
        }
        match started.as_deref() {
            Some("ok") => break,
            Some("loading") if Instant::now() < loading_until => {
                std::thread::sleep(Duration::from_millis(300));
            }
            Some("loading") => return Err("目标文件仍在加载中，请稍后重试".into()),
            Some("missing") | None => return Err("无法在当前标签页初始化 Headless Nine-Slice".into()),
            Some(err) => return Err(err.into()),
        }
    }
    let id_json = serde_json::to_string(&id).unwrap();
    let take = format!("window.__pigmaNineSlice ? window.__pigmaNineSlice.take({id_json}) : \"missing\"");
    let deadline = Instant::now() + timeout;
    let mut wait = Duration::from_millis(5);
    while Instant::now() < deadline {
        std::thread::sleep(wait);
        wait = (wait * 2).min(Duration::from_millis(50));
        if !tab_matches() {
            return Err("目标文件页签已关闭、重载或已切换文件，本次九宫格操作结果未确认".into());
        }
        let raw = eval_tab(app, tab, &take).ok_or(ASLEEP)?;
        let answer = match serde_json::from_str::<Option<String>>(&raw) {
            Ok(Some(value)) if value == "missing" => {
                return Err("目标文件页签已重载，九宫格操作中断".into());
            }
            Ok(Some(value)) => value,
            _ => continue,
        };
        let parsed: Value = serde_json::from_str(&answer)
            .map_err(|e| format!("无法解析九宫格返回结果：{e}"))?;
        return if parsed.get("ok").and_then(Value::as_bool) == Some(true) {
            Ok(Ok(parsed))
        } else {
            let code = parsed
                .get("code")
                .and_then(Value::as_str)
                .unwrap_or("NINE_SLICE_ERROR")
                .to_string();
            let error = parsed
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("九宫格操作失败")
                .to_string();
            Ok(Err((code, error)))
        };
    }
    Err(format!("九宫格操作超时（{}s）", timeout.as_secs()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_js_embeds_runtime_token() {
        let script = page_js();
        assert!(!script.contains("__PIGMA_IMAGE_TOOLS_TOKEN__"));
        assert!(script.contains(token()));
        assert!(script.contains("data-pigma-image-tools-trigger"));
    }

    #[test]
    fn parse_launch_tool_validates_token_path_and_tool() {
        let tok = "abc123";
        let hollow = Url::parse("https://pigma-image-tools.ligma.invalid/launch?tool=hollow&token=abc123").unwrap();
        assert_eq!(parse_launch_tool(&hollow, tok), Some(LaunchTool::Hollow));

        let nine = Url::parse("https://pigma-image-tools.ligma.invalid/launch?tool=nine-slice&token=abc123").unwrap();
        assert_eq!(parse_launch_tool(&nine, tok), Some(LaunchTool::NineSlice));

        let bad_token = Url::parse("https://pigma-image-tools.ligma.invalid/launch?tool=hollow&token=wrong").unwrap();
        assert_eq!(parse_launch_tool(&bad_token, tok), None);

        let bad_tool = Url::parse("https://pigma-image-tools.ligma.invalid/launch?tool=crop&token=abc123").unwrap();
        assert_eq!(parse_launch_tool(&bad_tool, tok), None);

        let bad_path = Url::parse("https://pigma-image-tools.ligma.invalid/other?tool=hollow&token=abc123").unwrap();
        assert_eq!(parse_launch_tool(&bad_path, tok), None);
    }
}
