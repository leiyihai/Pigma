//! Local Pi CLI RPC runtime (LF-only JSONL framing, request/response correlation,
//! automatic dialog cancellation, and clean process-tree teardown).

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const STDERR_TAIL_LIMIT: usize = 12;
const GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
const USAGE_BRIDGE_JS: &str = include_str!("../../dist/pi-panel/usage-bridge.js");
pub const USAGE_STATUS_KEY: &str = "ligma-companion-usage";
pub const STEPS_STATUS_KEY: &str = "pigma-steps";
pub const NAV_TREE_STATUS_KEY: &str = "pigma-nav-tree";
pub const ASK_DIALOG: &str = "pigma:ask:1";
const MAX_USAGE_STATUS_BYTES: usize = 256 * 1024;
const LAST_SESSION_MARKER: &str = "last-session.txt";
const MAX_SCAN_LINE_BYTES: usize = 2 * 1024 * 1024;
const MAX_PREVIEW_CHARS: usize = 48;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PiLaunch {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub raw_cmd_args: Option<String>,
    pub working_dir: PathBuf,
    pub session_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PromptImage {
    pub data: String,
    #[serde(rename = "mimeType")]
    pub mime_type: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PromptDisposition {
    Started,
    Queued,
    Handled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NewSessionOutcome {
    Reset,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SwitchSessionOutcome {
    Switched,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForkMessage {
    pub entry_id: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForkOutcome {
    pub text: String,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct SessionTreeSnapshot {
    pub tree: Vec<Value>,
    #[serde(rename = "leafId")]
    pub leaf_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SessionListItem {
    pub id: String,
    #[serde(rename = "fileName")]
    pub file_name: String,
    #[serde(skip)]
    pub path: PathBuf,
    pub name: Option<String>,
    pub preview: Option<String>,
    #[serde(rename = "messageCount")]
    pub message_count: u64,
    #[serde(rename = "updatedAtMs")]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone)]
pub struct PiCommandResult {
    pub success: bool,
    pub data: Option<Value>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ModelOption {
    pub provider: String,
    pub id: String,
    pub name: String,
    #[serde(rename = "contextWindow")]
    pub context_window: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct SessionStateSnapshot {
    pub model: Option<ModelOption>,
    #[serde(rename = "thinkingLevel")]
    pub thinking_level: Option<String>,
    #[serde(rename = "isStreaming")]
    pub is_streaming: Option<bool>,
    #[serde(rename = "sessionId")]
    pub session_id: Option<String>,
    #[serde(rename = "sessionFile")]
    pub session_file: Option<String>,
    #[serde(rename = "sessionName")]
    pub session_name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct TokenStats {
    pub input: Option<f64>,
    pub output: Option<f64>,
    #[serde(rename = "cacheRead")]
    pub cache_read: Option<f64>,
    #[serde(rename = "cacheWrite")]
    pub cache_write: Option<f64>,
    pub total: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ContextUsageSnapshot {
    pub tokens: Option<f64>,
    #[serde(rename = "contextWindow")]
    pub context_window: Option<f64>,
    pub percent: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct SessionStatsSnapshot {
    pub tokens: Option<TokenStats>,
    pub cost: Option<f64>,
    #[serde(rename = "contextUsage")]
    pub context_usage: Option<ContextUsageSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct UsageWindow {
    pub kind: String,
    pub label: String,
    #[serde(rename = "remainingPercent")]
    pub remaining_percent: f64,
    #[serde(rename = "usedPercent")]
    pub used_percent: f64,
    #[serde(rename = "windowMinutes")]
    pub window_minutes: Option<f64>,
    #[serde(rename = "resetsAt")]
    pub resets_at: Option<f64>,
    #[serde(rename = "resetCountdown")]
    pub reset_countdown: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SubscriptionUsage {
    pub available: bool,
    #[serde(rename = "providerId")]
    pub provider_id: Option<String>,
    #[serde(rename = "capturedAt")]
    pub captured_at_ms: u64,
    #[serde(rename = "publishedAtMs", skip_serializing_if = "Option::is_none")]
    pub published_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub windows: Vec<UsageWindow>,
}

impl Default for SubscriptionUsage {
    fn default() -> Self {
        Self::unavailable()
    }
}

impl SubscriptionUsage {
    pub fn unavailable() -> Self {
        Self {
            available: false,
            provider_id: None,
            captured_at_ms: 0,
            published_at_ms: None,
            model: None,
            windows: Vec::new(),
        }
    }
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn parse_usage_status_text(status_text: &str) -> Option<SubscriptionUsage> {
    if status_text.trim().is_empty() || status_text.len() > MAX_USAGE_STATUS_BYTES {
        return None;
    }
    let root: Value = serde_json::from_str(status_text).ok()?;
    let obj = root.as_object()?;
    let version = obj.get("v").and_then(Value::as_f64)?;
    if version != 1.0 {
        return None;
    }
    let status = obj.get("status").and_then(Value::as_str)?;
    if status == "unavailable" {
        return Some(SubscriptionUsage::unavailable());
    }
    if status != "ready" {
        return None;
    }
    let provider_id = obj
        .get("providerId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let captured_at_ms = obj
        .get("capturedAt")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v.round() as u64)
        .unwrap_or_else(now_unix_ms);
    let published_at_ms = obj
        .get("publishedAtMs")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v.round() as u64);
    let model = parse_usage_model_identity(obj.get("model"))
        .or_else(|| parse_usage_model_identity(obj.get("modelIdentity")));
    let mut windows = Vec::new();
    if let Some(arr) = obj.get("windows").and_then(Value::as_array) {
        for item in arr.iter().take(32) {
            let Some(window) = item.as_object() else {
                continue;
            };
            let Some(kind) = read_nonempty_str(window, "kind") else {
                continue;
            };
            let label = window
                .get("label")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| kind.clone());
            let Some(remaining) = read_finite_f64(window, "remainingPercent") else {
                continue;
            };
            let Some(used) = read_finite_f64(window, "usedPercent") else {
                continue;
            };
            windows.push(UsageWindow {
                kind,
                label,
                remaining_percent: remaining.clamp(0.0, 100.0),
                used_percent: used.clamp(0.0, 100.0),
                window_minutes: read_finite_f64(window, "windowMinutes"),
                resets_at: read_finite_f64(window, "resetsAt"),
                reset_countdown: window
                    .get("resetCountdown")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            });
        }
    }
    if windows.is_empty() {
        return Some(SubscriptionUsage::unavailable());
    }
    Some(SubscriptionUsage {
        available: true,
        provider_id,
        captured_at_ms,
        published_at_ms,
        model,
        windows,
    })
}

fn parse_usage_model_identity(value: Option<&Value>) -> Option<String> {
    let value = value?;
    if let Some(raw) = value.as_str() {
        let trimmed = raw.trim();
        let (provider, id) = trimmed.split_once('/')?;
        let provider = provider.trim();
        let id = id.trim();
        if provider.is_empty() || id.is_empty() {
            return None;
        }
        return Some(format!("{provider}/{id}"));
    }
    let obj = value.as_object()?;
    let provider = read_nonempty_str(obj, "provider")?;
    let id = read_nonempty_str(obj, "id")?;
    Some(format!("{provider}/{id}"))
}

pub fn parse_usage_extension_record(record: &Value) -> Option<SubscriptionUsage> {
    if record.get("type").and_then(Value::as_str) != Some("extension_ui_request")
        || record.get("method").and_then(Value::as_str) != Some("setStatus")
        || record.get("statusKey").and_then(Value::as_str) != Some(USAGE_STATUS_KEY)
    {
        return None;
    }
    parse_usage_status_text(record.get("statusText").and_then(Value::as_str)?)
}

fn read_nonempty_str(obj: &Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn read_finite_f64(obj: &Map<String, Value>, key: &str) -> Option<f64> {
    obj.get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
}

fn read_positive_f64(obj: &Map<String, Value>, key: &str) -> Option<f64> {
    read_finite_f64(obj, key).filter(|v| *v > 0.0)
}

pub fn parse_model_option(value: &Value) -> Option<ModelOption> {
    let obj = value.as_object()?;
    let provider = read_nonempty_str(obj, "provider")?;
    let id = read_nonempty_str(obj, "id")?;
    let name = read_nonempty_str(obj, "name").unwrap_or_else(|| id.clone());
    let context_window = read_positive_f64(obj, "contextWindow");
    Some(ModelOption {
        provider,
        id,
        name,
        context_window,
    })
}

pub fn parse_session_state(data: Option<&Value>) -> SessionStateSnapshot {
    let Some(obj) = data.and_then(Value::as_object) else {
        return SessionStateSnapshot::default();
    };
    SessionStateSnapshot {
        model: obj.get("model").and_then(parse_model_option),
        thinking_level: read_nonempty_str(obj, "thinkingLevel"),
        is_streaming: obj.get("isStreaming").and_then(Value::as_bool),
        session_id: read_nonempty_str(obj, "sessionId"),
        session_file: read_nonempty_str(obj, "sessionFile"),
        session_name: read_nonempty_str(obj, "sessionName"),
    }
}

pub fn parse_available_models(data: Option<&Value>) -> Vec<ModelOption> {
    let Some(arr) = data
        .and_then(|d| d.get("models"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    arr.iter().filter_map(parse_model_option).collect()
}

pub fn parse_available_thinking_levels(data: Option<&Value>) -> Vec<String> {
    let Some(arr) = data
        .and_then(|d| d.get("levels"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

pub fn parse_session_stats(data: Option<&Value>) -> SessionStatsSnapshot {
    let Some(obj) = data.and_then(Value::as_object) else {
        return SessionStatsSnapshot::default();
    };
    let tokens = obj
        .get("tokens")
        .and_then(Value::as_object)
        .map(|t| TokenStats {
            input: read_finite_f64(t, "input"),
            output: read_finite_f64(t, "output"),
            cache_read: read_finite_f64(t, "cacheRead"),
            cache_write: read_finite_f64(t, "cacheWrite"),
            total: read_finite_f64(t, "total"),
        });
    let cost = read_finite_f64(obj, "cost");
    let context_usage = obj
        .get("contextUsage")
        .and_then(Value::as_object)
        .map(|c| ContextUsageSnapshot {
            tokens: read_finite_f64(c, "tokens"),
            context_window: read_positive_f64(c, "contextWindow"),
            percent: read_finite_f64(c, "percent"),
        });
    SessionStatsSnapshot {
        tokens,
        cost,
        context_usage,
    }
}

pub fn parse_session_tree(data: Option<&Value>) -> SessionTreeSnapshot {
    let Some(obj) = data.and_then(Value::as_object) else {
        return SessionTreeSnapshot::default();
    };
    let tree = obj
        .get("tree")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let leaf_id = read_nonempty_str(obj, "leafId");
    SessionTreeSnapshot { tree, leaf_id }
}

pub type PrivateUiJob = Box<dyn FnOnce() -> String + Send>;

pub trait PiEventHandler: Send + Sync + 'static {
    fn private_ui_job(&self, _record: &Value) -> Option<PrivateUiJob> {
        None
    }
    fn handles_interactive_ui(&self, _record: &Value) -> bool {
        false
    }
    fn on_event(&self, record: Value);
    fn on_exit(&self, message: String);
}

impl PiLaunch {
    pub fn resolve(
        session_dir: PathBuf,
        command_override: Option<String>,
        workspace_override: Option<PathBuf>,
    ) -> Result<Self, String> {
        Self::resolve_with_panel(
            session_dir.clone(),
            session_dir,
            command_override,
            workspace_override,
            false,
        )
    }

    pub fn resolve_panel_with_support(
        session_dir: PathBuf,
        support_dir: PathBuf,
        workspace: Option<PathBuf>,
    ) -> Result<Self, String> {
        Self::resolve_with_panel(session_dir, support_dir, None, workspace, true)
    }

    fn resolve_with_panel(
        session_dir: PathBuf,
        support_dir: PathBuf,
        command_override: Option<String>,
        workspace_override: Option<PathBuf>,
        panel: bool,
    ) -> Result<Self, String> {
        let working_dir = match workspace_override {
            Some(path) if path.is_dir() => path,
            Some(path) => return Err(format!("工作区目录不可用：{}", path.display())),
            None => resolve_workspace_root(None),
        };
        // Keep helper extensions and markers in support_dir so shared Pi session dirs stay clean
        let usage_bridge = ensure_usage_bridge(&support_dir).ok();
        let resume_session = resolve_startup_session_in(&session_dir, &support_dir);
        let mut standard = standard_args(
            &session_dir,
            usage_bridge.as_deref(),
            resume_session.as_deref(),
        );
        if panel {
            let path = support_dir.join("panel-figwright.js");
            let tools_path = support_dir.join("panel-figwright-tools.json");
            let source = include_str!("pi_canvas_extension.js");
            let tools_source = include_str!("../vendor/figwright/tools.json");
            if write_panel_extension(&support_dir, &tools_path, tools_source).is_ok()
                && write_panel_extension(&support_dir, &path, source).is_ok()
            {
                standard.extend(["-e".into(), path.to_string_lossy().into_owned()]);
            }
        }

        let override_cmd = command_override
            .or_else(|| std::env::var("MYFIGMA_PI_COMMAND").ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let pi_bin = if let Some(cmd) = override_cmd {
            resolve_explicit_command(&cmd)?
        } else {
            discover_pi_binary()?
        };

        build_launch(pi_bin, standard, working_dir, session_dir)
    }
}

fn write_panel_extension(dir: &Path, path: &Path, source: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    if std::fs::read_to_string(path).as_deref().ok() != Some(source) {
        std::fs::write(path, source)?;
    }
    Ok(())
}

fn ensure_usage_bridge(session_dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(session_dir)
        .map_err(|e| format!("无法创建 Pi 会话目录：{} ({e})", session_dir.display()))?;
    let path = session_dir.join("usage-bridge.js");
    let unchanged = std::fs::read_to_string(&path)
        .map(|current| current == USAGE_BRIDGE_JS)
        .unwrap_or(false);
    if !unchanged {
        std::fs::write(&path, USAGE_BRIDGE_JS)
            .map_err(|e| format!("无法写入订阅额度桥接扩展：{} ({e})", path.display()))?;
    }
    Ok(path)
}

fn standard_args(
    session_dir: &Path,
    usage_bridge: Option<&Path>,
    resume_session: Option<&Path>,
) -> Vec<String> {
    let mut args = vec![
        "--mode".to_string(),
        "rpc".to_string(),
        "--approve".to_string(),
        "--no-mcp".to_string(),
        "--session-dir".to_string(),
        session_dir.to_string_lossy().into_owned(),
    ];
    if let Some(session_path) = resume_session {
        args.extend([
            "--session".to_string(),
            session_path.to_string_lossy().into_owned(),
        ]);
    }
    if let Some(bridge) = usage_bridge {
        args.extend(["-e".to_string(), bridge.to_string_lossy().into_owned()]);
    }
    args
}

pub fn is_safe_session_file_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed != name
        || trimmed.contains(['/', '\\', '\0', ':'])
        || trimmed.contains("..")
        || !trimmed.to_ascii_lowercase().ends_with(".jsonl")
    {
        return false;
    }
    let mut comps = Path::new(trimmed).components();
    matches!(comps.next(), Some(std::path::Component::Normal(_))) && comps.next().is_none()
}

fn read_bounded_jsonl_line<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> std::io::Result<Option<(String, bool)>> {
    buf.clear();
    let mut total = 0usize;
    let mut truncated = false;
    loop {
        let avail = reader.fill_buf()?;
        if avail.is_empty() {
            if total == 0 {
                return Ok(None);
            }
            break;
        }
        if let Some(pos) = avail.iter().position(|&b| b == b'\n') {
            let chunk = &avail[..pos];
            if !truncated {
                let remain = max_bytes.saturating_sub(buf.len());
                if chunk.len() <= remain {
                    buf.extend_from_slice(chunk);
                } else {
                    buf.extend_from_slice(&chunk[..remain]);
                    truncated = true;
                }
            }
            reader.consume(pos + 1);
            break;
        } else {
            let len = avail.len();
            if !truncated {
                let remain = max_bytes.saturating_sub(buf.len());
                if len <= remain {
                    buf.extend_from_slice(avail);
                } else {
                    buf.extend_from_slice(&avail[..remain]);
                    truncated = true;
                }
            }
            total += len;
            reader.consume(len);
        }
    }
    if buf.last() == Some(&b'\r') {
        buf.pop();
    }
    Ok(Some((String::from_utf8_lossy(buf).into_owned(), truncated)))
}

fn format_preview_snippet(raw: &str) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    let count = collapsed.chars().count();
    if count <= MAX_PREVIEW_CHARS {
        return Some(collapsed);
    }
    let head: String = collapsed.chars().take(MAX_PREVIEW_CHARS).collect();
    Some(format!("{head}…"))
}

fn extract_user_preview_from_content(content: Option<&Value>) -> Option<String> {
    let content = content?;
    if let Some(text) = content.as_str() {
        return format_preview_snippet(text);
    }
    let arr = content.as_array()?;
    let mut saw_image = false;
    for block in arr {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => {
                if let Some(snippet) = block
                    .get("text")
                    .and_then(Value::as_str)
                    .and_then(format_preview_snippet)
                {
                    return Some(snippet);
                }
            }
            Some("image") => {
                saw_image = true;
            }
            _ => {}
        }
    }
    saw_image.then(|| "[参考图]".to_string())
}

type SessionScanCache = HashMap<PathBuf, (u64, u64, Option<SessionListItem>)>;

static SESSION_SCAN_CACHE: OnceLock<Mutex<SessionScanCache>> = OnceLock::new();

#[cfg(test)]
static SESSION_SCAN_READS_BY_PATH: OnceLock<Mutex<HashMap<PathBuf, u64>>> = OnceLock::new();

#[cfg(test)]
fn session_scan_reads_for(path: &Path) -> u64 {
    SESSION_SCAN_READS_BY_PATH
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap()
        .get(path)
        .copied()
        .unwrap_or(0)
}

fn session_scan_cache() -> &'static Mutex<SessionScanCache> {
    SESSION_SCAN_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn file_mtime_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn scan_session_file_uncached(
    path: &Path,
    file_name: String,
    updated_at_ms: u64,
) -> Option<SessionListItem> {
    #[cfg(test)]
    {
        let mut counts = SESSION_SCAN_READS_BY_PATH
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap();
        *counts.entry(path.to_path_buf()).or_insert(0) += 1;
    }

    let file = std::fs::File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut buf = Vec::new();
    let mut id: Option<String> = None;
    let mut name: Option<String> = None;
    let mut preview: Option<String> = None;
    let mut message_count = 0u64;
    let mut saw_valid_record = false;

    while let Ok(Some((line, truncated))) =
        read_bounded_jsonl_line(&mut reader, &mut buf, MAX_SCAN_LINE_BYTES)
    {
        if line.trim().is_empty() {
            continue;
        }
        if truncated {
            let mut end = line.len().min(4096);
            while !line.is_char_boundary(end) {
                end -= 1;
            }
            let prefix = &line[..end];
            if prefix.contains("\"type\":\"message\"") || prefix.contains("\"type\": \"message\"") {
                saw_valid_record = true;
                message_count = message_count.saturating_add(1);
                if preview.is_none()
                    && (prefix.contains("\"role\":\"user\"")
                        || prefix.contains("\"role\": \"user\""))
                {
                    preview = Some("[参考图]".to_string());
                }
            }
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(rec_type) = record.get("type").and_then(Value::as_str) else {
            continue;
        };
        match rec_type {
            "session" => {
                saw_valid_record = true;
                if id.is_none() {
                    id = record
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                }
            }
            "session_info" => {
                saw_valid_record = true;
                if let Some(next_name) = record
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    name = Some(next_name.to_string());
                }
            }
            "message" => {
                saw_valid_record = true;
                message_count = message_count.saturating_add(1);
                if preview.is_none() {
                    if let Some(msg) = record.get("message") {
                        if msg.get("role").and_then(Value::as_str) == Some("user") {
                            preview = extract_user_preview_from_content(msg.get("content"));
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if !saw_valid_record {
        return None;
    }

    let fallback_id = Path::new(&file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&file_name)
        .to_string();

    Some(SessionListItem {
        id: id.unwrap_or(fallback_id),
        file_name,
        path: path.to_path_buf(),
        name,
        preview,
        message_count,
        updated_at_ms,
    })
}

fn scan_session_file(path: &Path, file_name: String) -> Option<SessionListItem> {
    let meta = std::fs::metadata(path).ok()?;
    let modified_ms = file_mtime_ms(&meta);
    let file_len = meta.len();

    if let Some((cached_ms, cached_len, cached_item)) =
        session_scan_cache().lock().unwrap().get(path)
    {
        if *cached_ms == modified_ms && *cached_len == file_len {
            return cached_item.clone();
        }
    }

    let scanned = scan_session_file_uncached(path, file_name, modified_ms);
    session_scan_cache()
        .lock()
        .unwrap()
        .insert(path.to_path_buf(), (modified_ms, file_len, scanned.clone()));
    scanned
}

pub fn read_session_list_item(path: &Path) -> Option<SessionListItem> {
    let file_name = path.file_name()?.to_str()?.to_string();
    if !is_safe_session_file_name(&file_name) {
        return None;
    }
    scan_session_file(path, file_name)
}

pub fn list_sessions_in_dir(session_dir: &Path) -> Vec<SessionListItem> {
    let Ok(entries) = std::fs::read_dir(session_dir) else {
        return Vec::new();
    };
    let mut items = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let Some(file_name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if !is_safe_session_file_name(&file_name) {
            continue;
        }
        let path = entry.path();
        seen_paths.insert(path.clone());
        if let Some(item) = scan_session_file(&path, file_name) {
            items.push(item);
        }
    }
    // Prune cache entries for deleted files in this session_dir
    session_scan_cache()
        .lock()
        .unwrap()
        .retain(|cached_path, _| {
            cached_path.parent() != Some(session_dir) || seen_paths.contains(cached_path)
        });
    items.sort_by(|a, b| {
        b.updated_at_ms
            .cmp(&a.updated_at_ms)
            .then_with(|| b.file_name.cmp(&a.file_name))
    });
    items
}

struct ParsedTreeEntry {
    id: String,
    parent_id: Option<String>,
    record: Value,
    children: Vec<usize>,
}

fn slim_tree_entry(record: &Value) -> Value {
    if record.get("type").and_then(Value::as_str) != Some("message") {
        return record.clone();
    }
    let Some(obj) = record.as_object() else {
        return record.clone();
    };
    let mut slim = Map::new();
    for key in ["id", "parentId", "type", "timestamp"] {
        if let Some(val) = obj.get(key) {
            slim.insert(key.to_string(), val.clone());
        }
    }
    if let Some(msg_obj) = obj.get("message").and_then(Value::as_object) {
        let mut slim_msg = Map::new();
        if let Some(role) = msg_obj.get("role") {
            slim_msg.insert("role".to_string(), role.clone());
        }
        if let Some(content) = msg_obj.get("content") {
            match content {
                Value::String(_) => {
                    slim_msg.insert("content".to_string(), content.clone());
                }
                Value::Array(blocks) => {
                    // Omit raw base64 image payloads from tree nodes so hydration does not duplicate them
                    let slim_blocks: Vec<Value> = blocks
                        .iter()
                        .filter(|b| b.get("type").and_then(Value::as_str) != Some("image"))
                        .cloned()
                        .collect();
                    slim_msg.insert("content".to_string(), Value::Array(slim_blocks));
                }
                _ => {}
            }
        }
        slim.insert("message".to_string(), Value::Object(slim_msg));
    }
    Value::Object(slim)
}

fn build_jsonl_tree_node(
    idx: usize,
    entries: &[ParsedTreeEntry],
    visited: &mut [bool],
) -> Option<Value> {
    if visited[idx] {
        return None;
    }
    visited[idx] = true;
    let children: Vec<Value> = entries[idx]
        .children
        .iter()
        .filter_map(|&child_idx| build_jsonl_tree_node(child_idx, entries, visited))
        .collect();
    Some(json!({
        "entry": slim_tree_entry(&entries[idx].record),
        "children": children,
    }))
}

/// Reads a Pi v3 `.jsonl` session file directly from disk, building the `SessionTreeSnapshot`
/// and extracting the active root-to-leaf `AgentMessage` list without RPC round-trips
pub fn load_session_from_jsonl(path: &Path) -> Option<(Vec<Value>, SessionTreeSnapshot)> {
    let file = std::fs::File::open(path).ok()?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut buf = Vec::new();
    let mut entries: Vec<ParsedTreeEntry> = Vec::new();
    let mut id_to_index: HashMap<String, usize> = HashMap::new();

    while let Ok(Some(line)) = read_jsonl_line(&mut reader, &mut buf) {
        if line.trim().is_empty() {
            continue;
        }
        let record: Value = serde_json::from_str(&line).ok()?;
        let rec_type = record.get("type").and_then(Value::as_str).unwrap_or("");
        if rec_type == "session" {
            continue;
        }
        let id = record
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let Some(id) = id else {
            if matches!(rec_type, "message" | "compaction") {
                return None;
            }
            continue;
        };
        let parent_id = record
            .get("parentId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let idx = entries.len();
        id_to_index.insert(id.clone(), idx);
        entries.push(ParsedTreeEntry {
            id,
            parent_id,
            record,
            children: Vec::new(),
        });
    }

    if entries.is_empty() {
        return None;
    }

    let leaf_idx = entries.len() - 1;
    let leaf_id = entries[leaf_idx].id.clone();

    let mut roots: Vec<usize> = Vec::new();
    for idx in 0..entries.len() {
        let parent_idx = entries[idx]
            .parent_id
            .as_deref()
            .and_then(|pid| id_to_index.get(pid).copied())
            .filter(|&p| p != idx);
        if let Some(p) = parent_idx {
            entries[p].children.push(idx);
        } else {
            roots.push(idx);
        }
    }

    let mut active_indices = Vec::new();
    let mut active_visited = vec![false; entries.len()];
    let mut cur = Some(leaf_idx);
    while let Some(idx) = cur {
        if active_visited[idx] {
            break;
        }
        active_visited[idx] = true;
        active_indices.push(idx);
        cur = entries[idx]
            .parent_id
            .as_deref()
            .and_then(|pid| id_to_index.get(pid).copied());
    }
    active_indices.reverse();

    let mut tree_visited = vec![false; entries.len()];
    let tree: Vec<Value> = roots
        .iter()
        .filter_map(|&root_idx| build_jsonl_tree_node(root_idx, &entries, &mut tree_visited))
        .collect();

    let mut messages = Vec::new();
    for idx in active_indices {
        if entries[idx].record.get("type").and_then(Value::as_str) == Some("message") {
            if let Some(msg) = entries[idx]
                .record
                .as_object_mut()
                .and_then(|obj| obj.remove("message"))
                .filter(|v| v.is_object())
            {
                messages.push(msg);
            }
        }
    }

    Some((
        messages,
        SessionTreeSnapshot {
            tree,
            leaf_id: Some(leaf_id),
        },
    ))
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// Matches Pi CLI's `SessionManager.getDefaultSessionDir(cwd)` folder naming
pub fn encode_pi_session_dir_name(workspace: &Path) -> String {
    let raw = workspace.to_string_lossy();
    let trimmed = raw
        .strip_prefix('/')
        .or_else(|| raw.strip_prefix('\\'))
        .unwrap_or(&raw);
    let encoded: String = trimmed
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | ':') { '-' } else { c })
        .collect();
    format!("--{encoded}--")
}

pub fn native_pi_session_dir(workspace: &Path) -> Option<PathBuf> {
    let agent_dir = if let Ok(raw) = std::env::var("PI_CODING_AGENT_DIR") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            if trimmed == "~" {
                user_home_dir()?
            } else if let Some(rest) = trimmed
                .strip_prefix("~/")
                .or_else(|| trimmed.strip_prefix("~\\"))
            {
                user_home_dir()?.join(rest)
            } else {
                PathBuf::from(trimmed)
            }
        } else {
            user_home_dir()?.join(".pi").join("agent")
        }
    } else {
        user_home_dir()?.join(".pi").join("agent")
    };
    Some(
        agent_dir
            .join("sessions")
            .join(encode_pi_session_dir_name(workspace)),
    )
}

/// Copies any earlier isolated Pigma JSONL sessions into the shared Pi session dir once
pub fn migrate_legacy_sessions(legacy_dir: &Path, target_dir: &Path) {
    if legacy_dir == target_dir || !legacy_dir.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(legacy_dir) else {
        return;
    };
    let mut created = false;
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let Some(file_name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if !is_safe_session_file_name(&file_name) {
            continue;
        }
        let dest = target_dir.join(&file_name);
        if dest.exists() {
            continue;
        }
        if !created {
            if std::fs::create_dir_all(target_dir).is_err() {
                return;
            }
            created = true;
        }
        let _ = std::fs::copy(entry.path(), dest);
    }
}

pub fn save_last_session(session_dir: &Path, session_file: &Path) -> Result<(), String> {
    save_last_session_in(session_dir, session_dir, session_file)
}

pub fn save_last_session_in(
    session_dir: &Path,
    support_dir: &Path,
    session_file: &Path,
) -> Result<(), String> {
    let file_name = session_file
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无效的会话文件路径。".to_string())?;
    if !is_safe_session_file_name(file_name) {
        return Err("会话文件名不合法。".to_string());
    }
    let candidate = session_dir.join(file_name);
    let meta = std::fs::symlink_metadata(&candidate)
        .map_err(|_| "目标会话文件不存在于会话目录中。".to_string())?;
    if !meta.file_type().is_file() {
        return Err("目标会话路径不是常规文件。".to_string());
    }
    let canon_dir = std::fs::canonicalize(session_dir).ok();
    let canon_file = std::fs::canonicalize(session_file).ok();
    if let (Some(d), Some(f)) = (canon_dir, canon_file) {
        if f.parent() != Some(d.as_path()) {
            return Err("目标会话文件不在会话目录内。".to_string());
        }
    } else if session_file.parent() != Some(session_dir) {
        return Err("目标会话文件不在会话目录内。".to_string());
    }
    std::fs::create_dir_all(support_dir)
        .map_err(|e| format!("无法创建会话记录目录：{e}"))?;
    std::fs::write(support_dir.join(LAST_SESSION_MARKER), file_name)
        .map_err(|e| format!("无法保存最近会话记录：{e}"))
}

pub fn resolve_startup_session(session_dir: &Path) -> Option<PathBuf> {
    resolve_startup_session_in(session_dir, session_dir)
}

pub fn resolve_startup_session_in(session_dir: &Path, support_dir: &Path) -> Option<PathBuf> {
    if std::env::var("MYFIGMA_PI_NO_RESUME").ok().as_deref() == Some("1") {
        return None;
    }
    let sessions = list_sessions_in_dir(session_dir);
    let newest = sessions
        .iter()
        .find(|s| s.message_count > 0)
        .or_else(|| sessions.first());
    let marker_path = support_dir.join(LAST_SESSION_MARKER);
    if let Ok(raw) = std::fs::read_to_string(&marker_path) {
        let name = raw.trim();
        if is_safe_session_file_name(name) {
            let candidate = session_dir.join(name);
            if std::fs::symlink_metadata(&candidate)
                .map(|m| m.file_type().is_file())
                .unwrap_or(false)
                && scan_session_file(&candidate, name.to_string()).is_some()
            {
                // When sharing Pi's native session dir, prefer a session updated in CLI after Pigma last wrote its marker
                if support_dir != session_dir {
                    let marker_ms = std::fs::metadata(&marker_path)
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);
                    if let Some(latest) = newest {
                        if latest.file_name != name && latest.updated_at_ms > marker_ms {
                            return Some(latest.path.clone());
                        }
                    }
                }
                return Some(candidate);
            }
        }
    }
    newest.map(|s| s.path.clone())
}

fn resolve_explicit_command(cmd: &str) -> Result<PathBuf, String> {
    let direct = PathBuf::from(cmd);
    if direct.is_file() {
        return Ok(direct);
    }
    if !cmd.contains(['\\', '/']) {
        if let Some(found) = find_on_path(cmd) {
            return Ok(found);
        }
    }
    Err(format!("未找到 Pi 命令：{cmd}"))
}

fn discover_pi_binary() -> Result<PathBuf, String> {
    if let Some(found) = find_on_path("pi.exe").or_else(|| find_on_path("pi.cmd")) {
        return Ok(found);
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let candidate = PathBuf::from(profile)
            .join(".pi")
            .join("agent")
            .join("bin")
            .join("pi.cmd");
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err("未找到 Pi 命令。请安装 Pi，或设置 MYFIGMA_PI_COMMAND。".to_string())
}

fn build_launch(
    pi_bin: PathBuf,
    standard: Vec<String>,
    working_dir: PathBuf,
    session_dir: PathBuf,
) -> Result<PiLaunch, String> {
    let ext = pi_bin
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());

    match ext.as_deref() {
        Some("js") | Some("mjs") => {
            let node = find_on_path("node.exe")
                .or_else(|| find_on_path("node"))
                .ok_or_else(|| "未在 PATH 中找到 node.exe，无法运行 Pi 脚本。".to_string())?;
            let mut args = Vec::with_capacity(standard.len() + 1);
            args.push(pi_bin.to_string_lossy().into_owned());
            args.extend(standard);
            Ok(PiLaunch {
                program: node,
                args,
                raw_cmd_args: None,
                working_dir,
                session_dir,
            })
        }
        Some("cmd") | Some("bat") => {
            if let Some(parent) = pi_bin.parent() {
                let launcher = parent.join("pi-launcher.js");
                if launcher.is_file() {
                    if let Some(node) = find_on_path("node.exe").or_else(|| find_on_path("node")) {
                        let mut args = Vec::with_capacity(standard.len() + 1);
                        args.push(launcher.to_string_lossy().into_owned());
                        args.extend(standard);
                        return Ok(PiLaunch {
                            program: node,
                            args,
                            raw_cmd_args: None,
                            working_dir,
                            session_dir,
                        });
                    }
                }
            }
            let cmd_exe = std::env::var_os("ComSpec")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\Windows\System32\cmd.exe"));
            let mut line = String::from("/d /s /c \"");
            line.push('"');
            line.push_str(&pi_bin.to_string_lossy());
            line.push('"');
            for arg in &standard {
                line.push(' ');
                line.push_str(&quote_for_cmd(arg));
            }
            line.push('"');
            Ok(PiLaunch {
                program: cmd_exe,
                args: Vec::new(),
                raw_cmd_args: Some(line),
                working_dir,
                session_dir,
            })
        }
        _ => Ok(PiLaunch {
            program: pi_bin,
            args: standard,
            raw_cmd_args: None,
            working_dir,
            session_dir,
        }),
    }
}

fn quote_for_cmd(value: &str) -> String {
    if value.is_empty() {
        return "\"\"".to_string();
    }
    if value
        .chars()
        .all(|c| !c.is_whitespace() && !matches!(c, '"' | '&' | '|' | '<' | '>' | '^'))
    {
        return value.to_string();
    }
    format!("\"{}\"", value.replace('"', "\\\""))
}

pub fn find_on_path(file_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let candidate = dir.join(file_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn resolve_workspace_root(workspace_override: Option<PathBuf>) -> PathBuf {
    if let Some(dir) = workspace_override.filter(|p| p.is_dir()) {
        return dir;
    }
    if let Ok(env_dir) = std::env::var("MYFIGMA_WORKSPACE") {
        let candidate = PathBuf::from(env_dir.trim());
        if candidate.is_dir() {
            return candidate;
        }
    }
    let mut seeds = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        seeds.push(cwd);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            seeds.push(parent.to_path_buf());
        }
    }
    for seed in seeds {
        let mut current = Some(seed.as_path());
        while let Some(dir) = current {
            if dir.join("AGENTS.md").is_file()
                && dir.join("tools").is_dir()
                && dir.join("README.md").is_file()
            {
                return dir.to_path_buf();
            }
            current = dir.parent();
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Reads the current Git branch directly from `.git/HEAD` (supporting normal repos,
/// worktree/submodule `.git` gitdir pointer files, and detached HEAD) with zero subprocess spawns.
/// Returns `None` if no Git metadata is available; never fabricates a branch name.
pub fn read_git_branch(workspace: &Path) -> Option<String> {
    let git_dir = locate_git_dir(workspace)?;
    let head = std::fs::read_to_string(git_dir.join("HEAD")).ok()?;
    let trimmed = head.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(branch) = trimmed.strip_prefix("ref: refs/heads/") {
        let branch = branch.trim();
        return (!branch.is_empty()).then(|| branch.to_string());
    }
    if let Some(other_ref) = trimmed.strip_prefix("ref: ") {
        let other_ref = other_ref.trim();
        return (!other_ref.is_empty()).then(|| other_ref.to_string());
    }
    if trimmed.len() >= 7 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return Some(format!("HEAD@{}", &trimmed[..7]));
    }
    None
}

fn locate_git_dir(start: &Path) -> Option<PathBuf> {
    let mut current = Some(start);
    while let Some(dir) = current {
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            return Some(dot_git);
        }
        if dot_git.is_file() {
            let content = std::fs::read_to_string(&dot_git).ok()?;
            for line in content.lines() {
                if let Some(rest) = line.trim().strip_prefix("gitdir:") {
                    let target = rest.trim();
                    if target.is_empty() {
                        return None;
                    }
                    let path = PathBuf::from(target);
                    return Some(if path.is_absolute() {
                        path
                    } else {
                        dir.join(path)
                    });
                }
            }
            return None;
        }
        current = dir.parent();
    }
    None
}

/// Strict LF-only JSONL reader: splits only on 0x0A (`\n`), strips optional trailing `\r`,
/// and preserves U+2028 / U+2029 inside JSON strings.
pub fn read_jsonl_line<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> std::io::Result<Option<String>> {
    buf.clear();
    let read = reader.read_until(b'\n', buf)?;
    if read == 0 {
        return Ok(None);
    }
    if buf.last() == Some(&b'\n') {
        buf.pop();
    }
    if buf.last() == Some(&b'\r') {
        buf.pop();
    }
    Ok(Some(String::from_utf8_lossy(buf).into_owned()))
}

struct RpcInner {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    child_pid: u32,
    running: AtomicBool,
    stopping: AtomicBool,
    next_id: AtomicU64,
    pending: Mutex<HashMap<String, mpsc::Sender<Result<Value, String>>>>,
    stderr_tail: Mutex<VecDeque<String>>,
}

impl RpcInner {
    fn write_json_line(&self, value: &Value) -> Result<(), String> {
        let encoded =
            serde_json::to_string(value).map_err(|e| format!("序列化 Pi RPC 请求失败：{e}"))?;
        let mut guard = self.stdin.lock().unwrap();
        let stdin = guard
            .as_mut()
            .ok_or_else(|| "Pi 输入流不可用。".to_string())?;
        stdin
            .write_all(encoded.as_bytes())
            .and_then(|()| stdin.write_all(b"\n"))
            .and_then(|()| stdin.flush())
            .map_err(|e| format!("写入 Pi 请求失败：{e}"))
    }

    fn fail_pending(&self, message: &str) {
        let waiters: Vec<_> = {
            let mut map = self.pending.lock().unwrap();
            map.drain().map(|(_, tx)| tx).collect()
        };
        for tx in waiters {
            let _ = tx.send(Err(message.to_string()));
        }
    }

    fn build_exit_message(&self, exit_code: Option<i32>) -> String {
        let tail = {
            let lines = self.stderr_tail.lock().unwrap();
            lines.iter().cloned().collect::<Vec<_>>().join(" ")
        };
        let code_text = exit_code
            .map(|c| format!("（代码 {c}）"))
            .unwrap_or_default();
        if tail.trim().is_empty() {
            format!("Pi 进程已退出{code_text}。")
        } else {
            format!("Pi 进程已退出{code_text}：{tail}")
        }
    }

    fn shutdown(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        // Best-effort abort before closing stdin so an active run winds down promptly.
        if self.running.load(Ordering::SeqCst) {
            let _ = self.write_json_line(&json!({
                "id": "shutdown-abort",
                "type": "abort",
            }));
        }
        // Close stdin so Pi detects EOF and cleans up its tracked children.
        let _ = self.stdin.lock().unwrap().take();
        self.fail_pending("Pi 会话已关闭。");

        let mut child_guard = self.child.lock().unwrap();
        if let Some(mut child) = child_guard.take() {
            let deadline = Instant::now() + GRACEFUL_SHUTDOWN_TIMEOUT;
            let mut exited = false;
            while Instant::now() < deadline {
                match child.try_wait() {
                    Ok(Some(_)) => {
                        exited = true;
                        break;
                    }
                    Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                    Err(_) => break,
                }
            }
            if !exited {
                let _ = Command::new("taskkill.exe")
                    .args(["/PID", &self.child_pid.to_string(), "/T", "/F"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        self.running.store(false, Ordering::SeqCst);
    }
}

pub struct PiRpcClient {
    inner: Arc<RpcInner>,
}

impl PiRpcClient {
    pub fn start(launch: &PiLaunch, handler: Arc<dyn PiEventHandler>) -> Result<Self, String> {
        std::fs::create_dir_all(&launch.session_dir)
            .map_err(|e| format!("无法创建 Pi 会话目录：{} ({e})", launch.session_dir.display()))?;

        let mut command = Command::new(&launch.program);
        command
            .current_dir(&launch.working_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW);
        if let Some(raw) = &launch.raw_cmd_args {
            command.raw_arg(raw);
        } else {
            command.args(&launch.args);
        }

        let mut child = command
            .spawn()
            .map_err(|e| format!("无法启动 Pi 进程：{} ({e})", launch.program.display()))?;
        let child_pid = child.id();
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法获取 Pi 标准输入。".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法获取 Pi 标准输出。".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "无法获取 Pi 标准错误。".to_string())?;

        let inner = Arc::new(RpcInner {
            stdin: Mutex::new(Some(stdin)),
            child: Mutex::new(Some(child)),
            child_pid,
            running: AtomicBool::new(true),
            stopping: AtomicBool::new(false),
            next_id: AtomicU64::new(0),
            pending: Mutex::new(HashMap::new()),
            stderr_tail: Mutex::new(VecDeque::with_capacity(STDERR_TAIL_LIMIT)),
        });

        let stderr_inner = Arc::clone(&inner);
        let stderr_done = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        let stderr_done_worker = Arc::clone(&stderr_done);
        std::thread::Builder::new()
            .name("pi-rpc-stderr".into())
            .spawn(move || {
                let mut reader = BufReader::new(stderr);
                let mut buf = Vec::new();
                while let Ok(Some(line)) = read_jsonl_line(&mut reader, &mut buf) {
                    if !line.trim().is_empty() {
                        let mut tail = stderr_inner.stderr_tail.lock().unwrap();
                        if tail.len() >= STDERR_TAIL_LIMIT {
                            tail.pop_front();
                        }
                        tail.push_back(line);
                    }
                }
                let (lock, cvar) = &*stderr_done_worker;
                *lock.lock().unwrap() = true;
                cvar.notify_all();
            })
            .map_err(|e| format!("无法启动 Pi stderr 读取线程：{e}"))?;

        let stdout_inner = Arc::clone(&inner);
        std::thread::Builder::new()
            .name("pi-rpc-stdout".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut buf = Vec::new();
                loop {
                    match read_jsonl_line(&mut reader, &mut buf) {
                        Ok(Some(line)) => {
                            if line.is_empty() {
                                continue;
                            }
                            let Ok(record) = serde_json::from_str::<Value>(&line) else {
                                continue;
                            };
                            dispatch_record(&stdout_inner, &*handler, record);
                        }
                        Ok(None) => break,
                        Err(err) => {
                            if !stdout_inner.stopping.load(Ordering::SeqCst) {
                                stdout_inner.fail_pending(&format!("Pi 输出读取失败：{err}"));
                            }
                            break;
                        }
                    }
                }

                // Wait briefly for stderr thread to drain diagnostics before reporting exit.
                let (lock, cvar) = &*stderr_done;
                let done = lock.lock().unwrap();
                if !*done {
                    let _ = cvar.wait_timeout(done, Duration::from_millis(500));
                }

                let exit_code = {
                    let mut guard = stdout_inner.child.lock().unwrap();
                    if let Some(child) = guard.as_mut() {
                        let deadline = Instant::now() + Duration::from_millis(500);
                        let mut code = None;
                        while Instant::now() < deadline {
                            match child.try_wait() {
                                Ok(Some(status)) => {
                                    code = status.code();
                                    break;
                                }
                                Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                                Err(_) => break,
                            }
                        }
                        code
                    } else {
                        None
                    }
                };

                stdout_inner.running.store(false, Ordering::SeqCst);
                let message = stdout_inner.build_exit_message(exit_code);
                stdout_inner.fail_pending(&message);
                if !stdout_inner.stopping.load(Ordering::SeqCst) {
                    handler.on_exit(message);
                }
            })
            .map_err(|e| format!("无法启动 Pi stdout 读取线程：{e}"))?;

        Ok(Self { inner })
    }

    pub fn is_running(&self) -> bool {
        self.inner.running.load(Ordering::SeqCst)
    }

    #[allow(dead_code)]
    pub fn pid(&self) -> u32 {
        self.inner.child_pid
    }

    pub fn request(
        &self,
        cmd_type: &str,
        payload: Map<String, Value>,
        timeout: Duration,
    ) -> Result<PiCommandResult, String> {
        if !self.is_running() {
            return Err("Pi 会话尚未启动或已退出。".to_string());
        }
        let id = (self.inner.next_id.fetch_add(1, Ordering::SeqCst) + 1).to_string();
        let (tx, rx) = mpsc::channel();
        self.inner.pending.lock().unwrap().insert(id.clone(), tx);

        let mut command = Map::new();
        command.insert("id".to_string(), Value::String(id.clone()));
        command.insert("type".to_string(), Value::String(cmd_type.to_string()));
        for (k, v) in payload {
            command.insert(k, v);
        }

        if let Err(err) = self.inner.write_json_line(&Value::Object(command)) {
            self.inner.pending.lock().unwrap().remove(&id);
            return Err(err);
        }

        let response = match rx.recv_timeout(timeout) {
            Ok(Ok(val)) => val,
            Ok(Err(err)) => return Err(err),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.inner.pending.lock().unwrap().remove(&id);
                return Err(format!("Pi 响应超时（{cmd_type}）。"));
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                self.inner.pending.lock().unwrap().remove(&id);
                return Err("Pi 连接已断开。".to_string());
            }
        };

        let success = response
            .get("success")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if success {
            let data = response.get("data").cloned();
            Ok(PiCommandResult {
                success: true,
                data,
                error: None,
            })
        } else {
            let error = response
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| "Pi 拒绝了命令。".to_string());
            Ok(PiCommandResult {
                success: false,
                data: None,
                error: Some(error),
            })
        }
    }

    pub fn send_prompt(
        &self,
        message: &str,
        images: &[PromptImage],
        timeout: Duration,
    ) -> Result<PromptDisposition, String> {
        let mut payload = Map::new();
        payload.insert("message".to_string(), Value::String(message.to_string()));
        if !images.is_empty() {
            let arr = images
                .iter()
                .map(|img| {
                    json!({
                        "type": "image",
                        "data": img.data,
                        "mimeType": img.mime_type,
                    })
                })
                .collect();
            payload.insert("images".to_string(), Value::Array(arr));
        }

        let result = self.request("prompt", payload, timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "Pi 拒绝了本次发送。".to_string()));
        }
        let disposition = result
            .data
            .as_ref()
            .and_then(|d| d.get("disposition"))
            .and_then(Value::as_str)
            .unwrap_or("started");
        Ok(match disposition {
            "queued" => PromptDisposition::Queued,
            "handled" => PromptDisposition::Handled,
            _ => PromptDisposition::Started,
        })
    }

    pub fn steer(
        &self,
        message: &str,
        images: &[PromptImage],
        timeout: Duration,
    ) -> Result<PromptDisposition, String> {
        let mut payload = Map::new();
        payload.insert("message".to_string(), Value::String(message.to_string()));
        if !images.is_empty() {
            let arr = images
                .iter()
                .map(|img| {
                    json!({
                        "type": "image",
                        "data": img.data,
                        "mimeType": img.mime_type,
                    })
                })
                .collect();
            payload.insert("images".to_string(), Value::Array(arr));
        }

        let result = self.request("steer", payload, timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "Pi 拒绝了本次转向请求".to_string()));
        }
        let disposition = result
            .data
            .as_ref()
            .and_then(|d| d.get("disposition"))
            .and_then(Value::as_str)
            .unwrap_or("started");
        Ok(match disposition {
            "queued" => PromptDisposition::Queued,
            "handled" => PromptDisposition::Handled,
            _ => PromptDisposition::Started,
        })
    }

    pub fn get_state(&self, timeout: Duration) -> Result<SessionStateSnapshot, String> {
        let result = self.request("get_state", Map::new(), timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "读取会话状态失败。".to_string()));
        }
        Ok(parse_session_state(result.data.as_ref()))
    }

    pub fn get_available_models(&self, timeout: Duration) -> Result<Vec<ModelOption>, String> {
        let result = self.request("get_available_models", Map::new(), timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "获取可用模型列表失败。".to_string()));
        }
        Ok(parse_available_models(result.data.as_ref()))
    }

    pub fn get_available_thinking_levels(&self, timeout: Duration) -> Result<Vec<String>, String> {
        let result = self.request("get_available_thinking_levels", Map::new(), timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "获取推理档位失败。".to_string()));
        }
        Ok(parse_available_thinking_levels(result.data.as_ref()))
    }

    pub fn get_session_stats(&self, timeout: Duration) -> Result<SessionStatsSnapshot, String> {
        let result = self.request("get_session_stats", Map::new(), timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "读取会话统计失败。".to_string()));
        }
        Ok(parse_session_stats(result.data.as_ref()))
    }

    pub fn set_model(
        &self,
        provider: &str,
        model_id: &str,
        timeout: Duration,
    ) -> Result<ModelOption, String> {
        let mut payload = Map::new();
        payload.insert("provider".to_string(), Value::String(provider.to_string()));
        payload.insert("modelId".to_string(), Value::String(model_id.to_string()));
        let result = self.request("set_model", payload, timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "切换模型失败。".to_string()));
        }
        if let Some(model) = result.data.as_ref().and_then(parse_model_option) {
            return Ok(model);
        }
        Ok(ModelOption {
            provider: provider.to_string(),
            id: model_id.to_string(),
            name: model_id.to_string(),
            context_window: None,
        })
    }

    pub fn set_thinking_level(&self, level: &str, timeout: Duration) -> Result<(), String> {
        let mut payload = Map::new();
        payload.insert("level".to_string(), Value::String(level.to_string()));
        let result = self.request("set_thinking_level", payload, timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "切换推理档位失败。".to_string()));
        }
        Ok(())
    }

    pub fn clear_queue(&self, timeout: Duration) -> Result<PiCommandResult, String> {
        self.request("clear_queue", Map::new(), timeout)
    }

    pub fn abort(&self, timeout: Duration) -> Result<(), String> {
        let clear_timeout = timeout.min(Duration::from_secs(5));
        let _ = self.clear_queue(clear_timeout);
        let result = self.request("abort", Map::new(), timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "停止 Pi 任务失败。".to_string()));
        }
        Ok(())
    }

    pub fn new_session(&self, timeout: Duration) -> Result<NewSessionOutcome, String> {
        let result = self.request("new_session", Map::new(), timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "新建会话失败。".to_string()));
        }
        let cancelled = result
            .data
            .as_ref()
            .and_then(|d| d.get("cancelled"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        Ok(if cancelled {
            NewSessionOutcome::Cancelled
        } else {
            NewSessionOutcome::Reset
        })
    }

    pub fn set_session_name(&self, name: &str, timeout: Duration) -> Result<(), String> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("会话名称不能为空。".to_string());
        }
        let mut payload = Map::new();
        payload.insert("name".to_string(), Value::String(trimmed.to_string()));
        let result = self.request("set_session_name", payload, timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "重命名会话失败。".to_string()));
        }
        Ok(())
    }

    pub fn switch_session(
        &self,
        session_path: &Path,
        timeout: Duration,
    ) -> Result<SwitchSessionOutcome, String> {
        let mut payload = Map::new();
        payload.insert(
            "sessionPath".to_string(),
            Value::String(session_path.to_string_lossy().into_owned()),
        );
        let result = self.request("switch_session", payload, timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "切换历史会话失败。".to_string()));
        }
        let cancelled = result
            .data
            .as_ref()
            .and_then(|d| d.get("cancelled"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        Ok(if cancelled {
            SwitchSessionOutcome::Cancelled
        } else {
            SwitchSessionOutcome::Switched
        })
    }

    pub fn get_messages(&self, timeout: Duration) -> Result<Vec<Value>, String> {
        let result = self.request("get_messages", Map::new(), timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "读取会话消息失败。".to_string()));
        }
        Ok(result
            .data
            .as_ref()
            .and_then(|d| d.get("messages"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default())
    }

    pub fn get_tree(&self, timeout: Duration) -> Result<SessionTreeSnapshot, String> {
        let result = self.request("get_tree", Map::new(), timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "读取会话树失败".to_string()));
        }
        Ok(parse_session_tree(result.data.as_ref()))
    }

    pub fn send_extension_ui_response(
        &self,
        id: &str,
        value: Option<String>,
        cancelled: bool,
    ) -> Result<(), String> {
        if !self.is_running() {
            return Err("Pi 会话尚未启动或已退出".to_string());
        }
        let trimmed = id.trim();
        if trimmed.is_empty() {
            return Err("交互对话框 ID 不能为空".to_string());
        }
        let payload = if cancelled {
            json!({
                "type": "extension_ui_response",
                "id": trimmed,
                "cancelled": true,
            })
        } else {
            json!({
                "type": "extension_ui_response",
                "id": trimmed,
                "value": value.unwrap_or_default(),
            })
        };
        self.inner.write_json_line(&payload)
    }

    pub fn get_fork_messages(&self, timeout: Duration) -> Result<Vec<ForkMessage>, String> {
        let result = self.request("get_fork_messages", Map::new(), timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "读取可分叉消息失败".to_string()));
        }
        let items = result
            .data
            .as_ref()
            .and_then(|d| d.get("messages"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        Ok(items
            .into_iter()
            .filter_map(|item| {
                let entry_id = item.get("entryId")?.as_str()?.trim();
                if entry_id.is_empty() {
                    return None;
                }
                let text = item
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                Some(ForkMessage {
                    entry_id: entry_id.to_string(),
                    text,
                })
            })
            .collect())
    }

    pub fn fork(&self, entry_id: &str, timeout: Duration) -> Result<ForkOutcome, String> {
        let trimmed = entry_id.trim();
        if trimmed.is_empty() {
            return Err("分叉条目 ID 不能为空".to_string());
        }
        let mut payload = Map::new();
        payload.insert("entryId".to_string(), Value::String(trimmed.to_string()));
        let result = self.request("fork", payload, timeout)?;
        if !result.success {
            return Err(result
                .error
                .unwrap_or_else(|| "会话分叉失败".to_string()));
        }
        let text = result
            .data
            .as_ref()
            .and_then(|d| d.get("text"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let cancelled = result
            .data
            .as_ref()
            .and_then(|d| d.get("cancelled"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        Ok(ForkOutcome { text, cancelled })
    }

    pub fn shutdown(&self) {
        self.inner.shutdown();
    }
}

impl Drop for PiRpcClient {
    fn drop(&mut self) {
        self.inner.shutdown();
    }
}

fn dispatch_record(inner: &Arc<RpcInner>, handler: &dyn PiEventHandler, record: Value) {
    let rec_type = record.get("type").and_then(Value::as_str);
    if rec_type == Some("response") {
        if let Some(id) = record.get("id").and_then(Value::as_str) {
            let waiter = inner.pending.lock().unwrap().remove(id);
            if let Some(tx) = waiter {
                let _ = tx.send(Ok(record));
            }
            return;
        }
    }

    if rec_type == Some("extension_ui_request") {
        let method = record.get("method").and_then(Value::as_str);
        if matches!(method, Some("select" | "confirm" | "input" | "editor")) {
            if let Some(id) = record
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                if let Some(job) = handler.private_ui_job(&record) {
                    let inner = Arc::clone(inner);
                    let id = id.to_string();
                    std::thread::spawn(move || {
                        let value = job();
                        let _ = inner.write_json_line(&json!({
                            "type": "extension_ui_response", "id": id, "value": value,
                        }));
                    });
                    return;
                }
                if handler.handles_interactive_ui(&record) {
                    handler.on_event(record);
                    return;
                }
                let cancel = json!({
                    "type": "extension_ui_response",
                    "id": id,
                    "cancelled": true,
                });
                let _ = inner.write_json_line(&cancel);
                handler.on_event(json!({ "type": "terminal_dialog_cancelled" }));
            }
            return;
        }
    }

    handler.on_event(record);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    const PNG_16X16_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC";

    const INLINE_FAKE_PI: &str = r#"
const pendingUi = new Map();
let buf = '';
let currentModel = { provider: 'opencode-go', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1000000 };
let currentThinking = 'medium';
const models = [
  { provider: 'opencode-go', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1000000, levels: ['off', 'low', 'medium', 'high'] },
  { provider: 'openai-codex', id: 'gpt-5.4', name: 'GPT-5.4', contextWindow: 200000, levels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] },
  { provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat', contextWindow: 128000, levels: ['off'] },
];
let stats = {
  sessionId: 'sess-12345678abcd',
  tokens: { input: 1200, output: 300, cacheRead: 900, cacheWrite: 100, total: 2500 },
  cost: 0.0125,
  contextUsage: { tokens: 120000, contextWindow: 1000000, percent: 12 },
};
let activeRun = null;
let messageCount = 0;
let cancelNextNewSession = false;
let ignoreEof = false;
let keepAliveTimer = null;
let sessionName = '测试会话';
let sessionFile = '/tmp/sess-12345678abcd.jsonl';
let messages = [
  { role: 'user', content: [{ type: 'text', text: '初始问题' }] },
  { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '初始回答' }] },
];
let cancelNextSwitchSession = false;
const commandHistory = [];
const send = o => process.stdout.write(JSON.stringify(o) + '\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  while (true) {
    const i = buf.indexOf('\n');
    if (i === -1) break;
    let line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    void handle(rec);
  }
});
process.stdin.on('end', () => {
  if (!ignoreEof) process.exit(0);
});
async function handle(rec) {
  if (rec.type === 'extension_ui_response' && typeof rec.id === 'string') {
    const fn = pendingUi.get(rec.id);
    if (fn) { pendingUi.delete(rec.id); fn(rec); }
    return;
  }
  const id = String(rec.id ?? '');
  if (rec.type) commandHistory.push(rec.type);
  if (rec.type === 'get_state') {
    send({
      id,
      type: 'response',
      command: 'get_state',
      success: true,
      data: {
        model: currentModel,
        thinkingLevel: currentThinking,
        sessionId: stats.sessionId,
        sessionFile,
        sessionName,
        isStreaming: Boolean(activeRun),
        messageCount,
        pendingMessageCount: 0,
        commandHistory: commandHistory.slice(),
      },
    });
    return;
  }
  if (rec.type === 'get_available_models') {
    send({
      id,
      type: 'response',
      command: 'get_available_models',
      success: true,
      data: {
        models: models.map(({ provider, id: mid, name, contextWindow }) => ({ provider, id: mid, name, contextWindow })),
      },
    });
    return;
  }
  if (rec.type === 'get_available_thinking_levels') {
    const found = models.find(m => m.provider === currentModel.provider && m.id === currentModel.id);
    send({
      id,
      type: 'response',
      command: 'get_available_thinking_levels',
      success: true,
      data: { levels: found ? found.levels : ['off'] },
    });
    return;
  }
  if (rec.type === 'get_session_stats') {
    send({ id, type: 'response', command: 'get_session_stats', success: true, data: stats });
    return;
  }
  if (rec.type === 'set_model') {
    const found = models.find(m => m.provider === rec.provider && m.id === rec.modelId);
    if (!found) {
      send({ id, type: 'response', command: 'set_model', success: false, error: `未知模型：${rec.provider}/${rec.modelId}` });
      return;
    }
    currentModel = { provider: found.provider, id: found.id, name: found.name, contextWindow: found.contextWindow };
    if (!found.levels.includes(currentThinking)) currentThinking = found.levels[0] || 'off';
    stats = {
      ...stats,
      contextUsage: { tokens: 24000, contextWindow: found.contextWindow, percent: Math.round((24000 / found.contextWindow) * 100) },
    };
    send({ id, type: 'response', command: 'set_model', success: true, data: currentModel });
    return;
  }
  if (rec.type === 'set_thinking_level') {
    const found = models.find(m => m.provider === currentModel.provider && m.id === currentModel.id);
    if (!found || !found.levels.includes(rec.level)) {
      send({ id, type: 'response', command: 'set_thinking_level', success: false, error: `不支持的推理档位：${rec.level}` });
      return;
    }
    currentThinking = rec.level;
    send({ id, type: 'response', command: 'set_thinking_level', success: true });
    return;
  }
  if (rec.type === 'clear_queue') {
    send({
      id,
      type: 'response',
      command: 'clear_queue',
      success: true,
      data: { steering: [], followUp: [] },
    });
    return;
  }
  if (rec.type === 'abort') {
    if (activeRun) {
      const run = activeRun;
      activeRun = null;
      run.abort();
    }
    send({ id, type: 'response', command: 'abort', success: true });
    return;
  }
  if (rec.type === 'new_session') {
    if (cancelNextNewSession) {
      cancelNextNewSession = false;
      send({
        id,
        type: 'response',
        command: 'new_session',
        success: true,
        data: { cancelled: true },
      });
      return;
    }
    messageCount = 0;
    send({
      id,
      type: 'response',
      command: 'new_session',
      success: true,
      data: { cancelled: false },
    });
    return;
  }
  if (rec.type === 'set_session_name') {
    const nextName = String(rec.name ?? '').trim();
    if (!nextName) {
      send({ id, type: 'response', command: 'set_session_name', success: false, error: 'Session name cannot be empty' });
      return;
    }
    sessionName = nextName;
    send({ id, type: 'response', command: 'set_session_name', success: true });
    return;
  }
  if (rec.type === 'switch_session') {
    if (cancelNextSwitchSession || String(rec.sessionPath ?? '').includes('cancel')) {
      cancelNextSwitchSession = false;
      send({ id, type: 'response', command: 'switch_session', success: true, data: { cancelled: true } });
      return;
    }
    sessionFile = String(rec.sessionPath ?? '');
    stats.sessionId = 'switched-sess-9999';
    sessionName = '已切换的历史会话';
    messages = [
      { role: 'user', content: [{ type: 'text', text: '历史问题 A' }] },
      { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '历史回答 A' }] },
    ];
    send({ id, type: 'response', command: 'switch_session', success: true, data: { cancelled: false } });
    return;
  }
  if (rec.type === 'get_messages') {
    send({ id, type: 'response', command: 'get_messages', success: true, data: { messages } });
    return;
  }
  if (rec.type === 'get_tree') {
    send({
      id,
      type: 'response',
      command: 'get_tree',
      success: true,
      data: {
        leafId: 'entry-a1',
        tree: [
          {
            entry: { id: 'entry-u1', parentId: null, type: 'message', message: { role: 'user', content: '初始问题' } },
            children: [
              {
                entry: { id: 'entry-a1', parentId: 'entry-u1', type: 'message', message: { role: 'assistant', content: '初始回答' } },
                children: [],
              },
            ],
          },
        ],
      },
    });
    return;
  }
  if (rec.type === 'steer') {
    const msg = String(rec.message ?? '');
    const imgs = Array.isArray(rec.images) ? rec.images : [];
    if (msg.includes('[reject]')) {
      send({ id, type: 'response', command: 'steer', success: false, error: '模拟转向拒绝' });
      return;
    }
    const disposition = msg.includes('[handled]')
      ? 'handled'
      : msg.includes('[started]')
        ? 'started'
        : 'queued';
    const imgInfo = imgs.length ? `图片 ${imgs.length} 张 (${imgs[0].type}, ${imgs[0].mimeType}, ${imgs[0].data.length} b64)` : '无图片';
    send({ id, type: 'response', command: 'steer', success: true, data: { disposition } });
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: `转向回执：${msg} | ${imgInfo}` } });
    return;
  }
  if (rec.type === 'prompt') {
    const msg = String(rec.message ?? '');
    const imgs = Array.isArray(rec.images) ? rec.images : [];
    if (msg.includes('[cancel-new-session]')) cancelNextNewSession = true;
    if (msg.includes('[ignore-eof]')) {
      ignoreEof = true;
      if (!keepAliveTimer) keepAliveTimer = setInterval(() => {}, 1000);
    }
    if (msg.includes('[reject]')) {
      send({ id, type: 'response', command: 'prompt', success: false, error: '模拟拒绝：当前无法接收该请求' });
      return;
    }
    if (msg.includes('[crash]')) {
      process.stderr.write('fake-pi simulated fatal stderr line\n');
      process.exit(42);
      return;
    }
    messageCount += 1;
    send({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
    send({ type: 'message_start', message: { role: 'assistant' } });
    if (msg.includes('[slow]')) {
      const d1 = `慢速首段：${msg}`;
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: d1 } });
      await new Promise(resolve => {
        let done = false;
        const finish = aborted => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          activeRun = null;
          if (aborted) {
            send({ type: 'message_end', message: { role: 'assistant', stopReason: 'aborted', content: [{ type: 'text', text: d1 }] } });
            send({ type: 'agent_end', messages: [], willRetry: false });
            send({ type: 'agent_settled', aborted: true });
          } else {
            const d2 = ' · 慢速完成';
            send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: d2 } });
            send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: d1 + d2 }] } });
            send({ type: 'agent_end', messages: [], willRetry: false });
            send({ type: 'agent_settled', aborted: false });
          }
          resolve();
        };
        const timer = setTimeout(() => finish(false), 15000);
        activeRun = { abort: () => finish(true) };
      });
      return;
    }
    let cancelled = false;
    let askReply = '';
    if (msg.includes('[ui-confirm]')) {
      const uiId = 'ui-' + id;
      const wait = new Promise(resolve => {
        const t = setTimeout(() => { pendingUi.delete(uiId); resolve(null); }, 4000);
        pendingUi.set(uiId, r => { clearTimeout(t); resolve(r); });
      });
      send({ type: 'extension_ui_request', id: uiId, method: 'confirm', title: 'Confirm', message: '?' });
      const r = await wait;
      cancelled = Boolean(r && r.cancelled === true);
    }
    if (msg.includes('[ui-ask]')) {
      const uiId = 'ask-' + id;
      const wait = new Promise(resolve => {
        const t = setTimeout(() => { pendingUi.delete(uiId); resolve(null); }, 4000);
        pendingUi.set(uiId, r => { clearTimeout(t); resolve(r); });
      });
      send({
        type: 'extension_ui_request',
        id: uiId,
        method: 'input',
        title: 'pigma:ask:1',
        placeholder: JSON.stringify({ kind: 'ask_question', questions: [{ question: '色板？', options: ['亮色', '暗色'] }] }),
      });
      const r = await wait;
      if (r && r.cancelled === true) {
        askReply = ' · ask=cancelled';
      } else if (r && typeof r.value === 'string') {
        askReply = ' · ask=' + r.value;
      } else {
        askReply = ' · ask=timeout';
      }
    }
    const imgInfo = imgs.length ? `图片 ${imgs.length} 张 (${imgs[0].mimeType}, ${imgs[0].data.length} b64)` : '无图片';
    const d1 = `流式首段：${msg}\u2028`;
    const d2 = `次段：${imgInfo}${cancelled ? ' · 已自动取消弹窗' : ''}${askReply} [model=${currentModel.provider}/${currentModel.id}, thinking=${currentThinking}]`;
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: d1 } });
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: d2 } });
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: d1 + d2 }] } });
    send({ type: 'agent_end', messages: [], willRetry: false });
    send({ type: 'agent_settled', aborted: false });
  }
}
"#;

    struct RecordingHandler {
        events: Mutex<Vec<Value>>,
        settled_tx: Mutex<Option<mpsc::Sender<bool>>>,
        exit_tx: Mutex<Option<mpsc::Sender<String>>>,
    }

    impl RecordingHandler {
        fn new() -> (Arc<Self>, mpsc::Receiver<bool>, mpsc::Receiver<String>) {
            let (stx, srx) = mpsc::channel();
            let (etx, erx) = mpsc::channel();
            (
                Arc::new(Self {
                    events: Mutex::new(Vec::new()),
                    settled_tx: Mutex::new(Some(stx)),
                    exit_tx: Mutex::new(Some(etx)),
                }),
                srx,
                erx,
            )
        }
    }

    impl PiEventHandler for RecordingHandler {
        fn on_event(&self, record: Value) {
            if record.get("type").and_then(Value::as_str) == Some("agent_settled") {
                let aborted = record
                    .get("aborted")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if let Some(tx) = self.settled_tx.lock().unwrap().as_ref() {
                    let _ = tx.send(aborted);
                }
            }
            self.events.lock().unwrap().push(record);
        }

        fn on_exit(&self, message: String) {
            if let Some(tx) = self.exit_tx.lock().unwrap().as_ref() {
                let _ = tx.send(message);
            }
        }
    }

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "myfigma-pi-rpc-test-{}-{}",
            label,
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_fake_pi(dir: &Path) -> PathBuf {
        let script = dir.join("fake-pi.mjs");
        std::fs::write(&script, INLINE_FAKE_PI).unwrap();
        script
    }

    #[test]
    fn read_jsonl_line_preserves_unicode_line_separators_and_strips_crlf() {
        let input = format!("{{\"text\":\"a\u{2028}b\u{2029}c\"}}\r\n{{\"n\":2}}\n");
        let mut cursor = Cursor::new(input.into_bytes());
        let mut buf = Vec::new();
        let line1 = read_jsonl_line(&mut cursor, &mut buf).unwrap().unwrap();
        let parsed1: Value = serde_json::from_str(&line1).unwrap();
        assert_eq!(parsed1["text"], "a\u{2028}b\u{2029}c");

        let line2 = read_jsonl_line(&mut cursor, &mut buf).unwrap().unwrap();
        let parsed2: Value = serde_json::from_str(&line2).unwrap();
        assert_eq!(parsed2["n"], 2);

        assert_eq!(read_jsonl_line(&mut cursor, &mut buf).unwrap(), None);
    }

    #[test]
    fn resolve_launch_uses_override_script_and_standard_args() {
        let dir = temp_dir("resolve");
        let script = write_fake_pi(&dir);

        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        assert!(launch
            .program
            .file_name()
            .unwrap()
            .to_string_lossy()
            .to_ascii_lowercase()
            .contains("node"));
        assert_eq!(launch.args[0], script.to_string_lossy());
        assert!(launch.args.windows(2).any(|w| w == ["--mode", "rpc"]));
        assert!(launch.args.contains(&"--approve".to_string()));
        assert!(launch.args.contains(&"--no-mcp".to_string()));
        assert!(launch
            .args
            .windows(2)
            .any(|w| w == ["--session-dir", &dir.to_string_lossy()]));
        let bridge_idx = launch.args.iter().position(|a| a == "-e").expect("usage bridge arg");
        let bridge_path = PathBuf::from(&launch.args[bridge_idx + 1]);
        assert!(bridge_path.is_file(), "usage bridge extension must be materialized");
        let bridge_source = std::fs::read_to_string(&bridge_path).unwrap();
        assert!(bridge_source.contains("subscription-usage/status/v1"));
        assert!(bridge_source.contains(USAGE_STATUS_KEY));

        let err = PiLaunch::resolve(
            dir.clone(),
            Some(dir.join("missing-pi.exe").to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap_err();
        assert!(err.contains("未找到"), "unexpected error: {err}");

        let panel_launch = PiLaunch::resolve_with_panel(
            dir.clone(),
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
            true,
        )
        .unwrap();
        assert!(panel_launch.args.contains(&"--no-mcp".to_string()));
        let panel_ext = dir.join("panel-figwright.js");
        let panel_tools = dir.join("panel-figwright-tools.json");
        assert!(panel_ext.is_file(), "panel-figwright.js must be materialized");
        assert!(panel_tools.is_file(), "panel-figwright-tools.json must be materialized");
        assert!(panel_launch
            .args
            .windows(2)
            .any(|w| w[0] == "-e" && Path::new(&w[1]) == panel_ext));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn chat_still_streams_when_usage_bridge_cannot_be_written() {
        let dir = temp_dir("usage-bridge-unwritable");
        let script = write_fake_pi(&dir);
        std::fs::create_dir(dir.join("usage-bridge.js")).unwrap();
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .expect("usage bridge failure must not block chat");
        assert!(!launch.args.iter().any(|arg| arg == "-e"));

        let (handler, settled, _) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler).unwrap();
        assert_eq!(
            client.send_prompt("hello", &[], Duration::from_secs(10)).unwrap(),
            PromptDisposition::Started
        );
        assert!(!settled.recv_timeout(Duration::from_secs(10)).unwrap());
        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rpc_client_streams_prompt_with_image_and_auto_cancels_ui_request() {
        let dir = temp_dir("stream");
        let script = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let (handler, settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler.clone()).unwrap();
        assert!(client.is_running());

        let images = vec![PromptImage {
            data: PNG_16X16_B64.to_string(),
            mime_type: "image/png".to_string(),
        }];
        let disp = client
            .send_prompt("hello [ui-confirm]", &images, Duration::from_secs(10))
            .unwrap();
        assert_eq!(disp, PromptDisposition::Started);

        let aborted = settled_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(!aborted);

        let events = handler.events.lock().unwrap();
        let deltas: String = events
            .iter()
            .filter(|e| e.get("type").and_then(Value::as_str) == Some("message_update"))
            .filter_map(|e| e.get("assistantMessageEvent"))
            .filter(|u| u.get("type").and_then(Value::as_str) == Some("text_delta"))
            .filter_map(|u| u.get("delta").and_then(Value::as_str))
            .collect();
        assert!(
            deltas.contains("流式首段：hello [ui-confirm]\u{2028}"),
            "deltas={deltas}"
        );
        assert!(deltas.contains("图片 1 张 (image/png,"), "deltas={deltas}");
        assert!(deltas.contains("已自动取消弹窗"), "deltas={deltas}");
        drop(events);

        client.shutdown();
        assert!(!client.is_running());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rpc_client_returns_readable_error_on_rejected_prompt() {
        let dir = temp_dir("reject");
        let script = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let (handler, _settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler).unwrap();
        let err = client
            .send_prompt("please fail [reject]", &[], Duration::from_secs(10))
            .unwrap_err();
        assert!(err.contains("模拟拒绝：当前无法接收该请求"), "err={err}");

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rpc_client_steer_sends_framing_images_and_parses_disposition() {
        let dir = temp_dir("steer");
        let script = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let (handler, _settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler.clone()).unwrap();

        let images = vec![PromptImage {
            data: PNG_16X16_B64.to_string(),
            mime_type: "image/png".to_string(),
        }];
        let disp_queued = client
            .steer("改用蓝色主题", &images, Duration::from_secs(10))
            .unwrap();
        assert_eq!(disp_queued, PromptDisposition::Queued);

        let disp_handled = client
            .steer("立即处理 [handled]", &[], Duration::from_secs(10))
            .unwrap();
        assert_eq!(disp_handled, PromptDisposition::Handled);

        let disp_started = client
            .steer("立即开始 [started]", &[], Duration::from_secs(10))
            .unwrap();
        assert_eq!(disp_started, PromptDisposition::Started);

        let err = client
            .steer("拒绝测试 [reject]", &[], Duration::from_secs(10))
            .unwrap_err();
        assert!(err.contains("模拟转向拒绝"), "err={err}");

        let events = handler.events.lock().unwrap();
        let deltas: String = events
            .iter()
            .filter(|e| e.get("type").and_then(Value::as_str) == Some("message_update"))
            .filter_map(|e| e.get("assistantMessageEvent"))
            .filter(|u| u.get("type").and_then(Value::as_str) == Some("text_delta"))
            .filter_map(|u| u.get("delta").and_then(Value::as_str))
            .collect();
        assert!(deltas.contains("转向回执：改用蓝色主题"), "deltas={deltas}");
        assert!(deltas.contains("图片 1 张 (image, image/png,"), "deltas={deltas}");
        drop(events);

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rpc_client_reports_stderr_on_crash() {
        let dir = temp_dir("crash");
        let script = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let (handler, _settled_rx, exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler).unwrap();
        let err = client
            .send_prompt("die [crash]", &[], Duration::from_secs(10))
            .unwrap_err();
        let exit_msg = exit_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(
            err.contains("fake-pi simulated fatal stderr line")
                || exit_msg.contains("fake-pi simulated fatal stderr line"),
            "err={err}, exit_msg={exit_msg}"
        );

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_git_branch_handles_normal_repo_worktree_detached_and_missing() {
        // 1. Normal .git directory with nested subdir
        let normal = temp_dir("git-normal");
        std::fs::create_dir_all(normal.join(".git")).unwrap();
        std::fs::create_dir_all(normal.join("sub").join("nested")).unwrap();
        std::fs::write(
            normal.join(".git").join("HEAD"),
            "ref: refs/heads/agent/pi-panel-99-status-models\n",
        )
        .unwrap();
        assert_eq!(
            read_git_branch(&normal).as_deref(),
            Some("agent/pi-panel-99-status-models")
        );
        assert_eq!(
            read_git_branch(&normal.join("sub").join("nested")).as_deref(),
            Some("agent/pi-panel-99-status-models")
        );

        // 2. Worktree .git file pointing via relative gitdir
        let wt_root = temp_dir("git-worktree");
        let real_gitdir = wt_root.join("common-git").join("worktrees").join("wt1");
        let wt_dir = wt_root.join("wt1");
        std::fs::create_dir_all(&real_gitdir).unwrap();
        std::fs::create_dir_all(&wt_dir).unwrap();
        std::fs::write(
            real_gitdir.join("HEAD"),
            "ref: refs/heads/integration/ligma-pi-panel\r\n",
        )
        .unwrap();
        std::fs::write(
            wt_dir.join(".git"),
            "gitdir: ../common-git/worktrees/wt1\n",
        )
        .unwrap();
        assert_eq!(
            read_git_branch(&wt_dir).as_deref(),
            Some("integration/ligma-pi-panel")
        );

        // 3. Detached HEAD with commit hash
        std::fs::write(
            real_gitdir.join("HEAD"),
            "06b9bd77d460120a3330ac84c06fb37b270b9925\n",
        )
        .unwrap();
        assert_eq!(
            read_git_branch(&wt_dir).as_deref(),
            Some("HEAD@06b9bd7")
        );

        // 4. Missing .git returns None (never fabricates a branch)
        let no_git = temp_dir("git-missing");
        assert_eq!(read_git_branch(&no_git), None);

        let _ = std::fs::remove_dir_all(&normal);
        let _ = std::fs::remove_dir_all(&wt_root);
        let _ = std::fs::remove_dir_all(&no_git);
    }

    #[test]
    fn usage_parser_keeps_only_display_fields_and_strict_shapes() {
        let ready = json!({
            "type": "extension_ui_request",
            "method": "setStatus",
            "statusKey": USAGE_STATUS_KEY,
            "statusText": serde_json::to_string(&json!({
                "v": 1,
                "status": "ready",
                "providerId": "openai-codex",
                "capturedAt": 1700000000000u64,
                "publishedAtMs": 1700000000500u64,
                "model": "openai-codex/gpt-5.4",
                "displayMode": "remaining",
                "accountEmail": "private@example.com",
                "accessToken": "must-not-leak",
                "windows": [
                    {
                        "kind": "hourly",
                        "label": "5h",
                        "remainingPercent": 84,
                        "usedPercent": 16,
                        "displayPercent": 84,
                        "windowMinutes": 300,
                        "resetsAt": 1700001800,
                        "resetCountdown": "30m"
                    },
                    {
                        "kind": "weekly",
                        "label": "1w",
                        "remainingPercent": 137,
                        "usedPercent": -5,
                        "windowMinutes": 10080
                    }
                ]
            })).unwrap()
        });
        let usage = parse_usage_extension_record(&ready).expect("ready usage should parse");
        assert!(usage.available);
        assert_eq!(usage.provider_id.as_deref(), Some("openai-codex"));
        assert_eq!(usage.captured_at_ms, 1700000000000);
        assert_eq!(usage.published_at_ms, Some(1700000000500));
        assert_eq!(usage.model.as_deref(), Some("openai-codex/gpt-5.4"));
        assert_eq!(usage.windows.len(), 2);
        assert_eq!(usage.windows[0].remaining_percent, 84.0);
        assert_eq!(usage.windows[0].window_minutes, Some(300.0));
        assert_eq!(usage.windows[1].remaining_percent, 100.0, "clamp over-range percent");
        assert_eq!(usage.windows[1].used_percent, 0.0, "clamp under-range percent");
        let serialized = serde_json::to_string(&usage).unwrap();
        assert!(!serialized.contains("private@example.com"));
        assert!(!serialized.contains("must-not-leak"));
        assert!(!serialized.contains("displayPercent"));

        let object_model = parse_usage_status_text(&serde_json::to_string(&json!({
            "v": 1, "status": "ready", "providerId": "p", "capturedAt": 1,
            "model": { "provider": "opencode-go", "id": "deepseek-v4.1-lite" },
            "windows": [{ "kind": "hourly", "label": "5h", "remainingPercent": 50, "usedPercent": 50 }]
        })).unwrap()).unwrap();
        assert_eq!(object_model.model.as_deref(), Some("opencode-go/deepseek-v4.1-lite"));
        assert_eq!(object_model.published_at_ms, None);

        let unavailable = parse_usage_status_text(r#"{"v":1,"status":"unavailable"}"#).unwrap();
        assert!(!unavailable.available);
        assert_eq!(unavailable.published_at_ms, None);
        assert_eq!(unavailable.model, None);
        assert!(unavailable.windows.is_empty());
        assert_eq!(parse_usage_status_text("not-json"), None);
        assert_eq!(parse_usage_status_text(r#"{"v":2,"status":"ready","windows":[]}"#), None);
        assert!(!parse_usage_status_text(r#"{"v":1,"status":"ready","windows":[]}"#).unwrap().available);

        let many_windows: Vec<Value> = (0..40)
            .map(|i| json!({"kind": "hourly", "label": format!("{i}h"), "remainingPercent": 50, "usedPercent": 50}))
            .collect();
        let capped = parse_usage_status_text(&serde_json::to_string(&json!({
            "v": 1, "status": "ready", "providerId": "p", "capturedAt": 1, "windows": many_windows
        })).unwrap()).unwrap();
        assert_eq!(capped.windows.len(), 32);

        let wrong_key = json!({
            "type": "extension_ui_request", "method": "setStatus",
            "statusKey": "other", "statusText": r#"{"v":1,"status":"unavailable"}"#
        });
        assert!(parse_usage_extension_record(&wrong_key).is_none());
    }

    #[test]
    fn status_and_stats_parsers_keep_missing_or_null_fields_none_never_zero() {
        let missing_stats = parse_session_stats(Some(&json!({
            "tokens": { "input": 100, "output": null },
            "cost": null,
            "contextUsage": { "tokens": null, "contextWindow": 0, "percent": null }
        })));
        let tokens = missing_stats.tokens.expect("tokens object present");
        assert_eq!(tokens.input, Some(100.0));
        assert_eq!(tokens.output, None);
        assert_eq!(tokens.cache_read, None);
        assert_eq!(tokens.cache_write, None);
        assert_eq!(tokens.total, None);
        assert_eq!(missing_stats.cost, None);
        let ctx = missing_stats.context_usage.expect("contextUsage object present");
        assert_eq!(ctx.tokens, None);
        assert_eq!(ctx.context_window, None, "0 contextWindow must stay None");
        assert_eq!(ctx.percent, None);

        let empty_stats = parse_session_stats(Some(&json!({})));
        assert!(empty_stats.tokens.is_none());
        assert!(empty_stats.cost.is_none());
        assert!(empty_stats.context_usage.is_none());

        // Explicit 0 values from RPC remain known Some(0.0)
        let explicit_zero = parse_session_stats(Some(&json!({
            "tokens": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0 },
            "cost": 0.0,
            "contextUsage": { "tokens": 0, "contextWindow": 1000000, "percent": 0 }
        })));
        assert_eq!(explicit_zero.tokens.as_ref().unwrap().total, Some(0.0));
        assert_eq!(explicit_zero.cost, Some(0.0));
        assert_eq!(explicit_zero.context_usage.as_ref().unwrap().percent, Some(0.0));
        assert_eq!(explicit_zero.context_usage.as_ref().unwrap().context_window, Some(1000000.0));

        // Models filter out incomplete items and fall back name -> id
        let models = parse_available_models(Some(&json!({
            "models": [
                { "provider": "openai-codex", "id": "gpt-5.4", "contextWindow": 200000 },
                { "provider": "", "id": "bad" },
                { "provider": "p", "id": "" },
                { "provider": "opencode-go", "id": "deepseek-v4.1-flash", "name": "DeepSeek", "contextWindow": -5 }
            ]
        })));
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].name, "gpt-5.4");
        assert_eq!(models[0].context_window, Some(200000.0));
        assert_eq!(models[1].name, "DeepSeek");
        assert_eq!(models[1].context_window, None);

        let levels = parse_available_thinking_levels(Some(&json!({
            "levels": ["off", "", 123, "high", "xhigh"]
        })));
        assert_eq!(levels, vec!["off", "high", "xhigh"]);
    }

    #[test]
    fn rpc_client_queries_status_and_switches_model_and_thinking_for_next_prompt() {
        let dir = temp_dir("status-switch");
        let script = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let (handler, settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler.clone()).unwrap();

        let state = client.get_state(Duration::from_secs(10)).unwrap();
        assert_eq!(state.model.as_ref().unwrap().id, "deepseek-v4.1-flash");
        assert_eq!(state.thinking_level.as_deref(), Some("medium"));
        assert_eq!(state.session_id.as_deref(), Some("sess-12345678abcd"));
        assert_eq!(state.session_name.as_deref(), Some("测试会话"));

        let models = client.get_available_models(Duration::from_secs(10)).unwrap();
        assert_eq!(models.len(), 3);
        let levels = client
            .get_available_thinking_levels(Duration::from_secs(10))
            .unwrap();
        assert_eq!(levels, vec!["off", "low", "medium", "high"]);

        let stats = client.get_session_stats(Duration::from_secs(10)).unwrap();
        assert_eq!(stats.tokens.as_ref().unwrap().total, Some(2500.0));
        assert_eq!(stats.cost, Some(0.0125));
        assert_eq!(stats.context_usage.as_ref().unwrap().percent, Some(12.0));

        // Failed model switch returns error and preserves previous model
        let err = client
            .set_model("missing", "nope", Duration::from_secs(10))
            .unwrap_err();
        assert!(err.contains("未知模型"), "err={err}");
        let unchanged = client.get_state(Duration::from_secs(10)).unwrap();
        assert_eq!(unchanged.model.as_ref().unwrap().id, "deepseek-v4.1-flash");

        // Switch model -> gpt-5.4 and thinking -> xhigh
        let switched = client
            .set_model("openai-codex", "gpt-5.4", Duration::from_secs(10))
            .unwrap();
        assert_eq!(switched.id, "gpt-5.4");
        let new_levels = client
            .get_available_thinking_levels(Duration::from_secs(10))
            .unwrap();
        assert!(new_levels.contains(&"xhigh".to_string()));
        client
            .set_thinking_level("xhigh", Duration::from_secs(10))
            .unwrap();

        // Next prompt takes effect with switched model & thinking level
        client
            .send_prompt("after switch", &[], Duration::from_secs(10))
            .unwrap();
        let aborted = settled_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(!aborted);
        let deltas: String = handler
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.get("type").and_then(Value::as_str) == Some("message_update"))
            .filter_map(|e| e.get("assistantMessageEvent"))
            .filter(|u| u.get("type").and_then(Value::as_str) == Some("text_delta"))
            .filter_map(|u| u.get("delta").and_then(Value::as_str))
            .collect();
        assert!(
            deltas.contains("[model=openai-codex/gpt-5.4, thinking=xhigh]"),
            "deltas={deltas}"
        );

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rpc_client_abort_calls_clear_queue_and_allows_next_prompt() {
        let dir = temp_dir("abort");
        let script = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let (handler, settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler.clone()).unwrap();

        let disp = client
            .send_prompt("run [slow]", &[], Duration::from_secs(10))
            .unwrap();
        assert_eq!(disp, PromptDisposition::Started);

        // Wait until first delta is observed to ensure the slow run is active
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let has_delta = handler
                .events
                .lock()
                .unwrap()
                .iter()
                .any(|e| e.get("type").and_then(Value::as_str) == Some("message_update"));
            if has_delta {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        client.abort(Duration::from_secs(10)).unwrap();
        let aborted = settled_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(aborted, "abort should settle with aborted=true");

        let state = client
            .request("get_state", Map::new(), Duration::from_secs(10))
            .unwrap();
        let history: Vec<String> = state
            .data
            .unwrap()
            .get("commandHistory")
            .and_then(Value::as_array)
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        let clear_pos = history.iter().position(|c| c == "clear_queue").unwrap();
        let abort_pos = history.iter().position(|c| c == "abort").unwrap();
        assert!(
            clear_pos < abort_pos,
            "clear_queue must be sent before abort: {history:?}"
        );

        // Subsequent prompt in the same session should succeed immediately
        let disp2 = client
            .send_prompt("after abort", &[], Duration::from_secs(10))
            .unwrap();
        assert_eq!(disp2, PromptDisposition::Started);
        let aborted2 = settled_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(!aborted2, "subsequent prompt should complete without abort");

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rpc_client_new_session_resets_and_handles_cancelled() {
        let dir = temp_dir("new-session");
        let script = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let (handler, settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler).unwrap();

        // Turn 1: sends a prompt so server messageCount becomes 1
        client
            .send_prompt("turn 1", &[], Duration::from_secs(10))
            .unwrap();
        assert!(!settled_rx.recv_timeout(Duration::from_secs(10)).unwrap());

        let before = client
            .request("get_state", Map::new(), Duration::from_secs(10))
            .unwrap();
        assert_eq!(before.data.unwrap()["messageCount"], 1);

        // Explicit new_session resets messageCount to 0
        assert_eq!(
            client.new_session(Duration::from_secs(10)).unwrap(),
            NewSessionOutcome::Reset
        );
        let after_reset = client
            .request("get_state", Map::new(), Duration::from_secs(10))
            .unwrap();
        assert_eq!(after_reset.data.unwrap()["messageCount"], 0);

        // Turn 2 marks the next new_session as cancelled=true
        client
            .send_prompt("turn 2 [cancel-new-session]", &[], Duration::from_secs(10))
            .unwrap();
        assert!(!settled_rx.recv_timeout(Duration::from_secs(10)).unwrap());

        assert_eq!(
            client.new_session(Duration::from_secs(10)).unwrap(),
            NewSessionOutcome::Cancelled
        );
        // Cancelled new_session must NOT wipe server state
        let after_cancel = client
            .request("get_state", Map::new(), Duration::from_secs(10))
            .unwrap();
        assert_eq!(after_cancel.data.unwrap()["messageCount"], 1);

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn is_pid_running(pid: u32) -> bool {
        use windows::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
        use windows::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return false;
            };
            let mut code = 0u32;
            let ok = GetExitCodeProcess(handle, &mut code).is_ok();
            let _ = CloseHandle(handle);
            ok && code == STILL_ACTIVE.0 as u32
        }
    }

    #[test]
    fn rpc_client_shutdown_terminates_idle_and_stubborn_busy_process_tree() {
        let dir = temp_dir("shutdown-pid");
        let script = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        // Case 1: idle process shuts down cleanly on stdin EOF
        let (handler1, _settled_rx1, _exit_rx1) = RecordingHandler::new();
        let client1 = PiRpcClient::start(&launch, handler1).unwrap();
        let pid1 = client1.pid();
        assert!(is_pid_running(pid1), "idle fake Pi PID {pid1} should be running");
        client1.shutdown();
        assert!(!client1.is_running());
        assert!(!is_pid_running(pid1), "idle fake Pi PID {pid1} must exit after shutdown");

        // Case 2: busy process ignoring stdin EOF is forcefully terminated with tree kill
        let (handler2, _settled_rx2, _exit_rx2) = RecordingHandler::new();
        let client2 = PiRpcClient::start(&launch, handler2).unwrap();
        let pid2 = client2.pid();
        client2
            .send_prompt("stuck [slow][ignore-eof]", &[], Duration::from_secs(10))
            .unwrap();
        assert!(is_pid_running(pid2), "busy fake Pi PID {pid2} should be running");
        client2.shutdown();
        assert!(!client2.is_running());
        assert!(
            !is_pid_running(pid2),
            "busy stubborn fake Pi PID {pid2} must be terminated after shutdown"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "invokes local real Pi 1.8.0 against configured model on a disposable session-dir"]
    fn real_pi_receives_image_png_and_streams_reply() {
        let dir = temp_dir("real-pi");
        let launch = PiLaunch::resolve(dir.clone(), None, None).unwrap();
        let (handler, settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler.clone()).unwrap();

        let images = vec![PromptImage {
            data: PNG_16X16_B64.to_string(),
            mime_type: "image/png".to_string(),
        }];
        let disp = client
            .send_prompt(
                "请用不超过15个中文字回答：你收到了附带的图片吗？",
                &images,
                Duration::from_secs(30),
            )
            .unwrap();
        assert_eq!(disp, PromptDisposition::Started);

        let aborted = settled_rx.recv_timeout(Duration::from_secs(60)).unwrap();
        assert!(!aborted, "real Pi run should settle without abort");

        let events = handler.events.lock().unwrap();
        let deltas: String = events
            .iter()
            .filter(|e| e.get("type").and_then(Value::as_str) == Some("message_update"))
            .filter_map(|e| e.get("assistantMessageEvent"))
            .filter(|u| u.get("type").and_then(Value::as_str) == Some("text_delta"))
            .filter_map(|u| u.get("delta").and_then(Value::as_str))
            .collect();
        drop(events);
        assert!(
            !deltas.trim().is_empty(),
            "real Pi must stream non-empty text_delta reply"
        );

        let messages_resp = client
            .request("get_messages", Map::new(), Duration::from_secs(15))
            .unwrap();
        assert!(messages_resp.success, "get_messages should succeed");
        let messages_json = messages_resp
            .data
            .map(|d| d.to_string())
            .unwrap_or_default();
        println!("REAL_PI_REPLY={}", deltas.trim());
        assert!(
            messages_json.contains("\"type\":\"image\"")
                && messages_json.contains("\"mimeType\":\"image/png\"")
                && messages_json.contains(PNG_16X16_B64),
            "real Pi get_messages must contain exact non-empty image/png block"
        );
        client.shutdown();
        assert!(!client.is_running());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "read-only live RPC cross-check against local Pi 1.8.0 without mutating settings.json"]
    fn real_pi_status_and_models_rpc_cross_check() {
        let settings_path = std::env::var("USERPROFILE")
            .ok()
            .map(|p| PathBuf::from(p).join(".pi").join("agent").join("settings.json"));
        let settings_before = settings_path
            .as_ref()
            .and_then(|p| std::fs::read(p).ok());

        let dir = temp_dir("real-pi-status");
        let launch = PiLaunch::resolve(dir.clone(), None, None).unwrap();
        let (handler, _settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler).unwrap();

        let state = client.get_state(Duration::from_secs(20)).unwrap();
        let models = client.get_available_models(Duration::from_secs(20)).unwrap();
        let levels = client
            .get_available_thinking_levels(Duration::from_secs(20))
            .unwrap();
        let stats = client.get_session_stats(Duration::from_secs(20)).unwrap();
        let git_branch = read_git_branch(&launch.working_dir);

        println!("REAL_PI_STATE={state:?}");
        println!("REAL_PI_MODELS_COUNT={}", models.len());
        println!("REAL_PI_LEVELS={levels:?}");
        println!("REAL_PI_STATS={stats:?}");
        println!("REAL_PI_GIT_BRANCH={git_branch:?}");

        let active_model = state.model.as_ref().expect("real Pi get_state should report active model");
        assert!(!active_model.provider.is_empty());
        assert!(!active_model.id.is_empty());
        assert!(
            state.session_id.as_deref().is_some_and(|s| !s.is_empty()),
            "real Pi get_state should report sessionId"
        );
        assert!(
            !models.is_empty(),
            "real Pi get_available_models should return configured models"
        );
        assert!(
            !levels.is_empty(),
            "real Pi get_available_thinking_levels should return supported levels"
        );

        client.shutdown();
        assert!(!client.is_running());

        let settings_after = settings_path
            .as_ref()
            .and_then(|p| std::fs::read(p).ok());
        assert_eq!(
            settings_before, settings_after,
            "read-only Pi RPC probe must never modify ~/.pi/agent/settings.json"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "read-only live Pi 1.8.0 probe for structured subscription-usage event via bridge"]
    fn real_pi_subscription_usage_bridge_cross_check() {
        fn session_entries(path: &Path) -> Vec<String> {
            let mut out = Vec::new();
            fn walk(dir: &Path, base: &Path, out: &mut Vec<String>) {
                let Ok(entries) = std::fs::read_dir(dir) else {
                    return;
                };
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        walk(&path, base, out);
                    } else if let Ok(rel) = path.strip_prefix(base) {
                        out.push(rel.to_string_lossy().replace('\\', "/"));
                    }
                }
            }
            if path.is_dir() {
                walk(path, path, &mut out);
            }
            out.sort();
            out
        }

        let home = std::env::var("USERPROFILE").ok().map(PathBuf::from);
        let settings_path = home
            .as_ref()
            .map(|p| p.join(".pi").join("agent").join("settings.json"));
        let sessions_path = home
            .as_ref()
            .map(|p| p.join(".pi").join("agent").join("sessions"));
        let settings_before = settings_path.as_ref().and_then(|p| std::fs::read(p).ok());
        let sessions_before = sessions_path
            .as_ref()
            .map(|p| session_entries(p))
            .unwrap_or_default();

        let dir = temp_dir("real-pi-usage");
        let launch = PiLaunch::resolve(dir.clone(), None, None).unwrap();
        let bridge_idx = launch
            .args
            .iter()
            .position(|a| a == "-e")
            .expect("Pi launch must include usage bridge extension");
        let bridge_path = PathBuf::from(&launch.args[bridge_idx + 1]);
        assert!(bridge_path.is_file(), "usage bridge must exist on disk");

        let (handler, _settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler.clone()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(35);
        let mut found: Option<SubscriptionUsage> = None;
        while Instant::now() < deadline {
            {
                let events = handler.events.lock().unwrap();
                for event in events.iter().rev() {
                    if let Some(usage) = parse_usage_extension_record(event) {
                        if usage.available && !usage.windows.is_empty() {
                            found = Some(usage);
                            break;
                        }
                    }
                }
            }
            if found.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let usage = found.expect("local pi-subscription-usage should emit a ready status event via bridge");
        let serialized = serde_json::to_string(&usage).unwrap();
        println!("REAL_PI_USAGE={serialized}");
        assert!(
            usage.provider_id.as_deref().is_some_and(|p| !p.is_empty()),
            "usage event should include display providerId"
        );
        assert!(usage
            .windows
            .iter()
            .all(|w| w.remaining_percent.is_finite() && w.used_percent.is_finite()));

        client.shutdown();
        let settings_after = settings_path.as_ref().and_then(|p| std::fs::read(p).ok());
        assert_eq!(
            settings_before, settings_after,
            "usage bridge probe must never modify ~/.pi/agent/settings.json"
        );
        let sessions_after = sessions_path
            .as_ref()
            .map(|p| session_entries(p))
            .unwrap_or_default();
        assert_eq!(
            sessions_before, sessions_after,
            "usage bridge probe must not write default Pi CLI sessions"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_sessions_in_dir_parses_headers_latest_name_preview_count_skips_corrupt_and_sorts_newest_first() {
        let dir = temp_dir("list-sessions");
        // Subdirectory and non-jsonl file must be ignored
        std::fs::create_dir_all(dir.join("nested")).unwrap();
        std::fs::write(
            dir.join("nested").join("nested.jsonl"),
            "{\"type\":\"session\",\"id\":\"nested-id\"}\n",
        )
        .unwrap();
        std::fs::write(dir.join("notes.txt"), "not a session").unwrap();
        std::fs::write(dir.join("corrupt.jsonl"), "not-json\n{bad\n").unwrap();

        let older = dir.join("2026-01-01_older.jsonl");
        std::fs::write(
            &older,
            concat!(
                "{\"type\":\"session\",\"id\":\"sess-old\",\"timestamp\":\"2026-01-01T00:00:00Z\"}\n",
                "{corrupt-line}\n",
                "{\"type\":\"session_info\",\"name\":\"初版名称\"}\n",
                "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"   第一条   问题\\n换行内容   \"}]}}\n",
                "{\"type\":\"message\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"回答 1\"}]}}\n",
                "{\"type\":\"session_info\",\"name\":\"最终名称\"}\n",
            ),
        )
        .unwrap();

        std::thread::sleep(Duration::from_millis(30));

        let newer = dir.join("2026-01-02_newer.jsonl");
        std::fs::write(
            &newer,
            concat!(
                "{\"type\":\"session\",\"id\":\"sess-new\",\"timestamp\":\"2026-01-02T00:00:00Z\"}\n",
                "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"第二会话用户首句\"}}\n",
            ),
        )
        .unwrap();

        let items = list_sessions_in_dir(&dir);
        assert_eq!(items.len(), 2, "must ignore subdirs, non-jsonl, and fully corrupt files");
        assert_eq!(items[0].id, "sess-new");
        assert_eq!(items[0].file_name, "2026-01-02_newer.jsonl");
        assert_eq!(items[0].name, None);
        assert_eq!(items[0].preview.as_deref(), Some("第二会话用户首句"));
        assert_eq!(items[0].message_count, 1);

        assert_eq!(items[1].id, "sess-old");
        assert_eq!(items[1].file_name, "2026-01-01_older.jsonl");
        assert_eq!(items[1].name.as_deref(), Some("最终名称"));
        assert_eq!(items[1].preview.as_deref(), Some("第一条 问题 换行内容"));
        assert_eq!(items[1].message_count, 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_startup_session_prefers_valid_last_session_rejects_traversal_and_falls_back_to_newest() {
        let dir = temp_dir("startup-resume");
        assert_eq!(resolve_startup_session(&dir), None, "empty dir has no startup session");

        let s1 = dir.join("2026-01-01_s1.jsonl");
        std::fs::write(
            &s1,
            "{\"type\":\"session\",\"id\":\"s1\"}\n{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"hello\"}}\n",
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(30));
        let s2 = dir.join("2026-01-02_s2.jsonl");
        std::fs::write(
            &s2,
            "{\"type\":\"session\",\"id\":\"s2\"}\n{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"world\"}}\n",
        )
        .unwrap();

        // Without marker -> picks newest non-empty session (s2)
        assert_eq!(resolve_startup_session(&dir), Some(s2.clone()));

        // Save s1 as last session -> prefers s1
        save_last_session(&dir, &s1).unwrap();
        assert_eq!(resolve_startup_session(&dir), Some(s1.clone()));

        // Path traversal in last-session.txt -> rejected, falls back to newest (s2)
        std::fs::write(dir.join("last-session.txt"), "../evil.jsonl").unwrap();
        assert_eq!(resolve_startup_session(&dir), Some(s2.clone()));

        // Save outside dir -> rejected
        let outside = temp_dir("outside-dir").join("outside.jsonl");
        std::fs::create_dir_all(outside.parent().unwrap()).unwrap();
        std::fs::write(&outside, "{\"type\":\"session\",\"id\":\"ext\"}\n").unwrap();
        assert!(save_last_session(&dir, &outside).is_err());

        // Prefer newest non-empty over newer empty session
        std::thread::sleep(Duration::from_millis(30));
        let empty_newer = dir.join("2026-01-03_empty.jsonl");
        std::fs::write(&empty_newer, "{\"type\":\"session\",\"id\":\"s3\"}\n").unwrap();
        std::fs::remove_file(dir.join("last-session.txt")).unwrap();
        assert_eq!(resolve_startup_session(&dir), Some(s2));

        let _ = std::fs::remove_dir_all(outside.parent().unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pi_launch_resolve_appends_session_arg_only_when_history_exists() {
        let dir = temp_dir("launch-session-arg");
        let fake = write_fake_pi(&dir);
        let empty_launch = PiLaunch::resolve(dir.clone(), Some(fake.to_string_lossy().into_owned()), None).unwrap();
        assert!(
            !empty_launch.args.iter().any(|a| a == "--session"),
            "empty session_dir must NOT pass --session"
        );

        let hist = dir.join("2026-01-01_hist.jsonl");
        std::fs::write(
            &hist,
            "{\"type\":\"session\",\"id\":\"h1\"}\n{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"hi\"}}\n",
        )
        .unwrap();
        let resumed_launch = PiLaunch::resolve(dir.clone(), Some(fake.to_string_lossy().into_owned()), None).unwrap();
        let pos = resumed_launch
            .args
            .iter()
            .position(|a| a == "--session")
            .expect("history session_dir must pass --session");
        assert_eq!(resumed_launch.args[pos + 1], hist.to_string_lossy());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rpc_client_set_session_name_switch_session_and_get_messages_work_and_handle_cancel() {
        let dir = temp_dir("rpc-session-apis");
        let fake = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(dir.clone(), Some(fake.to_string_lossy().into_owned()), None).unwrap();
        let (handler, _settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler).unwrap();

        let initial_msgs = client.get_messages(Duration::from_secs(5)).unwrap();
        assert_eq!(initial_msgs.len(), 2);

        assert!(client.set_session_name("   ", Duration::from_secs(5)).is_err());
        client.set_session_name("重构后会话", Duration::from_secs(5)).unwrap();
        let st = client.get_state(Duration::from_secs(5)).unwrap();
        assert_eq!(st.session_name.as_deref(), Some("重构后会话"));

        let cancelled = client
            .switch_session(Path::new("cancel-me.jsonl"), Duration::from_secs(5))
            .unwrap();
        assert_eq!(cancelled, SwitchSessionOutcome::Cancelled);

        let target = dir.join("target.jsonl");
        let switched = client.switch_session(&target, Duration::from_secs(5)).unwrap();
        assert_eq!(switched, SwitchSessionOutcome::Switched);
        let st2 = client.get_state(Duration::from_secs(5)).unwrap();
        assert_eq!(st2.session_name.as_deref(), Some("已切换的历史会话"));
        let msgs2 = client.get_messages(Duration::from_secs(5)).unwrap();
        assert_eq!(msgs2.len(), 2);
        assert!(msgs2[0].to_string().contains("历史问题 A"));

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "live Pi 1.8.0 session rename, switch_session, and --session restart resume smoke"]
    fn real_pi_session_rename_switch_and_resume_smoke() {
        let home = std::env::var("USERPROFILE").ok().map(PathBuf::from);
        let settings_path = home.as_ref().map(|p| p.join(".pi").join("agent").join("settings.json"));
        let settings_before = settings_path.as_ref().and_then(|p| std::fs::read(p).ok());

        let dir = temp_dir("real-pi-session-resume");
        // Seed two valid Pi v3 session files in the isolated session_dir so no LLM call is needed
        let sess_a = dir.join("2026-01-01T00-00-00-000Z_sess-a.jsonl");
        std::fs::write(
            &sess_a,
            concat!(
                "{\"type\":\"session\",\"version\":3,\"id\":\"sess-a\",\"timestamp\":\"2026-01-01T00:00:00.000Z\",\"cwd\":\"E:\\\\GitRay\\\\MyFigma\"}\n",
                "{\"type\":\"message\",\"id\":\"m1\",\"parentId\":null,\"timestamp\":\"2026-01-01T00:00:01.000Z\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"会话 A 的历史消息\"}],\"timestamp\":1767225601000}}\n",
            ),
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(30));
        let sess_b = dir.join("2026-01-02T00-00-00-000Z_sess-b.jsonl");
        std::fs::write(
            &sess_b,
            concat!(
                "{\"type\":\"session\",\"version\":3,\"id\":\"sess-b\",\"timestamp\":\"2026-01-02T00:00:00.000Z\",\"cwd\":\"E:\\\\GitRay\\\\MyFigma\"}\n",
                "{\"type\":\"message\",\"id\":\"m2\",\"parentId\":null,\"timestamp\":\"2026-01-02T00:00:01.000Z\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"会话 B 的历史消息\"}],\"timestamp\":1767312001000}}\n",
            ),
        )
        .unwrap();

        // Launch 1: auto-resumes newest session B
        let launch1 = PiLaunch::resolve(dir.clone(), None, None).unwrap();
        let (h1, _, _) = RecordingHandler::new();
        let c1 = PiRpcClient::start(&launch1, h1).unwrap();
        let st1 = c1.get_state(Duration::from_secs(20)).unwrap();
        assert_eq!(st1.session_id.as_deref(), Some("sess-b"));
        let msgs1 = c1.get_messages(Duration::from_secs(20)).unwrap();
        assert!(msgs1.iter().any(|m| m.to_string().contains("会话 B 的历史消息")));

        // Rename B, then switch to A, rename A, persist last-session.txt
        c1.set_session_name("实时Pi会话B", Duration::from_secs(20)).unwrap();
        assert_eq!(
            c1.switch_session(&sess_a, Duration::from_secs(20)).unwrap(),
            SwitchSessionOutcome::Switched
        );
        c1.set_session_name("实时Pi会话A", Duration::from_secs(20)).unwrap();
        save_last_session(&dir, &sess_a).unwrap();
        c1.shutdown();

        // Launch 2: auto-resumes A via --session and recovers exact name & message
        let launch2 = PiLaunch::resolve(dir.clone(), None, None).unwrap();
        let (h2, _, _) = RecordingHandler::new();
        let c2 = PiRpcClient::start(&launch2, h2).unwrap();
        let st2 = c2.get_state(Duration::from_secs(20)).unwrap();
        assert_eq!(st2.session_id.as_deref(), Some("sess-a"));
        assert_eq!(st2.session_name.as_deref(), Some("实时Pi会话A"));
        let msgs2 = c2.get_messages(Duration::from_secs(20)).unwrap();
        assert!(msgs2.iter().any(|m| m.to_string().contains("会话 A 的历史消息")));
        c2.shutdown();

        let listed = list_sessions_in_dir(&dir);
        assert!(listed.iter().any(|s| s.id == "sess-a" && s.name.as_deref() == Some("实时Pi会话A")));
        assert!(listed.iter().any(|s| s.id == "sess-b" && s.name.as_deref() == Some("实时Pi会话B")));

        let settings_after = settings_path.as_ref().and_then(|p| std::fs::read(p).ok());
        assert_eq!(settings_before, settings_after);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn native_session_encoding_migration_and_separate_support_dir_work() {
        assert_eq!(
            encode_pi_session_dir_name(Path::new(r"E:\MyFigma")),
            "--E--MyFigma--"
        );
        assert_eq!(
            encode_pi_session_dir_name(Path::new(r"C:\Program Files\Figma+汉化+EX")),
            "--C--Program Files-Figma+汉化+EX--"
        );
        assert_eq!(
            encode_pi_session_dir_name(Path::new("/Users/alice/MyFigma")),
            "--Users-alice-MyFigma--"
        );

        let root = temp_dir("shared-session-dir");
        let legacy = root.join("legacy-support");
        let shared = root.join("native-sessions");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::create_dir_all(&shared).unwrap();

        let legacy_sess = legacy.join("2026-01-01_legacy.jsonl");
        std::fs::write(
            &legacy_sess,
            "{\"type\":\"session\",\"id\":\"leg\"}\n{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"from pigma\"}}\n",
        )
        .unwrap();
        std::fs::write(legacy.join("usage-bridge.js"), "// helper").unwrap();

        let existing = shared.join("2026-01-02_cli.jsonl");
        std::fs::write(
            &existing,
            "{\"type\":\"session\",\"id\":\"cli\"}\n{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"from cli\"}}\n",
        )
        .unwrap();

        migrate_legacy_sessions(&legacy, &shared);
        assert!(shared.join("2026-01-01_legacy.jsonl").is_file());
        assert!(!shared.join("usage-bridge.js").exists());

        // Save marker in support_dir, keeping shared session dir free of last-session.txt
        let migrated = shared.join("2026-01-01_legacy.jsonl");
        save_last_session_in(&shared, &legacy, &migrated).unwrap();
        assert!(legacy.join(LAST_SESSION_MARKER).is_file());
        assert!(!shared.join(LAST_SESSION_MARKER).exists());
        assert_eq!(resolve_startup_session_in(&shared, &legacy), Some(migrated.clone()));

        // A session updated in CLI after Pigma's marker takes precedence
        std::thread::sleep(Duration::from_millis(40));
        let newer_cli = shared.join("2026-01-03_cli_new.jsonl");
        std::fs::write(
            &newer_cli,
            "{\"type\":\"session\",\"id\":\"cli2\"}\n{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"newer cli\"}}\n",
        )
        .unwrap();
        assert_eq!(resolve_startup_session_in(&shared, &legacy), Some(newer_cli));

        // A truncated JSONL line with a multibyte UTF-8 char straddling byte 4096 must not panic
        let utf8_long = shared.join("2026-01-04_utf8_long.jsonl");
        let mut long_line = String::from(
            "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"",
        );
        while long_line.len() < 4094 {
            long_line.push('a');
        }
        long_line.push('统'); // occupies bytes 4094..4097
        long_line.push_str(&"x".repeat(MAX_SCAN_LINE_BYTES + 128));
        long_line.push_str("\"}}\n");
        std::fs::write(
            &utf8_long,
            format!("{{\"type\":\"session\",\"id\":\"utf8\"}}\n{long_line}"),
        )
        .unwrap();
        let scanned = list_sessions_in_dir(&shared);
        assert!(scanned.iter().any(|s| s.id == "utf8" && s.message_count == 1));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rpc_client_get_tree_parses_nodes_and_leaf_id() {
        let dir = temp_dir("get-tree");
        let script = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let (handler, _settled_rx, _exit_rx) = RecordingHandler::new();
        let client = PiRpcClient::start(&launch, handler).unwrap();
        let snapshot = client.get_tree(Duration::from_secs(10)).unwrap();
        assert_eq!(snapshot.leaf_id.as_deref(), Some("entry-a1"));
        assert_eq!(snapshot.tree.len(), 1);
        assert_eq!(snapshot.tree[0]["entry"]["id"], "entry-u1");
        assert_eq!(snapshot.tree[0]["children"][0]["entry"]["id"], "entry-a1");

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rpc_client_interactive_ask_passthrough_and_ui_response() {
        struct AskHandler {
            events: Mutex<Vec<Value>>,
            ask_tx: Mutex<Option<mpsc::Sender<Value>>>,
            settled_tx: Mutex<Option<mpsc::Sender<bool>>>,
        }

        impl PiEventHandler for AskHandler {
            fn handles_interactive_ui(&self, record: &Value) -> bool {
                record.get("method").and_then(Value::as_str) == Some("input")
                    && record.get("title").and_then(Value::as_str) == Some(ASK_DIALOG)
            }

            fn on_event(&self, record: Value) {
                if record.get("type").and_then(Value::as_str) == Some("extension_ui_request")
                    && record.get("title").and_then(Value::as_str) == Some(ASK_DIALOG)
                {
                    if let Some(tx) = self.ask_tx.lock().unwrap().as_ref() {
                        let _ = tx.send(record.clone());
                    }
                }
                if record.get("type").and_then(Value::as_str) == Some("agent_settled") {
                    let aborted = record
                        .get("aborted")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if let Some(tx) = self.settled_tx.lock().unwrap().as_ref() {
                        let _ = tx.send(aborted);
                    }
                }
                self.events.lock().unwrap().push(record);
            }

            fn on_exit(&self, _message: String) {}
        }

        let dir = temp_dir("ask-ui");
        let script = write_fake_pi(&dir);
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let (ask_tx, ask_rx) = mpsc::channel();
        let (settled_tx, settled_rx) = mpsc::channel();
        let handler = Arc::new(AskHandler {
            events: Mutex::new(Vec::new()),
            ask_tx: Mutex::new(Some(ask_tx)),
            settled_tx: Mutex::new(Some(settled_tx)),
        });

        let client = PiRpcClient::start(&launch, handler.clone()).unwrap();

        // 1. Answer with structured value
        client
            .send_prompt("需要澄清 [ui-ask]", &[], Duration::from_secs(10))
            .unwrap();
        let ask_req = ask_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let dialog_id = ask_req["id"].as_str().unwrap().to_string();
        assert_eq!(ask_req["title"], ASK_DIALOG);
        client
            .send_extension_ui_response(
                &dialog_id,
                Some(r#"{"answers":["亮色"]}"#.to_string()),
                false,
            )
            .unwrap();
        assert!(!settled_rx.recv_timeout(Duration::from_secs(10)).unwrap());

        let deltas1: String = handler
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.get("type").and_then(Value::as_str) == Some("message_update"))
            .filter_map(|e| e.get("assistantMessageEvent"))
            .filter(|u| u.get("type").and_then(Value::as_str) == Some("text_delta"))
            .filter_map(|u| u.get("delta").and_then(Value::as_str))
            .collect();
        assert!(
            deltas1.contains(r#"ask={"answers":["亮色"]}"#),
            "deltas1={deltas1}"
        );

        // 2. Cancel dialog explicitly
        handler.events.lock().unwrap().clear();
        client
            .send_prompt("取消测试 [ui-ask]", &[], Duration::from_secs(10))
            .unwrap();
        let ask_req2 = ask_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let dialog_id2 = ask_req2["id"].as_str().unwrap().to_string();
        client
            .send_extension_ui_response(&dialog_id2, None, true)
            .unwrap();
        assert!(!settled_rx.recv_timeout(Duration::from_secs(10)).unwrap());

        let deltas2: String = handler
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.get("type").and_then(Value::as_str) == Some("message_update"))
            .filter_map(|e| e.get("assistantMessageEvent"))
            .filter(|u| u.get("type").and_then(Value::as_str) == Some("text_delta"))
            .filter_map(|u| u.get("delta").and_then(Value::as_str))
            .collect();
        assert!(deltas2.contains("ask=cancelled"), "deltas2={deltas2}");

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_sessions_in_dir_caches_unchanged_files_and_invalidates_on_change() {
        let dir = temp_dir("scan-cache");
        let file_a = dir.join("2026-02-01_a.jsonl");
        let file_b = dir.join("2026-02-02_b.jsonl");
        std::fs::write(
            &file_a,
            concat!(
                "{\"type\":\"session\",\"id\":\"cache-a\"}\n",
                "{\"type\":\"message\",\"id\":\"m1\",\"parentId\":null,\"message\":{\"role\":\"user\",\"content\":\"hello a\"}}\n",
            ),
        )
        .unwrap();
        std::fs::write(
            &file_b,
            concat!(
                "{\"type\":\"session\",\"id\":\"cache-b\"}\n",
                "{\"type\":\"message\",\"id\":\"m2\",\"parentId\":null,\"message\":{\"role\":\"user\",\"content\":\"hello b\"}}\n",
            ),
        )
        .unwrap();

        let first = list_sessions_in_dir(&dir);
        assert_eq!(first.len(), 2);
        assert_eq!(session_scan_reads_for(&file_a), 1);
        assert_eq!(session_scan_reads_for(&file_b), 1);

        // Second scan on unchanged files must hit the (mtime, len) cache with zero disk reads
        let second = list_sessions_in_dir(&dir);
        assert_eq!(second, first);
        assert_eq!(
            session_scan_reads_for(&file_a),
            1,
            "unchanged file_a should be served from in-memory cache"
        );
        assert_eq!(
            session_scan_reads_for(&file_b),
            1,
            "unchanged file_b should be served from in-memory cache"
        );

        // Mutating file_a (size + content) invalidates only file_a while file_b remains cached
        std::fs::write(
            &file_a,
            concat!(
                "{\"type\":\"session\",\"id\":\"cache-a\"}\n",
                "{\"type\":\"session_info\",\"id\":\"si1\",\"parentId\":null,\"name\":\"Renamed A\"}\n",
                "{\"type\":\"message\",\"id\":\"m1\",\"parentId\":\"si1\",\"message\":{\"role\":\"user\",\"content\":\"hello a\"}}\n",
                "{\"type\":\"message\",\"id\":\"m2\",\"parentId\":\"m1\",\"message\":{\"role\":\"assistant\",\"content\":\"reply a\"}}\n",
            ),
        )
        .unwrap();
        let third = list_sessions_in_dir(&dir);
        assert_eq!(
            session_scan_reads_for(&file_a),
            2,
            "modified file_a should be re-parsed from disk"
        );
        assert_eq!(
            session_scan_reads_for(&file_b),
            1,
            "unchanged file_b should remain cached"
        );
        let item_a = third.iter().find(|i| i.id == "cache-a").unwrap();
        assert_eq!(item_a.name.as_deref(), Some("Renamed A"));
        assert_eq!(item_a.message_count, 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_session_from_jsonl_reconstructs_active_branch_and_multi_branch_tree() {
        let dir = temp_dir("jsonl-fast-load");
        let path = dir.join("2026-02-03_branched.jsonl");
        let content = format!(
            concat!(
                "{{\"type\":\"session\",\"version\":3,\"id\":\"sess-br\"}}\n",
                "{{\"type\":\"message\",\"id\":\"u0\",\"parentId\":null,\"message\":{{\"role\":\"user\",\"content\":\"第一轮\"}}}}\n",
                "{{\"type\":\"message\",\"id\":\"a0\",\"parentId\":\"u0\",\"message\":{{\"role\":\"assistant\",\"stopReason\":\"stop\",\"content\":[{{\"type\":\"text\",\"text\":\"回答一\"}}]}}}}\n",
                "{{\"type\":\"compaction\",\"id\":\"c1\",\"parentId\":\"a0\",\"tokensBefore\":80000,\"estimatedTokensAfter\":12000,\"summary\":\"压缩摘要\"}}\n",
                "{{\"type\":\"message\",\"id\":\"u1-old\",\"parentId\":\"c1\",\"message\":{{\"role\":\"user\",\"content\":\"旧第二轮\"}}}}\n",
                "{{\"type\":\"message\",\"id\":\"a1-old\",\"parentId\":\"u1-old\",\"message\":{{\"role\":\"assistant\",\"content\":\"旧回答二\"}}}}\n",
                "{{\"type\":\"message\",\"id\":\"u1\",\"parentId\":\"c1\",\"message\":{{\"role\":\"user\",\"content\":[{{\"type\":\"text\",\"text\":\"第二轮\"}},{{\"type\":\"image\",\"mimeType\":\"image/png\",\"data\":\"{img}\"}}]}}}}\n",
                "{{\"type\":\"message\",\"id\":\"a1\",\"parentId\":\"u1\",\"message\":{{\"role\":\"assistant\",\"stopReason\":\"stop\",\"content\":[{{\"type\":\"text\",\"text\":\"回答二\"}}]}}}}\n"
            ),
            img = PNG_16X16_B64
        );
        std::fs::write(&path, content).unwrap();

        let (messages, snap) = load_session_from_jsonl(&path).expect("should parse v3 jsonl");
        assert_eq!(snap.leaf_id.as_deref(), Some("a1"));
        assert_eq!(messages.len(), 4, "active path should contain only u0, a0, u1, a1");
        assert_eq!(messages[0]["role"], "user");
        assert_eq!(messages[0]["content"], "第一轮");
        assert_eq!(messages[2]["role"], "user");
        let u1_blocks = messages[2]["content"].as_array().unwrap();
        assert_eq!(u1_blocks.len(), 2, "messages must preserve image blocks");
        assert_eq!(u1_blocks[1]["type"], "image");

        // Tree preserves multi-branch structure and compaction entry without duplicating image payloads
        assert_eq!(snap.tree.len(), 1);
        let c1 = &snap.tree[0]["children"][0]["children"][0];
        assert_eq!(c1["entry"]["id"], "c1");
        assert_eq!(c1["entry"]["type"], "compaction");
        let c1_children = c1["children"].as_array().unwrap();
        assert_eq!(c1_children.len(), 2);
        assert_eq!(c1_children[0]["entry"]["id"], "u1-old");
        assert_eq!(c1_children[1]["entry"]["id"], "u1");
        let tree_u1_blocks = c1_children[1]["entry"]["message"]["content"].as_array().unwrap();
        assert!(
            tree_u1_blocks.iter().all(|b| b["type"] != "image"),
            "tree nodes should omit raw base64 image blocks"
        );

        // Legacy/stub file without entry ids returns None so caller falls back to RPC
        let legacy = dir.join("2026-02-04_legacy.jsonl");
        std::fs::write(
            &legacy,
            "{\"type\":\"session\",\"id\":\"legacy\"}\n{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"hi\"}}\n",
        )
        .unwrap();
        assert!(load_session_from_jsonl(&legacy).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
