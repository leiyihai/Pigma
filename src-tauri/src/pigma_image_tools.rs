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

use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Url};

/// Origin of signal links opened by `pigma_image_tools.js` to launch built-in plugins.
pub const SIGNAL_HOST: &str = "pigma-image-tools.ligma.invalid";

const IMAGE_MATTING_PLUGIN_ID: &str = "figma-project-assets-image-matting";
const NINE_SLICE_PLUGIN_ID: &str = "figma-project-assets-nine-slice";

const MATTING_CORE_JS: &str = include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/matting-core.js"));
const IMAGE_MATTING_CODE: &str = include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/image-matting-code.js"));
const IMAGE_MATTING_UI: &str = include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/image-matting-ui.html"));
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
