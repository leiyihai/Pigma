//! Local Pi panel chat bridge over WebView2 WebMessageReceived / PostWebMessageAsJson.
//! Bound exclusively to the main window's bundled `myfigma-pi-draft` WebView and exact
//! `ASSET_URL`. No Tauri IPC commands are registered; remote editor tabs have zero access.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use image::ImageFormat;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;
use webview2_com::{take_pwstr, CoTaskMemPWSTR, WebMessageReceivedEventHandler};
use windows_core::PWSTR;

use crate::pi_rpc::{
    is_safe_session_file_name, list_sessions_in_dir, load_session_from_jsonl,
    migrate_legacy_sessions, native_pi_session_dir, parse_usage_extension_record, read_git_branch,
    read_session_list_item, resolve_workspace_root, save_last_session_in, ForkMessage, ModelOption,
    NewSessionOutcome, PiEventHandler, PiLaunch, PiRpcClient, PrivateUiJob, PromptDisposition,
    PromptImage, SessionStatsSnapshot, SessionTreeSnapshot, SubscriptionUsage,
    SwitchSessionOutcome, ASK_DIALOG, NAV_TREE_STATUS_KEY, STEPS_STATUS_KEY,
};

use super::insert::{self, GeneratedImagePayload, InsertOutcome, InsertProposal};
use super::workspace::{create_folder, folder, Workspaces};
use super::{artifact, canvas, ASSET_URL, LABEL};

const CHANNEL: &str = "pi-chat";
const MAX_WEB_MESSAGE_BYTES: usize = 192 * 1024 * 1024;
const MAX_FIGWRIGHT_INPUT_BYTES: usize = 16 * 1024 * 1024;
const MAX_COPY_TEXT_BYTES: usize = 4 * 1024 * 1024;
const MAX_EXPORT_TEXT_BYTES: usize = 4 * 1024 * 1024;
const MAX_EXTERNAL_URL_BYTES: usize = 2048;
const MAX_MENTION_WALK_DEPTH: usize = 4;
const MAX_MENTION_FILES: usize = 120;
const MAX_MENTION_SCAN_ENTRIES: usize = 2000;
const MAX_AUTO_TITLE_CHARS: usize = 14;
const SESSIONS_META_FILE: &str = "sessions-meta.json";
const MAX_TOOL_ARGS_CHARS: usize = 1000;
const MAX_TOOL_TEXT_CHARS: usize = 3000;
const MAX_IMAGES: usize = 4;
const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_GENERATED_IMAGE_DIM: u32 = 8192;
const MAX_GENERATED_IMAGES: usize = 32;
const MAX_TURN_WRITTEN_HINTS: usize = 64;
const PREEXISTING_FILE_MTIME_TOLERANCE: Duration = Duration::from_secs(2);
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const PROMPT_TIMEOUT: Duration = Duration::from_secs(30);
const STATUS_TIMEOUT: Duration = Duration::from_secs(15);
const MODEL_SWITCH_TIMEOUT: Duration = Duration::from_secs(30);
const THINKING_SWITCH_TIMEOUT: Duration = Duration::from_secs(15);

const ABORT_TIMEOUT: Duration = Duration::from_secs(65);
const ABORT_SETTLE_WAIT: Duration = Duration::from_millis(1500);
const NEW_SESSION_TIMEOUT: Duration = Duration::from_secs(30);
const SELECTION_POLL_INTERVAL: Duration = Duration::from_millis(750);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
pub struct PiIndicatorState {
    pub running: bool,
    pub unread: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseDecision {
    AllowClose,
    PromptUser,
    PreventDuplicate,
}

#[derive(Debug, Default)]
pub(super) struct ExitGate {
    prompt_open: bool,
    exit_confirmed: bool,
}

impl ExitGate {
    pub(super) fn on_close_requested(&mut self, is_busy: bool) -> CloseDecision {
        if self.exit_confirmed || !is_busy {
            return CloseDecision::AllowClose;
        }
        if self.prompt_open {
            return CloseDecision::PreventDuplicate;
        }
        self.prompt_open = true;
        CloseDecision::PromptUser
    }

    pub(super) fn on_prompt_choice(&mut self, choice: Option<usize>) -> bool {
        self.prompt_open = false;
        if choice == Some(1) {
            self.exit_confirmed = true;
            true
        } else {
            false
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
struct PromptFile {
    name: String,
    #[serde(rename = "mimeType", default)]
    mime_type: String,
    data: String,
}

#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct SelectionContextNode {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(rename = "type", default)]
    node_type: String,
    #[serde(default)]
    width: i64,
    #[serde(default)]
    height: i64,
    page_id: Option<String>,
    page_name: Option<String>,
    #[serde(flatten)]
    lineage: canvas::ComponentLineage,
}

#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct SelectionContext {
    #[serde(default)]
    file_key: Option<String>,
    #[serde(default)]
    file_name: Option<String>,
    #[serde(default)]
    page_id: Option<String>,
    #[serde(default)]
    page_name: Option<String>,
    #[serde(default)]
    selection_count: Option<usize>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    selection: Vec<SelectionContextNode>,
}

#[derive(Default, Deserialize)]
struct Envelope {
    channel: Option<String>,
    cmd: Option<String>,
    #[serde(rename = "requestId")]
    request_id: Option<String>,
    text: Option<String>,
    images: Option<Vec<PromptImage>>,
    files: Option<Vec<PromptFile>>,
    provider: Option<String>,
    #[serde(rename = "modelId")]
    model_id: Option<String>,
    level: Option<String>,
    #[serde(rename = "includeModels")]
    include_models: Option<bool>,
    #[serde(rename = "imageId")]
    image_id: Option<u64>,
    ticket: Option<u32>,
    data: Option<String>,
    name: Option<String>,
    key: Option<String>,
    #[serde(rename = "nodeId")]
    node_id: Option<String>,
    #[serde(rename = "nodeIds")]
    node_ids: Option<Vec<String>>,
    #[serde(rename = "remainingImageSlots")]
    remaining_image_slots: Option<usize>,
    #[serde(rename = "fileKey")]
    file_key: Option<String>,
    #[serde(rename = "tabId")]
    tab_id: Option<u32>,
    count: Option<u8>,
    limited: Option<bool>,
    #[serde(rename = "selectionContext")]
    selection_context: Option<SelectionContext>,
    #[serde(rename = "userTurnIndex")]
    user_turn_index: Option<usize>,
    #[serde(rename = "originalText")]
    original_text: Option<String>,
    #[serde(rename = "newText")]
    new_text: Option<String>,
    #[serde(rename = "imageThreadId")]
    image_thread_id: Option<String>,
    #[serde(rename = "imageThreadPath")]
    image_thread_path: Option<String>,
    #[serde(rename = "imageThreadTurn")]
    image_thread_turn: Option<u32>,
    #[serde(rename = "dialogId")]
    dialog_id: Option<String>,
    value: Option<String>,
    cancelled: Option<bool>,
    #[serde(rename = "targetLeafId")]
    target_leaf_id: Option<String>,
    query: Option<String>,
    url: Option<String>,
    #[serde(rename = "defaultName")]
    default_name: Option<String>,
    content: Option<String>,
    pinned: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize)]
struct SessionStatusPayload {
    workspace: Option<String>,
    #[serde(rename = "gitBranch")]
    git_branch: Option<String>,
    model: Option<ModelOption>,
    #[serde(rename = "thinkingLevel")]
    thinking_level: Option<String>,
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    #[serde(rename = "sessionFile")]
    session_file: Option<String>,
    #[serde(rename = "sessionName")]
    session_name: Option<String>,
    #[serde(rename = "availableModels")]
    available_models: Vec<ModelOption>,
    #[serde(rename = "availableThinkingLevels")]
    available_thinking_levels: Vec<String>,
    stats: Option<SessionStatsSnapshot>,
    #[serde(rename = "modelChangedAtMs")]
    model_changed_at_ms: Option<u64>,
    usage: SubscriptionUsage,
    #[serde(rename = "usageRevision")]
    usage_revision: u64,
}

impl SessionStatusPayload {
    fn set_usage(&mut self, usage: SubscriptionUsage) {
        self.usage = usage;
        self.usage_revision += 1;
    }
}

trait PanelTransport: Send + Sync + 'static {
    fn post(&self, payload: Value);
    fn resolve_launch(&self) -> Result<PiLaunch, String>;
    fn session_dir(&self) -> Result<PathBuf, String> {
        self.resolve_launch().map(|l| l.session_dir)
    }
    fn workspace_root(&self) -> Option<PathBuf> {
        None
    }
    fn session_dir_for_workspace(&self, support_dir: &Path, _workspace: &Path) -> PathBuf {
        support_dir.to_path_buf()
    }
    fn resolve_workspace_launch(
        &self,
        session_dir: PathBuf,
        _support_dir: PathBuf,
        workspace: PathBuf,
    ) -> Result<PiLaunch, String> {
        PiLaunch::resolve(session_dir, None, Some(workspace))
    }
    fn pick_workspace_folder(&self, _initial: &Path, _create: bool) -> Option<PathBuf> {
        None
    }
    fn theme(&self) -> Value {
        json!({ "font": null })
    }
    fn figwright_host(&self) -> Option<Arc<dyn canvas::FigwrightHost>> {
        None
    }
    fn foreground_selection_target(&self, host: &dyn canvas::FigwrightHost) -> Option<canvas::ConnectedFile> {
        host.connected_files().into_iter().find(|file| file.shown)
    }
    fn on_indicator_changed(&self, _state: PiIndicatorState) {}
    fn hide_panel(&self) {}
    fn toggle_properties_panel(&self) {}
    fn copy_text(&self, _text: &str) -> bool {
        false
    }
    fn read_clipboard_files(&self) -> Vec<PathBuf> {
        Vec::new()
    }
    fn pick_attachments(&self) -> Option<Vec<PathBuf>> {
        None
    }
    fn copy_png(&self, _png_bytes: &[u8]) -> bool {
        false
    }
    fn copy_original(&self, image: &artifact::Opened) -> bool {
        image
            .clipboard_png()
            .is_some_and(|png| self.copy_png(png.as_ref()))
    }
    fn propose_generated_insert(&self, _image_id: u64) -> Result<InsertProposal, &'static str> {
        Err(insert::UNAVAILABLE)
    }
    fn commit_generated_insert(
        &self,
        _image_id: u64,
        _ticket: u32,
        _image: GeneratedImagePayload<'_>,
    ) -> InsertOutcome {
        InsertOutcome::Unavailable
    }
    fn cancel_generated_insert(&self, _ticket: u32) {}
    fn invalidate_insert(&self) {}
    fn start_drag_png(&self, _prefix: &str, _id: u64, _png_bytes: &[u8]) -> bool {
        false
    }
    fn start_drag_original(&self, _image: artifact::Opened) -> bool {
        false
    }
    fn save_image(&self, _name: &str, _bytes: &[u8]) -> Result<bool, String> {
        Ok(false)
    }
    fn open_external_url(&self, _url: &str) -> bool {
        false
    }
    fn save_text_file(&self, _default_name: &str, _content: &str) -> Result<Option<PathBuf>, String> {
        Ok(None)
    }
    fn cleanup_drag(&self) {}
}

struct TauriPanelTransport {
    app: AppHandle,
}

impl PanelTransport for TauriPanelTransport {
    fn post(&self, payload: Value) {
        post_to_panel(&self.app, payload);
    }

    fn resolve_launch(&self) -> Result<PiLaunch, String> {
        let support_dir = resolve_session_dir(&self.app)?;
        let workspace = resolve_workspace_root(None);
        let session_dir = self.session_dir_for_workspace(&support_dir, &workspace);
        PiLaunch::resolve_panel_with_support(session_dir, support_dir, Some(workspace))
    }

    fn session_dir_for_workspace(&self, support_dir: &Path, workspace: &Path) -> PathBuf {
        if has_session_dir_override() {
            return support_dir.to_path_buf();
        }
        if let Some(native) = native_pi_session_dir(workspace) {
            migrate_legacy_sessions(support_dir, &native);
            return native;
        }
        support_dir.to_path_buf()
    }

    fn resolve_workspace_launch(
        &self,
        session_dir: PathBuf,
        support_dir: PathBuf,
        workspace: PathBuf,
    ) -> Result<PiLaunch, String> {
        PiLaunch::resolve_panel_with_support(session_dir, support_dir, Some(workspace))
    }

    fn figwright_host(&self) -> Option<Arc<dyn canvas::FigwrightHost>> {
        Some(canvas::TauriFigwrightHost::new(self.app.clone()))
    }

    fn foreground_selection_target(&self, host: &dyn canvas::FigwrightHost) -> Option<canvas::ConnectedFile> {
        let (tab, _) = crate::tabs::active_pi_tab(&self.app)?;
        let file_key = crate::tabs::file_key_of(&self.app, tab)?;
        let name = host.connected_files().into_iter().find(|file| file.tab == tab).map(|file| file.name).unwrap_or_default();
        Some(canvas::ConnectedFile { tab, file_key, name, shown: true })
    }

    fn on_indicator_changed(&self, state: PiIndicatorState) {
        super::broadcast_indicator(&self.app, state);
    }

    fn hide_panel(&self) {
        super::hide_active(&self.app);
    }

    fn toggle_properties_panel(&self) {
        super::toggle_properties_panel(&self.app);
    }

    fn session_dir(&self) -> Result<PathBuf, String> {
        resolve_session_dir(&self.app)
    }

    fn workspace_root(&self) -> Option<PathBuf> {
        self.session_dir().ok()
    }

    fn pick_workspace_folder(&self, initial: &Path, create: bool) -> Option<PathBuf> {
        let window = self.app.get_webview(LABEL)?.window();
        rfd::FileDialog::new()
            .set_parent(&window)
            .set_directory(initial)
            .set_title(if create {
                "选择新项目的上级文件夹"
            } else {
                "选择可信的项目工作区"
            })
            .pick_folder()
    }

    fn theme(&self) -> Value {
        crate::tabs::theme(&self.app).unwrap_or_else(|| json!({ "font": null }))
    }

    fn copy_text(&self, text: &str) -> bool {
        self.app.clipboard().write_text(text).is_ok()
    }

    fn read_clipboard_files(&self) -> Vec<PathBuf> {
        insert::read_clipboard_files()
    }

    fn pick_attachments(&self) -> Option<Vec<PathBuf>> {
        let mut dialog = rfd::FileDialog::new()
            .set_title("选择图片或常用文档")
            .add_filter("图片与常用文档", &attachment_picker_extensions())
            .add_filter("图片", &["png", "jpg", "jpeg", "webp"])
            .add_filter("常用文档", ALLOWED_FILE_EXTENSIONS);
        let window = self.app.get_webview(LABEL).map(|panel| panel.window());
        if let Some(window) = &window {
            dialog = dialog.set_parent(window);
        }
        dialog.pick_files()
    }

    fn copy_png(&self, png_bytes: &[u8]) -> bool {
        insert::copy_png_bytes(&self.app, png_bytes)
    }

    fn copy_original(&self, image: &artifact::Opened) -> bool {
        insert::copy_image_file(&image.path)
            || image
                .clipboard_png()
                .is_some_and(|png| insert::copy_png_bytes(&self.app, png.as_ref()))
    }

    fn propose_generated_insert(&self, image_id: u64) -> Result<InsertProposal, &'static str> {
        insert::propose_generated(&self.app, image_id)
    }

    fn commit_generated_insert(
        &self,
        image_id: u64,
        ticket: u32,
        image: GeneratedImagePayload<'_>,
    ) -> InsertOutcome {
        insert::commit_generated(&self.app, image_id, ticket, image)
    }

    fn cancel_generated_insert(&self, ticket: u32) {
        insert::cancel_generated(&self.app, ticket);
    }

    fn invalidate_insert(&self) {
        insert::invalidate(&self.app);
    }

    fn start_drag_png(&self, prefix: &str, id: u64, png_bytes: &[u8]) -> bool {
        super::drag::start_file_drag(&self.app, prefix, id, png_bytes)
    }

    fn start_drag_original(&self, image: artifact::Opened) -> bool {
        super::drag::start_original_drag(&self.app, image.path, image.file)
    }

    fn save_image(&self, name: &str, bytes: &[u8]) -> Result<bool, String> {
        let mut dialog = rfd::FileDialog::new()
            .set_title("保存图片")
            .set_file_name(name);
        let window = self.app.get_webview(LABEL).map(|panel| panel.window());
        if let Some(window) = &window {
            dialog = dialog.set_parent(window);
        }
        let Some(path) = dialog.save_file() else {
            return Ok(false);
        };
        std::fs::write(path, bytes).map_err(|err| format!("未能保存图片：{err}"))?;
        Ok(true)
    }

    fn open_external_url(&self, url: &str) -> bool {
        self.app.opener().open_url(url, None::<&str>).is_ok()
    }

    fn save_text_file(&self, default_name: &str, content: &str) -> Result<Option<PathBuf>, String> {
        let mut dialog = rfd::FileDialog::new()
            .set_title("导出文件")
            .set_file_name(default_name);
        let window = self.app.get_webview(LABEL).map(|panel| panel.window());
        if let Some(window) = &window {
            dialog = dialog.set_parent(window);
        }
        let Some(path) = dialog.save_file() else {
            return Ok(None);
        };
        std::fs::write(&path, content.as_bytes()).map_err(|err| format!("未能保存文件：{err}"))?;
        Ok(Some(path))
    }

    fn cleanup_drag(&self) {
        super::drag::shut_down(&self.app);
    }
}

fn build_theme_event(theme: &Value) -> Value {
    json!({
        "channel": CHANNEL,
        "event": "theme",
        "theme": theme,
    })
}

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    let total = trimmed.chars().count();
    if total <= max_chars {
        return trimmed.to_string();
    }
    let head: String = trimmed.chars().take(max_chars).collect();
    format!("{head}\n…（已截断，共 {total} 字符）")
}

fn format_tool_args(args: Option<&Value>) -> String {
    match args {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => truncate_chars(s, MAX_TOOL_ARGS_CHARS),
        Some(other) => {
            let serialized = other.to_string();
            if serialized == "{}" || serialized == "[]" {
                String::new()
            } else {
                truncate_chars(&serialized, MAX_TOOL_ARGS_CHARS)
            }
        }
    }
}

const MAX_TOOL_STAGE_CHARS: usize = 64;
const MAX_TOOL_STATUS_CHARS: usize = 120;
const MAX_TOOL_ASPECT_CHARS: usize = 32;
const MAX_TOOL_DETAIL_FIELD_CHARS: usize = 240;
const MAX_TOOL_DETAIL_KEYS: usize = 16;

fn clean_opt_str(value: Option<&Value>, max_chars: usize) -> Option<String> {
    let text = value.and_then(Value::as_str)?.trim();
    if text.is_empty() {
        return None;
    }
    Some(truncate_chars(text, max_chars))
}

fn sanitize_tool_details(details: Option<&serde_json::Map<String, Value>>) -> Option<Value> {
    let map = details?;
    let mut out = serde_json::Map::new();
    for (key, value) in map {
        if out.len() >= MAX_TOOL_DETAIL_KEYS {
            break;
        }
        let cleaned = match value {
            Value::String(s) => Value::String(truncate_chars(s, MAX_TOOL_DETAIL_FIELD_CHARS)),
            Value::Number(n) => Value::Number(n.clone()),
            Value::Bool(b) => Value::Bool(*b),
            _ => continue,
        };
        out.insert(key.clone(), cleaned);
    }
    if out.is_empty() {
        None
    } else {
        Some(Value::Object(out))
    }
}

fn build_tool_execution_event(rec_type: &str, message_id: Option<u64>, record: &Value) -> Value {
    let id = record
        .get("toolCallId")
        .and_then(Value::as_str)
        .unwrap_or("");
    let name = record
        .get("toolName")
        .and_then(Value::as_str)
        .unwrap_or("工具");
    let is_error = record
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let args = format_tool_args(record.get("args"));
    let duration_ms = record.get("durationMs").and_then(Value::as_u64);
    let raw_payload = match rec_type {
        "tool_execution_update" => record.get("partialResult"),
        "tool_execution_end" => record.get("result"),
        _ => None,
    };
    let raw_text = match raw_payload {
        Some(p) => extract_result_text(Some(p)),
        None => String::new(),
    };
    let raw_details = raw_payload
        .and_then(|p| p.get("details"))
        .and_then(Value::as_object);
    let stage = clean_opt_str(raw_details.and_then(|d| d.get("stage")), MAX_TOOL_STAGE_CHARS);
    let status = clean_opt_str(
        raw_details.and_then(|d| d.get("status")),
        MAX_TOOL_STATUS_CHARS,
    );
    let aspect_ratio = clean_opt_str(
        raw_details
            .and_then(|d| d.get("aspectRatio"))
            .or_else(|| record.get("args").and_then(|a| a.get("aspectRatio"))),
        MAX_TOOL_ASPECT_CHARS,
    );
    let details = sanitize_tool_details(raw_details);
    let text = truncate_chars(&raw_text, MAX_TOOL_TEXT_CHARS);
    let event_name = match rec_type {
        "tool_execution_start" => "tool_start",
        "tool_execution_update" => "tool_update",
        _ => "tool_end",
    };
    let mut event = json!({
        "channel": CHANNEL,
        "event": event_name,
        "messageId": message_id,
        "id": id,
        "name": name,
        "isError": is_error,
        "args": args,
        "durationMs": duration_ms,
        "text": text,
    });
    if let Some(obj) = event.as_object_mut() {
        if let Some(s) = stage {
            obj.insert("stage".to_string(), Value::String(s));
        }
        if let Some(s) = status {
            obj.insert("status".to_string(), Value::String(s));
        }
        if let Some(ar) = aspect_ratio {
            obj.insert("aspectRatio".to_string(), Value::String(ar));
        }
        if let Some(d) = details {
            obj.insert("details".to_string(), d);
        }
    }
    event
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ImageSource {
    Assistant,
    Tool,
    CodeRender,
    Published,
}

impl ImageSource {
    fn as_str(self) -> &'static str {
        match self {
            ImageSource::Assistant => "assistant",
            ImageSource::Tool => "tool",
            ImageSource::CodeRender => "code-render",
            ImageSource::Published => "published",
        }
    }

    fn checks_excluded_hashes(self) -> bool {
        match self {
            ImageSource::Assistant | ImageSource::Published => false,
            ImageSource::Tool | ImageSource::CodeRender => true,
        }
    }
}

struct NormalizedImage {
    png_bytes: Vec<u8>,
    png_base64: String,
    png_hash: [u8; 32],
    width: u32,
    height: u32,
}

struct StoredGeneratedImage {
    id: u64,
    original: Option<Arc<artifact::Published>>,
    png_bytes: Vec<u8>,
    png_base64: String,
    width: u32,
    height: u32,
}

#[derive(Default)]
struct GeneratedImageStore {
    next_id: u64,
    images: VecDeque<Arc<StoredGeneratedImage>>,
}

impl GeneratedImageStore {
    fn insert(&mut self, png_bytes: Vec<u8>, png_base64: String, width: u32, height: u32) -> u64 {
        self.insert_image(png_bytes, png_base64, width, height, None)
    }

    fn insert_image(
        &mut self,
        png_bytes: Vec<u8>,
        png_base64: String,
        width: u32,
        height: u32,
        original: Option<Arc<artifact::Published>>,
    ) -> u64 {
        self.next_id = self.next_id.saturating_add(1);
        let id = self.next_id;
        while self.images.len() >= MAX_GENERATED_IMAGES {
            self.images.pop_front();
        }
        self.images.push_back(Arc::new(StoredGeneratedImage {
            id,
            original,
            png_bytes,
            png_base64,
            width,
            height,
        }));
        id
    }

    fn get(&self, id: u64) -> Option<Arc<StoredGeneratedImage>> {
        self.images.iter().find(|img| img.id == id).cloned()
    }

    fn remove(&mut self, id: u64) {
        self.images.retain(|img| img.id != id);
    }

    fn clear(&mut self) {
        self.images.clear();
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct GeneratedImageMeta {
    relative_path: String,
    thread_id: Option<String>,
    thread_turn: Option<u32>,
}

#[derive(Default)]
struct ChatState {
    client: Option<Arc<PiRpcClient>>,
    workspace_candidate: Option<Arc<PiRpcClient>>,
    prompt_dispatched: bool,
    panel_open: bool,
    unread_result: bool,
    turn_user_aborted: bool,
    last_indicator: PiIndicatorState,
    artifact_scope: Option<artifact::Scope>,
    turn_artifacts: HashSet<String>,
    shown_artifacts: HashSet<String>,
    turn_code_render_ids: Vec<u64>,
    sending: bool,
    busy: bool,
    stopping: bool,
    resetting: bool,
    switching: bool,
    status_initializing: bool,
    status_loaded: bool,
    hydrated_once: bool,
    session_lookup: HashMap<String, PathBuf>,
    workspace: Option<PathBuf>,
    workspaces: Option<(PathBuf, Workspaces)>,
    workspace_switching: bool,
    client_epoch: u64,
    switch_epoch: u64,
    terminal_dialog_cancelled: bool,
    shutting_down: bool,
    status: SessionStatusPayload,
    cancel_pending_send: bool,
    turn_id: u64,
    settled_turn_id: u64,
    buffering_turn: bool,
    buffered_events: Vec<Value>,
    next_assistant_id: u64,
    current_assistant_id: Option<u64>,
    last_assistant_id: Option<u64>,
    pending_model_target: Option<String>,
    exit_gate: ExitGate,
    turn_input_image_hashes: HashSet<[u8; 32]>,
    turn_excluded_image_hashes: HashSet<[u8; 32]>,
    turn_emitted_image_hashes: HashSet<[u8; 32]>,
    turn_had_production_tool: bool,
    turn_had_generate_image: bool,
    turn_generated_image_meta: HashMap<String, GeneratedImageMeta>,
    turn_generated_image_paths: HashSet<String>,
    latest_generate_image_meta: Option<GeneratedImageMeta>,
    turn_started_at: Option<SystemTime>,
    tool_call_paths: HashMap<String, String>,
    turn_written_hints: Vec<String>,
    generated_images: GeneratedImageStore,
    next_drag_seq: u64,
    pending_dialog_id: Option<String>,
    turn_user_text: String,
    turn_assistant_text: String,
    successful_turns_in_session: usize,
    manual_session_name: bool,
    auto_title_attempted: bool,
}

impl ChatState {
    fn reset_session_title_state(&mut self) {
        self.turn_user_text.clear();
        self.turn_assistant_text.clear();
        self.successful_turns_in_session = 0;
        self.manual_session_name = false;
        self.auto_title_attempted = false;
    }
    fn indicator(&self) -> PiIndicatorState {
        PiIndicatorState {
            running: self.sending || self.busy,
            unread: self.unread_result,
        }
    }

    fn take_indicator_update(&mut self) -> Option<PiIndicatorState> {
        let next = self.indicator();
        if next != self.last_indicator {
            self.last_indicator = next;
            Some(next)
        } else {
            None
        }
    }

    fn reset_turn_image_state(&mut self) {
        self.turn_artifacts.clear();
        self.shown_artifacts.clear();
        self.turn_code_render_ids.clear();
        self.turn_input_image_hashes.clear();
        self.turn_excluded_image_hashes.clear();
        self.turn_emitted_image_hashes.clear();
        self.turn_had_production_tool = false;
        self.turn_had_generate_image = false;
        self.turn_generated_image_meta.clear();
        self.turn_generated_image_paths.clear();
        self.latest_generate_image_meta = None;
        self.turn_started_at = None;
        self.tool_call_paths.clear();
        self.turn_written_hints.clear();
    }

    fn record_generate_image_meta(&mut self, meta: GeneratedImageMeta) {
        self.turn_had_generate_image = true;
        if !meta.relative_path.is_empty() {
            let rel_key = normalize_rel_key(&meta.relative_path);
            if !rel_key.is_empty() {
                self.turn_generated_image_paths.insert(rel_key.clone());
                self.turn_generated_image_meta.insert(rel_key, meta.clone());
            }
        }
        self.latest_generate_image_meta = Some(meta);
    }

    fn lookup_generate_image_meta(&self, path: &str) -> Option<&GeneratedImageMeta> {
        let rel_key = normalize_rel_key(path);
        if !rel_key.is_empty() {
            if let Some(meta) = self.turn_generated_image_meta.get(&rel_key) {
                return Some(meta);
            }
            if let Some(base_key) = rel_key.rsplit('/').next().filter(|s| !s.is_empty()) {
                let mut matched: Option<&GeneratedImageMeta> = None;
                let mut unique = true;
                for (key, meta) in &self.turn_generated_image_meta {
                    if key.rsplit('/').next() == Some(base_key) {
                        if matched.is_some() {
                            unique = false;
                            break;
                        }
                        matched = Some(meta);
                    }
                }
                if unique {
                    if let Some(meta) = matched {
                        return Some(meta);
                    }
                }
            }
        }
        if self.turn_generated_image_paths.len() <= 1 {
            self.latest_generate_image_meta.as_ref()
        } else {
            None
        }
    }

    fn is_image_hash_excluded(&self, hash: &[u8; 32], check_excluded: bool) -> bool {
        self.turn_input_image_hashes.contains(hash)
            || self.turn_emitted_image_hashes.contains(hash)
            || (check_excluded && self.turn_excluded_image_hashes.contains(hash))
    }

    fn record_tool_call_metadata(
        &mut self,
        tool_call_id: &str,
        tool_name: &str,
        args: Option<&Value>,
    ) {
        self.turn_started_at.get_or_insert_with(SystemTime::now);
        let Some(args) = args else {
            return;
        };
        if is_read_tool(tool_name) {
            if !tool_call_id.is_empty() {
                if let Some(path) = extract_arg_path(args) {
                    self.tool_call_paths.insert(tool_call_id.to_string(), path);
                }
            }
        } else if is_production_tool(tool_name) {
            for hint in extract_production_hints(args) {
                if self.turn_written_hints.len() < MAX_TURN_WRITTEN_HINTS {
                    self.turn_written_hints.push(hint);
                }
            }
        }
    }

    fn has_written_hint_for(&self, path: &Path) -> bool {
        if self.turn_written_hints.is_empty() {
            return true;
        }
        let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
            return false;
        };
        let needle = file_name.to_ascii_lowercase();
        self.turn_written_hints
            .iter()
            .any(|hint| hint.to_ascii_lowercase().contains(&needle))
    }

    fn is_busy(&self) -> bool {
        self.busy
            || self.sending
            || self.stopping
            || self.resetting
            || self.switching
            || self.workspace_switching
    }

    fn state_event(&self) -> Value {
        json!({
            "channel": CHANNEL,
            "event": "state",
            "busy": self.busy,
            "sending": self.sending,
            "stopping": self.stopping,
            "resetting": self.resetting,
            "switching": self.switching || self.workspace_switching,
        })
    }
}

#[derive(Debug, Clone)]
struct NavTreeAck {
    ok: bool,
    cancelled: bool,
    error: Option<String>,
}

struct PiChatSession {
    state: Mutex<ChatState>,
    figwright: Arc<canvas::FigwrightSession>,
    last_selection_emitted: Mutex<Option<(u32, canvas::SelectionSnapshot)>>,
    settled_cv: Condvar,
    launch_lock: Mutex<()>,
    rpc_events: Mutex<()>,
    next_client_epoch: AtomicU64,
    nav_tree_waiters: Mutex<HashMap<String, mpsc::Sender<NavTreeAck>>>,
    next_nav_seq: AtomicU64,
    transport: Arc<dyn PanelTransport>,
}

struct SessionEventSink {
    session: Arc<PiChatSession>,
    epoch: u64,
    startup_usage: Mutex<Option<SubscriptionUsage>>,
}

fn parse_publish_request(raw: &str) -> Option<(String, Option<String>, Option<u32>)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 {
        return None;
    }
    if trimmed.starts_with('{') {
        let obj: Value = serde_json::from_str(trimmed).ok()?;
        let path = obj
            .get("path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())?
            .to_string();
        let thread_id = artifact::sanitize_thread_id(obj.get("threadId").and_then(Value::as_str));
        let thread_turn = obj
            .get("threadTurn")
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok());
        return Some((path, thread_id, thread_turn));
    }
    Some((raw.to_string(), None, None))
}

impl SessionEventSink {
    fn artifact_job(&self, record: &Value) -> PrivateUiJob {
        let request = record["placeholder"]
            .as_str()
            .and_then(parse_publish_request);
        let connection = {
            let state = self.session.state.lock().unwrap();
            if state.client_epoch == self.epoch
                && (state.busy || state.sending)
                && !state.stopping
                && !state.shutting_down
                && state.turn_artifacts.len() < 16
            {
                let gen_meta = request
                    .as_ref()
                    .and_then(|(path, _, _)| state.lookup_generate_image_meta(path).cloned());
                state
                    .artifact_scope
                    .clone()
                    .zip(state.turn_started_at)
                    .map(|(scope, started)| (scope, started, state.turn_id, gen_meta))
            } else {
                None
            }
        };
        let session = Arc::clone(&self.session);
        let epoch = self.epoch;
        Box::new(move || {
            let failure = |error: &str| json!({ "ok": false, "error": error }).to_string();
            let Some((scope, started, turn, gen_meta)) = connection else {
                return failure("本轮原图已达上限，或当前会话未绑定工作区。");
            };
            let Some((path, explicit_thread_id, explicit_thread_turn)) = request else {
                return failure("原图路径无效。");
            };
            let thread_id = explicit_thread_id
                .clone()
                .or_else(|| gen_meta.as_ref().and_then(|m| m.thread_id.clone()));
            let thread_turn = explicit_thread_turn.or_else(|| {
                let meta = gen_meta.as_ref()?;
                match (&explicit_thread_id, &meta.thread_id) {
                    (None, _) => meta.thread_turn,
                    (Some(explicit), Some(recorded)) if explicit == recorded => meta.thread_turn,
                    _ => None,
                }
            });
            let published = match scope.publish_with_meta(
                &path,
                started,
                thread_id.as_deref(),
                thread_turn,
            ) {
                Ok(value) => value,
                Err(error) => return failure(error),
            };
            let mut state = session.state.lock().unwrap();
            if state.turn_id != turn
                || state.client_epoch != epoch
                || state.stopping
                || state.shutting_down
                || !(state.busy || state.sending)
                || state.turn_artifacts.len() >= 16
            {
                return failure("本轮对话已结束或原图超过数量限制。");
            }
            if let Some(token) = published["token"].as_str() {
                state.turn_artifacts.insert(token.into());
            }
            published.to_string()
        })
    }
}

impl PiEventHandler for SessionEventSink {
    fn handles_interactive_ui(&self, record: &Value) -> bool {
        record.get("method").and_then(Value::as_str) == Some("input")
            && record.get("title").and_then(Value::as_str) == Some(ASK_DIALOG)
    }

    fn private_ui_job(&self, record: &Value) -> Option<PrivateUiJob> {
        if record["method"] != "input" {
            return None;
        }
        if record["title"] == artifact::DIALOG {
            return Some(self.artifact_job(record));
        }
        if record["title"] != canvas::DIALOG {
            return None;
        }
        let active = {
            let state = self.session.state.lock().unwrap();
            state.client_epoch == self.epoch && !state.stopping && !state.shutting_down
        };
        let input = record["placeholder"]
            .as_str()
            .filter(|raw| raw.len() <= MAX_FIGWRIGHT_INPUT_BYTES)
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
        let figwright = Arc::clone(&self.session.figwright);
        let host = active.then(|| self.session.transport.figwright_host()).flatten();
        Some(Box::new(move || match (host, input) {
            (Some(host), Some(input)) => figwright.call(&host, &input).to_string(),
            (None, _) if active => {
                canvas::failure("NO_HOST", "当前环境未连接到 Figma 画布宿主").to_string()
            }
            (_, None) => canvas::failure("INVALID_PARAMS", "Figwright 调用参数无效").to_string(),
            _ => canvas::failure("CANCELLED", "当前会话已停止或已切换，未执行 Figwright 调用").to_string(),
        }))
    }

    fn on_event(&self, record: Value) {
        let _events = self.session.rpc_events.lock().unwrap();
        if self.session.state.lock().unwrap().client_epoch == self.epoch {
            self.session.handle_rpc_record(record);
        } else if let Some(usage) = parse_usage_extension_record(&record) {
            *self.startup_usage.lock().unwrap() = Some(usage);
        }
    }

    fn on_exit(&self, message: String) {
        let _events = self.session.rpc_events.lock().unwrap();
        if self.session.state.lock().unwrap().client_epoch == self.epoch {
            self.session.handle_process_exit(message);
        }
    }
}

impl PiChatSession {
    fn new(transport: Arc<dyn PanelTransport>) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(ChatState::default()),
            figwright: Arc::new(canvas::FigwrightSession::new()),
            last_selection_emitted: Mutex::new(None),
            settled_cv: Condvar::new(),
            launch_lock: Mutex::new(()),
            rpc_events: Mutex::new(()),
            next_client_epoch: AtomicU64::new(0),
            nav_tree_waiters: Mutex::new(HashMap::new()),
            next_nav_seq: AtomicU64::new(0),
            transport,
        })
    }

    fn sync_indicator(&self) {
        let next = self.state.lock().unwrap().take_indicator_update();
        if let Some(next) = next {
            self.transport.on_indicator_changed(next);
        }
    }

    fn set_panel_open(&self, open: bool) {
        {
            let mut state = self.state.lock().unwrap();
            state.panel_open = open;
            if open {
                state.unread_result = false;
            }
        }
        self.sync_indicator();
    }

    fn indicator_state(&self) -> PiIndicatorState {
        self.state.lock().unwrap().indicator()
    }

    fn is_busy(&self) -> bool {
        self.state.lock().unwrap().is_busy()
    }

    fn is_panel_open_and_active(&self) -> bool {
        let state = self.state.lock().unwrap();
        state.panel_open && !state.shutting_down
    }

    #[cfg(test)]
    fn child_pid(&self) -> Option<u32> {
        self.state
            .lock()
            .unwrap()
            .client
            .as_ref()
            .map(|c| c.pid())
    }

    fn on_close_requested(&self) -> CloseDecision {
        let mut state = self.state.lock().unwrap();
        let busy = state.is_busy();
        state.exit_gate.on_close_requested(busy)
    }

    fn on_exit_prompt_choice(&self, choice: Option<usize>) -> bool {
        let mut state = self.state.lock().unwrap();
        state.exit_gate.on_prompt_choice(choice)
    }

    fn shut_down(&self) {
        let _launch = self.launch_lock.lock().unwrap();
        self.figwright.reset();
        self.nav_tree_waiters.lock().unwrap().clear();
        let (client, candidate, pending_dialog) = {
            let mut state = self.state.lock().unwrap();
            state.shutting_down = true;
            state.prompt_dispatched = false;
            state.panel_open = false;
            state.unread_result = false;
            state.turn_user_aborted = false;
            state.client_epoch = 0;
            state.switch_epoch = state.switch_epoch.wrapping_add(1);
            state.workspace_switching = false;
            state.busy = false;
            state.sending = false;
            state.stopping = false;
            state.resetting = false;
            state.switching = false;
            state.status_initializing = false;
            state.status_loaded = false;
            state.hydrated_once = false;
            state.session_lookup.clear();
            state.pending_model_target = None;
            state.cancel_pending_send = false;
            state.buffering_turn = false;
            state.buffered_events.clear();
            state.current_assistant_id = None;
            state.status.set_usage(SubscriptionUsage::unavailable());
            state.reset_turn_image_state();
            state.generated_images.clear();
            let pending_dialog = state.pending_dialog_id.take();
            (
                state.client.take(),
                state.workspace_candidate.take(),
                pending_dialog,
            )
        };
        if let Some(dialog_id) = pending_dialog {
            if let Some(c) = client.as_ref().filter(|c| c.is_running()) {
                let _ = c.send_extension_ui_response(&dialog_id, None, true);
            }
        }
        self.sync_indicator();
        self.transport.invalidate_insert();
        self.transport.cleanup_drag();
        self.settled_cv.notify_all();
        for client in client.into_iter().chain(candidate) {
            client.shutdown();
        }
    }

    fn post_state(&self) {
        let event = self.state.lock().unwrap().state_event();
        self.transport.post(event);
    }

    fn dispatch_command(self: &Arc<Self>, env: Envelope) {
        match env.cmd.as_deref() {
            Some("ready") => {
                self.init_workspaces();
                let (initial_status, should_init) = {
                    let mut s = self.state.lock().unwrap();
                    if s.workspace_switching {
                        return;
                    }
                    let ws = current_workspace(&mut s);
                    apply_workspace_fields(&mut s.status, &ws);
                    let init = !s.status_loaded && !s.status_initializing && !s.workspace_switching;
                    if init {
                        s.status_initializing = true;
                    }
                    (s.status.clone(), init)
                };
                self.post_state();
                self.post_session_status(&initial_status);
                self.post_workspaces();
                let theme = self.transport.theme();
                self.transport.post(build_theme_event(&theme));
                if should_init {
                    self.spawn_status_refresh(true, None, true, true, false);
                }
            }
            Some("list_workspaces") => self.post_workspaces(),
            Some("switch_workspace" | "choose_workspace" | "create_workspace") => {
                self.handle_workspace_command(
                    env.request_id.unwrap_or_default(),
                    env.cmd.unwrap_or_default(),
                    env.key.unwrap_or_default(),
                    env.name.unwrap_or_default(),
                );
            }
            Some("list_commands") => self.list_commands(env.request_id.unwrap_or_default()),
            Some("compact") => self.handle_compact(
                env.request_id.unwrap_or_default(),
                env.text.unwrap_or_default(),
            ),
            Some("refresh_status") => {
                let include_models = env.include_models.unwrap_or(false);
                let request_id = env.request_id;
                self.spawn_status_refresh(include_models, request_id, false, false, false);
            }
            Some("set_model") => {
                let request_id = env.request_id.unwrap_or_default();
                let provider = env.provider.unwrap_or_default();
                let model_id = env.model_id.unwrap_or_default();
                self.handle_set_model_command(request_id, provider, model_id);
            }
            Some("set_thinking_level") => {
                let request_id = env.request_id.unwrap_or_default();
                let level = env.level.unwrap_or_default();
                self.handle_set_thinking_command(request_id, level);
            }
            Some("send") => {
                let request_id = env.request_id.unwrap_or_default();
                let text = env.text.unwrap_or_default();
                let images = env.images.unwrap_or_default();
                let files = env.files.unwrap_or_default();
                let image_thread = ImageThreadContext::from_envelope(
                    env.image_thread_id.as_deref(),
                    env.image_thread_path.as_deref(),
                    env.image_thread_turn,
                );
                self.handle_send_command(
                    request_id,
                    text,
                    images,
                    files,
                    image_thread,
                    env.selection_context,
                );
            }
            Some("steer") => {
                let request_id = env.request_id.unwrap_or_default();
                let text = env.text.unwrap_or_default();
                let images = env.images.unwrap_or_default();
                let files = env.files.unwrap_or_default();
                let image_thread = ImageThreadContext::from_envelope(
                    env.image_thread_id.as_deref(),
                    env.image_thread_path.as_deref(),
                    env.image_thread_turn,
                );
                self.handle_steer_command(
                    request_id,
                    text,
                    images,
                    files,
                    image_thread,
                    env.selection_context,
                );
            }
            Some("read_clipboard_files") => {
                let request_id = env.request_id.unwrap_or_default();
                self.handle_read_clipboard_files_command(request_id);
            }
            Some("pick_attachments") => {
                let request_id = env.request_id.unwrap_or_default();
                self.handle_pick_attachments_command(request_id);
            }
            Some("abort") => {
                let request_id = env.request_id.unwrap_or_default();
                self.handle_abort_command(request_id);
            }
            Some("hide_panel") => {
                self.transport.hide_panel();
            }
            Some("toggle_properties_panel") => {
                self.transport.toggle_properties_panel();
            }
            Some("get_selection") => {
                self.handle_get_selection_command(None);
            }
            Some("lock_canvas_selection") => {
                if let (Some(tab), Some(file_key)) = (env.tab_id, env.file_key) {
                    self.handle_get_selection_command(Some((tab, file_key)));
                }
            }
            Some("capture_selection_snapshot") => {
                let request_id = env.request_id.unwrap_or_default();
                self.handle_capture_selection_snapshot_command(
                    request_id,
                    env.tab_id,
                    env.file_key,
                    env.node_ids.unwrap_or_default(),
                    env.remaining_image_slots,
                );
            }
            Some("reveal_node") => {
                let request_id = env.request_id.unwrap_or_default();
                let node_id = env.node_id.unwrap_or_default();
                self.handle_reveal_node_command(request_id, node_id, env.file_key);
            }
            Some("new_session") => {
                let request_id = env.request_id.unwrap_or_default();
                self.handle_new_session_command(request_id);
            }
            Some("list_sessions") => {
                let request_id = env.request_id;
                self.handle_list_sessions_command(request_id);
            }
            Some("rename_session") => {
                let request_id = env.request_id.unwrap_or_default();
                let name = env.name.unwrap_or_default();
                self.handle_rename_session_command(request_id, name);
            }
            Some("pin_session") => {
                let request_id = env.request_id.unwrap_or_default();
                let key = env.key.unwrap_or_default();
                let pinned = env.pinned.unwrap_or(false);
                self.handle_pin_session_command(request_id, key, pinned);
            }
            Some("delete_session") => {
                let request_id = env.request_id.unwrap_or_default();
                let key = env.key.unwrap_or_default();
                self.handle_delete_session_command(request_id, key);
            }
            Some("list_mention_targets") => {
                let request_id = env.request_id.unwrap_or_default();
                let query = env.query.unwrap_or_default();
                self.handle_list_mention_targets_command(request_id, query);
            }
            Some("open_external_url") => {
                let request_id = env.request_id.unwrap_or_default();
                let url = env.url.unwrap_or_default();
                self.handle_open_external_url_command(request_id, url);
            }
            Some("export_text_file") => {
                let request_id = env.request_id.unwrap_or_default();
                let default_name = env.default_name.unwrap_or_default();
                let content = env.content.unwrap_or_default();
                self.handle_export_text_file_command(request_id, default_name, content);
            }
            Some("switch_session") => {
                let request_id = env.request_id.unwrap_or_default();
                let key = env.key.unwrap_or_default();
                self.handle_switch_session_command(request_id, key);
            }
            Some("regenerate_turn") => {
                let request_id = env.request_id.unwrap_or_default();
                let text = env.text.unwrap_or_default();
                self.handle_regenerate_turn_command(request_id, env.user_turn_index, text);
            }
            Some("edit_and_resend") => {
                let request_id = env.request_id.unwrap_or_default();
                let original_text = env.original_text.unwrap_or_default();
                let new_text = env.new_text.unwrap_or_default();
                self.handle_edit_and_resend_command(
                    request_id,
                    env.user_turn_index,
                    original_text,
                    new_text,
                );
            }
            Some("answer_question") => {
                let dialog_id = env.dialog_id.unwrap_or_default();
                let cancelled = env.cancelled.unwrap_or(false);
                self.handle_answer_question_command(dialog_id, env.value, cancelled);
            }
            Some("switch_branch") => {
                let request_id = env.request_id.unwrap_or_default();
                let target_leaf_id = env.target_leaf_id.unwrap_or_default();
                self.handle_switch_branch_command(request_id, target_leaf_id);
            }
            Some("fork_to_new_session") => {
                let request_id = env.request_id.unwrap_or_default();
                let text = env.text.unwrap_or_default();
                self.handle_fork_to_new_session_command(request_id, env.user_turn_index, text);
            }
            Some("copy_text") => {
                let request_id = env.request_id.unwrap_or_default();
                let text = env.text.unwrap_or_default();
                let ok = !text.is_empty()
                    && text.len() <= MAX_COPY_TEXT_BYTES
                    && self.transport.copy_text(&text);
                self.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "copy_result",
                    "requestId": request_id,
                    "ok": ok,
                }));
            }
            Some("propose_generated_insert") => {
                let request_id = env.request_id.unwrap_or_default();
                let image_id = env.image_id.unwrap_or(0);
                self.handle_propose_generated_insert(request_id, image_id);
            }
            Some("confirm_generated_insert") => {
                let request_id = env.request_id.unwrap_or_default();
                let image_id = env.image_id.unwrap_or(0);
                let ticket = env.ticket.unwrap_or(0);
                self.handle_confirm_generated_insert(request_id, image_id, ticket);
            }
            Some("cancel_generated_insert") => {
                if let Some(ticket) = env.ticket {
                    self.transport.cancel_generated_insert(ticket);
                }
            }
            Some("open_generated_original" | "save_generated_image") => {
                self.handle_original_action(
                    env.request_id.unwrap_or_default(),
                    env.image_id.unwrap_or(0),
                    env.cmd.as_deref() == Some("save_generated_image"),
                );
            }
            Some("prepare_continue_edit") => {
                self.handle_prepare_continue_edit(
                    env.request_id.unwrap_or_default(),
                    env.image_id.unwrap_or(0),
                );
            }
            Some("copy_generated_image") => {
                let request_id = env.request_id.unwrap_or_default();
                let image_id = env.image_id.unwrap_or(0);
                self.handle_copy_generated_image(request_id, image_id);
            }
            Some("copy_image_png") => {
                let request_id = env.request_id.unwrap_or_default();
                let data = env.data.unwrap_or_default();
                self.handle_copy_image_png(request_id, data);
            }
            Some("start_generated_image_drag") => {
                let image_id = env.image_id.unwrap_or(0);
                self.handle_start_generated_image_drag(image_id);
            }
            Some("start_image_drag") => {
                let data = env.data.unwrap_or_default();
                self.handle_start_image_drag(data);
            }
            _ => {}
        }
    }

    fn post_session_status(&self, status: &SessionStatusPayload) {
        self.transport.post(
            json!({
                "channel": CHANNEL,
                "event": "session_status",
                "status": status,
            }),
        );
    }

    fn spawn_status_refresh(
        self: &Arc<Self>,
        include_models: bool,
        request_id: Option<String>,
        silent: bool,
        hydrate_if_needed: bool,
        persist_last_session: bool,
    ) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let (workspace, client) = {
                let _launch = session.launch_lock.lock().unwrap();
                session.init_workspaces();
                let workspace = {
                    let mut s = session.state.lock().unwrap();
                    if s.workspace_switching && !hydrate_if_needed {
                        return;
                    }
                    current_workspace(&mut s)
                };
                (workspace, session.ensure_client_locked())
            };
            let client = match client {
                Ok(client) => client,
                Err(err) => {
                    let _events = session.rpc_events.lock().unwrap();
                    let status = {
                        let mut s = session.state.lock().unwrap();
                        if s.workspace.as_ref() != Some(&workspace) || s.shutting_down {
                            return;
                        }
                        s.status_initializing = false;
                        apply_workspace_fields(&mut s.status, &workspace);
                        s.status.clone()
                    };
                    session.post_session_status(&status);
                    if let Some(req_id) = request_id {
                        session.transport.post(json!({
                                "channel": CHANNEL,
                                "event": "refresh_result",
                                "requestId": req_id,
                                "ok": false,
                                "error": format!("Pi 不可用：{err}"),
                            }),
                        );
                    } else if !silent {
                        session.transport.post(json!({
                                "channel": CHANNEL,
                                "event": "status",
                                "text": format!("Pi 不可用：{err}"),
                                "isError": true,
                            }),
                        );
                    }
                    return;
                }
            };
            let apply_status = read_status(&client, &workspace, include_models);
            let messages = if hydrate_if_needed {
                client.get_messages(STATUS_TIMEOUT).ok()
            } else {
                None
            };
            let tree_snapshot = if messages.as_ref().is_some_and(|m| !m.is_empty()) {
                client.get_tree(STATUS_TIMEOUT).ok()
            } else {
                None
            };
            let _events = session.rpc_events.lock().unwrap();
            let (status, hydration) = {
                let mut state = session.state.lock().unwrap();
                // A slow status reply from the previous process must not overwrite the selected workspace
                if !state
                    .client
                    .as_ref()
                    .is_some_and(|active| Arc::ptr_eq(active, &client))
                {
                    return;
                }
                let status = apply_status(&mut state);
                let hydration = if hydrate_if_needed && !state.hydrated_once {
                    state.hydrated_once = true;
                    messages
                        .filter(|messages| {
                            !messages.is_empty() && state.turn_id == 0 && !state.is_busy()
                        })
                        .map(|messages| {
                            state.successful_turns_in_session =
                                state.successful_turns_in_session.max(1);
                            state.auto_title_attempted = true;
                            build_hydrated_event_with_tree(
                                &mut state,
                                &messages,
                                tree_snapshot.as_ref(),
                            )
                        })
                } else {
                    None
                };
                state.status_initializing = false;
                (status, hydration)
            };
            if persist_last_session {
                session.persist_current_session_file(status.session_file.as_deref());
            }
            session.post_state();
            session.post_session_status(&status);
            if let Some(payload) = hydration {
                session.transport.post(payload);
            }
            if let Some(req_id) = request_id {
                session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "refresh_result",
                        "requestId": req_id,
                        "ok": true,
                    }),
                );
            }
        });
    }

    fn init_workspaces(&self) {
        let Some(root) = self.transport.workspace_root() else {
            return;
        };
        let mut state = self.state.lock().unwrap();
        if state.workspaces.is_none() {
            let mut book = Workspaces::load(&root, resolve_workspace_root(None));
            let active = book.startup();
            if active.is_dir() {
                let _ = book.activate(&root, &active);
            }
            state.artifact_scope = Some(artifact::Scope::new(
                active.clone(),
                book.session_dir(&root, &active),
            ));
            state.workspace = Some(active);
            state.workspaces = Some((root, book));
        }
    }

    fn active_support_dir(&self) -> Result<PathBuf, String> {
        let state = self.state.lock().unwrap();
        if let (Some((root, book)), Some(path)) = (&state.workspaces, &state.workspace) {
            return Ok(book.session_dir(root, path));
        }
        self.transport.session_dir()
    }

    fn active_session_dir(&self) -> Result<PathBuf, String> {
        let state = self.state.lock().unwrap();
        if let (Some((root, book)), Some(path)) = (&state.workspaces, &state.workspace) {
            let support_dir = book.session_dir(root, path);
            return Ok(self
                .transport
                .session_dir_for_workspace(&support_dir, path));
        }
        self.transport.session_dir()
    }

    fn post_workspaces(&self) {
        let state = self.state.lock().unwrap();
        if let (Some((_, book)), Some(path)) = (&state.workspaces, &state.workspace) {
            self.transport.post(json!({
                "channel": CHANNEL, "event": "workspaces", "entries": book.entries(path),
            }));
        }
    }

    fn handle_workspace_command(
        self: &Arc<Self>,
        request_id: String,
        cmd: String,
        key: String,
        name: String,
    ) {
        self.init_workspaces();
        {
            let mut state = self.state.lock().unwrap();
            if state.is_busy() || state.shutting_down {
                self.post_maintenance_result(
                    "workspace_result",
                    &request_id,
                    Err("只能在空闲时切换项目工作区。".into()),
                );
                return;
            }
            state.workspace_switching = true;
        }
        self.post_state();
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let result = session.switch_workspace(&cmd, &key, &name);
            let candidate = session.state.lock().unwrap().workspace_candidate.take();
            if let Some(candidate) = candidate {
                candidate.shutdown();
            }
            session.state.lock().unwrap().workspace_switching = false;
            session.post_maintenance_result("workspace_result", &request_id, result);
            session.post_state();
        });
    }

    fn switch_workspace(
        self: &Arc<Self>,
        cmd: &str,
        key: &str,
        name: &str,
    ) -> Result<Value, String> {
        let (root, mut book, current) = {
            let state = self.state.lock().unwrap();
            let (root, book) = state.workspaces.clone().ok_or("工作区记录不可用。")?;
            let current = state.workspace.clone().ok_or("当前工作区不可用。")?;
            (root, book, current)
        };
        let target = if cmd == "switch_workspace" {
            book.resolve(key)?
        } else {
            let create = cmd == "create_workspace";
            let Some(picked) = self.transport.pick_workspace_folder(&current, create) else {
                return Ok(json!({ "cancelled": true }));
            };
            if self.state.lock().unwrap().shutting_down {
                return Err("Pi 面板正在退出。".into());
            }
            if create {
                create_folder(&picked, name)?
            } else {
                folder(&picked)?
            }
        };
        if target == current {
            return Ok(json!({}));
        }

        let (client, sink) = {
            let _launch = self.launch_lock.lock().unwrap();
            if self.state.lock().unwrap().shutting_down {
                return Err("Pi 面板正在退出。".into());
            }
            let support_dir = book.session_dir(&root, &target);
            let session_dir = self
                .transport
                .session_dir_for_workspace(&support_dir, &target);
            let launch = self.transport.resolve_workspace_launch(
                session_dir,
                support_dir,
                target.clone(),
            )?;
            let sink = self.new_rpc_sink();
            let client = Arc::new(PiRpcClient::start(&launch, sink.clone())?);
            self.state.lock().unwrap().workspace_candidate = Some(client.clone());
            (client, sink)
        };
        // Validate and read the candidate before publishing any part of the new workspace
        client.get_state(STATUS_TIMEOUT)?;
        let messages = client.get_messages(STATUS_TIMEOUT)?;
        let tree_snapshot = if !messages.is_empty() {
            client.get_tree(STATUS_TIMEOUT).ok()
        } else {
            None
        };
        let candidate = Mutex::new(ChatState::default());
        let status = refresh_status_with_client(&candidate, &client, &target, true);

        let previous = {
            let _launch = self.launch_lock.lock().unwrap();
            let _events = self.rpc_events.lock().unwrap();
            if self.state.lock().unwrap().shutting_down || !client.is_running() {
                return Err("目标工作区的 Pi 已退出，未切换。".into());
            }
            book.activate(&root, &target)?;
            self.figwright.reset();
            let (previous, hydration, status) = {
                let mut state = self.state.lock().unwrap();
                let previous = state.client.replace(client);
                state.workspace_candidate = None;
                state.client_epoch = sink.epoch;
                state.artifact_scope = Some(artifact::Scope::new(
                    target.clone(),
                    book.session_dir(&root, &target),
                ));
                state.workspaces = Some((root, book));
                state.workspace = Some(target);
                state.status_loaded = true;
                state.hydrated_once = true;
                state.status_initializing = false;
                state.session_lookup.clear();
                state.current_assistant_id = None;
                state.last_assistant_id = None;
                state.terminal_dialog_cancelled = false;
                state.reset_turn_image_state();
                state.reset_session_title_state();
                if !messages.is_empty() {
                    state.successful_turns_in_session = 1;
                    state.auto_title_attempted = true;
                }
                state.generated_images.clear();
                let old_revision = state.status.usage_revision;
                state.status = status;
                state.status.usage_revision = old_revision + 1;
                let hydration =
                    build_hydrated_event_with_tree(&mut state, &messages, tree_snapshot.as_ref());
                (previous, hydration, state.status.clone())
            };
            self.transport.invalidate_insert();
            let status = sink
                .startup_usage
                .lock()
                .unwrap()
                .take()
                .and_then(|usage| apply_usage_event(&self.state, usage))
                .unwrap_or(status);
            self.post_session_status(&status);
            self.post_workspaces();
            self.transport.post(hydration);
            previous
        };
        if let Some(client) = previous {
            client.shutdown();
        }
        Ok(json!({}))
    }

    fn list_commands(self: &Arc<Self>, request_id: String) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let result = session.ensure_client().and_then(|client| {
                let result = client.request("get_commands", Default::default(), STATUS_TIMEOUT)?;
                if !result.success {
                    return Err(result.error.unwrap_or_else(|| "无法获取 Pi 指令。".into()));
                }
                let commands = result.data.as_ref().and_then(|d| d.get("commands")).and_then(Value::as_array)
                    .ok_or("Pi 没有返回指令列表。")?;
                let entries: Vec<_> = commands.iter().filter_map(|cmd| {
                    let name = cmd.get("name")?.as_str()?;
                    let source = cmd.get("source")?.as_str()?;
                    if name.is_empty() || name.contains(char::is_whitespace)
                        || !matches!(source, "skill" | "prompt" | "extension") {
                        return None;
                    }
                    let project = cmd.pointer("/sourceInfo/scope").and_then(Value::as_str) == Some("project");
                    Some(json!({
                        "name": name,
                        "source": source,
                        "scope": if project { "project" } else { "global" },
                        "description": cmd.get("description").and_then(Value::as_str).map(|s| truncate_chars(s, 240)),
                    }))
                }).collect();
                Ok(json!({ "commands": entries }))
            });
            session.post_maintenance_result("commands_list", &request_id, result);
        });
    }

    fn begin_maintenance(&self) -> bool {
        {
            let mut state = self.state.lock().unwrap();
            if state.is_busy() || state.shutting_down {
                return false;
            }
            state.resetting = true;
        }
        self.post_state();
        true
    }

    fn post_maintenance_result(
        &self,
        event: &str,
        request_id: &str,
        result: Result<Value, String>,
    ) {
        let mut payload = match result {
            Ok(data) => data,
            Err(error) => json!({ "error": error }),
        };
        payload["ok"] = json!(payload.get("error").is_none());
        payload["channel"] = json!(CHANNEL);
        payload["event"] = json!(event);
        payload["requestId"] = json!(request_id);
        self.transport.post(payload);
    }

    fn finish_maintenance(&self, event: &str, request_id: &str, result: Result<Value, String>) {
        self.state.lock().unwrap().resetting = false;
        self.post_maintenance_result(event, request_id, result);
        self.post_state();
    }

    fn handle_compact(self: &Arc<Self>, request_id: String, instructions: String) {
        if !self.begin_maintenance() {
            self.post_maintenance_result(
                "compact_result",
                &request_id,
                Err("只能在空闲时压缩会话上下文。".into()),
            );
            return;
        }
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let client = session.ensure_client();
            let result = client.and_then(|client| {
                let mut payload = serde_json::Map::new();
                if !instructions.trim().is_empty() {
                    payload.insert("customInstructions".into(), json!(instructions));
                }
                let result = client.request("compact", payload, Duration::from_secs(180))?;
                if !result.success {
                    return Err(result
                        .error
                        .unwrap_or_else(|| "Pi 拒绝了上下文压缩。".into()));
                }
                Ok(extract_compaction_fields(result.data.as_ref()))
            });
            let compaction_event = result
                .as_ref()
                .ok()
                .map(|fields| build_compaction_event(fields, false));
            let refresh = result.is_ok();
            session.finish_maintenance("compact_result", &request_id, result);
            if let Some(event) = compaction_event {
                session.transport.post(event);
            }
            if refresh {
                session.spawn_status_refresh(false, None, true, false, true);
            }
        });
    }

    fn persist_current_session_file(&self, session_file: Option<&str>) {
        let Some(sf) = session_file.map(str::trim).filter(|s| !s.is_empty()) else {
            return;
        };
        if let (Ok(session_dir), Ok(support_dir)) =
            (self.active_session_dir(), self.active_support_dir())
        {
            let _ = save_last_session_in(&session_dir, &support_dir, Path::new(sf));
        }
    }

    fn post_sessions_list(&self, request_id: Option<&str>) {
        let workspace = self.state.lock().unwrap().workspace.clone();
        let Ok(session_dir) = self.active_session_dir() else {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "sessions_list",
                "requestId": request_id,
                "ok": false,
                "error": "无法访问 Pi 会话目录。",
                "sessions": [],
            }));
            return;
        };
        let items = list_sessions_in_dir(&session_dir);
        let pinned_set: HashSet<String> = self
            .active_support_dir()
            .ok()
            .map(|dir| load_sessions_meta(&dir).pinned.into_iter().collect())
            .unwrap_or_default();
        let mut items = items;
        sort_sessions_with_pins(&mut items, &pinned_set);
        let _events = self.rpc_events.lock().unwrap();
        let (current_file_name, current_session_id) = {
            let mut state = self.state.lock().unwrap();
            if state.workspace != workspace {
                return;
            }
            state.session_lookup.clear();
            for item in &items {
                state
                    .session_lookup
                    .insert(item.file_name.clone(), item.path.clone());
            }
            let file_name = state
                .status
                .session_file
                .as_deref()
                .and_then(|p| Path::new(p).file_name())
                .and_then(|n| n.to_str())
                .map(str::to_string);
            (file_name, state.status.session_id.clone())
        };
        let sessions: Vec<Value> = items
            .into_iter()
            .map(|item| {
                let is_current = match (&current_file_name, &current_session_id) {
                    (Some(cur_file), _) => cur_file.eq_ignore_ascii_case(&item.file_name),
                    (None, Some(cur_id)) => cur_id == &item.id,
                    (None, None) => false,
                };
                let is_pinned = pinned_set.contains(&item.file_name);
                json!({
                    "key": item.file_name,
                    "id": item.id,
                    "name": item.name,
                    "preview": item.preview,
                    "messageCount": item.message_count,
                    "updatedAtMs": item.updated_at_ms,
                    "isCurrent": is_current,
                    "pinned": is_pinned,
                })
            })
            .collect();
        self.transport.post(json!({
            "channel": CHANNEL,
            "event": "sessions_list",
            "requestId": request_id,
            "ok": true,
            "currentSessionFile": current_file_name,
            "currentSessionId": current_session_id,
            "sessions": sessions,
        }));
    }

    fn handle_list_sessions_command(self: &Arc<Self>, request_id: Option<String>) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            session.post_sessions_list(request_id.as_deref());
        });
    }

    fn handle_rename_session_command(self: &Arc<Self>, request_id: String, raw_name: String) {
        let cleaned = raw_name
            .replace(['\r', '\n'], " ")
            .trim()
            .to_string();
        if cleaned.is_empty() {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "rename_session_result",
                "requestId": request_id,
                "ok": false,
                "error": "会话名称不能为空。",
            }));
            return;
        }
        if cleaned.chars().count() > 120 {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "rename_session_result",
                "requestId": request_id,
                "ok": false,
                "error": "会话名称不能超过 120 个字符。",
            }));
            return;
        }
        if !self.begin_maintenance() {
            self.post_maintenance_result(
                "rename_session_result",
                &request_id,
                Err("任务运行中，暂时不能重命名会话。".into()),
            );
            return;
        }
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let result = session
                .ensure_client()
                .and_then(|client| client.set_session_name(&cleaned, STATUS_TIMEOUT));
            let result = match result {
                Ok(()) => {
                    let status = {
                        let mut state = session.state.lock().unwrap();
                        state.status.session_name = Some(cleaned.clone());
                        state.manual_session_name = true;
                        state.auto_title_attempted = true;
                        state.status.clone()
                    };
                    session.persist_current_session_file(status.session_file.as_deref());
                    session.post_session_status(&status);
                    Ok(json!({ "name": cleaned }))
                }
                Err(err) => Err(format!("重命名会话失败：{err}")),
            };
            session.finish_maintenance("rename_session_result", &request_id, result);
        });
    }

    fn handle_pin_session_command(self: &Arc<Self>, request_id: String, key: String, pinned: bool) {
        let key = key.trim().to_string();
        if !is_safe_session_file_name(&key) {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "pin_session_result",
                "requestId": request_id,
                "ok": false,
                "key": key,
                "pinned": pinned,
                "error": "无效的历史会话标识",
            }));
            return;
        }
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let support_dir = match session.active_support_dir() {
                Ok(dir) => dir,
                Err(err) => {
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "pin_session_result",
                        "requestId": request_id,
                        "ok": false,
                        "key": key,
                        "pinned": pinned,
                        "error": format!("无法访问会话配置目录：{err}"),
                    }));
                    return;
                }
            };
            match set_session_pinned(&support_dir, &key, pinned) {
                Ok(_) => {
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "pin_session_result",
                        "requestId": request_id,
                        "ok": true,
                        "key": key,
                        "pinned": pinned,
                    }));
                    session.post_sessions_list(None);
                }
                Err(err) => {
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "pin_session_result",
                        "requestId": request_id,
                        "ok": false,
                        "key": key,
                        "pinned": pinned,
                        "error": err,
                    }));
                }
            }
        });
    }

    fn handle_delete_session_command(self: &Arc<Self>, request_id: String, key: String) {
        let key = key.trim().to_string();
        if !is_safe_session_file_name(&key) {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "delete_session_result",
                "requestId": request_id,
                "ok": false,
                "key": key,
                "wasCurrent": false,
                "error": "无效的历史会话标识",
            }));
            return;
        }
        let (was_current, client) = {
            let mut state = self.state.lock().unwrap();
            let current_file = state
                .status
                .session_file
                .as_deref()
                .and_then(|p| Path::new(p).file_name())
                .and_then(|n| n.to_str());
            let is_current = current_file.is_some_and(|cur| cur.eq_ignore_ascii_case(&key));
            if is_current {
                if state.is_busy() {
                    self.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "delete_session_result",
                        "requestId": request_id,
                        "ok": false,
                        "key": key,
                        "wasCurrent": true,
                        "error": "当前有任务正在运行，请先停止后再删除当前会话",
                    }));
                    return;
                }
                state.resetting = true;
            }
            (is_current, state.client.clone())
        };
        if was_current {
            self.post_state();
        }

        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let session_dir = match session.active_session_dir() {
                Ok(dir) => dir,
                Err(err) => {
                    if was_current {
                        let state_ev = {
                            let mut state = session.state.lock().unwrap();
                            state.resetting = false;
                            state.state_event()
                        };
                        session.transport.post(state_ev);
                    }
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "delete_session_result",
                        "requestId": request_id,
                        "ok": false,
                        "key": key,
                        "wasCurrent": was_current,
                        "error": format!("无法访问会话目录：{err}"),
                    }));
                    return;
                }
            };
            let support_dir = session.active_support_dir().ok();
            let target_path = session_dir.join(&key);

            if was_current {
                if let Some(client) = client.filter(|c| c.is_running()) {
                    session.cancel_pending_dialog(Some(&client));
                    match client.new_session(NEW_SESSION_TIMEOUT) {
                        Ok(NewSessionOutcome::Reset) => {}
                        Ok(NewSessionOutcome::Cancelled) => {
                            let state_ev = {
                                let mut state = session.state.lock().unwrap();
                                state.resetting = false;
                                state.state_event()
                            };
                            session.transport.post(json!({
                                "channel": CHANNEL,
                                "event": "delete_session_result",
                                "requestId": request_id,
                                "ok": false,
                                "key": key,
                                "wasCurrent": true,
                                "error": "重置当前会话已取消，未能删除会话",
                            }));
                            session.transport.post(state_ev);
                            return;
                        }
                        Err(err) => {
                            let state_ev = {
                                let mut state = session.state.lock().unwrap();
                                state.resetting = false;
                                state.state_event()
                            };
                            session.transport.post(json!({
                                "channel": CHANNEL,
                                "event": "delete_session_result",
                                "requestId": request_id,
                                "ok": false,
                                "key": key,
                                "wasCurrent": true,
                                "error": format!("重置当前会话失败：{err}"),
                            }));
                            session.transport.post(state_ev);
                            return;
                        }
                    }
                }
                if target_path.exists() {
                    if let Err(err) = std::fs::remove_file(&target_path) {
                        let state_ev = {
                            let mut state = session.state.lock().unwrap();
                            state.resetting = false;
                            state.state_event()
                        };
                        session.transport.post(json!({
                            "channel": CHANNEL,
                            "event": "delete_session_result",
                            "requestId": request_id,
                            "ok": false,
                            "key": key,
                            "wasCurrent": true,
                            "error": format!("删除会话文件失败：{err}"),
                        }));
                        session.transport.post(state_ev);
                        return;
                    }
                }
                if let Some(dir) = support_dir.as_deref() {
                    remove_session_from_meta(dir, &key);
                }
                session.figwright.reset();
                let state_ev = {
                    let mut state = session.state.lock().unwrap();
                    state.resetting = false;
                    state.switch_epoch = state.switch_epoch.wrapping_add(1);
                    state.current_assistant_id = None;
                    state.last_assistant_id = None;
                    state.buffering_turn = false;
                    state.buffered_events.clear();
                    state.pending_model_target = None;
                    state.status.session_name = None;
                    state.status.set_usage(SubscriptionUsage::unavailable());
                    state.session_lookup.remove(&key);
                    state.reset_turn_image_state();
                    state.reset_session_title_state();
                    state.generated_images.clear();
                    state.state_event()
                };
                session.transport.invalidate_insert();
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "new_session_result",
                    "requestId": "",
                    "ok": true,
                    "cancelled": false,
                }));
                session.transport.post(state_ev);
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "delete_session_result",
                    "requestId": request_id,
                    "ok": true,
                    "key": key,
                    "wasCurrent": true,
                }));
                session.spawn_status_refresh(false, None, true, false, false);
                session.post_sessions_list(None);
                return;
            }

            if !target_path.is_file() {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "delete_session_result",
                    "requestId": request_id,
                    "ok": false,
                    "key": key,
                    "wasCurrent": false,
                    "error": "未找到目标历史会话",
                }));
                return;
            }
            if let Err(err) = std::fs::remove_file(&target_path) {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "delete_session_result",
                    "requestId": request_id,
                    "ok": false,
                    "key": key,
                    "wasCurrent": false,
                    "error": format!("删除会话文件失败：{err}"),
                }));
                return;
            }
            if let Some(dir) = support_dir.as_deref() {
                remove_session_from_meta(dir, &key);
            }
            session.state.lock().unwrap().session_lookup.remove(&key);
            session.transport.post(json!({
                "channel": CHANNEL,
                "event": "delete_session_result",
                "requestId": request_id,
                "ok": true,
                "key": key,
                "wasCurrent": false,
            }));
            session.post_sessions_list(None);
        });
    }

    fn handle_list_mention_targets_command(self: &Arc<Self>, request_id: String, query: String) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            session.init_workspaces();
            let workspace = session.state.lock().unwrap().workspace.clone();
            let workspace = workspace.filter(|path| path.is_dir());
            let needle = query.trim().to_ascii_lowercase();
            let files = workspace
                .as_deref()
                .map(|root| collect_workspace_mention_files(root, &needle))
                .unwrap_or_default();
            session.transport.post(json!({
                "channel": CHANNEL,
                "event": "mention_targets_result",
                "requestId": request_id,
                "ok": true,
                "workspaceSelected": workspace.is_some(),
                "files": files,
            }));
        });
    }

    fn handle_open_external_url_command(&self, request_id: String, url: String) {
        let validated = match validate_external_https_url(&url) {
            Ok(valid) => valid,
            Err(err) => {
                self.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "open_external_url_result",
                    "requestId": request_id,
                    "ok": false,
                    "error": err,
                }));
                return;
            }
        };
        if self.transport.open_external_url(&validated) {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "open_external_url_result",
                "requestId": request_id,
                "ok": true,
            }));
        } else {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "open_external_url_result",
                "requestId": request_id,
                "ok": false,
                "error": "无法打开外部链接",
            }));
        }
    }

    fn handle_export_text_file_command(
        self: &Arc<Self>,
        request_id: String,
        default_name: String,
        content: String,
    ) {
        if content.len() > MAX_EXPORT_TEXT_BYTES {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "export_text_result",
                "requestId": request_id,
                "ok": false,
                "cancelled": false,
                "error": "导出内容超过 4 MiB 限制",
            }));
            return;
        }
        let file_name = sanitize_export_file_name(&default_name);
        let session = Arc::clone(self);
        std::thread::spawn(move || match session.transport.save_text_file(&file_name, &content) {
            Ok(Some(path)) => {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "export_text_result",
                    "requestId": request_id,
                    "ok": true,
                    "cancelled": false,
                    "path": path.to_string_lossy(),
                }));
            }
            Ok(None) => {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "export_text_result",
                    "requestId": request_id,
                    "ok": true,
                    "cancelled": true,
                }));
            }
            Err(err) => {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "export_text_result",
                    "requestId": request_id,
                    "ok": false,
                    "cancelled": false,
                    "error": err,
                }));
            }
        });
    }

    fn resolve_session_key(&self, key: &str) -> Result<PathBuf, String> {
        if !is_safe_session_file_name(key) {
            return Err("无效的历史会话标识。".to_string());
        }
        if let Some(path) = self.state.lock().unwrap().session_lookup.get(key).cloned() {
            return Ok(path);
        }
        let session_dir = self.active_session_dir()?;
        let items = list_sessions_in_dir(&session_dir);
        let mut state = self.state.lock().unwrap();
        state.session_lookup.clear();
        for item in &items {
            state
                .session_lookup
                .insert(item.file_name.clone(), item.path.clone());
        }
        state
            .session_lookup
            .get(key)
            .cloned()
            .ok_or_else(|| "未找到目标历史会话。".to_string())
    }

    fn handle_switch_session_command(self: &Arc<Self>, request_id: String, key: String) {
        let key = key.trim().to_string();
        if self.state.lock().unwrap().is_busy() {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "switch_session_result",
                "requestId": request_id,
                "ok": false,
                "cancelled": false,
                "error": "当前有任务正在运行，请先停止后再切换会话。",
            }));
            return;
        }
        let target_path = match self.resolve_session_key(&key) {
            Ok(path) => path,
            Err(err) => {
                self.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "switch_session_result",
                    "requestId": request_id,
                    "ok": false,
                    "cancelled": false,
                    "error": err,
                }));
                return;
            }
        };
        {
            let mut state = self.state.lock().unwrap();
            if state.is_busy() {
                self.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "switch_session_result",
                    "requestId": request_id,
                    "ok": false,
                    "cancelled": false,
                    "error": "当前有任务正在运行，请先停止后再切换会话。",
                }));
                return;
            }
            state.switching = true;
        }
        self.post_state();

        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let workspace = {
                let mut s = session.state.lock().unwrap();
                current_workspace(&mut s)
            };
            let client = match session.ensure_client() {
                Ok(client) => client,
                Err(err) => {
                    let state_ev = {
                        let mut state = session.state.lock().unwrap();
                        state.switching = false;
                        state.state_event()
                    };
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "switch_session_result",
                        "requestId": request_id,
                        "ok": false,
                        "cancelled": false,
                        "error": format!("Pi 不可用：{err}"),
                    }));
                    session.transport.post(state_ev);
                    return;
                }
            };

            session.cancel_pending_dialog(Some(&client));
            match client.switch_session(&target_path, NEW_SESSION_TIMEOUT) {
                Ok(SwitchSessionOutcome::Switched) => {
                    session.figwright.reset();
                    let session_meta = read_session_list_item(&target_path);
                    let target_file_str = target_path.to_string_lossy().into_owned();
                    let (expected_client_epoch, expected_switch_epoch) = {
                        let mut state = session.state.lock().unwrap();
                        state.switch_epoch = state.switch_epoch.wrapping_add(1);
                        state.current_assistant_id = None;
                        state.last_assistant_id = None;
                        state.buffering_turn = false;
                        state.buffered_events.clear();
                        state.pending_model_target = None;
                        state.status.session_file = Some(target_file_str.clone());
                        if let Some(meta) = &session_meta {
                            state.status.session_id = Some(meta.id.clone());
                            state.status.session_name = meta.name.clone();
                        } else {
                            state.status.session_name = None;
                        }
                        state.status.set_usage(SubscriptionUsage::unavailable());
                        state.reset_turn_image_state();
                        state.reset_session_title_state();
                        state.generated_images.clear();
                        state.hydrated_once = true;
                        (state.client_epoch, state.switch_epoch)
                    };
                    session.transport.invalidate_insert();
                    if let (Ok(session_dir), Ok(support_dir)) =
                        (session.active_session_dir(), session.active_support_dir())
                    {
                        let _ = save_last_session_in(&session_dir, &support_dir, &target_path);
                    }

                    // Hydrate directly from local .jsonl without blocking on RPC get_messages/get_tree
                    let local_hydrated = load_session_from_jsonl(&target_path)
                        .filter(|(msgs, _)| !msgs.is_empty());
                    let hydrated_payload = if let Some((messages, tree_snapshot)) = local_hydrated {
                        let mut state = session.state.lock().unwrap();
                        state.successful_turns_in_session =
                            state.successful_turns_in_session.max(1);
                        state.auto_title_attempted = true;
                        Some(build_hydrated_event_with_tree(
                            &mut state,
                            &messages,
                            Some(&tree_snapshot),
                        ))
                    } else if let Ok(messages) = client.get_messages(STATUS_TIMEOUT) {
                        let tree_snapshot = client.get_tree(STATUS_TIMEOUT).ok();
                        let mut state = session.state.lock().unwrap();
                        if !messages.is_empty() {
                            state.successful_turns_in_session =
                                state.successful_turns_in_session.max(1);
                            state.auto_title_attempted = true;
                        }
                        Some(build_hydrated_event_with_tree(
                            &mut state,
                            &messages,
                            tree_snapshot.as_ref(),
                        ))
                    } else {
                        None
                    };

                    let state_ev = {
                        let mut state = session.state.lock().unwrap();
                        state.switching = false;
                        state.state_event()
                    };
                    if let Some(payload) = hydrated_payload {
                        session.transport.post(payload);
                    }
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "switch_session_result",
                        "requestId": request_id,
                        "ok": true,
                        "cancelled": false,
                    }));
                    session.transport.post(state_ev);

                    // Refresh RPC status and sessions list in the background after unlocking the UI
                    let bg_session = Arc::clone(&session);
                    let bg_client = Arc::clone(&client);
                    let _ = std::thread::Builder::new()
                        .name("pi-switch-refresh".into())
                        .spawn(move || {
                            let is_current = || {
                                let state = bg_session.state.lock().unwrap();
                                !state.shutting_down
                                    && state.client_epoch == expected_client_epoch
                                    && state.switch_epoch == expected_switch_epoch
                                    && state.status.session_file.as_deref()
                                        == Some(target_file_str.as_str())
                            };
                            if !is_current() {
                                return;
                            }
                            let apply = read_status(&bg_client, &workspace, false);
                            let status = {
                                let mut state = bg_session.state.lock().unwrap();
                                if state.shutting_down
                                    || state.client_epoch != expected_client_epoch
                                    || state.switch_epoch != expected_switch_epoch
                                    || state.status.session_file.as_deref()
                                        != Some(target_file_str.as_str())
                                {
                                    return;
                                }
                                apply(&mut state)
                            };
                            bg_session.post_session_status(&status);
                            if is_current() {
                                bg_session.post_sessions_list(None);
                            }
                        });
                }
                Ok(SwitchSessionOutcome::Cancelled) => {
                    let state_ev = {
                        let mut state = session.state.lock().unwrap();
                        state.switching = false;
                        state.state_event()
                    };
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "switch_session_result",
                        "requestId": request_id,
                        "ok": false,
                        "cancelled": true,
                        "error": "切换会话已取消，当前对话已保留。",
                    }));
                    session.transport.post(state_ev);
                }
                Err(err) => {
                    let state_ev = {
                        let mut state = session.state.lock().unwrap();
                        state.switching = false;
                        state.state_event()
                    };
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "switch_session_result",
                        "requestId": request_id,
                        "ok": false,
                        "cancelled": false,
                        "error": format!("切换会话失败：{err}"),
                    }));
                    session.transport.post(state_ev);
                }
            }
        });
    }

    fn hydrate_switched_session(&self, client: &PiRpcClient) {
        let Ok(messages) = client.get_messages(STATUS_TIMEOUT) else {
            return;
        };
        let tree_snapshot = client.get_tree(STATUS_TIMEOUT).ok();
        let payload = {
            let mut state = self.state.lock().unwrap();
            if !messages.is_empty() {
                state.successful_turns_in_session = state.successful_turns_in_session.max(1);
                state.auto_title_attempted = true;
            }
            build_hydrated_event_with_tree(&mut state, &messages, tree_snapshot.as_ref())
        };
        self.transport.post(payload);
    }

    fn cancel_pending_dialog(&self, client: Option<&PiRpcClient>) {
        let dialog_id = {
            let mut state = self.state.lock().unwrap();
            state.pending_dialog_id.take()
        };
        let Some(dialog_id) = dialog_id else {
            return;
        };
        if let Some(c) = client.filter(|c| c.is_running()) {
            let _ = c.send_extension_ui_response(&dialog_id, None, true);
        }
        self.transport.post(json!({
            "channel": CHANNEL,
            "event": "question_answered",
            "dialogId": dialog_id,
            "ok": true,
            "cancelled": true,
        }));
    }

    fn handle_answer_question_command(
        self: &Arc<Self>,
        dialog_id: String,
        value: Option<String>,
        cancelled: bool,
    ) {
        let trimmed = dialog_id.trim().to_string();
        if trimmed.is_empty() {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "question_answered",
                "dialogId": dialog_id,
                "ok": false,
                "cancelled": cancelled,
            }));
            return;
        }
        let (client, matched) = {
            let mut state = self.state.lock().unwrap();
            let matched = state.pending_dialog_id.as_deref() == Some(trimmed.as_str());
            if matched {
                state.pending_dialog_id = None;
            }
            (state.client.clone(), matched)
        };
        let ok = if matched {
            client
                .as_ref()
                .filter(|c| c.is_running())
                .is_some_and(|c| c.send_extension_ui_response(&trimmed, value, cancelled).is_ok())
        } else {
            false
        };
        self.transport.post(json!({
            "channel": CHANNEL,
            "event": "question_answered",
            "dialogId": trimmed,
            "ok": ok,
            "cancelled": cancelled,
        }));
    }

    fn navigate_tree(
        &self,
        client: &PiRpcClient,
        target_id: &str,
        timeout: Duration,
    ) -> Result<NavTreeAck, String> {
        let target = target_id.trim();
        if target.is_empty() {
            return Err("目标分支节点 ID 不能为空".to_string());
        }
        let nav_id = format!(
            "nav-{}",
            self.next_nav_seq.fetch_add(1, Ordering::Relaxed) + 1
        );
        let (tx, rx) = mpsc::channel();
        self.nav_tree_waiters
            .lock()
            .unwrap()
            .insert(nav_id.clone(), tx);

        let args = json!({
            "requestId": nav_id,
            "targetId": target,
        });
        let cmd = format!("/pigma-nav-tree {args}");
        if let Err(err) = client.send_prompt(&cmd, &[], timeout) {
            self.nav_tree_waiters.lock().unwrap().remove(&nav_id);
            return Err(err);
        }

        let ack = match rx.recv_timeout(timeout) {
            Ok(ack) => ack,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.nav_tree_waiters.lock().unwrap().remove(&nav_id);
                return Err("会话树分支切换超时".to_string());
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                self.nav_tree_waiters.lock().unwrap().remove(&nav_id);
                return Err("会话树分支切换已中断".to_string());
            }
        };

        if !ack.ok || ack.cancelled {
            let err = ack.error.unwrap_or_else(|| {
                if ack.cancelled {
                    "会话树分支切换已取消".to_string()
                } else {
                    "会话树分支切换失败".to_string()
                }
            });
            return Err(err);
        }
        Ok(ack)
    }

    fn handle_switch_branch_command(
        self: &Arc<Self>,
        request_id: String,
        target_leaf_id: String,
    ) {
        let target = target_leaf_id.trim().to_string();
        if target.is_empty() {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "switch_branch_result",
                "requestId": request_id,
                "ok": false,
                "error": "目标分支节点不能为空",
            }));
            return;
        }
        {
            let mut state = self.state.lock().unwrap();
            if state.is_busy() || state.shutting_down {
                self.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "switch_branch_result",
                    "requestId": request_id,
                    "ok": false,
                    "error": "任务运行中，暂时无法切换分支",
                }));
                return;
            }
            state.switching = true;
            self.transport.post(state.state_event());
        }

        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let workspace = {
                let mut s = session.state.lock().unwrap();
                current_workspace(&mut s)
            };
            let fail = |msg: String| {
                let state_ev = {
                    let mut state = session.state.lock().unwrap();
                    state.switching = false;
                    state.state_event()
                };
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "switch_branch_result",
                    "requestId": request_id,
                    "ok": false,
                    "error": msg,
                }));
                session.transport.post(state_ev);
            };

            let client = match session.ensure_client() {
                Ok(client) => client,
                Err(err) => {
                    fail(format!("Pi 不可用：{err}"));
                    return;
                }
            };

            session.cancel_pending_dialog(Some(&client));
            if let Err(err) = session.navigate_tree(&client, &target, NEW_SESSION_TIMEOUT) {
                fail(err);
                return;
            }

            session.figwright.reset();
            {
                let mut state = session.state.lock().unwrap();
                state.current_assistant_id = None;
                state.last_assistant_id = None;
                state.buffering_turn = false;
                state.buffered_events.clear();
                state.pending_model_target = None;
                state.reset_turn_image_state();
                state.reset_session_title_state();
                state.generated_images.clear();
                state.hydrated_once = true;
            }
            session.transport.invalidate_insert();

            let status = refresh_status_with_client(&session.state, &client, &workspace, false);
            session.hydrate_switched_session(&client);
            let state_ev = {
                let mut state = session.state.lock().unwrap();
                state.switching = false;
                state.state_event()
            };
            session.post_session_status(&status);
            session.transport.post(json!({
                "channel": CHANNEL,
                "event": "switch_branch_result",
                "requestId": request_id,
                "ok": true,
            }));
            session.transport.post(state_ev);
        });
    }

    fn handle_fork_to_new_session_command(
        self: &Arc<Self>,
        request_id: String,
        user_turn_index: Option<usize>,
        expected_text: String,
    ) {
        self.execute_fork_and_resend(
            request_id,
            "fork_to_new_session",
            user_turn_index,
            expected_text,
            None,
            true,
        );
    }

    fn post_fork_action_result(
        &self,
        request_id: &str,
        action: &str,
        ok: bool,
        fallback: bool,
        text: &str,
        error: Option<&str>,
    ) {
        self.transport.post(json!({
            "channel": CHANNEL,
            "event": "fork_action_result",
            "requestId": request_id,
            "action": action,
            "ok": ok,
            "fallback": fallback,
            "text": text,
            "error": error,
        }));
    }

    fn handle_regenerate_turn_command(
        self: &Arc<Self>,
        request_id: String,
        user_turn_index: Option<usize>,
        expected_text: String,
    ) {
        self.execute_fork_and_resend(
            request_id,
            "regenerate",
            user_turn_index,
            expected_text,
            None,
            false,
        );
    }

    fn handle_edit_and_resend_command(
        self: &Arc<Self>,
        request_id: String,
        user_turn_index: Option<usize>,
        original_text: String,
        new_text: String,
    ) {
        if new_text.trim().is_empty() {
            self.post_fork_action_result(
                &request_id,
                "edit_and_resend",
                false,
                false,
                &new_text,
                Some("编辑内容不能为空"),
            );
            return;
        }
        self.execute_fork_and_resend(
            request_id,
            "edit_and_resend",
            user_turn_index,
            original_text,
            Some(new_text),
            false,
        );
    }

    fn execute_fork_and_resend(
        self: &Arc<Self>,
        request_id: String,
        action: &'static str,
        user_turn_index: Option<usize>,
        match_text: String,
        override_text: Option<String>,
        force_file_fork: bool,
    ) {
        let fallback_text = override_text
            .clone()
            .unwrap_or_else(|| strip_staged_files_prefix(&match_text).to_string());
        {
            let mut state = self.state.lock().unwrap();
            if state.is_busy() || state.shutting_down {
                self.post_fork_action_result(
                    &request_id,
                    action,
                    false,
                    false,
                    &fallback_text,
                    Some("任务运行或切换会话中，暂时无法分叉消息"),
                );
                return;
            }
            state.switching = true;
            self.transport.post(state.state_event());
        }

        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let workspace = {
                let mut s = session.state.lock().unwrap();
                current_workspace(&mut s)
            };
            let fail_with_fallback = |msg: String, fb_text: &str| {
                let state_ev = {
                    let mut state = session.state.lock().unwrap();
                    state.switching = false;
                    state.state_event()
                };
                session.post_fork_action_result(
                    &request_id,
                    action,
                    false,
                    true,
                    fb_text,
                    Some(&msg),
                );
                session.transport.post(state_ev);
            };

            let client = match session.ensure_client() {
                Ok(client) => client,
                Err(err) => {
                    fail_with_fallback(format!("Pi 不可用，已回填草稿框：{err}"), &fallback_text);
                    return;
                }
            };

            session.cancel_pending_dialog(Some(&client));

            // Prefer single-file Session Tree navigation when target turn has a non-null parentId
            let mut navigated_in_tree: Option<(String, String)> = None;
            if !force_file_fork {
                if let Ok(tree_snap) = client.get_tree(STATUS_TIMEOUT) {
                    let active_turns =
                        extract_active_user_turns(&tree_snap.tree, tree_snap.leaf_id.as_deref());
                    if let Some(turn_node) =
                        match_active_user_turn(&active_turns, user_turn_index, &match_text)
                    {
                        if let Some(parent_id) = turn_node.parent_id.as_deref() {
                            if session
                                .navigate_tree(&client, parent_id, NEW_SESSION_TIMEOUT)
                                .is_ok()
                            {
                                let (prompt_to_send, display_text) = match &override_text {
                                    Some(new_text) => (new_text.clone(), new_text.clone()),
                                    None => {
                                        let prompt = if turn_node.text.trim().is_empty() {
                                            match_text.clone()
                                        } else {
                                            turn_node.text.clone()
                                        };
                                        let display = if match_text.trim().is_empty() {
                                            strip_staged_files_prefix(&prompt).to_string()
                                        } else {
                                            strip_staged_files_prefix(&match_text).to_string()
                                        };
                                        let fb = if display.trim().is_empty() {
                                            prompt.clone()
                                        } else {
                                            display
                                        };
                                        (prompt, fb)
                                    }
                                };
                                navigated_in_tree = Some((prompt_to_send, display_text));
                            }
                        }
                    }
                }
            }

            let (prompt_to_send, display_text) = if let Some(pair) = navigated_in_tree {
                pair
            } else {
                let fork_messages = match client.get_fork_messages(STATUS_TIMEOUT) {
                    Ok(list) => list,
                    Err(err) => {
                        fail_with_fallback(
                            format!("无法读取可分叉条目，已回填草稿框：{err}"),
                            &fallback_text,
                        );
                        return;
                    }
                };

                let Some(matched) =
                    match_fork_message(&fork_messages, user_turn_index, &match_text)
                else {
                    fail_with_fallback(
                        "未找到对应的可分叉条目，已回填草稿框".to_string(),
                        &fallback_text,
                    );
                    return;
                };

                let (prompt_to_send, display_text, effective_fallback) = match &override_text {
                    Some(new_text) => (new_text.clone(), new_text.clone(), new_text.clone()),
                    None => {
                        let prompt = if matched.text.trim().is_empty() {
                            match_text.clone()
                        } else {
                            matched.text.clone()
                        };
                        let display = if match_text.trim().is_empty() {
                            strip_staged_files_prefix(&prompt).to_string()
                        } else {
                            strip_staged_files_prefix(&match_text).to_string()
                        };
                        let fb = if display.trim().is_empty() {
                            prompt.clone()
                        } else {
                            display.clone()
                        };
                        (prompt, fb.clone(), fb)
                    }
                };

                match client.fork(&matched.entry_id, NEW_SESSION_TIMEOUT) {
                    Ok(outcome) if outcome.cancelled => {
                        fail_with_fallback(
                            "会话分叉已取消，已回填草稿框".to_string(),
                            &effective_fallback,
                        );
                        return;
                    }
                    Err(err) => {
                        fail_with_fallback(
                            format!("会话分叉失败，已回填草稿框：{err}"),
                            &effective_fallback,
                        );
                        return;
                    }
                    Ok(_) => {}
                }
                (prompt_to_send, display_text)
            };

            session.figwright.reset();
            {
                let mut state = session.state.lock().unwrap();
                state.current_assistant_id = None;
                state.last_assistant_id = None;
                state.buffering_turn = false;
                state.buffered_events.clear();
                state.pending_model_target = None;
                state.reset_turn_image_state();
                state.reset_session_title_state();
                state.generated_images.clear();
                state.hydrated_once = true;
            }
            session.transport.invalidate_insert();

            let status = refresh_status_with_client(&session.state, &client, &workspace, false);
            session.hydrate_switched_session(&client);
            session.post_session_status(&status);

            if action == "fork_to_new_session" {
                let state_ev = {
                    let mut state = session.state.lock().unwrap();
                    state.switching = false;
                    state.state_event()
                };
                session.sync_indicator();
                session.post_fork_action_result(
                    &request_id,
                    action,
                    true,
                    false,
                    &display_text,
                    None,
                );
                session.transport.post(state_ev);
                return;
            }

            let current_turn_id = {
                let mut state = session.state.lock().unwrap();
                state.switching = false;
                state.sending = true;
                state.prompt_dispatched = false;
                state.turn_user_aborted = false;
                state.cancel_pending_send = false;
                state.terminal_dialog_cancelled = false;
                state.turn_id += 1;
                state.buffering_turn = true;
                state.buffered_events.clear();
                state.reset_turn_image_state();
                state.turn_started_at = Some(SystemTime::now());
                state.turn_id
            };
            session.sync_indicator();
            session.post_fork_action_result(
                &request_id,
                action,
                true,
                false,
                &display_text,
                None,
            );
            session.dispatch_prepared_prompt(
                &client,
                &request_id,
                &prompt_to_send,
                &[],
                current_turn_id,
            );
        });
    }

    fn dispatch_prepared_prompt(
        self: &Arc<Self>,
        client: &PiRpcClient,
        request_id: &str,
        prompt_text: &str,
        images: &[PromptImage],
        current_turn_id: u64,
    ) {
        let cancelled_before_send = {
            let mut state = self.state.lock().unwrap();
            if state.cancel_pending_send || state.shutting_down {
                state.cancel_pending_send = false;
                state.sending = false;
                state.prompt_dispatched = false;
                state.stopping = false;
                state.turn_user_aborted = false;
                state.buffering_turn = false;
                state.buffered_events.clear();
                true
            } else {
                state.prompt_dispatched = true;
                false
            }
        };
        if cancelled_before_send {
            self.sync_indicator();
            self.settled_cv.notify_all();
            self.post_send_error(request_id, "已停止发送");
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "agent_settled",
                "aborted": true,
            }));
            self.post_state();
            return;
        }

        match client.send_prompt(prompt_text, images, PROMPT_TIMEOUT) {
            Ok(disposition) => {
                let disp_str = match disposition {
                    PromptDisposition::Started => "started",
                    PromptDisposition::Queued => "queued",
                    PromptDisposition::Handled => "handled",
                };
                let buffered = {
                    let mut state = self.state.lock().unwrap();
                    let already_settled = state.settled_turn_id >= current_turn_id;
                    state.sending = false;
                    if disposition == PromptDisposition::Handled {
                        state.prompt_dispatched = false;
                        if !state.panel_open && !state.turn_user_aborted {
                            state.unread_result = true;
                        }
                        state.turn_user_aborted = false;
                    }
                    state.busy = disposition != PromptDisposition::Handled && !already_settled;
                    state.buffering_turn = false;
                    std::mem::take(&mut state.buffered_events)
                };
                self.sync_indicator();
                self.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "send_result",
                    "requestId": request_id,
                    "ok": true,
                    "disposition": disp_str,
                }));
                for event in buffered {
                    self.transport.post(event);
                }
                self.post_state();
            }
            Err(err) => {
                let terminal_only = self.state.lock().unwrap().terminal_dialog_cancelled;
                if terminal_only {
                    self.finish_send_error(request_id, "此扩展指令需要在终端中使用");
                } else {
                    self.finish_send_error(request_id, &format!("发送失败：{err}"));
                }
            }
        }
    }

    fn handle_set_model_command(
        self: &Arc<Self>,
        request_id: String,
        provider: String,
        model_id: String,
    ) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            {
                let guard = session.state.lock().unwrap();
                if guard.is_busy() {
                    session.post_switch_result(&request_id,
                        "model",
                        false,
                        Some("任务运行中，暂时不能切换模型。"),
                    );
                    session.post_state();
                    return;
                }
            }
            let workspace = {
                let mut s = session.state.lock().unwrap();
                current_workspace(&mut s)
            };
            let client = match session.ensure_client() {
                Ok(client) => client,
                Err(err) => {
                    session.post_switch_result(&request_id,
                        "model",
                        false,
                        Some(&format!("Pi 不可用：{err}")),
                    );
                    session.post_state();
                    return;
                }
            };
            let result = switch_model_with_client_observing(
                &session.state,
                &client,
                &workspace,
                &provider,
                &model_id,
                || {
                    session.post_state();
                    let status = session.state.lock().unwrap().status.clone();
                    session.post_session_status(&status);
                },
            );
            match result {
                Ok(status) => {
                    session.post_session_status(&status);
                    session.post_switch_result(&request_id, "model", true, None);
                }
                Err(err) => {
                    let status = session.state.lock().unwrap().status.clone();
                    session.post_session_status(&status);
                    session.post_switch_result(&request_id, "model", false, Some(&err));
                }
            }
            session.post_state();
        });
    }

    fn handle_set_thinking_command(self: &Arc<Self>, request_id: String, level: String) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            {
                let guard = session.state.lock().unwrap();
                if guard.is_busy() {
                    session.post_switch_result(&request_id,
                        "thinking",
                        false,
                        Some("任务运行中，暂时不能切换推理档位。"),
                    );
                    session.post_state();
                    return;
                }
            }
            let workspace = {
                let mut s = session.state.lock().unwrap();
                current_workspace(&mut s)
            };
            let client = match session.ensure_client() {
                Ok(client) => client,
                Err(err) => {
                    session.post_switch_result(&request_id,
                        "thinking",
                        false,
                        Some(&format!("Pi 不可用：{err}")),
                    );
                    session.post_state();
                    return;
                }
            };
            let result = switch_thinking_level_with_client_observing(
                &session.state,
                &client,
                &workspace,
                &level,
                || session.post_state(),
            );
            match result {
                Ok(status) => {
                    session.post_session_status(&status);
                    session.post_switch_result(&request_id, "thinking", true, None);
                }
                Err(err) => {
                    session.post_switch_result(&request_id, "thinking", false, Some(&err));
                }
            }
            session.post_state();
        });
    }

    fn post_switch_result(
        &self,
        request_id: &str,
        kind: &str,
        ok: bool,
        error: Option<&str>,
    ) {
        self.transport.post(
            json!({
                "channel": CHANNEL,
                "event": "switch_result",
                "requestId": request_id,
                "kind": kind,
                "ok": ok,
                "error": error,
            }),
        );
    }

    fn handle_read_clipboard_files_command(self: &Arc<Self>, request_id: String) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let paths = session.transport.read_clipboard_files();
            let (items, error) = load_attachment_items_from_paths(&paths);
            session.transport.post(json!({
                "channel": CHANNEL,
                "event": "clipboard_files_result",
                "requestId": request_id,
                "items": items,
                "error": error,
            }));
        });
    }

    fn handle_pick_attachments_command(self: &Arc<Self>, request_id: String) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let Some(paths) = session.transport.pick_attachments() else {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "pick_attachments_result",
                    "requestId": request_id,
                    "items": [],
                    "error": Value::Null,
                    "cancelled": true,
                }));
                return;
            };
            let (items, error) = load_attachment_items_from_paths(&paths);
            session.transport.post(json!({
                "channel": CHANNEL,
                "event": "pick_attachments_result",
                "requestId": request_id,
                "items": items,
                "error": error,
                "cancelled": false,
            }));
        });
    }

    fn handle_send_command(
        self: &Arc<Self>,
        request_id: String,
        text: String,
        images: Vec<PromptImage>,
        files: Vec<PromptFile>,
        image_thread: Option<ImageThreadContext>,
        selection_context: Option<SelectionContext>,
    ) {
        if text.trim().is_empty() && images.is_empty() && files.is_empty() {
            self.post_send_error(&request_id, "请输入内容或粘贴附件后再发送。");
            return;
        }
        let decoded_images = match decode_validated_images(&images) {
            Ok(decoded) => decoded,
            Err(err) => {
                self.post_send_error(&request_id, &err);
                return;
            }
        };
        let input_hashes: Vec<[u8; 32]> = decoded_images.iter().map(|img| img.hash).collect();
        let (staged_images, staged_files) = if decoded_images.is_empty() && files.is_empty() {
            (Vec::new(), Vec::new())
        } else {
            let support_dir = match self.active_support_dir() {
                Ok(dir) => dir,
                Err(err) => {
                    self.post_send_error(&request_id, &format!("无法访问会话附件目录：{err}"));
                    return;
                }
            };
            let staged_images = if decoded_images.is_empty() {
                Vec::new()
            } else {
                match stage_reference_images(&support_dir, &decoded_images) {
                    Ok(staged) => staged,
                    Err(err) => {
                        self.post_send_error(&request_id, &err);
                        return;
                    }
                }
            };
            let staged_files = if files.is_empty() {
                Vec::new()
            } else {
                match validate_and_stage_files(&support_dir, &files) {
                    Ok(staged) => staged,
                    Err(err) => {
                        self.post_send_error(&request_id, &err);
                        return;
                    }
                }
            };
            (staged_images, staged_files)
        };
        let base_prompt = format_prompt_with_attachments(&text, &staged_images, &staged_files);
        let with_thread = format_prompt_with_image_thread(&base_prompt, image_thread.as_ref());
        let prompt_text =
            format_prompt_with_selection_context(&with_thread, selection_context.as_ref());

        let current_turn_id = {
            let mut state = self.state.lock().unwrap();
            if state.is_busy() {
                let msg = if state.resetting {
                    "正在新建会话，请稍候再发送。"
                } else {
                    "Pi 正在回复，请等待当前回复完成或点击停止。"
                };
                self.post_send_error(&request_id, msg);
                return;
            }
            state.sending = true;
            state.prompt_dispatched = false;
            state.turn_user_aborted = false;
            state.cancel_pending_send = false;
            state.terminal_dialog_cancelled = false;
            state.turn_id += 1;
            state.buffering_turn = true;
            state.buffered_events.clear();
            state.reset_turn_image_state();
            state.turn_user_text = text.clone();
            state.turn_assistant_text.clear();
            state.turn_started_at = Some(SystemTime::now());
            state.turn_input_image_hashes.extend(input_hashes);
            state.turn_id
        };
        self.sync_indicator();

        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let client = match session.ensure_client() {
                Ok(client) => client,
                Err(err) => {
                    session.finish_send_error(&request_id, &format!("Pi 不可用：{err}"));
                    return;
                }
            };

            session.dispatch_prepared_prompt(
                &client,
                &request_id,
                &prompt_text,
                &images,
                current_turn_id,
            );
        });
    }

    fn handle_steer_command(
        self: &Arc<Self>,
        request_id: String,
        text: String,
        images: Vec<PromptImage>,
        files: Vec<PromptFile>,
        image_thread: Option<ImageThreadContext>,
        selection_context: Option<SelectionContext>,
    ) {
        if text.trim().is_empty() && images.is_empty() && files.is_empty() {
            self.post_steer_result(
                &request_id,
                false,
                None,
                Some("请输入内容或粘贴附件后再转向"),
            );
            return;
        }

        let client = {
            let state = self.state.lock().unwrap();
            if state.stopping {
                self.post_steer_result(&request_id, false, None, Some("正在停止当前任务，无法转向"));
                return;
            }
            if state.resetting || state.switching || state.workspace_switching {
                self.post_steer_result(&request_id, false, None, Some("正在切换会话，无法转向"));
                return;
            }
            if !state.busy && !state.sending {
                self.post_steer_result(
                    &request_id,
                    false,
                    None,
                    Some("当前没有运行中的任务，无法转向"),
                );
                return;
            }
            match state.client.clone().filter(|c| c.is_running()) {
                Some(client) => client,
                None => {
                    self.post_steer_result(
                        &request_id,
                        false,
                        None,
                        Some("当前没有运行中的 Pi 任务，无法转向"),
                    );
                    return;
                }
            }
        };

        let decoded_images = match decode_validated_images(&images) {
            Ok(decoded) => decoded,
            Err(err) => {
                self.post_steer_result(&request_id, false, None, Some(&err));
                return;
            }
        };
        let input_hashes: Vec<[u8; 32]> = decoded_images.iter().map(|img| img.hash).collect();
        let (staged_images, staged_files) = if decoded_images.is_empty() && files.is_empty() {
            (Vec::new(), Vec::new())
        } else {
            let support_dir = match self.active_support_dir() {
                Ok(dir) => dir,
                Err(err) => {
                    self.post_steer_result(
                        &request_id,
                        false,
                        None,
                        Some(&format!("无法访问会话附件目录：{err}")),
                    );
                    return;
                }
            };
            let staged_images = if decoded_images.is_empty() {
                Vec::new()
            } else {
                match stage_reference_images(&support_dir, &decoded_images) {
                    Ok(staged) => staged,
                    Err(err) => {
                        self.post_steer_result(&request_id, false, None, Some(&err));
                        return;
                    }
                }
            };
            let staged_files = if files.is_empty() {
                Vec::new()
            } else {
                match validate_and_stage_files(&support_dir, &files) {
                    Ok(staged) => staged,
                    Err(err) => {
                        self.post_steer_result(&request_id, false, None, Some(&err));
                        return;
                    }
                }
            };
            (staged_images, staged_files)
        };
        let base_prompt = format_prompt_with_attachments(&text, &staged_images, &staged_files);
        let with_thread = format_prompt_with_image_thread(&base_prompt, image_thread.as_ref());
        let prompt_text =
            format_prompt_with_selection_context(&with_thread, selection_context.as_ref());

        {
            let mut state = self.state.lock().unwrap();
            if !state.busy && !state.sending {
                self.post_steer_result(
                    &request_id,
                    false,
                    None,
                    Some("当前任务已结束，无法转向"),
                );
                return;
            }
            state.turn_input_image_hashes.extend(input_hashes);
        }

        let session = Arc::clone(self);
        std::thread::spawn(move || match client.steer(&prompt_text, &images, PROMPT_TIMEOUT) {
            Ok(disposition) => {
                let disp_str = match disposition {
                    PromptDisposition::Started => "started",
                    PromptDisposition::Queued => "queued",
                    PromptDisposition::Handled => "handled",
                };
                session.post_steer_result(&request_id, true, Some(disp_str), None);
            }
            Err(err) => {
                session.post_steer_result(
                    &request_id,
                    false,
                    None,
                    Some(&format!("转向失败：{err}")),
                );
            }
        });
    }

    fn post_steer_result(
        &self,
        request_id: &str,
        ok: bool,
        disposition: Option<&str>,
        error: Option<&str>,
    ) {
        self.transport.post(json!({
            "channel": CHANNEL,
            "event": "steer_result",
            "requestId": request_id,
            "ok": ok,
            "disposition": disposition,
            "error": error,
        }));
    }

    fn handle_abort_command(self: &Arc<Self>, request_id: String) {
        let (client, turn_id, pending_startup) = {
            let mut state = self.state.lock().unwrap();
            if !state.busy && !state.sending {
                self.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "abort_result",
                    "requestId": request_id,
                    "ok": true,
                    "alreadyIdle": true,
                }));
                self.transport.post(state.state_event());
                return;
            }
            if state.stopping {
                self.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "abort_result",
                    "requestId": request_id,
                    "ok": false,
                    "error": "正在停止当前任务…",
                }));
                return;
            }
            state.stopping = true;
            state.turn_user_aborted = true;
            let pending_startup = state.sending && !state.prompt_dispatched;
            if pending_startup {
                state.cancel_pending_send = true;
            }
            (state.client.clone(), state.turn_id, pending_startup)
        };
        self.post_state();

        if pending_startup {
            self.transport.post(json!({
                "channel": CHANNEL,
                "event": "abort_result",
                "requestId": request_id,
                "ok": true,
            }));
            return;
        }

        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let Some(client) = client.filter(|c| c.is_running()) else {
                {
                    let mut state = session.state.lock().unwrap();
                    state.busy = false;
                    state.sending = false;
                    state.prompt_dispatched = false;
                    state.stopping = false;
                    state.turn_user_aborted = false;
                    state.buffering_turn = false;
                    state.buffered_events.clear();
                    state.current_assistant_id = None;
                }
                session.sync_indicator();
                session.settled_cv.notify_all();
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "abort_result",
                    "requestId": request_id,
                    "ok": true,
                }));
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "agent_settled",
                    "aborted": true,
                }));
                session.post_state();
                return;
            };

            session.cancel_pending_dialog(Some(&client));
            match client.abort(ABORT_TIMEOUT) {
                Ok(()) => {
                    let deadline = Instant::now() + ABORT_SETTLE_WAIT;
                    let mut state = session.state.lock().unwrap();
                    while state.busy && state.settled_turn_id < turn_id {
                        let remaining = deadline.saturating_duration_since(Instant::now());
                        if remaining.is_zero() {
                            break;
                        }
                        let (next, result) =
                            session.settled_cv.wait_timeout(state, remaining).unwrap();
                        state = next;
                        if result.timed_out() {
                            break;
                        }
                    }
                    state.stopping = false;
                    let mut drained = Vec::new();
                    let need_synthetic_settle = state.busy;
                    if need_synthetic_settle {
                        state.busy = false;
                        state.sending = false;
                        state.prompt_dispatched = false;
                        state.turn_user_aborted = false;
                        state.buffering_turn = false;
                        state.current_assistant_id = None;
                        state.settled_turn_id = state.settled_turn_id.max(turn_id);
                        drained = std::mem::take(&mut state.buffered_events);
                    }
                    let state_ev = state.state_event();
                    drop(state);
                    session.sync_indicator();

                    for ev in drained {
                        session.transport.post(ev);
                    }
                    if need_synthetic_settle {
                        session.transport.post(json!({
                            "channel": CHANNEL,
                            "event": "agent_settled",
                            "aborted": true,
                        }));
                    }
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "abort_result",
                        "requestId": request_id,
                        "ok": true,
                    }));
                    session.transport.post(state_ev);
                }
                Err(err) => {
                    let state_ev = {
                        let mut state = session.state.lock().unwrap();
                        state.stopping = false;
                        if !client.is_running() {
                            state.busy = false;
                            state.sending = false;
                            state.prompt_dispatched = false;
                            state.turn_user_aborted = false;
                            state.current_assistant_id = None;
                        }
                        state.state_event()
                    };
                    session.sync_indicator();
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "abort_result",
                        "requestId": request_id,
                        "ok": false,
                        "error": format!("停止失败：{err}"),
                    }));
                    session.transport.post(state_ev);
                }
            }
        });
    }

    fn handle_new_session_command(self: &Arc<Self>, request_id: String) {
        let client = {
            let mut state = self.state.lock().unwrap();
            if state.is_busy() {
                self.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "new_session_result",
                    "requestId": request_id,
                    "ok": false,
                    "cancelled": false,
                    "error": "当前有任务正在运行，请先停止后再新建会话。",
                }));
                return;
            }
            state.resetting = true;
            state.client.clone()
        };
        self.post_state();

        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let Some(client) = client.filter(|c| c.is_running()) else {
                session.figwright.reset();
                let state_ev = {
                    let mut state = session.state.lock().unwrap();
                    state.resetting = false;
                    state.switch_epoch = state.switch_epoch.wrapping_add(1);
                    state.current_assistant_id = None;
                    state.last_assistant_id = None;
                    state.buffering_turn = false;
                    state.buffered_events.clear();
                    state.reset_turn_image_state();
                    state.reset_session_title_state();
                    state.generated_images.clear();
                    state.state_event()
                };
                session.transport.invalidate_insert();
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "new_session_result",
                    "requestId": request_id,
                    "ok": true,
                    "cancelled": false,
                }));
                session.transport.post(state_ev);
                return;
            };

            session.cancel_pending_dialog(Some(&client));
            match client.new_session(NEW_SESSION_TIMEOUT) {
                Ok(NewSessionOutcome::Reset) => {
                    session.figwright.reset();
                    let state_ev = {
                        let mut state = session.state.lock().unwrap();
                        state.resetting = false;
                        state.switch_epoch = state.switch_epoch.wrapping_add(1);
                        state.current_assistant_id = None;
                        state.last_assistant_id = None;
                        state.buffering_turn = false;
                        state.buffered_events.clear();
                        state.pending_model_target = None;
                        state.status.session_name = None;
                        state.status.set_usage(SubscriptionUsage::unavailable());
                        state.reset_turn_image_state();
                        state.reset_session_title_state();
                        state.generated_images.clear();
                        state.state_event()
                    };
                    session.transport.invalidate_insert();
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "new_session_result",
                        "requestId": request_id,
                        "ok": true,
                        "cancelled": false,
                    }));
                    session.transport.post(state_ev);
                    session.spawn_status_refresh(false, None, true, false, false);
                }
                Ok(NewSessionOutcome::Cancelled) => {
                    let state_ev = {
                        let mut state = session.state.lock().unwrap();
                        state.resetting = false;
                        state.state_event()
                    };
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "new_session_result",
                        "requestId": request_id,
                        "ok": false,
                        "cancelled": true,
                        "error": "新建会话已取消，当前对话已保留。",
                    }));
                    session.transport.post(state_ev);
                }
                Err(err) => {
                    let state_ev = {
                        let mut state = session.state.lock().unwrap();
                        state.resetting = false;
                        state.state_event()
                    };
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "new_session_result",
                        "requestId": request_id,
                        "ok": false,
                        "cancelled": false,
                        "error": format!("新建会话失败：{err}"),
                    }));
                    session.transport.post(state_ev);
                }
            }
        });
    }

    fn new_rpc_sink(self: &Arc<Self>) -> Arc<SessionEventSink> {
        Arc::new(SessionEventSink {
            session: Arc::clone(self),
            epoch: self.next_client_epoch.fetch_add(1, Ordering::Relaxed) + 1,
            startup_usage: Mutex::new(None),
        })
    }

    fn ensure_client(self: &Arc<Self>) -> Result<Arc<PiRpcClient>, String> {
        let _launch = self.launch_lock.lock().unwrap();
        self.ensure_client_locked()
    }

    fn ensure_client_locked(self: &Arc<Self>) -> Result<Arc<PiRpcClient>, String> {
        self.init_workspaces();
        {
            let state = self.state.lock().unwrap();
            if state.shutting_down {
                return Err("Pi 面板正在退出。".to_string());
            }
            if let Some(client) = &state.client {
                if client.is_running() {
                    return Ok(Arc::clone(client));
                }
            }
        }

        let workspace_launch = {
            let state = self.state.lock().unwrap();
            state
                .workspaces
                .as_ref()
                .zip(state.workspace.as_ref())
                .map(|((root, book), path)| {
                    let support_dir = book.session_dir(root, path);
                    let session_dir = self
                        .transport
                        .session_dir_for_workspace(&support_dir, path);
                    (session_dir, support_dir, path.clone())
                })
        };
        let launch = match workspace_launch {
            Some((session_dir, support_dir, path)) => {
                self.transport
                    .resolve_workspace_launch(session_dir, support_dir, path)?
            }
            None => self.transport.resolve_launch()?,
        };
        let sink = self.new_rpc_sink();
        let _events = self.rpc_events.lock().unwrap();
        let started = Arc::new(PiRpcClient::start(&launch, sink.clone())?);

        let mut state = self.state.lock().unwrap();
        state.client_epoch = sink.epoch;
        state.client = Some(Arc::clone(&started));
        Ok(started)
    }

    fn finish_send_error(&self, request_id: &str, error: &str) {
        {
            let mut state = self.state.lock().unwrap();
            let aborted = state.cancel_pending_send || state.stopping || state.turn_user_aborted;
            state.sending = false;
            state.prompt_dispatched = false;
            state.stopping = false;
            state.cancel_pending_send = false;
            state.turn_user_aborted = false;
            state.buffering_turn = false;
            state.buffered_events.clear();
            if !aborted && !state.panel_open && !state.shutting_down {
                state.unread_result = true;
            }
        }
        self.sync_indicator();
        self.settled_cv.notify_all();
        self.post_send_error(request_id, error);
        self.post_state();
    }

    fn post_send_error(&self, request_id: &str, error: &str) {
        self.transport.post(json!({
            "channel": CHANNEL,
            "event": "send_result",
            "requestId": request_id,
            "ok": false,
            "error": error,
        }));
    }

    fn emit_or_buffer(&self, event: Value) {
        let should_post = {
            let mut state = self.state.lock().unwrap();
            if state.buffering_turn {
                state.buffered_events.push(event.clone());
                false
            } else {
                true
            }
        };
        if should_post {
            self.transport.post(event);
        }
    }

    fn handle_process_exit(&self, message: String) {
        {
            let mut state = self.state.lock().unwrap();
            let was_running = state.sending || state.busy;
            let was_aborted = state.stopping || state.turn_user_aborted || state.shutting_down;
            state.client = None;
            state.prompt_dispatched = false;
            state.status_loaded = false;
            state.status_initializing = false;
            state.switching = false;
            state.busy = false;
            state.sending = false;
            state.stopping = false;
            state.turn_user_aborted = false;
            state.resetting = false;
            state.cancel_pending_send = false;
            state.pending_model_target = None;
            state.buffering_turn = false;
            state.buffered_events.clear();
            state.current_assistant_id = None;
            state.status.set_usage(SubscriptionUsage::unavailable());
            state.reset_turn_image_state();
            if was_running && !was_aborted && !state.panel_open {
                state.unread_result = true;
            }
        }
        self.sync_indicator();
        self.transport.invalidate_insert();
        self.transport.cleanup_drag();
        self.settled_cv.notify_all();
        let status = self.state.lock().unwrap().status.clone();
        self.post_session_status(&status);
        self.transport.post(json!({
            "channel": CHANNEL,
            "event": "process_exited",
            "error": message,
        }));
    }

    fn handle_rpc_record(self: &Arc<Self>, record: Value) {
        let Some(rec_type) = record.get("type").and_then(Value::as_str) else {
            return;
        };
        match rec_type {
            "message_start" => {
                let role = record
                    .get("message")
                    .and_then(|m| m.get("role"))
                    .and_then(Value::as_str);
                if role == Some("assistant") {
                    self.state
                        .lock()
                        .unwrap()
                        .turn_started_at
                        .get_or_insert_with(SystemTime::now);
                    let (message_id, turn_id) = self.start_assistant_message();
                    self.emit_or_buffer(json!({
                        "channel": CHANNEL,
                        "event": "assistant_start",
                        "turnId": turn_id,
                        "messageId": message_id,
                    }));
                }
            }
            "message_update" => {
                let Some(update) = record.get("assistantMessageEvent") else {
                    return;
                };
                let Some(update_type) = update.get("type").and_then(Value::as_str) else {
                    return;
                };
                let (message_id, turn_id, synthesized) = self.ensure_assistant_message();
                if synthesized {
                    self.emit_or_buffer(json!({
                        "channel": CHANNEL,
                        "event": "assistant_start",
                        "turnId": turn_id,
                        "messageId": message_id,
                    }));
                }
                match update_type {
                    "text_delta" => {
                        if let Some(delta) = update.get("delta").and_then(Value::as_str) {
                            self.emit_or_buffer(json!({
                                "channel": CHANNEL,
                                "event": "text_delta",
                                "messageId": message_id,
                                "delta": delta,
                            }));
                        }
                    }
                    "thinking_delta" => {
                        if let Some(delta) = update.get("delta").and_then(Value::as_str) {
                            self.emit_or_buffer(json!({
                                "channel": CHANNEL,
                                "event": "thinking_delta",
                                "messageId": message_id,
                                "delta": delta,
                            }));
                        }
                    }
                    "toolcall_end" => {
                        if let Some(call) = update.get("toolCall") {
                            let id = call.get("id").and_then(Value::as_str).unwrap_or("");
                            let name = call.get("name").and_then(Value::as_str).unwrap_or("工具");
                            self.state.lock().unwrap().record_tool_call_metadata(
                                id,
                                name,
                                call.get("arguments"),
                            );
                            let arguments = format_tool_args(call.get("arguments"));
                            self.emit_or_buffer(json!({
                                "channel": CHANNEL,
                                "event": "tool_call",
                                "messageId": message_id,
                                "id": id,
                                "name": name,
                                "arguments": arguments,
                            }));
                        }
                    }
                    _ => {}
                }
            }
            "tool_execution_start" | "tool_execution_update" | "tool_execution_end" => {
                if rec_type == "tool_execution_start" {
                    let id = record
                        .get("toolCallId")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let tool_name = record
                        .get("toolName")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    self.state.lock().unwrap().record_tool_call_metadata(
                        id,
                        tool_name,
                        record.get("args"),
                    );
                } else if rec_type == "tool_execution_end" {
                    let is_error = record
                        .get("isError")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let tool_name = record
                        .get("toolName")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if !is_error {
                        if is_production_tool(tool_name) {
                            self.state.lock().unwrap().turn_had_production_tool = true;
                        }
                        if is_native_generate_image_tool(tool_name) {
                            let mut state = self.state.lock().unwrap();
                            state.turn_had_generate_image = true;
                            if let Some(meta) =
                                record.get("result").and_then(extract_generated_image_meta)
                            {
                                state.record_generate_image_meta(meta);
                            }
                        }
                    }
                }
                let message_id = self.current_or_last_assistant_id();
                self.emit_or_buffer(build_tool_execution_event(rec_type, message_id, &record));
            }
            "message_end" => {
                let Some(message) = record.get("message") else {
                    return;
                };
                match message.get("role").and_then(Value::as_str) {
                    Some("assistant") => {
                        let (message_id, turn_id, synthesized) = self.ensure_assistant_message();
                        if synthesized {
                            self.emit_or_buffer(json!({
                                "channel": CHANNEL,
                                "event": "assistant_start",
                                "turnId": turn_id,
                                "messageId": message_id,
                            }));
                        }
                        let (text, thinking, raw_images) =
                            extract_content_blocks(message.get("content"));
                        if !text.trim().is_empty() {
                            let mut state = self.state.lock().unwrap();
                            if state.turn_assistant_text.is_empty() {
                                state.turn_assistant_text = text.clone();
                            }
                        }
                        let stop_reason = message
                            .get("stopReason")
                            .and_then(Value::as_str)
                            .unwrap_or("stop");
                        let error_message = message
                            .get("errorMessage")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        self.clear_current_assistant();
                        self.emit_or_buffer(json!({
                            "channel": CHANNEL,
                            "event": "assistant_end",
                            "messageId": message_id,
                            "text": text,
                            "thinking": thinking,
                            "stopReason": stop_reason,
                            "errorMessage": error_message,
                            "images": [],
                        }));
                        self.promote_generated_images(
                            turn_id,
                            Some(message_id),
                            &raw_images,
                            ImageSource::Assistant,
                            None,
                        );
                    }
                    Some("toolResult") => {
                        let (raw_text, _thinking, raw_images) =
                            extract_content_blocks(message.get("content"));
                        let text = truncate_chars(&raw_text, MAX_TOOL_TEXT_CHARS);
                        let tool_call_id = message
                            .get("toolCallId")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let tool_name = message
                            .get("toolName")
                            .and_then(Value::as_str)
                            .unwrap_or("工具");
                        let is_error = message
                            .get("isError")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let (message_id, turn_id, had_production_tool, had_generate_image, read_path, turn_started_at, workspace) = {
                            let mut state = self.state.lock().unwrap();
                            if !is_error {
                                if is_production_tool(tool_name) {
                                    state.turn_had_production_tool = true;
                                }
                                if is_native_generate_image_tool(tool_name) {
                                    state.turn_had_generate_image = true;
                                    if let Some(meta) = extract_generated_image_meta(message) {
                                        state.record_generate_image_meta(meta);
                                    }
                                }
                            }
                            let read_path = if is_read_tool(tool_name) {
                                state.tool_call_paths.get(tool_call_id).cloned()
                            } else {
                                None
                            };
                            let workspace = if read_path.is_some() {
                                Some(current_workspace(&mut state))
                            } else {
                                None
                            };
                            (
                                state.current_assistant_id.or(state.last_assistant_id),
                                state.turn_id,
                                state.turn_had_production_tool,
                                state.turn_had_generate_image,
                                read_path,
                                state.turn_started_at,
                                workspace,
                            )
                        };
                        self.emit_or_buffer(json!({
                            "channel": CHANNEL,
                            "event": "tool_result",
                            "messageId": message_id,
                            "toolCallId": tool_call_id,
                            "toolName": tool_name,
                            "isError": is_error,
                            "text": text,
                        }));
                        if !is_error {
                            if let Some(token) = artifact::token(tool_name, message) {
                                self.emit_published_image(token, turn_id, message_id);
                            }
                        }
                        if !is_error && !raw_images.is_empty() && !is_inspection_image_tool(tool_name) {
                            if is_read_tool(tool_name) {
                                if !had_production_tool
                                    || had_generate_image
                                    || self.is_preexisting_read_file(
                                        read_path.as_deref(),
                                        workspace.as_deref(),
                                        turn_started_at,
                                    )
                                {
                                    self.record_excluded_read_images(&raw_images);
                                } else {
                                    self.promote_generated_images(
                                        turn_id,
                                        message_id,
                                        &raw_images,
                                        ImageSource::CodeRender,
                                        Some(tool_name),
                                    );
                                }
                            } else {
                                self.promote_generated_images(
                                    turn_id,
                                    message_id,
                                    &raw_images,
                                    ImageSource::Tool,
                                    Some(tool_name),
                                );
                            }
                        }
                    }
                    _ => {}
                }
            }
            "agent_settled" => {
                let record_aborted = record
                    .get("aborted")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let (aborted, terminal_dialog_cancelled, auto_title_job) = {
                    let mut state = self.state.lock().unwrap();
                    let aborted = record_aborted || state.turn_user_aborted;
                    state.busy = false;
                    state.sending = false;
                    state.prompt_dispatched = false;
                    state.stopping = false;
                    state.turn_user_aborted = false;
                    state.current_assistant_id = None;
                    state.pending_dialog_id = None;
                    state.settled_turn_id = state.turn_id;
                    if !aborted && !state.panel_open && !state.shutting_down {
                        state.unread_result = true;
                    }
                    let auto_title_job = if !aborted {
                        state.successful_turns_in_session += 1;
                        if state.successful_turns_in_session == 1
                            && state.status.session_name.is_none()
                            && !state.manual_session_name
                            && !state.auto_title_attempted
                            && !state.shutting_down
                        {
                            state.auto_title_attempted = true;
                            derive_auto_session_title(
                                &state.turn_user_text,
                                &state.turn_assistant_text,
                            )
                            .and_then(|title| {
                                state.client.clone().map(|client| {
                                    (title, client, state.status.session_id.clone())
                                })
                            })
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    (aborted, state.terminal_dialog_cancelled, auto_title_job)
                };
                self.sync_indicator();
                self.settled_cv.notify_all();
                self.emit_or_buffer(json!({
                    "channel": CHANNEL,
                    "event": "agent_settled",
                    "aborted": aborted,
                    "terminalDialogCancelled": terminal_dialog_cancelled,
                }));
                self.spawn_status_refresh(false, None, true, false, true);
                if let Some((title, client, expected_session_id)) = auto_title_job {
                    let session = Arc::clone(self);
                    std::thread::spawn(move || {
                        if client.set_session_name(&title, STATUS_TIMEOUT).is_ok() {
                            let status = {
                                let mut state = session.state.lock().unwrap();
                                if state.shutting_down
                                    || state.manual_session_name
                                    || state.status.session_name.is_some()
                                    || (expected_session_id.is_some()
                                        && state.status.session_id != expected_session_id)
                                {
                                    return;
                                }
                                state.status.session_name = Some(title);
                                state.status.clone()
                            };
                            session.persist_current_session_file(status.session_file.as_deref());
                            session.post_session_status(&status);
                        }
                    });
                }
            }
            "thinking_level_changed" => {
                if let Some(level) = record.get("level").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                    let status = {
                        let mut state = self.state.lock().unwrap();
                        state.status.thinking_level = Some(level.to_string());
                        state.status.clone()
                    };
                    self.post_session_status(&status);
                }
                self.spawn_status_refresh(false, None, true, false, false);
            }
            "auto_retry_start" => {
                let attempt = record.get("attempt").and_then(Value::as_u64).unwrap_or(1);
                let max = record
                    .get("maxAttempts")
                    .and_then(Value::as_u64)
                    .unwrap_or(3);
                self.emit_or_buffer(json!({
                    "channel": CHANNEL,
                    "event": "status",
                    "text": format!("模型请求失败，正在重试（{attempt}/{max}）…"),
                    "isError": false,
                }));
            }
            "extension_error" => {
                let error = record
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("未知错误");
                self.emit_or_buffer(json!({
                    "channel": CHANNEL,
                    "event": "status",
                    "text": format!("扩展错误：{error}"),
                    "isError": true,
                }));
            }
            "auto_compaction_end" => {
                if record.get("aborted").and_then(Value::as_bool) != Some(true) {
                    let source = record.get("result").or(Some(&record));
                    let fields = extract_compaction_fields(source);
                    self.emit_or_buffer(build_compaction_event(&fields, true));
                    self.spawn_status_refresh(false, None, true, false, false);
                }
            }
            "terminal_dialog_cancelled" => {
                self.state.lock().unwrap().terminal_dialog_cancelled = true;
                self.emit_or_buffer(json!({
                    "channel": CHANNEL,
                    "event": "terminal_dialog_cancelled",
                }));
            }
            "extension_ui_request" => {
                let method = record.get("method").and_then(Value::as_str);
                if method == Some("setStatus") {
                    match record.get("statusKey").and_then(Value::as_str) {
                        Some(key) if key == STEPS_STATUS_KEY => {
                            let status_text = record.get("statusText").and_then(Value::as_str);
                            if let Some(steps) = parse_steps_status_text(status_text) {
                                self.emit_or_buffer(json!({
                                    "channel": CHANNEL,
                                    "event": "steps_updated",
                                    "steps": steps,
                                }));
                            }
                            return;
                        }
                        Some(key) if key == NAV_TREE_STATUS_KEY => {
                            if let Some(raw) = record.get("statusText").and_then(Value::as_str) {
                                if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
                                    if let Some(req_id) = parsed
                                        .get("requestId")
                                        .and_then(Value::as_str)
                                        .map(str::trim)
                                        .filter(|s| !s.is_empty())
                                    {
                                        let ack = NavTreeAck {
                                            ok: parsed
                                                .get("ok")
                                                .and_then(Value::as_bool)
                                                .unwrap_or(false),
                                            cancelled: parsed
                                                .get("cancelled")
                                                .and_then(Value::as_bool)
                                                .unwrap_or(false),
                                            error: parsed
                                                .get("error")
                                                .and_then(Value::as_str)
                                                .map(str::to_string),
                                        };
                                        if let Some(tx) =
                                            self.nav_tree_waiters.lock().unwrap().remove(req_id)
                                        {
                                            let _ = tx.send(ack);
                                        }
                                    }
                                }
                            }
                            return;
                        }
                        _ => {}
                    }
                }
                if method == Some("input")
                    && record.get("title").and_then(Value::as_str) == Some(ASK_DIALOG)
                {
                    if let Some(dialog_id) = record
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        let payload = record
                            .get("placeholder")
                            .and_then(Value::as_str)
                            .and_then(|s| serde_json::from_str::<Value>(s).ok())
                            .unwrap_or_else(|| json!({}));
                        self.state.lock().unwrap().pending_dialog_id = Some(dialog_id.to_string());
                        self.emit_or_buffer(json!({
                            "channel": CHANNEL,
                            "event": "question_prompt",
                            "dialogId": dialog_id,
                            "payload": payload,
                        }));
                    }
                    return;
                }
                if let Some(usage) = parse_usage_extension_record(&record) {
                    if let Some(status) = apply_usage_event(&self.state, usage) {
                        self.emit_or_buffer(json!({
                            "channel": CHANNEL,
                            "event": "session_status",
                            "status": status,
                        }));
                    }
                    return;
                }
                if method == Some("notify")
                    && !self.state.lock().unwrap().terminal_dialog_cancelled
                {
                    if let Some(text) = record
                        .get("message")
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                    {
                        let is_error = matches!(
                            record.get("notifyType").and_then(Value::as_str),
                            Some("error" | "warning")
                        );
                        self.emit_or_buffer(json!({
                            "channel": CHANNEL,
                            "event": "status",
                            "text": text,
                            "isError": is_error,
                        }));
                    }
                }
            }
            _ => {}
        }
    }

    fn is_preexisting_read_file(
        &self,
        read_path: Option<&str>,
        workspace: Option<&Path>,
        turn_started_at: Option<SystemTime>,
    ) -> bool {
        let Some(raw_path) = read_path.map(str::trim).filter(|s| !s.is_empty()) else {
            return false;
        };
        let path = PathBuf::from(raw_path);
        let resolved = if path.is_absolute() {
            path
        } else if let Some(ws) = workspace {
            ws.join(path)
        } else {
            return false;
        };
        // Only inspect filesystem metadata (mtime), never read file bytes from disk.
        if let Ok(modified) = std::fs::metadata(&resolved).and_then(|m| m.modified()) {
            if let Some(started_at) = turn_started_at {
                return modified
                    .checked_add(PREEXISTING_FILE_MTIME_TOLERANCE)
                    .is_some_and(|m| m < started_at);
            }
            return false;
        }
        // When the path does not exist on disk (e.g., synthetic RPC fixtures),
        // require a matching written hint if production hints were recorded this turn.
        !self.state.lock().unwrap().has_written_hint_for(&resolved)
    }

    fn record_excluded_read_images(&self, raw_images: &[Value]) {
        let mut hashes = Vec::new();
        for img in raw_images {
            let Some(data) = img.get("data").and_then(Value::as_str) else {
                continue;
            };
            if let Some(decoded) = decode_image_base64(data) {
                hashes.push(sha256_bytes(&decoded));
            }
        }
        if !hashes.is_empty() {
            let mut state = self.state.lock().unwrap();
            state.turn_excluded_image_hashes.extend(hashes);
        }
    }

    fn promote_generated_images(
        &self,
        turn_id: u64,
        message_id: Option<u64>,
        raw_images: &[Value],
        source: ImageSource,
        tool_name: Option<&str>,
    ) {
        let check_excluded = source.checks_excluded_hashes();
        for img in raw_images {
            let Some(data) = img.get("data").and_then(Value::as_str) else {
                continue;
            };
            let mime = img
                .get("mimeType")
                .and_then(Value::as_str)
                .unwrap_or("image/png");
            let Some(decoded) = decode_image_base64(data) else {
                continue;
            };
            let raw_hash = sha256_bytes(&decoded);
            if self
                .state
                .lock()
                .unwrap()
                .is_image_hash_excluded(&raw_hash, check_excluded)
            {
                continue;
            }
            let Some(normalized) = validate_and_normalize_generated_image(decoded, mime) else {
                continue;
            };
            let image_id = {
                let mut state = self.state.lock().unwrap();
                if source == ImageSource::CodeRender && !state.shown_artifacts.is_empty() {
                    continue;
                }
                if state.is_image_hash_excluded(&raw_hash, check_excluded)
                    || state.is_image_hash_excluded(&normalized.png_hash, check_excluded)
                {
                    continue;
                }
                state.turn_emitted_image_hashes.insert(raw_hash);
                state.turn_emitted_image_hashes.insert(normalized.png_hash);
                let id = state.generated_images.insert(
                    normalized.png_bytes,
                    normalized.png_base64.clone(),
                    normalized.width,
                    normalized.height,
                );
                if source == ImageSource::CodeRender {
                    state.turn_code_render_ids.push(id);
                }
                id
            };
            self.emit_or_buffer(json!({
                "channel": CHANNEL,
                "event": "generated_image",
                "turnId": turn_id,
                "messageId": message_id,
                "imageId": image_id,
                "mimeType": "image/png",
                "width": normalized.width,
                "height": normalized.height,
                "data": normalized.png_base64,
                "source": source.as_str(),
                "toolName": tool_name,
            }));
        }
    }

    fn emit_published_image(&self, token: &str, turn_id: u64, message_id: Option<u64>) {
        let scope = {
            let s = self.state.lock().unwrap();
            if s.turn_id != turn_id
                || !s.turn_artifacts.contains(token)
                || s.shown_artifacts.contains(token)
            {
                return;
            }
            s.artifact_scope.clone()
        };
        let Some(image) = scope.as_ref().and_then(|scope| scope.load(token)) else {
            return;
        };
        let original = image.info(image.open().is_ok());
        let (data, width, height) = image.preview();
        let Some(bytes) = decode_image_base64(data) else {
            return;
        };
        let data = data.to_string();
        let (image_id, superseded_ids) = {
            let mut state = self.state.lock().unwrap();
            if state.turn_id != turn_id || !state.shown_artifacts.insert(token.into()) {
                return;
            }
            let superseded: Vec<u64> = state.turn_code_render_ids.drain(..).collect();
            for old_id in &superseded {
                state.generated_images.remove(*old_id);
            }
            let id = state.generated_images.insert_image(
                bytes,
                data.clone(),
                width,
                height,
                Some(Arc::new(image)),
            );
            (id, superseded)
        };
        for old_id in superseded_ids {
            self.emit_or_buffer(json!({
                "channel": CHANNEL,
                "event": "remove_generated_image",
                "turnId": turn_id,
                "imageId": old_id,
            }));
        }
        self.emit_or_buffer(json!({
            "channel": CHANNEL, "event": "generated_image", "turnId": turn_id, "messageId": message_id,
            "imageId": image_id, "mimeType": "image/png", "width": width, "height": height,
            "data": data, "original": original,
            "source": ImageSource::Published.as_str(),
            "toolName": artifact::TOOL,
        }));
    }

    fn handle_propose_generated_insert(self: &Arc<Self>, request_id: String, image_id: u64) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let exists = session
                .state
                .lock()
                .unwrap()
                .generated_images
                .get(image_id)
                .is_some();
            if !exists {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "generated_insert_status",
                    "requestId": request_id,
                    "imageId": image_id,
                    "ok": false,
                    "outcome": "unavailable",
                    "text": "该生成图已失效，请重新生成后再插入。",
                }));
                return;
            }
            match session.transport.propose_generated_insert(image_id) {
                Ok(proposal) => {
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "generated_insert_confirm",
                        "requestId": request_id,
                        "imageId": image_id,
                        "ticket": proposal.ticket,
                        "tab": proposal.tab,
                        "target": proposal.target,
                    }));
                }
                Err(text) => {
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "generated_insert_status",
                        "requestId": request_id,
                        "imageId": image_id,
                        "ok": false,
                        "outcome": "unavailable",
                        "text": text,
                    }));
                }
            }
        });
    }

    fn handle_confirm_generated_insert(
        self: &Arc<Self>,
        request_id: String,
        image_id: u64,
        ticket: u32,
    ) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let Some(stored) = session.state.lock().unwrap().generated_images.get(image_id) else {
                session.transport.invalidate_insert();
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "generated_insert_status",
                    "requestId": request_id,
                    "imageId": image_id,
                    "ok": false,
                    "outcome": "stale",
                    "text": "该生成图已失效，未执行写入。",
                }));
                return;
            };
            let outcome = session.transport.commit_generated_insert(
                image_id,
                ticket,
                GeneratedImagePayload {
                    png_base64: &stored.png_base64,
                    width: stored.width,
                    height: stored.height,
                },
            );
            let (ok, outcome_str, text) = outcome.status("已插入当前页面。");
            session.transport.post(json!({
                "channel": CHANNEL,
                "event": "generated_insert_status",
                "requestId": request_id,
                "imageId": image_id,
                "ok": ok,
                "outcome": outcome_str,
                "text": text,
            }));
        });
    }

    fn handle_copy_generated_image(self: &Arc<Self>, request_id: String, image_id: u64) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let Some(stored) = session.state.lock().unwrap().generated_images.get(image_id) else {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "generated_copy_result",
                    "requestId": request_id,
                    "imageId": image_id,
                    "ok": false,
                    "text": "该生成图已失效，无法复制。",
                }));
                return;
            };
            let original = stored.original.as_ref().and_then(|image| image.open().ok());
            let ok = match &original {
                Some(image) => session.transport.copy_original(image),
                None => session.transport.copy_png(&stored.png_bytes),
            };
            session.transport.post(json!({
                "channel": CHANNEL,
                "event": "generated_copy_result",
                "requestId": request_id,
                "imageId": image_id,
                "ok": ok,
                "original": stored.original.as_ref().map(|image| image.info(original.is_some())),
                "text": if ok && original.is_some() {
                    "已复制原图，可手动粘贴。"
                } else if ok {
                    if stored.original.is_some() { "仅有预览，已复制预览。" } else { "已复制图片，可手动粘贴。" }
                } else {
                    "复制图片失败。"
                },
            }));
        });
    }

    fn handle_original_action(self: &Arc<Self>, request_id: String, image_id: u64, save: bool) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let stored = session.state.lock().unwrap().generated_images.get(image_id);
            let source = stored.as_ref().and_then(|image| image.original.as_ref());
            let opened = source.and_then(|image| image.open().ok());
            let original = source.map(|image| image.info(opened.is_some()));
            if save {
                let result = match (opened.as_ref(), stored.as_ref()) {
                    (Some(raw), _) => {
                        let name = raw
                            .path
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or("Pigma-原图");
                        session.transport.save_image(name, &raw.bytes)
                    }
                    (None, Some(image)) => session
                        .transport
                        .save_image("Pigma-仅有预览.png", &image.png_bytes),
                    _ => Err("该生成图已失效。".into()),
                };
                let (ok, text) = match result {
                    Ok(false) => (true, "已取消保存。".into()),
                    Ok(true) if opened.is_some() => (true, "已保存原图。".into()),
                    Ok(true) => (true, "仅有预览，已保存预览。".into()),
                    Err(err) => (false, err),
                };
                session.transport.post(json!({ "channel": CHANNEL, "event": "generated_original_result",
                    "requestId": request_id, "imageId": image_id, "ok": ok, "original": original, "text": text }));
            } else {
                let payload = opened.map(|raw| {
                    json!({ "mimeType": raw.mime(), "data": base64::engine::general_purpose::STANDARD.encode(&raw.bytes) })
                });
                session.transport.post(json!({ "channel": CHANNEL, "event": "generated_original_result",
                    "requestId": request_id, "imageId": image_id, "original": original, "image": payload }));
            }
        });
    }

    fn handle_prepare_continue_edit(self: &Arc<Self>, request_id: String, image_id: u64) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let Some(stored) = session.state.lock().unwrap().generated_images.get(image_id) else {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "continue_edit_prepared",
                    "requestId": request_id,
                    "imageId": image_id,
                    "ok": false,
                    "error": "该生成图已失效或已被清理，无法基于此图继续改",
                }));
                return;
            };
            let source = stored.original.as_ref();
            let opened = source.and_then(|image| image.open().ok());
            let original = source.map(|image| image.info(opened.is_some()));

            let (image_payload, used_preview, note) = match opened {
                Some(raw) if raw.bytes.len() <= MAX_IMAGE_BYTES => (
                    json!({
                        "mimeType": raw.mime(),
                        "data": base64::engine::general_purpose::STANDARD.encode(&raw.bytes),
                    }),
                    false,
                    None,
                ),
                Some(_) => (
                    json!({
                        "mimeType": "image/png",
                        "data": stored.png_base64,
                    }),
                    true,
                    Some("原图超过 16 MiB 限制，已改用聊天预览图作为参考图"),
                ),
                None if source.is_some() => (
                    json!({
                        "mimeType": "image/png",
                        "data": stored.png_base64,
                    }),
                    true,
                    Some("原图已不可访问，已改用聊天预览图作为参考图"),
                ),
                None => (
                    json!({
                        "mimeType": "image/png",
                        "data": stored.png_base64,
                    }),
                    true,
                    Some("此图仅有聊天预览，已挂载预览图作为参考图"),
                ),
            };

            let mut event = json!({
                "channel": CHANNEL,
                "event": "continue_edit_prepared",
                "requestId": request_id,
                "imageId": image_id,
                "ok": true,
                "image": image_payload,
                "usedPreview": used_preview,
            });
            if let Some(info) = original.as_ref() {
                event["original"] = info.clone();
                if let Some(path) = info.get("path").and_then(Value::as_str) {
                    event["sourcePath"] = json!(path);
                }
                if let Some(thread_id) = info.get("threadId").and_then(Value::as_str) {
                    event["threadId"] = json!(thread_id);
                }
                if let Some(thread_turn) = info.get("threadTurn").and_then(Value::as_u64) {
                    event["threadTurn"] = json!(thread_turn);
                }
            }
            if let Some(note) = note {
                event["note"] = json!(note);
            }
            session.transport.post(event);
        });
    }

    fn handle_copy_image_png(self: &Arc<Self>, request_id: String, data: String) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let decoded = match decode_validated_png_base64(&data) {
                Ok(bytes) => bytes,
                Err(err) => {
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "copy_image_result",
                        "requestId": request_id,
                        "ok": false,
                        "text": err,
                    }));
                    return;
                }
            };
            let ok = session.transport.copy_png(&decoded);
            session.transport.post(json!({
                "channel": CHANNEL,
                "event": "copy_image_result",
                "requestId": request_id,
                "ok": ok,
                "text": if ok {
                    "已复制图片，可在画布按 Ctrl+V 粘贴。"
                } else {
                    "复制图片失败。"
                },
            }));
        });
    }

    fn handle_start_generated_image_drag(self: &Arc<Self>, image_id: u64) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let Some(stored) = session.state.lock().unwrap().generated_images.get(image_id) else {
                return;
            };
            if let Some(original) = &stored.original {
                if let Ok(image) = original.open() {
                    let _ = session.transport.start_drag_original(image);
                    return;
                }
                session.transport.post(json!({ "channel": CHANNEL, "event": "generated_original_result",
                    "imageId": image_id, "original": original.info(false), "text": "仅有预览，本次拖拽使用预览。" }));
            }
            let _ = session
                .transport
                .start_drag_png("Pi-生成图", image_id, &stored.png_bytes);
        });
    }

    fn handle_start_image_drag(self: &Arc<Self>, data: String) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let Ok(decoded) = decode_validated_png_base64(&data) else {
                return;
            };
            let seq = {
                let mut state = session.state.lock().unwrap();
                state.next_drag_seq = state.next_drag_seq.wrapping_add(1).max(1);
                state.next_drag_seq
            };
            let _ = session
                .transport
                .start_drag_png("Pi-参考图", seq, &decoded);
        });
    }

    fn start_assistant_message(&self) -> (u64, u64) {
        let mut state = self.state.lock().unwrap();
        state.next_assistant_id += 1;
        let id = state.next_assistant_id;
        state.current_assistant_id = Some(id);
        state.last_assistant_id = Some(id);
        (id, state.turn_id)
    }

    fn ensure_assistant_message(&self) -> (u64, u64, bool) {
        let mut state = self.state.lock().unwrap();
        if let Some(id) = state.current_assistant_id {
            (id, state.turn_id, false)
        } else {
            state.next_assistant_id += 1;
            let id = state.next_assistant_id;
            state.current_assistant_id = Some(id);
            state.last_assistant_id = Some(id);
            (id, state.turn_id, true)
        }
    }

    fn clear_current_assistant(&self) {
        self.state.lock().unwrap().current_assistant_id = None;
    }

    fn current_or_last_assistant_id(&self) -> Option<u64> {
        let s = self.state.lock().unwrap();
        s.current_assistant_id.or(s.last_assistant_id)
    }

    fn refresh_selection_sync(&self, lock: Option<&(u32, String)>, only_if_changed: bool) {
        let Some(host) = self.transport.figwright_host() else { return; };
        let target = || self.transport.foreground_selection_target(host.as_ref());
        // Serialize background polls and shortcut reads so a slow sample cannot overtake a newer one
        let mut last = self.last_selection_emitted.lock().unwrap();
        let source = target();
        let matches = |current: &canvas::ConnectedFile, tab: u32, key: &str| current.tab == tab && current.file_key == key;
        if lock.is_some_and(|(tab, key)| !source.as_ref().is_some_and(|file| matches(file, *tab, key))) {
            return;
        }
        if let Some(file) = source {
            let result = host.read_selection_snapshot(file.tab, &file.file_key);
            if !target().as_ref().is_some_and(|current| matches(current, file.tab, &file.file_key)) {
                return;
            }
            if let Ok(mut snapshot) = result {
                if snapshot.file_name.is_empty() { snapshot.file_name = file.name; }
                let selection = (file.tab, snapshot);
                if !only_if_changed || lock.is_some() || last.as_ref() != Some(&selection) {
                    let (tab, snapshot) = &selection;
                    self.transport.post(json!({
                        "channel": CHANNEL, "event": "selection_changed", "tabId": tab,
                        "fileKey": snapshot.file_key, "fileName": snapshot.file_name,
                        "pageId": snapshot.page_id, "pageName": snapshot.page_name,
                        "selectionCount": snapshot.selection_count, "selection": snapshot.selection,
                        "lock": lock.is_some(),
                    }));
                }
                *last = Some(selection);
                return;
            }
        }
        if last.take().is_some() || !only_if_changed {
            self.transport.post(empty_selection_event());
        }
    }

    fn handle_get_selection_command(self: &Arc<Self>, lock: Option<(u32, String)>) {
        let session = Arc::clone(self);
        std::thread::spawn(move || session.refresh_selection_sync(lock.as_ref(), false));
    }

    fn handle_capture_selection_snapshot_command(
        self: &Arc<Self>,
        request_id: String,
        tab_id: Option<u32>,
        file_key: Option<String>,
        node_ids: Vec<String>,
        remaining_image_slots: Option<usize>,
    ) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let Some(host) = session.transport.figwright_host() else {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "selection_snapshot_result",
                    "requestId": request_id,
                    "ok": false,
                    "error": "当前环境不支持画布截图",
                }));
                return;
            };
            match canvas::capture_selection_snapshot(
                &host,
                tab_id,
                file_key.as_deref(),
                &node_ids,
                remaining_image_slots,
            ) {
                Ok(images) => {
                    let payload_images: Vec<Value> = images
                        .into_iter()
                        .map(|image| {
                            json!({
                                "data": image.data,
                                "mimeType": image.mime_type,
                            })
                        })
                        .collect();
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "selection_snapshot_result",
                        "requestId": request_id,
                        "ok": true,
                        "images": payload_images,
                    }));
                }
                Err(error) => {
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "selection_snapshot_result",
                        "requestId": request_id,
                        "ok": false,
                        "error": error,
                    }));
                }
            }
        });
    }

    fn handle_reveal_node_command(
        self: &Arc<Self>,
        request_id: String,
        node_id: String,
        file_key: Option<String>,
    ) {
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let Some(host) = session.transport.figwright_host() else {
                session.transport.post(json!({
                    "channel": CHANNEL,
                    "event": "reveal_node_result",
                    "requestId": request_id,
                    "ok": false,
                    "revealed": 0,
                    "switchedPage": false,
                    "error": "当前环境不支持画布图层定位",
                }));
                return;
            };
            match canvas::reveal_node(&host, &node_id, file_key.as_deref()) {
                Ok(outcome) if outcome.revealed == 0 => {
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "reveal_node_result",
                        "requestId": request_id,
                        "ok": false,
                        "revealed": 0,
                        "switchedPage": outcome.switched_page,
                        "error": "该图层在当前画布中已不存在",
                    }));
                }
                Ok(outcome) => {
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "reveal_node_result",
                        "requestId": request_id,
                        "ok": true,
                        "revealed": outcome.revealed,
                        "switchedPage": outcome.switched_page,
                    }));
                }
                Err(error) => {
                    session.transport.post(json!({
                        "channel": CHANNEL,
                        "event": "reveal_node_result",
                        "requestId": request_id,
                        "ok": false,
                        "revealed": 0,
                        "switchedPage": false,
                        "error": error,
                    }));
                }
            }
        });
    }
}

pub(super) struct PiChatRuntime {
    session: Arc<PiChatSession>,
    selection_watcher_active: Arc<AtomicBool>,
}

pub(super) fn attach(panel: &Webview) {
    let app = panel.app_handle().clone();
    if panel.label() != LABEL || panel.window().label() != crate::tabs::MAIN {
        return;
    }
    if app.try_state::<PiChatRuntime>().is_none() {
        let transport = Arc::new(TauriPanelTransport { app: app.clone() });
        app.manage(PiChatRuntime {
            session: PiChatSession::new(transport),
            selection_watcher_active: Arc::new(AtomicBool::new(false)),
        });
    }
    let _ = panel.with_webview(move |platform| unsafe {
        let Some(platform) = platform.downcast_ref::<tauri_runtime_wry::Webview>() else {
            return;
        };
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut source = PWSTR::null();
            args.Source(&mut source)?;
            if take_pwstr(source) != ASSET_URL {
                return Ok(());
            }
            let mut message = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut message).is_ok() {
                let text = take_pwstr(message);
                if text.len() <= MAX_WEB_MESSAGE_BYTES {
                    if let Ok(env) = serde_json::from_str::<Envelope>(&text) {
                        if env.channel.as_deref() == Some(CHANNEL) {
                            if let Some(rt) = app.try_state::<PiChatRuntime>() {
                                match env.cmd.as_deref() {
                                    Some("start_canvas_pick") => {
                                        if let (Some(tab), Some(file), Some(id)) = (env.tab_id, env.file_key, env.request_id) {
                                            super::canvas_pick::start(&app, tab, file, id);
                                        }
                                    }
                                    Some("finish_canvas_pick") => {
                                        if let Some(id) = env.request_id {
                                            super::canvas_pick::finish(&app, None, &id);
                                        }
                                    }
                                    Some("canvas_pick_count") => {
                                        if let (Some(id), Some(count)) = (env.request_id, env.count) {
                                            super::canvas_pick::count(&app, &id, count, env.limited.unwrap_or(false));
                                        }
                                    }
                                    _ => rt.session.dispatch_command(env),
                                }
                            }
                        }
                    }
                }
            }
            Ok(())
        }));
        let mut token = 0;
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    });
}

pub(super) fn is_busy(app: &AppHandle) -> bool {
    app.try_state::<PiChatRuntime>()
        .is_some_and(|rt| rt.session.is_busy())
}

pub(super) fn set_panel_open(app: &AppHandle, open: bool) {
    if let Some(rt) = app.try_state::<PiChatRuntime>() {
        rt.session.set_panel_open(open);
        if open
            && rt
                .selection_watcher_active
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
        {
            let session = Arc::clone(&rt.session);
            let active = Arc::clone(&rt.selection_watcher_active);
            std::thread::spawn(move || {
                while session.is_panel_open_and_active() {
                    std::thread::sleep(SELECTION_POLL_INTERVAL);
                    if !session.is_panel_open_and_active() {
                        break;
                    }
                    session.refresh_selection_sync(None, true);
                }
                active.store(false, Ordering::Release);
            });
        }
    }
}

fn empty_selection_event() -> Value {
    json!({ "channel": CHANNEL, "event": "selection_changed", "selectionCount": 0, "selection": [] })
}

pub(super) fn clear_selection_source(app: &AppHandle) {
    post_to_panel(app, empty_selection_event());
}

pub(super) fn request_selection_refresh(app: &AppHandle, lock: Option<(u32, String)>) {
    if let Some(rt) = app.try_state::<PiChatRuntime>() {
        rt.session.handle_get_selection_command(lock);
    }
}

pub(super) fn indicator_state(app: &AppHandle) -> PiIndicatorState {
    app.try_state::<PiChatRuntime>()
        .map(|rt| rt.session.indicator_state())
        .unwrap_or_default()
}

pub(super) fn on_close_requested(app: &AppHandle) -> CloseDecision {
    app.try_state::<PiChatRuntime>()
        .map(|rt| rt.session.on_close_requested())
        .unwrap_or(CloseDecision::AllowClose)
}

pub(super) fn on_exit_prompt_choice(app: &AppHandle, choice: Option<usize>) -> bool {
    app.try_state::<PiChatRuntime>()
        .is_some_and(|rt| rt.session.on_exit_prompt_choice(choice))
}

pub(super) fn shut_down(app: &AppHandle) {
    if let Some(rt) = app.try_state::<PiChatRuntime>() {
        rt.session.shut_down();
    }
}

pub(super) fn apply_theme(app: &AppHandle, theme: &Value) {
    post_to_panel(app, build_theme_event(theme));
}

pub(super) fn post_to_panel(app: &AppHandle, payload: Value) {
    let Some(panel) = app.get_webview(LABEL) else {
        return;
    };
    let Ok(json_text) = serde_json::to_string(&payload) else {
        return;
    };
    let _ = panel.with_webview(move |platform| unsafe {
        let Some(platform) = platform.downcast_ref::<tauri_runtime_wry::Webview>() else {
            return;
        };
        if let Ok(core) = platform.controller().CoreWebView2() {
            let message = CoTaskMemPWSTR::from(json_text.as_str());
            let _ = core.PostWebMessageAsJson(*message.as_ref().as_pcwstr());
        }
    });
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn current_workspace(state: &mut ChatState) -> PathBuf {
    if let Some(ws) = &state.workspace {
        return ws.clone();
    }
    let resolved = resolve_workspace_root(None);
    state.workspace = Some(resolved.clone());
    resolved
}

fn apply_workspace_fields(status: &mut SessionStatusPayload, workspace: &Path) {
    let ws_str = workspace.to_string_lossy().trim().to_string();
    status.workspace = (!ws_str.is_empty()).then_some(ws_str);
    status.git_branch = read_git_branch(workspace);
}

fn refresh_status_with_client(
    state: &Mutex<ChatState>,
    client: &PiRpcClient,
    workspace: &Path,
    include_models: bool,
) -> SessionStatusPayload {
    let apply = read_status(client, workspace, include_models);
    apply(&mut state.lock().unwrap())
}

fn read_status(
    client: &PiRpcClient,
    workspace: &Path,
    include_models: bool,
) -> impl FnOnce(&mut ChatState) -> SessionStatusPayload + use<> {
    let ws_str = workspace.to_string_lossy().trim().to_string();
    let workspace_value = (!ws_str.is_empty()).then_some(ws_str);
    let git_branch = read_git_branch(workspace);
    let state_res = client.get_state(STATUS_TIMEOUT).ok();
    let models_res = if include_models {
        client.get_available_models(STATUS_TIMEOUT).ok()
    } else {
        None
    };
    let levels_res = client.get_available_thinking_levels(STATUS_TIMEOUT).ok();
    let stats_res = client.get_session_stats(STATUS_TIMEOUT).ok();

    move |state| {
        state.status.workspace = workspace_value;
        state.status.git_branch = git_branch;
        if let Some(s) = state_res {
            state.status.model = s.model;
            state.status.thinking_level = s.thinking_level;
            state.status.session_id = s.session_id;
            state.status.session_file = s.session_file;
            state.status.session_name = s.session_name;
        }
        if let Some(models) = models_res {
            state.status.available_models = models;
        }
        if let Some(levels) = levels_res {
            state.status.available_thinking_levels = levels;
        }
        if let Some(stats) = stats_res {
            state.status.stats = Some(stats);
        }
        state.status_loaded = true;
        state.status.clone()
    }
}

fn model_identity_for(model: &ModelOption) -> String {
    format!("{}/{}", model.provider, model.id)
}

fn apply_usage_event(
    state: &Mutex<ChatState>,
    usage: SubscriptionUsage,
) -> Option<SessionStatusPayload> {
    let mut guard = state.lock().unwrap();
    let expected_model = guard
        .pending_model_target
        .clone()
        .or_else(|| guard.status.model.as_ref().map(model_identity_for));
    if let (Some(tagged), Some(expected)) = (usage.model.as_deref(), expected_model.as_deref()) {
        if tagged != expected {
            return None;
        }
    }
    if usage.available {
        if let Some(changed_at_ms) = guard.status.model_changed_at_ms {
            let published_at_ms = usage.published_at_ms.unwrap_or(usage.captured_at_ms);
            if published_at_ms < changed_at_ms {
                return None;
            }
        }
    }
    guard.status.set_usage(usage);
    Some(guard.status.clone())
}

fn switch_model_with_client(
    state: &Mutex<ChatState>,
    client: &PiRpcClient,
    workspace: &Path,
    provider: &str,
    model_id: &str,
) -> Result<SessionStatusPayload, String> {
    switch_model_with_client_observing(state, client, workspace, provider, model_id, || {})
}

fn switch_model_with_client_observing<F: FnOnce()>(
    state: &Mutex<ChatState>,
    client: &PiRpcClient,
    workspace: &Path,
    provider: &str,
    model_id: &str,
    on_switching: F,
) -> Result<SessionStatusPayload, String> {
    let provider = provider.trim();
    let model_id = model_id.trim();
    if provider.is_empty() || model_id.is_empty() {
        return Err("请选择有效的模型。".to_string());
    }
    let switch_started_at_ms = now_unix_ms();
    let target_identity = format!("{provider}/{model_id}");
    let (previous_usage, previous_model_changed_at_ms) = {
        let mut guard = state.lock().unwrap();
        if guard.is_busy() {
            return Err("任务运行中，暂时不能切换模型。".to_string());
        }
        if guard
            .status
            .model
            .as_ref()
            .is_some_and(|model| model.provider == provider && model.id == model_id)
        {
            return Ok(guard.status.clone());
        }
        guard.switching = true;
        guard.pending_model_target = Some(target_identity);
        let previous_usage = guard.status.usage.clone();
        let previous_changed = guard.status.model_changed_at_ms;
        guard.status.set_usage(SubscriptionUsage::unavailable());
        guard.status.model_changed_at_ms = Some(switch_started_at_ms);
        (previous_usage, previous_changed)
    };
    on_switching();

    let set_res = client.set_model(provider, model_id, MODEL_SWITCH_TIMEOUT);
    let switched_model = match set_res {
        Ok(model) => model,
        Err(err) => {
            let mut guard = state.lock().unwrap();
            guard.switching = false;
            guard.pending_model_target = None;
            guard.status.set_usage(previous_usage);
            guard.status.model_changed_at_ms = previous_model_changed_at_ms;
            return Err(format!("切换模型失败：{err}。当前模型保持不变。"));
        }
    };

    let state_res = client.get_state(STATUS_TIMEOUT).ok();
    let levels_res = client.get_available_thinking_levels(STATUS_TIMEOUT).ok();
    let stats_res = client.get_session_stats(STATUS_TIMEOUT).ok();

    let mut guard = state.lock().unwrap();
    guard.pending_model_target = None;
    apply_workspace_fields(&mut guard.status, workspace);
    // The cross-model switch succeeded: clear model-derived fields before applying fresh RPC results.
    // Failed set_model returns above, so the previous model's selection and stats stay intact.
    guard.status.model = Some(switched_model);
    guard.status.thinking_level = None;
    guard.status.available_thinking_levels.clear();
    guard.status.stats = None;
    if let Some(s) = state_res {
        if s.model.is_some() {
            guard.status.model = s.model;
        }
        guard.status.thinking_level = s.thinking_level;
        guard.status.session_id = s.session_id.or_else(|| guard.status.session_id.clone());
        guard.status.session_file = s.session_file.or_else(|| guard.status.session_file.clone());
        guard.status.session_name = s.session_name;
    }
    if let Some(levels) = levels_res {
        guard.status.available_thinking_levels = levels;
    }
    if let Some(stats) = stats_res {
        guard.status.stats = Some(stats);
    }
    guard.status.model_changed_at_ms = Some(switch_started_at_ms);
    guard.switching = false;
    Ok(guard.status.clone())
}

fn switch_thinking_level_with_client(
    state: &Mutex<ChatState>,
    client: &PiRpcClient,
    workspace: &Path,
    level: &str,
) -> Result<SessionStatusPayload, String> {
    switch_thinking_level_with_client_observing(state, client, workspace, level, || {})
}

fn switch_thinking_level_with_client_observing<F: FnOnce()>(
    state: &Mutex<ChatState>,
    client: &PiRpcClient,
    workspace: &Path,
    level: &str,
    on_switching: F,
) -> Result<SessionStatusPayload, String> {
    let trimmed = level.trim();
    if trimmed.is_empty() {
        return Err("请选择有效的推理档位。".to_string());
    }
    {
        let mut guard = state.lock().unwrap();
        if guard.is_busy() {
            return Err("任务运行中，暂时不能切换推理档位。".to_string());
        }
        if !guard.status.available_thinking_levels.is_empty()
            && !guard
                .status
                .available_thinking_levels
                .iter()
                .any(|l| l == trimmed)
        {
            return Err(format!("当前模型不支持推理档位：{trimmed}。"));
        }
        guard.switching = true;
    }
    on_switching();

    if let Err(err) = client.set_thinking_level(trimmed, THINKING_SWITCH_TIMEOUT) {
        state.lock().unwrap().switching = false;
        return Err(format!("切换推理档位失败：{err}。当前档位保持不变。"));
    }

    let state_res = client.get_state(STATUS_TIMEOUT).ok();
    let levels_res = client.get_available_thinking_levels(STATUS_TIMEOUT).ok();
    let stats_res = client.get_session_stats(STATUS_TIMEOUT).ok();

    let mut guard = state.lock().unwrap();
    apply_workspace_fields(&mut guard.status, workspace);
    if let Some(s) = state_res {
        if s.model.is_some() {
            guard.status.model = s.model;
        }
        guard.status.thinking_level = s.thinking_level.or_else(|| Some(trimmed.to_string()));
        guard.status.session_id = s.session_id.or_else(|| guard.status.session_id.clone());
        guard.status.session_file = s.session_file.or_else(|| guard.status.session_file.clone());
        guard.status.session_name = s.session_name;
    } else {
        guard.status.thinking_level = Some(trimmed.to_string());
    }
    if let Some(levels) = levels_res {
        guard.status.available_thinking_levels = levels;
    }
    if let Some(stats) = stats_res {
        guard.status.stats = Some(stats);
    }
    guard.switching = false;
    Ok(guard.status.clone())
}

fn sha256_bytes(bytes: &[u8]) -> [u8; 32] {
    let digest = Sha256::digest(bytes);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn tool_base_name(name: &str) -> String {
    name.trim()
        .rsplit(['/', ':'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn is_read_tool(name: &str) -> bool {
    tool_base_name(name) == "read"
}

fn is_inspection_image_tool(name: &str) -> bool {
    tool_base_name(name) == "get_screenshot"
}

fn is_production_tool(name: &str) -> bool {
    matches!(tool_base_name(name).as_str(), "bash" | "write" | "edit")
}

fn is_native_generate_image_tool(name: &str) -> bool {
    tool_base_name(name) == "generate_image"
}

fn normalize_rel_key(raw: &str) -> String {
    let mut normalized = raw.trim().replace('\\', "/");
    while let Some(rest) = normalized.strip_prefix("./") {
        normalized = rest.to_string();
    }
    normalized.to_ascii_lowercase()
}

fn extract_generated_image_meta(message: &Value) -> Option<GeneratedImageMeta> {
    let details = message.get("details")?.as_object()?;
    let relative_path = details
        .get("relativePath")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let thread_id = details
        .get("threadId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let thread_turn = details
        .get("threadTurn")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok());
    if relative_path.is_empty() && thread_id.is_none() {
        return None;
    }
    Some(GeneratedImageMeta {
        relative_path,
        thread_id,
        thread_turn,
    })
}

fn extract_arg_path(args: &Value) -> Option<String> {
    let obj = args.as_object()?;
    for key in ["path", "file_path", "filePath"] {
        if let Some(value) = obj
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(value.to_string());
        }
    }
    None
}

fn extract_production_hints(args: &Value) -> Vec<String> {
    let mut hints = Vec::new();
    if let Some(obj) = args.as_object() {
        for key in ["path", "file_path", "filePath", "command", "cmd"] {
            if let Some(value) = obj
                .get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                hints.push(value.to_string());
            }
        }
    } else if let Some(s) = args.as_str().map(str::trim).filter(|s| !s.is_empty()) {
        hints.push(s.to_string());
    }
    hints
}

fn decode_validated_png_base64(data: &str) -> Result<Vec<u8>, &'static str> {
    let trimmed = data.trim();
    if trimmed.is_empty() {
        return Err("图片数据为空，无法处理。");
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(trimmed.as_bytes())
        .map_err(|_| "图片编码无效。")?;
    super::drag::validate_png_bytes(&decoded)?;
    Ok(decoded)
}

fn decode_image_base64(data: &str) -> Option<Vec<u8>> {
    let trimmed = data.trim();
    if trimmed.is_empty() {
        return None;
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(trimmed.as_bytes())
        .ok()?;
    if decoded.is_empty() || decoded.len() > MAX_IMAGE_BYTES {
        return None;
    }
    Some(decoded)
}

fn validate_and_normalize_generated_image(
    decoded: Vec<u8>,
    mime_type: &str,
) -> Option<NormalizedImage> {
    if mime_type.to_ascii_lowercase().contains("svg") {
        return None;
    }
    let format = image::guess_format(&decoded).ok()?;
    if !matches!(
        format,
        ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Gif
    ) {
        return None;
    }
    let img = image::load_from_memory_with_format(&decoded, format).ok()?;
    let width = img.width();
    let height = img.height();
    if width == 0
        || height == 0
        || width > MAX_GENERATED_IMAGE_DIM
        || height > MAX_GENERATED_IMAGE_DIM
    {
        return None;
    }
    let png_bytes = if format == ImageFormat::Png {
        decoded
    } else {
        let mut out = Vec::new();
        img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .ok()?;
        if out.is_empty() || out.len() > MAX_IMAGE_BYTES {
            return None;
        }
        out
    };
    let png_hash = sha256_bytes(&png_bytes);
    let png_base64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
    Some(NormalizedImage {
        png_bytes,
        png_base64,
        png_hash,
        width,
        height,
    })
}

const MAX_FILE_ATTACHMENTS: usize = 6;
const MAX_FILE_ATTACHMENT_BYTES: usize = 20 * 1024 * 1024;
const MAX_STAGED_ATTACHMENTS: usize = 64;

const ALLOWED_FILE_EXTENSIONS: &[&str] = &[
    "xlsx", "xls", "xlsm", "csv", "tsv", "md", "markdown", "txt", "rtf", "log", "pdf", "docx",
    "doc", "pptx", "json", "jsonc", "yaml", "yml", "toml", "xml", "ini", "html", "htm", "css",
    "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "sql", "svg",
];

static ATTACHMENT_SEQ: AtomicU64 = AtomicU64::new(1);

struct DecodedImage {
    hash: [u8; 32],
    bytes: Vec<u8>,
    format: &'static str,
    ext: &'static str,
    dimensions: Option<(u32, u32)>,
}

#[derive(Debug, Clone)]
struct StagedImage {
    index: usize,
    format: &'static str,
    dimensions: Option<(u32, u32)>,
    path: PathBuf,
}

#[derive(Debug, Clone)]
struct StagedAttachment {
    name: String,
    size: usize,
    path: PathBuf,
}

fn image_format_meta(mime_type: &str) -> Option<(&'static str, &'static str, ImageFormat)> {
    match mime_type {
        "image/png" => Some(("PNG", "png", ImageFormat::Png)),
        "image/jpeg" => Some(("JPEG", "jpg", ImageFormat::Jpeg)),
        "image/webp" => Some(("WebP", "webp", ImageFormat::WebP)),
        _ => None,
    }
}

fn is_valid_image_bytes(mime_type: &str, bytes: &[u8]) -> bool {
    match mime_type {
        "image/png" => bytes.starts_with(&PNG_SIGNATURE),
        "image/jpeg" => bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF,
        "image/webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

fn decode_validated_images(images: &[PromptImage]) -> Result<Vec<DecodedImage>, String> {
    if images.len() > MAX_IMAGES {
        return Err("最多保留 4 张参考图，每张不超过 16 MiB。".to_string());
    }
    let mut out = Vec::with_capacity(images.len());
    for img in images {
        let Some((format_label, ext, image_format)) = image_format_meta(&img.mime_type) else {
            return Err("仅支持 PNG、JPG、WebP 参考图。".to_string());
        };
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(img.data.as_bytes())
            .map_err(|_| "参考图编码无效，未发送。".to_string())?;
        if decoded.is_empty() || decoded.len() > MAX_IMAGE_BYTES {
            return Err("参考图大小超出限制（单张不超过 16 MiB）。".to_string());
        }
        if !is_valid_image_bytes(&img.mime_type, &decoded) {
            return Err("参考图文件内容与图片格式不匹配。".to_string());
        }
        let dimensions = image::ImageReader::with_format(Cursor::new(&decoded), image_format)
            .into_dimensions()
            .ok()
            .filter(|(w, h)| *w > 0 && *h > 0);
        out.push(DecodedImage {
            hash: sha256_bytes(&decoded),
            bytes: decoded,
            format: format_label,
            ext,
            dimensions,
        });
    }
    Ok(out)
}

#[cfg(test)]
fn validate_images(images: &[PromptImage]) -> Result<Vec<[u8; 32]>, String> {
    decode_validated_images(images).map(|items| items.into_iter().map(|img| img.hash).collect())
}

fn stage_reference_images(
    support_dir: &Path,
    images: &[DecodedImage],
) -> Result<Vec<StagedImage>, String> {
    if images.is_empty() {
        return Ok(Vec::new());
    }
    let attach_dir = support_dir.join("attachments");
    std::fs::create_dir_all(&attach_dir)
        .map_err(|e| format!("无法创建会话附件目录：{e}"))?;

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let mut staged = Vec::with_capacity(images.len());
    for (idx, img) in images.iter().enumerate() {
        let index = idx + 1;
        let seq = ATTACHMENT_SEQ.fetch_add(1, Ordering::Relaxed);
        let target = attach_dir.join(format!("{now_ms}-{seq}-ref-{index}.{}", img.ext));
        std::fs::write(&target, &img.bytes)
            .map_err(|e| format!("写入参考图原件「图 {index}」失败：{e}"))?;
        staged.push(StagedImage {
            index,
            format: img.format,
            dimensions: img.dimensions,
            path: target,
        });
    }
    prune_staged_attachments(&attach_dir);
    Ok(staged)
}

fn sanitize_attachment_name(raw: &str) -> Result<(String, String), String> {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();
    if base.is_empty() || base == "." || base == ".." {
        return Err("附件文件名无效。".to_string());
    }
    let (raw_stem, raw_ext) = match base.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() => (s, e.to_ascii_lowercase()),
        _ => return Err(format!("附件缺少有效扩展名：{base}")),
    };
    if !ALLOWED_FILE_EXTENSIONS.contains(&raw_ext.as_str()) {
        return Err(format!("不支持的附件格式：.{raw_ext}"));
    }
    let clean_stem: String = raw_stem
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .take(64)
        .collect();
    let stem = clean_stem.trim_matches([' ', '.']);
    let stem = if stem.is_empty() { "file" } else { stem };
    Ok((format!("{stem}.{raw_ext}"), raw_ext))
}

fn format_file_size(bytes: usize) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    }
}

fn prune_staged_attachments(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(SystemTime, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
            Some((mtime, e.path()))
        })
        .collect();
    if files.len() <= MAX_STAGED_ATTACHMENTS {
        return;
    }
    files.sort_by_key(|(mtime, _)| *mtime);
    let remove_count = files.len() - MAX_STAGED_ATTACHMENTS;
    for (_, path) in files.into_iter().take(remove_count) {
        let _ = std::fs::remove_file(path);
    }
}

fn validate_and_stage_files(
    support_dir: &Path,
    files: &[PromptFile],
) -> Result<Vec<StagedAttachment>, String> {
    if files.len() > MAX_FILE_ATTACHMENTS {
        return Err("最多附加 6 个文档文件，单个不超过 20 MiB。".to_string());
    }
    let mut decoded_entries = Vec::with_capacity(files.len());
    for file in files {
        let (safe_name, _ext) = sanitize_attachment_name(&file.name)?;
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(file.data.as_bytes())
            .map_err(|_| format!("附件「{safe_name}」编码无效，未发送。"))?;
        if decoded.len() > MAX_FILE_ATTACHMENT_BYTES {
            return Err(format!("附件「{safe_name}」超过 20 MiB 上限。"));
        }
        let _ = &file.mime_type;
        decoded_entries.push((safe_name, decoded));
    }

    let attach_dir = support_dir.join("attachments");
    std::fs::create_dir_all(&attach_dir)
        .map_err(|e| format!("无法创建会话附件目录：{e}"))?;

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let mut staged = Vec::with_capacity(decoded_entries.len());
    for (safe_name, bytes) in decoded_entries {
        let seq = ATTACHMENT_SEQ.fetch_add(1, Ordering::Relaxed);
        let target = attach_dir.join(format!("{now_ms}-{seq}-{safe_name}"));
        std::fs::write(&target, &bytes)
            .map_err(|e| format!("写入附件「{safe_name}」失败：{e}"))?;
        staged.push(StagedAttachment {
            name: safe_name,
            size: bytes.len(),
            path: target,
        });
    }
    prune_staged_attachments(&attach_dir);
    Ok(staged)
}

fn format_prompt_with_files(text: &str, staged: &[StagedAttachment]) -> String {
    if staged.is_empty() {
        return text.to_string();
    }
    let mut out = String::from("[用户附件文件]\n");
    for item in staged {
        let display_path = item.path.to_string_lossy();
        out.push_str(&format!(
            "- {}（{}）：{}\n",
            item.name,
            format_file_size(item.size),
            display_path
        ));
    }
    out.push_str("请按需直接读取上述本地文件（文本类可直接 read，表格/文档可用脚本解析）。");
    if !text.trim().is_empty() {
        out.push_str("\n\n");
        out.push_str(text);
    }
    out
}

const MAX_IMAGE_THREAD_ID_LEN: usize = artifact::MAX_THREAD_ID_LEN;
const MAX_IMAGE_THREAD_PATH_LEN: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq)]
struct ImageThreadContext {
    thread_id: String,
    source_path: Option<String>,
    thread_turn: Option<u32>,
}

fn sanitize_image_thread_field(raw: Option<&str>, max_len: usize) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() || trimmed.len() > max_len || trimmed.chars().any(char::is_control) {
        return None;
    }
    Some(trimmed.to_string())
}

impl ImageThreadContext {
    fn from_envelope(
        thread_id: Option<&str>,
        source_path: Option<&str>,
        thread_turn: Option<u32>,
    ) -> Option<Self> {
        let thread_id = artifact::sanitize_thread_id(thread_id)?;
        let source_path = sanitize_image_thread_field(source_path, MAX_IMAGE_THREAD_PATH_LEN);
        Some(Self {
            thread_id,
            source_path,
            thread_turn,
        })
    }
}

const SELECTION_PROMPT_HEADER: &str = "[当前 Figma 选区上下文]\n";
const MAX_SELECTION_PROMPT_NODES: usize = 30;

fn format_prompt_with_selection_context(text: &str, ctx: Option<&SelectionContext>) -> String {
    let Some(ctx) = ctx else {
        return text.to_string();
    };
    if ctx.selection.is_empty() {
        return text.to_string();
    }
    let mut out = String::from(SELECTION_PROMPT_HEADER);
    let file_name = ctx.file_name.as_deref().unwrap_or("").lines().collect::<Vec<_>>().join(" ");
    let file_name = file_name.trim();
    let file_key = ctx.file_key.as_deref().map(str::trim).unwrap_or("");
    match (file_name.is_empty(), file_key.is_empty()) {
        (false, false) => out.push_str(&format!("文件：{file_name} ({file_key})\n")),
        (false, true) => out.push_str(&format!("文件：{file_name}\n")),
        (true, false) => out.push_str(&format!("文件标识：{file_key}\n")),
        (true, true) => {}
    }
    let page_name = ctx.page_name.as_deref().unwrap_or("").lines().collect::<Vec<_>>().join(" ");
    let page_name = page_name.trim();
    let page_id = ctx.page_id.as_deref().map(str::trim).unwrap_or("");
    match (page_name.is_empty(), page_id.is_empty()) {
        (false, false) => out.push_str(&format!("页面：{page_name} ({page_id})\n")),
        (false, true) => out.push_str(&format!("页面：{page_name}\n")),
        (true, false) => out.push_str(&format!("页面：{page_id}\n")),
        (true, true) => {}
    }
    let scope = ctx.scope.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if let Some(scope) = scope {
        if let Ok(meta) = serde_json::to_string(&json!({ "scope": scope })) {
            out.push_str(&format!("组件作用域：{meta}\n"));
        }
    }
    let count = ctx.selection_count.unwrap_or(ctx.selection.len()).max(ctx.selection.len());
    let mut has_instance = false;
    out.push_str(&format!("选中图层 ({count})："));
    for node in ctx.selection.iter().take(MAX_SELECTION_PROMPT_NODES) {
        let name = node.name.lines().collect::<Vec<_>>().join(" ");
        let name = name.trim();
        let display_name = if name.is_empty() { "未命名图层" } else { name };
        let node_type = node.node_type.trim();
        let id = node.id.trim();
        out.push_str(&format!(
            "\n- {display_name} ({node_type}, {id}, {}x{})",
            node.width, node.height
        ));
        if let Some(id) = node.page_id.as_deref().filter(|id| !id.is_empty() && Some(*id) != ctx.page_id.as_deref()) {
            let name = node.page_name.as_deref().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
            if name.is_empty() {
                out.push_str(&format!("\n  页面：{id}"));
            } else {
                out.push_str(&format!("\n  页面：{name} ({id})"));
            }
        }
        if node.lineage.owning_instance_id.is_some() || node.lineage.main_component_id.is_some() {
            has_instance = true;
            if let Ok(meta) = serde_json::to_string(&node.lineage) {
                out.push_str(&format!("\n  组件血缘：{meta}"));
            }
        }
    }
    if has_instance || scope.is_some() {
        if scope == Some("main_component") {
            out.push_str("\n组件修改要求：用户已指定同步改主组件，请直接修改对应本文件主组件（外部只读库实例除外）");
        } else {
            out.push_str("\n组件修改要求：默认仅修改当前实例（文本/填充/显隐等属性覆盖）；若需求涉及实例禁止的增删或重组子图层结构，请先调用 ask_question 确认：修改主组件（同步更新本文件实例，外部库除外）/ 解绑此实例（Detach）后仅修改当前这 1 处 / 复制出新组件并替换当前实例");
        }
    }
    if !text.trim().is_empty() {
        out.push_str("\n\n");
        out.push_str(text);
    }
    out
}

fn format_prompt_with_image_thread(text: &str, thread: Option<&ImageThreadContext>) -> String {
    let Some(thread) = thread else {
        return text.to_string();
    };
    let mut out = String::from("[续改生图线程]\n");
    out.push_str(&format!("- continueThreadId：{}\n", thread.thread_id));
    if let Some(path) = thread.source_path.as_deref() {
        out.push_str(&format!("- sourcePath：{path}\n"));
    }
    if let Some(turn) = thread.thread_turn {
        out.push_str(&format!("- threadTurn：{turn}\n"));
    }
    out.push_str("本轮为「基于此图继续改」，调用 generate_image 时请传入上述 continueThreadId，并将本轮附带的无损参考图原件路径传入 referenceImages");
    if !text.trim().is_empty() {
        out.push_str("\n\n");
        out.push_str(text);
    }
    out
}

fn format_prompt_with_attachments(
    text: &str,
    images: &[StagedImage],
    files: &[StagedAttachment],
) -> String {
    if images.is_empty() {
        return format_prompt_with_files(text, files);
    }
    let mut out = String::from("[用户参考图原件]\n");
    for item in images {
        let display_path = item.path.to_string_lossy();
        match item.dimensions {
            Some((w, h)) => out.push_str(&format!(
                "- 图 {}（{}，{} × {}）：{}\n",
                item.index, item.format, w, h, display_path
            )),
            None => out.push_str(&format!(
                "- 图 {}（{}）：{}\n",
                item.index, item.format, display_path
            )),
        }
    }
    out.push_str("以上是本轮随消息附带的无损参考图原件；调用 generate_image 等工具需要引用参考图时，请直接使用上述本地绝对路径");
    let rest = format_prompt_with_files(text, files);
    if !rest.trim().is_empty() {
        out.push_str("\n\n");
        out.push_str(&rest);
    }
    out
}

fn attachment_picker_extensions() -> Vec<&'static str> {
    let mut exts = Vec::with_capacity(4 + ALLOWED_FILE_EXTENSIONS.len());
    exts.extend_from_slice(&["png", "jpg", "jpeg", "webp"]);
    exts.extend_from_slice(ALLOWED_FILE_EXTENSIONS);
    exts
}

fn load_clipboard_attachment_items(paths: &[PathBuf]) -> (Vec<Value>, Option<String>) {
    load_attachment_items_from_paths(paths)
}

fn load_attachment_items_from_paths(paths: &[PathBuf]) -> (Vec<Value>, Option<String>) {
    let mut items = Vec::new();
    let mut image_count = 0usize;
    let mut file_count = 0usize;
    let mut first_error: Option<String> = None;

    for path in paths {
        let Ok(meta) = std::fs::metadata(path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();

        let image_mime = match ext.as_str() {
            "png" => Some("image/png"),
            "jpg" | "jpeg" => Some("image/jpeg"),
            "webp" => Some("image/webp"),
            _ => None,
        };

        if let Some(mime) = image_mime {
            if image_count >= MAX_IMAGES || meta.len() as usize > MAX_IMAGE_BYTES {
                first_error.get_or_insert_with(|| "最多保留 4 张参考图，每张不超过 16 MiB".to_string());
                continue;
            }
            if let Ok(bytes) = std::fs::read(path) {
                if !bytes.is_empty() && bytes.len() <= MAX_IMAGE_BYTES && is_valid_image_bytes(mime, &bytes) {
                    items.push(json!({
                        "kind": "image",
                        "name": name,
                        "mimeType": mime,
                        "size": bytes.len(),
                        "data": base64::engine::general_purpose::STANDARD.encode(&bytes),
                    }));
                    image_count += 1;
                }
            }
            continue;
        }

        if ALLOWED_FILE_EXTENSIONS.contains(&ext.as_str()) {
            if file_count >= MAX_FILE_ATTACHMENTS || meta.len() as usize > MAX_FILE_ATTACHMENT_BYTES {
                first_error.get_or_insert_with(|| "最多附加 6 个文档文件，单个不超过 20 MiB".to_string());
                continue;
            }
            if let Ok(bytes) = std::fs::read(path) {
                if bytes.len() <= MAX_FILE_ATTACHMENT_BYTES {
                    items.push(json!({
                        "kind": "file",
                        "name": name,
                        "size": bytes.len(),
                        "data": base64::engine::general_purpose::STANDARD.encode(&bytes),
                    }));
                    file_count += 1;
                }
            }
        } else {
            first_error.get_or_insert_with(|| format!("不支持的文件格式：{name}"));
        }
    }

    (items, first_error)
}

fn has_session_dir_override() -> bool {
    std::env::var("MYFIGMA_PI_SESSION_DIR")
        .ok()
        .is_some_and(|v| !v.trim().is_empty())
}

fn resolve_session_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(override_dir) = std::env::var("MYFIGMA_PI_SESSION_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取本地数据目录：{e}"))?;
    Ok(data_dir.join("pi-sessions"))
}

fn extract_result_text(result: Option<&Value>) -> String {
    let Some(content) = result.and_then(|r| r.get("content")).and_then(Value::as_array) else {
        return String::new();
    };
    content
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|b| b.get("text").and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn extract_content_blocks(content: Option<&Value>) -> (String, String, Vec<Value>) {
    let mut texts = Vec::new();
    let mut thinkings = Vec::new();
    let mut images = Vec::new();
    if let Some(arr) = content.and_then(Value::as_array) {
        for block in arr {
            match block.get("type").and_then(Value::as_str) {
                Some("text") => {
                    if let Some(t) = block.get("text").and_then(Value::as_str) {
                        if !t.is_empty() {
                            texts.push(t);
                        }
                    }
                }
                Some("thinking") => {
                    if let Some(t) = block.get("thinking").and_then(Value::as_str) {
                        if !t.is_empty() {
                            thinkings.push(t);
                        }
                    }
                }
                Some("image") => {
                    if let Some(data) = block.get("data").and_then(Value::as_str) {
                        if !data.trim().is_empty() {
                            let mime = block
                                .get("mimeType")
                                .and_then(Value::as_str)
                                .unwrap_or("image/png");
                            images.push(json!({ "data": data, "mimeType": mime }));
                        }
                    }
                }
                _ => {}
            }
        }
    }
    (texts.join("\n"), thinkings.join("\n"), images)
}

struct HydratedTool {
    id: String,
    name: String,
    status: String,
    args: String,
    detail: String,
    is_error: bool,
}

struct HydratedImageCandidate {
    normalized: NormalizedImage,
    original: Option<Arc<artifact::Published>>,
    source: ImageSource,
    tool_name: Option<String>,
}

const STAGED_PROMPT_HEADERS: &[&str] = &[
    SELECTION_PROMPT_HEADER,
    "[续改生图线程]\n",
    "[用户参考图原件]\n",
    "[用户附件文件]\n",
];

fn split_staged_prompt(mut rest: &str) -> (&str, Option<&str>) {
    let mut selection = None;
    while let Some((header, block)) = STAGED_PROMPT_HEADERS
        .iter()
        .find_map(|&header| rest.strip_prefix(header).map(|block| (header, block)))
    {
        let (body, tail) = block.split_once("\n\n").unwrap_or((block, ""));
        if header == SELECTION_PROMPT_HEADER && selection.is_none() {
            selection = Some(body);
        }
        rest = tail;
    }
    (rest, selection)
}

fn strip_staged_files_prefix(text: &str) -> &str {
    split_staged_prompt(text).0
}

fn hydrated_selection_pills(context: Option<&str>) -> Vec<Value> {
    let Some(context) = context else {
        return Vec::new();
    };
    let file_key = context.lines().find_map(|line| {
        line.strip_prefix("文件标识：").or_else(|| {
            let file = line.strip_prefix("文件：")?;
            file.rsplit_once(" (")?.1.strip_suffix(')')
        })
    });
    context
        .lines()
        .filter_map(|line| {
            let (label, metadata) = line.strip_prefix("- ")?.rsplit_once(" (")?;
            let mut fields = metadata.strip_suffix(')')?.split(", ");
            let _node_type = fields.next()?;
            let node_id = fields.next()?;
            let (width, height) = fields.next()?.split_once('x')?;
            if fields.next().is_some()
                || !node_id.contains([':', '-'])
                || !node_id.chars().all(|c| c.is_ascii_digit() || "I:;-".contains(c))
                || width.parse::<i64>().is_err()
                || height.parse::<i64>().is_err()
            {
                return None;
            }
            Some(json!({"nodeId": node_id, "label": label, "fileKey": file_key}))
        })
        .take(MAX_SELECTION_PROMPT_NODES)
        .collect()
}

fn normalize_fork_text(text: &str) -> String {
    let lf = text.replace("\r\n", "\n");
    strip_staged_files_prefix(&lf).trim().to_string()
}

fn match_fork_message<'a>(
    fork_messages: &'a [ForkMessage],
    user_turn_index: Option<usize>,
    expected_text: &str,
) -> Option<&'a ForkMessage> {
    if fork_messages.is_empty() {
        return None;
    }
    let norm_expected = normalize_fork_text(expected_text);
    let raw_expected = expected_text.replace("\r\n", "\n").trim().to_string();
    if let Some(idx) = user_turn_index {
        if let Some(candidate) = fork_messages.get(idx) {
            if norm_expected.is_empty()
                || normalize_fork_text(&candidate.text) == norm_expected
                || candidate.text.replace("\r\n", "\n").trim() == raw_expected
            {
                return Some(candidate);
            }
        }
    }
    if norm_expected.is_empty() {
        return None;
    }
    let matches: Vec<&ForkMessage> = fork_messages
        .iter()
        .filter(|m| {
            normalize_fork_text(&m.text) == norm_expected
                || m.text.replace("\r\n", "\n").trim() == raw_expected
        })
        .collect();
    if matches.len() == 1 {
        Some(matches[0])
    } else if user_turn_index.is_none() {
        matches.last().copied()
    } else {
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct BranchMeta {
    index: usize,
    total: usize,
    sibling_leaf_ids: Vec<String>,
    entry_id: String,
    parent_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ActiveUserTurnNode {
    user_turn_index: usize,
    entry_id: String,
    parent_id: Option<String>,
    text: String,
}

#[derive(Debug, Clone, PartialEq)]
struct ActiveCompactionMarker {
    before_user_turn_index: usize,
    tokens_before: Option<u64>,
    estimated_tokens_after: Option<u64>,
    summary: Option<String>,
}

fn tree_node_entry(node: &Value) -> &Value {
    node.get("entry").filter(|v| v.is_object()).unwrap_or(node)
}

fn tree_entry_id(entry: &Value) -> Option<&str> {
    entry
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn tree_entry_parent_id(entry: &Value) -> Option<&str> {
    entry
        .get("parentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn is_tree_user_message(entry: &Value) -> bool {
    entry.get("type").and_then(Value::as_str) == Some("message")
        && entry
            .get("message")
            .and_then(|m| m.get("role"))
            .and_then(Value::as_str)
            == Some("user")
}

fn extract_tree_user_text(entry: &Value) -> String {
    let content = entry.get("message").and_then(|m| m.get("content"));
    match content {
        Some(Value::String(s)) => s.clone(),
        other => {
            let (text, _, _) = extract_content_blocks(other);
            text
        }
    }
}

fn find_active_path<'a>(
    nodes: &'a [Value],
    target_leaf_id: &str,
    path: &mut Vec<(&'a Value, &'a [Value])>,
) -> bool {
    for node in nodes {
        let entry = tree_node_entry(node);
        path.push((node, nodes));
        if tree_entry_id(entry) == Some(target_leaf_id) {
            return true;
        }
        if let Some(children) = node.get("children").and_then(Value::as_array) {
            if find_active_path(children, target_leaf_id, path) {
                return true;
            }
        }
        path.pop();
    }
    false
}

fn find_deepest_newest_leaf(node: &Value) -> Option<(usize, String)> {
    let entry = tree_node_entry(node);
    let own_id = tree_entry_id(entry).map(str::to_string);
    let children = node.get("children").and_then(Value::as_array);
    let mut best: Option<(usize, String)> = None;
    if let Some(children) = children {
        for child in children {
            if let Some((depth, leaf_id)) = find_deepest_newest_leaf(child) {
                let candidate_depth = depth + 1;
                let replace = match &best {
                    None => true,
                    Some((best_depth, _)) => candidate_depth >= *best_depth,
                };
                if replace {
                    best = Some((candidate_depth, leaf_id));
                }
            }
        }
    }
    best.or_else(|| own_id.map(|id| (0, id)))
}

fn extract_branch_info(tree: &[Value], leaf_id: Option<&str>) -> HashMap<usize, BranchMeta> {
    let mut branches = HashMap::new();
    let Some(leaf_id) = leaf_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return branches;
    };
    let mut path: Vec<(&Value, &[Value])> = Vec::new();
    if !find_active_path(tree, leaf_id, &mut path) {
        return branches;
    }

    let mut user_turn_index = 0usize;
    for (node, siblings) in path {
        let entry = tree_node_entry(node);
        if !is_tree_user_message(entry) {
            continue;
        }
        let user_siblings: Vec<&Value> = siblings
            .iter()
            .filter(|sib| is_tree_user_message(tree_node_entry(sib)))
            .collect();
        if user_siblings.len() > 1 {
            if let Some(entry_id) = tree_entry_id(entry) {
                let pos = user_siblings
                    .iter()
                    .position(|sib| tree_entry_id(tree_node_entry(sib)) == Some(entry_id))
                    .unwrap_or(0);
                let sibling_leaf_ids: Vec<String> = user_siblings
                    .iter()
                    .filter_map(|sib| find_deepest_newest_leaf(sib).map(|(_, id)| id))
                    .collect();
                branches.insert(
                    user_turn_index,
                    BranchMeta {
                        index: pos + 1,
                        total: user_siblings.len(),
                        sibling_leaf_ids,
                        entry_id: entry_id.to_string(),
                        parent_id: tree_entry_parent_id(entry).map(str::to_string),
                    },
                );
            }
        }
        user_turn_index += 1;
    }
    branches
}

fn extract_active_user_turns(tree: &[Value], leaf_id: Option<&str>) -> Vec<ActiveUserTurnNode> {
    let Some(leaf_id) = leaf_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let mut path: Vec<(&Value, &[Value])> = Vec::new();
    if !find_active_path(tree, leaf_id, &mut path) {
        return Vec::new();
    }
    let mut out = Vec::new();
    for (node, _) in path {
        let entry = tree_node_entry(node);
        if !is_tree_user_message(entry) {
            continue;
        }
        let Some(entry_id) = tree_entry_id(entry) else {
            continue;
        };
        let user_turn_index = out.len();
        out.push(ActiveUserTurnNode {
            user_turn_index,
            entry_id: entry_id.to_string(),
            parent_id: tree_entry_parent_id(entry).map(str::to_string),
            text: extract_tree_user_text(entry),
        });
    }
    out
}

fn match_active_user_turn<'a>(
    turns: &'a [ActiveUserTurnNode],
    user_turn_index: Option<usize>,
    expected_text: &str,
) -> Option<&'a ActiveUserTurnNode> {
    if turns.is_empty() {
        return None;
    }
    let norm_expected = normalize_fork_text(expected_text);
    let raw_expected = expected_text.replace("\r\n", "\n").trim().to_string();
    if let Some(idx) = user_turn_index {
        if let Some(candidate) = turns.get(idx) {
            if norm_expected.is_empty()
                || normalize_fork_text(&candidate.text) == norm_expected
                || candidate.text.replace("\r\n", "\n").trim() == raw_expected
            {
                return Some(candidate);
            }
        }
    }
    if norm_expected.is_empty() {
        return None;
    }
    let matches: Vec<&ActiveUserTurnNode> = turns
        .iter()
        .filter(|m| {
            normalize_fork_text(&m.text) == norm_expected
                || m.text.replace("\r\n", "\n").trim() == raw_expected
        })
        .collect();
    if matches.len() == 1 {
        Some(matches[0])
    } else if user_turn_index.is_none() {
        matches.last().copied()
    } else {
        None
    }
}

fn extract_active_compactions(tree: &[Value], leaf_id: Option<&str>) -> Vec<ActiveCompactionMarker> {
    let Some(leaf_id) = leaf_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let mut path: Vec<(&Value, &[Value])> = Vec::new();
    if !find_active_path(tree, leaf_id, &mut path) {
        return Vec::new();
    }
    let mut markers = Vec::new();
    let mut user_turns_seen = 0usize;
    for (node, _) in path {
        let entry = tree_node_entry(node);
        if is_tree_user_message(entry) {
            user_turns_seen += 1;
        } else if entry.get("type").and_then(Value::as_str) == Some("compaction") {
            let fields = extract_compaction_fields(Some(entry));
            markers.push(ActiveCompactionMarker {
                before_user_turn_index: user_turns_seen,
                tokens_before: fields.get("tokensBefore").and_then(Value::as_u64),
                estimated_tokens_after: fields.get("estimatedTokensAfter").and_then(Value::as_u64),
                summary: fields
                    .get("summary")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            });
        }
    }
    markers
}

fn parse_steps_status_text(status_text: Option<&str>) -> Option<Vec<Value>> {
    let Some(raw) = status_text.map(str::trim) else {
        return Some(Vec::new());
    };
    if raw.is_empty() {
        return Some(Vec::new());
    }
    let parsed: Value = serde_json::from_str(raw).ok()?;
    let obj = parsed.as_object()?;
    if let Some(v) = obj.get("v").and_then(Value::as_u64) {
        if v != 1 {
            return None;
        }
    }
    let arr = obj.get("steps")?.as_array()?;
    let steps = arr
        .iter()
        .filter_map(|item| {
            let step = item.as_object()?;
            let title = step
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?;
            let status = step
                .get("status")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| {
                    matches!(
                        *s,
                        "pending" | "in_progress" | "done" | "skipped" | "failed"
                    )
                })
                .unwrap_or("pending");
            Some(json!({
                "title": title,
                "status": status,
            }))
        })
        .collect();
    Some(steps)
}

fn read_opt_u64(value: Option<&Value>) -> Option<u64> {
    let val = value?;
    if let Some(u) = val.as_u64() {
        return Some(u);
    }
    val.as_f64()
        .filter(|f| f.is_finite() && *f >= 0.0)
        .map(|f| f.round() as u64)
}

fn extract_compaction_fields(data: Option<&Value>) -> Value {
    let Some(obj) = data.and_then(Value::as_object) else {
        return json!({
            "tokensBefore": Value::Null,
            "estimatedTokensAfter": Value::Null,
            "summary": Value::Null,
        });
    };
    let details = obj.get("details").and_then(Value::as_object);
    let tokens_before = read_opt_u64(obj.get("tokensBefore"))
        .or_else(|| details.and_then(|d| read_opt_u64(d.get("tokensBefore"))));
    let estimated_tokens_after = read_opt_u64(obj.get("estimatedTokensAfter"))
        .or_else(|| read_opt_u64(obj.get("tokensAfter")))
        .or_else(|| {
            details.and_then(|d| {
                read_opt_u64(d.get("estimatedTokensAfter"))
                    .or_else(|| read_opt_u64(d.get("tokensAfter")))
            })
        });
    let summary = obj
        .get("summary")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            details
                .and_then(|d| d.get("summary"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    json!({
        "tokensBefore": tokens_before,
        "estimatedTokensAfter": estimated_tokens_after,
        "summary": summary,
    })
}

fn build_compaction_event(fields: &Value, auto: bool) -> Value {
    json!({
        "channel": CHANNEL,
        "event": "compaction_event",
        "tokensBefore": fields.get("tokensBefore").cloned().unwrap_or(Value::Null),
        "estimatedTokensAfter": fields.get("estimatedTokensAfter").cloned().unwrap_or(Value::Null),
        "summary": fields.get("summary").cloned().unwrap_or(Value::Null),
        "auto": auto,
    })
}

enum HydratedEntry {
    User {
        turn_id: u64,
        user_turn_index: usize,
        text: String,
        images: Vec<Value>,
        node_pills: Vec<Value>,
    },
    Assistant {
        turn_id: u64,
        user_turn_index: Option<usize>,
        message_id: u64,
        text: String,
        thinking: String,
        stop_reason: String,
        error_message: Option<String>,
        tools: Vec<HydratedTool>,
        images: Vec<HydratedImageCandidate>,
    },
    Compaction {
        tokens_before: Option<u64>,
        estimated_tokens_after: Option<u64>,
        summary: Option<String>,
    },
}

#[cfg(test)]
fn build_hydrated_event(state: &mut ChatState, raw_messages: &[Value]) -> Value {
    build_hydrated_event_with_tree(state, raw_messages, None)
}

fn build_hydrated_event_with_tree(
    state: &mut ChatState,
    raw_messages: &[Value],
    tree_snapshot: Option<&SessionTreeSnapshot>,
) -> Value {
    let mut entries: Vec<HydratedEntry> = Vec::new();
    let mut turn_id = 0u64;
    let mut next_user_turn_index = 0usize;
    let mut current_user_turn_index: Option<usize> = None;
    let mut next_msg_id = state.next_assistant_id;
    let mut last_assistant_idx: Option<usize> = None;

    let mut turn_input_hashes: HashSet<[u8; 32]> = HashSet::new();
    let mut turn_excluded_hashes: HashSet<[u8; 32]> = HashSet::new();
    let mut turn_emitted_hashes: HashSet<[u8; 32]> = HashSet::new();
    let mut turn_had_production_tool = false;
    let mut turn_had_generate_image = false;
    let mut total_candidates = 0usize;
    let mut published_tokens = HashSet::new();
    let mut turns_with_published: HashSet<u64> = HashSet::new();

    let collect_candidates = |raw_images: &[Value],
                              source: ImageSource,
                              tool_name: Option<&str>,
                              input_hashes: &HashSet<[u8; 32]>,
                              excluded_hashes: &HashSet<[u8; 32]>,
                              emitted_hashes: &mut HashSet<[u8; 32]>|
     -> Vec<HydratedImageCandidate> {
        let check_excluded = source.checks_excluded_hashes();
        let mut out = Vec::new();
        for img in raw_images {
            let Some(data) = img.get("data").and_then(Value::as_str) else {
                continue;
            };
            let mime = img
                .get("mimeType")
                .and_then(Value::as_str)
                .unwrap_or("image/png");
            let Some(decoded) = decode_image_base64(data) else {
                continue;
            };
            let raw_hash = sha256_bytes(&decoded);
            if input_hashes.contains(&raw_hash)
                || emitted_hashes.contains(&raw_hash)
                || (check_excluded && excluded_hashes.contains(&raw_hash))
            {
                continue;
            }
            let Some(normalized) = validate_and_normalize_generated_image(decoded, mime) else {
                continue;
            };
            if input_hashes.contains(&normalized.png_hash)
                || emitted_hashes.contains(&normalized.png_hash)
                || (check_excluded && excluded_hashes.contains(&normalized.png_hash))
            {
                continue;
            }
            emitted_hashes.insert(raw_hash);
            emitted_hashes.insert(normalized.png_hash);
            out.push(HydratedImageCandidate {
                normalized,
                original: None,
                source,
                tool_name: tool_name.map(str::to_string),
            });
        }
        out
    };

    for msg in raw_messages {
        let Some(role) = msg.get("role").and_then(Value::as_str) else {
            continue;
        };
        match role {
            "user" => {
                turn_id += 1;
                turn_input_hashes.clear();
                turn_excluded_hashes.clear();
                turn_emitted_hashes.clear();
                published_tokens.clear();
                turn_had_production_tool = false;
                turn_had_generate_image = false;
                last_assistant_idx = None;

                let (text, raw_images) = match msg.get("content") {
                    Some(Value::String(s)) => (s.clone(), Vec::new()),
                    other => {
                        let (t, _th, imgs) = extract_content_blocks(other);
                        (t, imgs)
                    }
                };
                let mut ui_images = Vec::new();
                for img in &raw_images {
                    if let Some(data) = img.get("data").and_then(Value::as_str) {
                        if let Some(decoded) = decode_image_base64(data) {
                            turn_input_hashes.insert(sha256_bytes(&decoded));
                            let mime = img
                                .get("mimeType")
                                .and_then(Value::as_str)
                                .unwrap_or("image/png");
                            if let Some(norm) = validate_and_normalize_generated_image(decoded, mime)
                            {
                                turn_input_hashes.insert(norm.png_hash);
                                ui_images.push(json!({
                                    "data": norm.png_base64,
                                    "mimeType": "image/png",
                                }));
                            }
                        }
                    }
                }
                let user_turn_index = next_user_turn_index;
                next_user_turn_index += 1;
                current_user_turn_index = Some(user_turn_index);
                let (display_text, selection) = split_staged_prompt(&text);
                entries.push(HydratedEntry::User {
                    turn_id,
                    user_turn_index,
                    text: display_text.to_string(),
                    images: ui_images,
                    node_pills: hydrated_selection_pills(selection),
                });
            }
            "assistant" => {
                if turn_id == 0 {
                    turn_id = 1;
                }
                next_msg_id += 1;
                let message_id = next_msg_id;
                let (text, thinking, raw_images) = extract_content_blocks(msg.get("content"));
                let stop_reason = msg
                    .get("stopReason")
                    .and_then(Value::as_str)
                    .unwrap_or("stop")
                    .to_string();
                let error_message = msg
                    .get("errorMessage")
                    .and_then(Value::as_str)
                    .map(str::to_string);

                let mut tools = Vec::new();
                if let Some(arr) = msg.get("content").and_then(Value::as_array) {
                    for block in arr {
                        if block.get("type").and_then(Value::as_str) == Some("toolCall") {
                            let id = block
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let name = block
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("工具")
                                .to_string();
                            let args = format_tool_args(block.get("arguments"));
                            tools.push(HydratedTool {
                                id,
                                name,
                                status: "完成".to_string(),
                                args,
                                detail: String::new(),
                                is_error: false,
                            });
                        }
                    }
                }

                let mut promoted = collect_candidates(
                    &raw_images,
                    ImageSource::Assistant,
                    None,
                    &turn_input_hashes,
                    &turn_excluded_hashes,
                    &mut turn_emitted_hashes,
                );
                total_candidates += promoted.len();

                entries.push(HydratedEntry::Assistant {
                    turn_id,
                    user_turn_index: current_user_turn_index,
                    message_id,
                    text,
                    thinking,
                    stop_reason,
                    error_message,
                    tools,
                    images: std::mem::take(&mut promoted),
                });
                last_assistant_idx = Some(entries.len() - 1);
            }
            "toolResult" => {
                if turn_id == 0 {
                    turn_id = 1;
                }
                let (raw_text, _thinking, raw_images) = extract_content_blocks(msg.get("content"));
                let detail = truncate_chars(&raw_text, MAX_TOOL_TEXT_CHARS);
                let tool_call_id = msg
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let tool_name = msg
                    .get("toolName")
                    .and_then(Value::as_str)
                    .unwrap_or("工具")
                    .to_string();
                let is_error = msg.get("isError").and_then(Value::as_bool).unwrap_or(false);

                if !is_error && is_production_tool(&tool_name) {
                    turn_had_production_tool = true;
                }
                if !is_error && is_native_generate_image_tool(&tool_name) {
                    turn_had_generate_image = true;
                }

                let target_idx = match last_assistant_idx {
                    Some(idx) => idx,
                    None => {
                        next_msg_id += 1;
                        entries.push(HydratedEntry::Assistant {
                            turn_id,
                            user_turn_index: current_user_turn_index,
                            message_id: next_msg_id,
                            text: String::new(),
                            thinking: String::new(),
                            stop_reason: "toolUse".to_string(),
                            error_message: None,
                            tools: Vec::new(),
                            images: Vec::new(),
                        });
                        let idx = entries.len() - 1;
                        last_assistant_idx = Some(idx);
                        idx
                    }
                };

                let mut promoted = Vec::new();
                if !is_error && !raw_images.is_empty() && !is_inspection_image_tool(&tool_name) {
                    if is_read_tool(&tool_name) {
                        if !turn_had_production_tool || turn_had_generate_image {
                            for img in &raw_images {
                                if let Some(data) = img.get("data").and_then(Value::as_str) {
                                    if let Some(decoded) = decode_image_base64(data) {
                                        turn_excluded_hashes.insert(sha256_bytes(&decoded));
                                    }
                                }
                            }
                        } else {
                            promoted = collect_candidates(
                                &raw_images,
                                ImageSource::CodeRender,
                                Some(&tool_name),
                                &turn_input_hashes,
                                &turn_excluded_hashes,
                                &mut turn_emitted_hashes,
                            );
                        }
                    } else {
                        promoted = collect_candidates(
                            &raw_images,
                            ImageSource::Tool,
                            Some(&tool_name),
                            &turn_input_hashes,
                            &turn_excluded_hashes,
                            &mut turn_emitted_hashes,
                        );
                    }
                }
                if !is_error {
                    if let Some(token) = artifact::token(&tool_name, msg)
                        .filter(|token| published_tokens.insert(token.to_string()))
                    {
                        if let Some(image) = state
                            .artifact_scope
                            .as_ref()
                            .and_then(|scope| scope.load(token))
                        {
                            let (data, width, height) = image.preview();
                            if let Some(png_bytes) = decode_image_base64(data) {
                                promoted.push(HydratedImageCandidate {
                                    normalized: NormalizedImage {
                                        png_hash: sha256_bytes(&png_bytes),
                                        png_bytes,
                                        png_base64: data.into(),
                                        width,
                                        height,
                                    },
                                    original: Some(Arc::new(image)),
                                    source: ImageSource::Published,
                                    tool_name: Some(tool_name.clone()),
                                });
                                turns_with_published.insert(turn_id);
                            }
                        }
                    }
                }
                total_candidates += promoted.len();

                if let Some(HydratedEntry::Assistant { tools, images, .. }) =
                    entries.get_mut(target_idx)
                {
                    if let Some(existing) = tools
                        .iter_mut()
                        .find(|t| !tool_call_id.is_empty() && t.id == tool_call_id)
                    {
                        existing.status = if is_error { "失败" } else { "完成" }.to_string();
                        existing.is_error = is_error;
                        if !detail.is_empty() {
                            existing.detail = detail;
                        }
                    } else {
                        tools.push(HydratedTool {
                            id: tool_call_id,
                            name: tool_name,
                            status: if is_error { "失败" } else { "完成" }.to_string(),
                            args: String::new(),
                            detail,
                            is_error,
                        });
                    }
                    images.extend(promoted);
                }
            }
            "compactionSummary" | "compaction" => {
                let fields = extract_compaction_fields(Some(msg));
                entries.push(HydratedEntry::Compaction {
                    tokens_before: fields.get("tokensBefore").and_then(Value::as_u64),
                    estimated_tokens_after: fields
                        .get("estimatedTokensAfter")
                        .and_then(Value::as_u64),
                    summary: fields
                        .get("summary")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                });
            }
            _ => {}
        }
    }

    // When a turn explicitly delivers originals via `publish_generated_image`, drop fallback `read` previews from that same turn.
    if !turns_with_published.is_empty() {
        total_candidates = 0;
        for entry in &mut entries {
            if let HydratedEntry::Assistant {
                turn_id, images, ..
            } = entry
            {
                if turns_with_published.contains(turn_id) {
                    images.retain(|cand| cand.source != ImageSource::CodeRender);
                }
                total_candidates += images.len();
            }
        }
    }

    // Keep at most MAX_GENERATED_IMAGES newest generated images in GeneratedImageStore.
    let skip_count = total_candidates.saturating_sub(MAX_GENERATED_IMAGES);
    let mut seen_candidates = 0usize;
    state.generated_images.clear();
    state.reset_turn_image_state();
    state.next_assistant_id = next_msg_id;
    state.turn_id = state.turn_id.max(turn_id);
    state.current_assistant_id = None;
    state.last_assistant_id = entries.iter().rev().find_map(|e| match e {
        HydratedEntry::Assistant { message_id, .. } => Some(*message_id),
        _ => None,
    });

    let has_inline_compaction = entries
        .iter()
        .any(|e| matches!(e, HydratedEntry::Compaction { .. }));
    let mut tree_compactions = if !has_inline_compaction {
        tree_snapshot
            .map(|snap| extract_active_compactions(&snap.tree, snap.leaf_id.as_deref()))
            .unwrap_or_default()
            .into_iter()
            .peekable()
    } else {
        Vec::new().into_iter().peekable()
    };

    let mut out_messages = Vec::with_capacity(entries.len());
    for entry in entries {
        if let HydratedEntry::User {
            user_turn_index, ..
        } = &entry
        {
            while let Some(marker) = tree_compactions
                .peek()
                .filter(|m| m.before_user_turn_index <= *user_turn_index)
                .cloned()
            {
                tree_compactions.next();
                out_messages.push(json!({
                    "role": "compaction",
                    "tokensBefore": marker.tokens_before,
                    "estimatedTokensAfter": marker.estimated_tokens_after,
                    "summary": marker.summary,
                }));
            }
        }
        match entry {
            HydratedEntry::Compaction {
                tokens_before,
                estimated_tokens_after,
                summary,
            } => {
                out_messages.push(json!({
                    "role": "compaction",
                    "tokensBefore": tokens_before,
                    "estimatedTokensAfter": estimated_tokens_after,
                    "summary": summary,
                }));
            }
            HydratedEntry::User {
                turn_id,
                user_turn_index,
                text,
                images,
                node_pills,
            } => {
                let mut message = json!({
                    "role": "user",
                    "turnId": turn_id,
                    "userTurnIndex": user_turn_index,
                    "text": text,
                    "images": images,
                });
                if !node_pills.is_empty() {
                    message["nodePills"] = json!(node_pills);
                }
                out_messages.push(message);
            }
            HydratedEntry::Assistant {
                turn_id,
                user_turn_index,
                message_id,
                text,
                thinking,
                stop_reason,
                error_message,
                tools,
                images,
            } => {
                let mut gen_cards = Vec::new();
                for cand in images {
                    let idx = seen_candidates;
                    seen_candidates += 1;
                    if idx < skip_count {
                        continue;
                    }
                    let original = cand
                        .original
                        .as_ref()
                        .map(|image| image.info(image.open().is_ok()));
                    let image_id = state.generated_images.insert_image(
                        cand.normalized.png_bytes,
                        cand.normalized.png_base64.clone(),
                        cand.normalized.width,
                        cand.normalized.height,
                        cand.original,
                    );
                    gen_cards.push(json!({
                        "imageId": image_id,
                        "turnId": turn_id,
                        "messageId": message_id,
                        "mimeType": "image/png",
                        "width": cand.normalized.width,
                        "height": cand.normalized.height,
                        "data": cand.normalized.png_base64,
                        "original": original,
                        "source": cand.source.as_str(),
                        "toolName": cand.tool_name,
                    }));
                }
                let tools_json: Vec<Value> = tools
                    .into_iter()
                    .map(|t| {
                        json!({
                            "id": t.id,
                            "name": t.name,
                            "status": t.status,
                            "args": t.args,
                            "detail": t.detail,
                            "isError": t.is_error,
                        })
                    })
                    .collect();
                out_messages.push(json!({
                    "role": "assistant",
                    "turnId": turn_id,
                    "userTurnIndex": user_turn_index,
                    "messageId": message_id,
                    "text": text,
                    "thinking": thinking,
                    "stopReason": stop_reason,
                    "errorMessage": error_message,
                    "tools": tools_json,
                    "generatedImages": gen_cards,
                }));
            }
        }
    }

    for marker in tree_compactions {
        out_messages.push(json!({
            "role": "compaction",
            "tokensBefore": marker.tokens_before,
            "estimatedTokensAfter": marker.estimated_tokens_after,
            "summary": marker.summary,
        }));
    }

    let branches = tree_snapshot
        .map(|snap| extract_branch_info(&snap.tree, snap.leaf_id.as_deref()))
        .unwrap_or_default();

    let session_file_name = state
        .status
        .session_file
        .as_deref()
        .and_then(|p| Path::new(p).file_name())
        .and_then(|n| n.to_str())
        .map(str::to_string);

    json!({
        "channel": CHANNEL,
        "event": "session_hydrated",
        "sessionId": state.status.session_id,
        "sessionFile": session_file_name,
        "sessionName": state.status.session_name,
        "messages": out_messages,
        "branches": branches,
    })
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
struct SessionsMeta {
    #[serde(default)]
    pinned: Vec<String>,
}

fn sessions_meta_path(support_dir: &Path) -> PathBuf {
    support_dir.join(SESSIONS_META_FILE)
}

fn load_sessions_meta(support_dir: &Path) -> SessionsMeta {
    let Ok(raw) = std::fs::read_to_string(sessions_meta_path(support_dir)) else {
        return SessionsMeta::default();
    };
    let Ok(parsed) = serde_json::from_str::<SessionsMeta>(&raw) else {
        return SessionsMeta::default();
    };
    let mut seen = HashSet::new();
    let pinned = parsed
        .pinned
        .into_iter()
        .map(|k| k.trim().to_string())
        .filter(|k| is_safe_session_file_name(k) && seen.insert(k.clone()))
        .collect();
    SessionsMeta { pinned }
}

fn save_sessions_meta(support_dir: &Path, meta: &SessionsMeta) -> Result<(), String> {
    std::fs::create_dir_all(support_dir)
        .map_err(|err| format!("无法创建会话配置目录：{err}"))?;
    let json = serde_json::to_string_pretty(meta)
        .map_err(|err| format!("序列化会话配置失败：{err}"))?;
    let target = sessions_meta_path(support_dir);
    let tmp = support_dir.join(format!("{SESSIONS_META_FILE}.tmp"));
    if std::fs::write(&tmp, &json).is_ok() && std::fs::rename(&tmp, &target).is_ok() {
        return Ok(());
    }
    let _ = std::fs::remove_file(&tmp);
    std::fs::write(&target, &json).map_err(|err| format!("写入会话配置失败：{err}"))
}

fn set_session_pinned(
    support_dir: &Path,
    key: &str,
    pinned: bool,
) -> Result<SessionsMeta, String> {
    if !is_safe_session_file_name(key) {
        return Err("无效的历史会话标识".to_string());
    }
    let mut meta = load_sessions_meta(support_dir);
    meta.pinned.retain(|existing| existing != key);
    if pinned {
        meta.pinned.push(key.to_string());
    }
    save_sessions_meta(support_dir, &meta)?;
    Ok(meta)
}

fn remove_session_from_meta(support_dir: &Path, key: &str) {
    let mut meta = load_sessions_meta(support_dir);
    let before = meta.pinned.len();
    meta.pinned.retain(|existing| existing != key);
    if meta.pinned.len() != before {
        let _ = save_sessions_meta(support_dir, &meta);
    }
}

fn sort_sessions_with_pins(
    items: &mut [crate::pi_rpc::SessionListItem],
    pinned: &HashSet<String>,
) {
    items.sort_by(|a, b| {
        let pin_a = pinned.contains(&a.file_name);
        let pin_b = pinned.contains(&b.file_name);
        pin_b
            .cmp(&pin_a)
            .then_with(|| b.updated_at_ms.cmp(&a.updated_at_ms))
            .then_with(|| a.file_name.cmp(&b.file_name))
    });
}

fn should_skip_mention_dir(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        ".git" | "node_modules" | "target" | "dist" | ".next" | "build"
    )
}

fn collect_workspace_mention_files(root: &Path, query_lower: &str) -> Vec<String> {
    if !root.is_dir() {
        return Vec::new();
    }
    let mut results = Vec::new();
    let mut queue: VecDeque<(PathBuf, usize, String)> = VecDeque::new();
    queue.push_back((root.to_path_buf(), 0, String::new()));
    let mut scanned = 0usize;

    while let Some((dir, depth, rel_prefix)) = queue.pop_front() {
        if depth >= MAX_MENTION_WALK_DEPTH
            || results.len() >= MAX_MENTION_FILES
            || scanned >= MAX_MENTION_SCAN_ENTRIES
        {
            break;
        }
        let Ok(read_dir) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut entries: Vec<_> = read_dir.flatten().collect();
        entries.sort_by_key(|entry| entry.file_name());

        for entry in entries {
            if results.len() >= MAX_MENTION_FILES || scanned >= MAX_MENTION_SCAN_ENTRIES {
                break;
            }
            scanned += 1;
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let raw_name = entry.file_name();
            let Some(name) = raw_name.to_str() else {
                continue;
            };
            if name.is_empty() {
                continue;
            }
            let rel = if rel_prefix.is_empty() {
                name.to_string()
            } else {
                format!("{rel_prefix}/{name}")
            };
            if ft.is_dir() {
                if !should_skip_mention_dir(name) && depth + 1 < MAX_MENTION_WALK_DEPTH {
                    queue.push_back((entry.path(), depth + 1, rel));
                }
            } else if ft.is_file() {
                if query_lower.is_empty() || rel.to_ascii_lowercase().contains(query_lower) {
                    results.push(rel);
                }
            }
        }
    }
    results
}

fn validate_external_https_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("链接不能为空".to_string());
    }
    if trimmed.len() > MAX_EXTERNAL_URL_BYTES {
        return Err("链接长度超过限制".to_string());
    }
    if raw.chars().any(char::is_control) || trimmed.chars().any(char::is_whitespace) {
        return Err("链接包含非法字符".to_string());
    }
    if !trimmed.starts_with("https://") {
        return Err("仅允许打开 https:// 安全链接".to_string());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| "链接格式无效".to_string())?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return Err("仅允许打开 https:// 安全链接".to_string());
    }
    Ok(trimmed.to_string())
}

fn sanitize_export_file_name(raw: &str) -> String {
    let base = raw
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "export.txt".to_string()
    } else {
        trimmed.to_string()
    }
}

fn strip_staged_prompt_prefixes(raw: &str) -> &str {
    const STAGED_HEADERS: &[&str] = &[
        "[当前 Figma 选区上下文]",
        "[续改生图线程]",
        "[用户参考图原件]",
        "[用户附件文件]",
    ];
    let mut cur = raw.trim_start();
    loop {
        let Some(_) = STAGED_HEADERS.iter().find(|h| cur.starts_with(*h)) else {
            break;
        };
        if let Some(idx) = cur.find("\n\n") {
            cur = cur[idx + 2..].trim_start();
        } else {
            return "";
        }
    }
    cur
}

fn strip_markdown_links(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(open) = rest.find('[') {
        let is_img = open > 0 && rest.as_bytes()[open - 1] == b'!';
        let prefix_end = if is_img { open - 1 } else { open };
        out.push_str(&rest[..prefix_end]);
        let after_open = &rest[open + 1..];
        if let Some(close) = after_open.find("](") {
            let label = &after_open[..close];
            let after_mid = &after_open[close + 2..];
            if let Some(end_paren) = after_mid.find(')') {
                out.push_str(label);
                rest = &after_mid[end_paren + 1..];
                continue;
            }
        }
        out.push_str(&rest[prefix_end..=open]);
        rest = after_open;
    }
    out.push_str(rest);
    out
}

fn clean_title_candidate(raw: &str) -> String {
    let stripped = strip_staged_prompt_prefixes(raw);
    if stripped.trim().is_empty() {
        return String::new();
    }
    // Remove fenced code blocks first so prose takes priority over code snippets
    let mut without_fences = String::with_capacity(stripped.len());
    let mut in_fence = false;
    for line in stripped.lines() {
        let t = line.trim_start();
        if t.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if !in_fence {
            without_fences.push_str(line);
            without_fences.push('\n');
        }
    }
    let fallback_inner: String;
    let source = if without_fences.trim().is_empty() {
        fallback_inner = stripped
            .lines()
            .filter(|line| !line.trim_start().starts_with("```"))
            .collect::<Vec<_>>()
            .join("\n");
        fallback_inner.as_str()
    } else {
        without_fences.as_str()
    };
    let unlinked = strip_markdown_links(source);
    for line in unlinked.lines() {
        let mut s = line.trim();
        // Strip leading markdown heading, quote, and list markers
        loop {
            let before = s;
            s = s.trim_start_matches(['#', '>', ' ', '\t']);
            if let Some(rest) = s
                .strip_prefix("- ")
                .or_else(|| s.strip_prefix("* "))
                .or_else(|| s.strip_prefix("+ "))
            {
                s = rest.trim_start();
            } else {
                let digits = s.bytes().take_while(|b| b.is_ascii_digit()).count();
                if digits > 0 && s.as_bytes().get(digits) == Some(&b'.') {
                    let after = &s[digits + 1..];
                    if after.starts_with(' ') || after.starts_with('\t') {
                        s = after.trim_start();
                    }
                }
            }
            if s == before {
                break;
            }
        }
        // Drop raw URLs and inline markdown formatting tokens
        let mut tokens = Vec::new();
        for tok in s.split_whitespace() {
            let lower = tok.to_ascii_lowercase();
            if lower.starts_with("http://") || lower.starts_with("https://") {
                continue;
            }
            let cleaned_tok: String = tok
                .chars()
                .filter(|c| !matches!(c, '`' | '*' | '_' | '~'))
                .collect();
            if !cleaned_tok.is_empty() {
                tokens.push(cleaned_tok);
            }
        }
        let joined = tokens.join(" ");
        let trimmed = joined.trim_matches(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    ':' | '：'
                        | ','
                        | '，'
                        | '.'
                        | '。'
                        | '?'
                        | '？'
                        | '!'
                        | '！'
                        | '"'
                        | '\''
                        | '“'
                        | '”'
                        | '-'
                        | '—'
                )
        });
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    String::new()
}

fn distill_title_to_limit(text: &str, max_chars: usize) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() || max_chars == 0 {
        return None;
    }
    let slice = if chars.len() <= max_chars {
        &chars[..]
    } else {
        let mut end = max_chars;
        // Avoid splitting an ASCII word in half when a nearby space boundary exists
        if chars[max_chars - 1].is_ascii_alphanumeric() && chars[max_chars].is_ascii_alphanumeric()
        {
            if let Some(space_idx) = chars[..max_chars].iter().rposition(|c| c.is_whitespace()) {
                if space_idx >= 5 {
                    end = space_idx;
                }
            }
        }
        &chars[..end]
    };
    let candidate: String = slice.iter().collect();
    let trimmed = candidate.trim_end_matches(|c: char| {
        c.is_whitespace()
            || matches!(
                c,
                ':' | '：' | ',' | '，' | '.' | '。' | '-' | '—' | '/' | '\\'
            )
    });
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn derive_auto_session_title(user_text: &str, assistant_text: &str) -> Option<String> {
    let user_clean = clean_title_candidate(user_text);
    if let Some(title) = distill_title_to_limit(&user_clean, MAX_AUTO_TITLE_CHARS) {
        return Some(title);
    }
    let assistant_clean = clean_title_candidate(assistant_text);
    distill_title_to_limit(&assistant_clean, MAX_AUTO_TITLE_CHARS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pi_rpc::parse_usage_status_text;

    const VALID_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC";

    #[test]
    fn validate_images_accepts_valid_png_and_rejects_invalid_inputs() {
        let valid = PromptImage {
            data: VALID_PNG_B64.to_string(),
            mime_type: "image/png".to_string(),
        };
        assert!(validate_images(&[valid.clone()]).is_ok());
        assert!(validate_images(&[valid.clone(), valid.clone(), valid.clone(), valid.clone()]).is_ok());

        // > 4 images
        assert!(validate_images(&vec![valid.clone(); 5]).is_err());

        // Non-PNG mimeType
        let wrong_mime = PromptImage {
            data: VALID_PNG_B64.to_string(),
            mime_type: "image/jpeg".to_string(),
        };
        assert!(validate_images(&[wrong_mime]).is_err());

        // Invalid PNG signature (plain text base64)
        let bad_sig = PromptImage {
            data: base64::engine::general_purpose::STANDARD.encode(b"not a png file"),
            mime_type: "image/png".to_string(),
        };
        assert!(validate_images(&[bad_sig]).is_err());

        // Invalid base64
        let bad_b64 = PromptImage {
            data: "!!!not-base64!!!".to_string(),
            mime_type: "image/png".to_string(),
        };
        assert!(validate_images(&[bad_b64]).is_err());

        // Valid JPEG and WebP headers pass, unsupported GIF fails
        let valid_jpeg = PromptImage {
            data: base64::engine::general_purpose::STANDARD.encode([0xFF, 0xD8, 0xFF, 0xE0, 0x00]),
            mime_type: "image/jpeg".to_string(),
        };
        let valid_webp = PromptImage {
            data: base64::engine::general_purpose::STANDARD.encode(b"RIFF\x10\x00\x00\x00WEBPVP8 "),
            mime_type: "image/webp".to_string(),
        };
        assert!(validate_images(&[valid_jpeg, valid_webp]).is_ok());

        let bad_gif = PromptImage {
            data: base64::engine::general_purpose::STANDARD.encode(b"GIF89a"),
            mime_type: "image/gif".to_string(),
        };
        assert!(validate_images(&[bad_gif]).is_err());
    }

    #[test]
    fn validate_and_stage_files_writes_isolated_attachments_and_formats_prompt() {
        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-attachments-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let files = vec![
            PromptFile {
                name: "../../表格:2026.xlsx".to_string(),
                mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet".to_string(),
                data: base64::engine::general_purpose::STANDARD.encode(b"PK\x03\x04fake-xlsx"),
            },
            PromptFile {
                name: "需求说明.md".to_string(),
                mime_type: "text/markdown".to_string(),
                data: base64::engine::general_purpose::STANDARD.encode("# 标题\n正文".as_bytes()),
            },
        ];

        let staged = validate_and_stage_files(&dir, &files).expect("valid xlsx and md stage cleanly");
        assert_eq!(staged.len(), 2);
        assert_eq!(staged[0].name, "表格_2026.xlsx");
        assert!(staged[0].path.starts_with(dir.join("attachments")));
        assert_eq!(std::fs::read(&staged[0].path).unwrap(), b"PK\x03\x04fake-xlsx");
        assert_eq!(std::fs::read(&staged[1].path).unwrap(), "# 标题\n正文".as_bytes());

        let prompt = format_prompt_with_files("帮我分析这两份资料", &staged);
        assert!(prompt.contains("[用户附件文件]"));
        assert!(prompt.contains("表格_2026.xlsx"));
        assert!(prompt.contains("需求说明.md"));
        assert!(prompt.ends_with("帮我分析这两份资料"));

        // Unsupported extension is rejected
        let bad_ext = vec![PromptFile {
            name: "tool.exe".to_string(),
            mime_type: "application/octet-stream".to_string(),
            data: base64::engine::general_purpose::STANDARD.encode(b"MZ"),
        }];
        assert!(validate_and_stage_files(&dir, &bad_ext).is_err());

        // > 6 files is rejected
        let too_many: Vec<PromptFile> = (0..7)
            .map(|i| PromptFile {
                name: format!("note-{i}.txt"),
                mime_type: "text/plain".to_string(),
                data: base64::engine::general_purpose::STANDARD.encode(b"hello"),
            })
            .collect();
        assert!(validate_and_stage_files(&dir, &too_many).is_err());

        // Clipboard path loader handles mixed images/files and skips folders or unsupported types
        let sub_dir = dir.join("subdir");
        std::fs::create_dir_all(&sub_dir).unwrap();
        let md_path = dir.join("notes.md");
        let jpg_path = dir.join("photo.jpg");
        let exe_path = dir.join("bad.exe");
        std::fs::write(&md_path, b"# hi").unwrap();
        std::fs::write(&jpg_path, [0xFF, 0xD8, 0xFF, 0xE0]).unwrap();
        std::fs::write(&exe_path, b"MZ").unwrap();

        let (items, err) = load_clipboard_attachment_items(&[sub_dir, md_path, jpg_path, exe_path]);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["kind"], "file");
        assert_eq!(items[0]["name"], "notes.md");
        assert_eq!(items[1]["kind"], "image");
        assert_eq!(items[1]["mimeType"], "image/jpeg");
        assert!(err.as_deref().is_some_and(|e| e.contains("bad.exe")));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stage_reference_images_writes_lossless_originals_parses_dimensions_and_prunes_quota() {
        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-ref-originals-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        let support = dir.join("support");
        let workspace = dir.join("workspace");
        std::fs::create_dir_all(&support).unwrap();
        std::fs::create_dir_all(&workspace).unwrap();

        let make_img_bytes = |w: u32, h: u32, fmt: ImageFormat| -> Vec<u8> {
            let mut out = Vec::new();
            image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
                w,
                h,
                image::Rgb([30, 120, 210]),
            ))
            .write_to(&mut Cursor::new(&mut out), fmt)
            .unwrap();
            out
        };
        let png_bytes = make_img_bytes(48, 32, ImageFormat::Png);
        let jpg_bytes = make_img_bytes(64, 40, ImageFormat::Jpeg);
        let webp_bytes = make_img_bytes(52, 28, ImageFormat::WebP);

        let images = vec![
            PromptImage {
                mime_type: "image/png".to_string(),
                data: base64::engine::general_purpose::STANDARD.encode(&png_bytes),
            },
            PromptImage {
                mime_type: "image/jpeg".to_string(),
                data: base64::engine::general_purpose::STANDARD.encode(&jpg_bytes),
            },
            PromptImage {
                mime_type: "image/webp".to_string(),
                data: base64::engine::general_purpose::STANDARD.encode(&webp_bytes),
            },
        ];

        // Pre-populate 63 old files in attachments/ so staging 3 images triggers pruning to 64
        let attach_dir = support.join("attachments");
        std::fs::create_dir_all(&attach_dir).unwrap();
        for i in 0..63 {
            std::fs::write(attach_dir.join(format!("old-{i}.txt")), b"x").unwrap();
        }

        let decoded = decode_validated_images(&images).expect("valid images decode cleanly");
        let staged_images =
            stage_reference_images(&support, &decoded).expect("reference images stage cleanly");

        assert_eq!(staged_images.len(), 3);
        assert_eq!(staged_images[0].index, 1);
        assert_eq!(staged_images[0].format, "PNG");
        assert_eq!(staged_images[0].dimensions, Some((48, 32)));
        assert_eq!(std::fs::read(&staged_images[0].path).unwrap(), png_bytes);
        assert!(staged_images[0].path.starts_with(&attach_dir));

        assert_eq!(staged_images[1].index, 2);
        assert_eq!(staged_images[1].format, "JPEG");
        assert_eq!(staged_images[1].dimensions, Some((64, 40)));
        assert_eq!(std::fs::read(&staged_images[1].path).unwrap(), jpg_bytes);

        assert_eq!(staged_images[2].index, 3);
        assert_eq!(staged_images[2].format, "WebP");
        assert_eq!(staged_images[2].dimensions, Some((52, 28)));
        assert_eq!(std::fs::read(&staged_images[2].path).unwrap(), webp_bytes);

        // Workspace stays completely clean and attachment count respects MAX_STAGED_ATTACHMENTS
        assert_eq!(std::fs::read_dir(&workspace).unwrap().count(), 0);
        assert_eq!(
            std::fs::read_dir(&attach_dir).unwrap().count(),
            MAX_STAGED_ATTACHMENTS
        );

        let staged_files = vec![StagedAttachment {
            name: "spec.md".to_string(),
            size: 12,
            path: attach_dir.join("spec.md"),
        }];
        let combined = format_prompt_with_attachments("请参考原图重绘", &staged_images, &staged_files);
        assert!(combined.contains("[用户参考图原件]"));
        assert!(combined.contains(&format!(
            "图 1（PNG，48 × 32）：{}",
            staged_images[0].path.display()
        )));
        assert!(combined.contains(&format!(
            "图 2（JPEG，64 × 40）：{}",
            staged_images[1].path.display()
        )));
        assert!(combined.contains(&format!(
            "图 3（WebP，52 × 28）：{}",
            staged_images[2].path.display()
        )));
        assert!(combined.contains("[用户附件文件]"));
        assert!(combined.contains("spec.md"));
        assert!(combined.ends_with("请参考原图重绘"));

        let images_only = format_prompt_with_attachments("", &staged_images[..1], &[]);
        assert!(images_only.contains("[用户参考图原件]"));
        assert!(!images_only.contains("[用户附件文件]"));

        let text_only = format_prompt_with_attachments("你好", &[], &[]);
        assert_eq!(text_only, "你好");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pick_attachments_command_reuses_limits_and_handles_cancel() {
        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-pick-attachments-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let md_path = dir.join("spec.md");
        let jpg_path = dir.join("ref.jpg");
        let exe_path = dir.join("blocked.exe");
        std::fs::write(&md_path, b"# spec").unwrap();
        std::fs::write(&jpg_path, [0xFF, 0xD8, 0xFF, 0xE0]).unwrap();
        std::fs::write(&exe_path, b"MZ").unwrap();

        let mut many_docs = Vec::new();
        for i in 0..7 {
            let path = dir.join(format!("doc-{i}.txt"));
            std::fs::write(&path, b"ok").unwrap();
            many_docs.push(path);
        }
        let (limited_items, limited_err) = load_attachment_items_from_paths(&many_docs);
        assert_eq!(limited_items.len(), MAX_FILE_ATTACHMENTS);
        assert!(limited_err.is_some());

        let mut many_imgs = Vec::new();
        for i in 0..5 {
            let path = dir.join(format!("img-{i}.jpg"));
            std::fs::write(&path, [0xFF, 0xD8, 0xFF, 0xE0]).unwrap();
            many_imgs.push(path);
        }
        let (limited_imgs, limited_img_err) = load_attachment_items_from_paths(&many_imgs);
        assert_eq!(limited_imgs.len(), MAX_IMAGES);
        assert!(limited_img_err.is_some());

        struct PickerTransport {
            result: Mutex<Option<Vec<PathBuf>>>,
            events: Mutex<Vec<Value>>,
        }

        impl PanelTransport for PickerTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Err("unused".to_string())
            }
            fn pick_attachments(&self) -> Option<Vec<PathBuf>> {
                self.result.lock().unwrap().take()
            }
        }

        let wait_event = |transport: &PickerTransport, req_id: &str| -> Value {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            loop {
                if let Some(ev) = transport
                    .events
                    .lock()
                    .unwrap()
                    .iter()
                    .find(|ev| {
                        ev["event"] == "pick_attachments_result"
                            && ev["requestId"] == req_id
                    })
                    .cloned()
                {
                    return ev;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "timed out waiting for pick_attachments_result ({req_id})"
                );
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        };

        let transport = Arc::new(PickerTransport {
            result: Mutex::new(None),
            events: Mutex::new(Vec::new()),
        });
        let session = PiChatSession::new(transport.clone());

        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("pick_attachments".to_string()),
            request_id: Some("pick-cancel".to_string()),
            ..Default::default()
        });
        let cancelled = wait_event(&transport, "pick-cancel");
        assert_eq!(cancelled["cancelled"], true);
        assert_eq!(cancelled["items"].as_array().unwrap().len(), 0);
        assert!(cancelled["error"].is_null());

        *transport.result.lock().unwrap() = Some(vec![md_path, jpg_path, exe_path]);
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("pick_attachments".to_string()),
            request_id: Some("pick-ok".to_string()),
            ..Default::default()
        });
        let picked = wait_event(&transport, "pick-ok");
        assert_eq!(picked["cancelled"], false);
        let items = picked["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["kind"], "file");
        assert_eq!(items[0]["name"], "spec.md");
        assert_eq!(items[1]["kind"], "image");
        assert_eq!(items[1]["mimeType"], "image/jpeg");
        assert!(picked["error"]
            .as_str()
            .is_some_and(|e| e.contains("blocked.exe")));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn exit_gate_blocks_busy_close_cancels_cleanly_and_confirms_shutdown() {
        let mut gate = ExitGate::default();
        // Idle allows immediate close
        assert_eq!(gate.on_close_requested(false), CloseDecision::AllowClose);

        // Busy opens prompt once and deduplicates while open
        assert_eq!(gate.on_close_requested(true), CloseDecision::PromptUser);
        assert_eq!(
            gate.on_close_requested(true),
            CloseDecision::PreventDuplicate
        );

        // Cancel via button 0 keeps running and allows re-prompting later
        assert!(!gate.on_prompt_choice(Some(0)));
        assert_eq!(gate.on_close_requested(true), CloseDecision::PromptUser);

        // Dismiss via Esc / None also cancels cleanly
        assert!(!gate.on_prompt_choice(None));
        assert_eq!(gate.on_close_requested(true), CloseDecision::PromptUser);

        // Confirm via button 1 allows exit
        assert!(gate.on_prompt_choice(Some(1)));
        assert_eq!(gate.on_close_requested(true), CloseDecision::AllowClose);
    }

    #[test]
    fn chat_session_keeps_busy_across_ready_aborts_cleanly_handles_new_session_and_kills_pid_on_shutdown()
    {
        use std::path::Path;
        use std::time::Instant;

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

        const FAKE_PI_LIFECYCLE: &str = r#"
let buf = '';
let activeRun = null;
let cancelNextNewSession = false;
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
process.stdin.on('end', () => process.exit(0));
async function handle(rec) {
  const id = String(rec.id ?? '');
  if (rec.type === 'clear_queue') {
    send({ id, type: 'response', command: 'clear_queue', success: true, data: { steering: [], followUp: [] } });
    return;
  }
  if (rec.type === 'abort') {
    if (activeRun) { const r = activeRun; activeRun = null; r(); }
    send({ id, type: 'response', command: 'abort', success: true });
    return;
  }
  if (rec.type === 'new_session') {
    const cancelled = cancelNextNewSession;
    cancelNextNewSession = false;
    send({ id, type: 'response', command: 'new_session', success: true, data: { cancelled } });
    return;
  }
  if (rec.type === 'prompt') {
    const msg = String(rec.message ?? '');
    if (msg.includes('[cancel-new-session]')) cancelNextNewSession = true;
    send({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
    send({ type: 'message_start', message: { role: 'assistant' } });
    if (msg.includes('[slow]')) {
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '慢速首段' } });
      await new Promise(resolve => {
        let done = false;
        const finish = aborted => {
          if (done) return;
          done = true;
          clearTimeout(t);
          activeRun = null;
          send({ type: 'message_end', message: { role: 'assistant', stopReason: aborted ? 'aborted' : 'stop', content: [{ type: 'text', text: '慢速首段' }] } });
          send({ type: 'agent_end', messages: [], willRetry: false });
          send({ type: 'agent_settled', aborted });
          resolve();
        };
        const t = setTimeout(() => finish(false), 15000);
        activeRun = () => finish(true);
      });
      return;
    }
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '完成:' + msg } });
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '完成:' + msg }] } });
    send({ type: 'agent_end', messages: [], willRetry: false });
    send({ type: 'agent_settled', aborted: false });
  }
}
"#;

        struct TestTransport {
            events: Mutex<Vec<Value>>,
            launch: PiLaunch,
        }
        impl PanelTransport for TestTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Ok(self.launch.clone())
            }
        }

        let dir = std::env::temp_dir().join(format!(
            "myfigma-pi-chat-lifecycle-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = Path::new(&dir).join("fake-pi-chat.mjs");
        std::fs::write(&script, FAKE_PI_LIFECYCLE).unwrap();
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let transport = Arc::new(TestTransport {
            events: Mutex::new(Vec::new()),
            launch,
        });
        let session = PiChatSession::new(transport.clone());

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            panic!(
                "timed out waiting for event; seen={:?}",
                transport.events.lock().unwrap()
            );
        };

        // 1. Start slow run; stays busy across simulated hide/show ("ready")
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("send".to_string()),
            request_id: Some("r1".to_string()),
            text: Some("slow task [slow]".to_string()),
            images: None,
            provider: None,
            model_id: None,
            level: None,
            include_models: None,
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "text_delta");
        assert!(session.is_busy(), "slow run must be busy");
        assert_eq!(session.on_close_requested(), CloseDecision::PromptUser);
        assert!(!session.on_exit_prompt_choice(Some(0)), "cancel keeps running");
        assert!(session.is_busy(), "cancel exit must keep Pi task busy");

        // Re-opening panel sends "ready" -> reports busy=true without aborting
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("ready".to_string()),
            request_id: None,
            text: None,
            images: None,
            provider: None,
            model_id: None,
            level: None,
            include_models: None,
            ..Envelope::default()
        });
        let state_ev = wait_event(&|e| e["event"] == "state");
        assert_eq!(state_ev["busy"], true);

        // new_session while busy is rejected cleanly
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("new_session".to_string()),
            request_id: Some("ns-busy".to_string()),
            text: None,
            images: None,
            provider: None,
            model_id: None,
            level: None,
            include_models: None,
            ..Envelope::default()
        });
        let ns_busy = wait_event(&|e| e["event"] == "new_session_result" && e["requestId"] == "ns-busy");
        assert_eq!(ns_busy["ok"], false);

        // 2. Abort transitions cleanly back to idle and allows next prompt
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("abort".to_string()),
            request_id: Some("ab1".to_string()),
            text: None,
            images: None,
            provider: None,
            model_id: None,
            level: None,
            include_models: None,
            ..Envelope::default()
        });
        let settled = wait_event(&|e| e["event"] == "agent_settled" && e["aborted"] == true);
        assert_eq!(settled["aborted"], true);
        let ab_res = wait_event(&|e| e["event"] == "abort_result" && e["requestId"] == "ab1");
        assert_eq!(ab_res["ok"], true);
        assert!(!session.is_busy(), "after abort, session must be idle");

        // Next prompt in same session succeeds
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("send".to_string()),
            request_id: Some("r2".to_string()),
            text: Some("follow up [cancel-new-session]".to_string()),
            images: None,
            provider: None,
            model_id: None,
            level: None,
            include_models: None,
            ..Envelope::default()
        });
        let settled2 = wait_event(&|e| e["event"] == "agent_settled" && e["aborted"] == false);
        assert_eq!(settled2["aborted"], false);
        assert!(!session.is_busy());

        // 3. new_session cancelled=true reports cancelled without wiping state
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("new_session".to_string()),
            request_id: Some("ns-cancel".to_string()),
            text: None,
            images: None,
            provider: None,
            model_id: None,
            level: None,
            include_models: None,
            ..Envelope::default()
        });
        let ns_cancel = wait_event(&|e| e["event"] == "new_session_result" && e["requestId"] == "ns-cancel");
        assert_eq!(ns_cancel["ok"], false);
        assert_eq!(ns_cancel["cancelled"], true);

        // 4. Subsequent new_session succeeds cleanly
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("new_session".to_string()),
            request_id: Some("ns-ok".to_string()),
            text: None,
            images: None,
            provider: None,
            model_id: None,
            level: None,
            include_models: None,
            ..Envelope::default()
        });
        let ns_ok = wait_event(&|e| e["event"] == "new_session_result" && e["requestId"] == "ns-ok");
        assert_eq!(ns_ok["ok"], true);
        assert_eq!(ns_ok["cancelled"], false);

        // 5. Busy close confirm + shut_down terminates Pi child PID cleanly
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("send".to_string()),
            request_id: Some("r3".to_string()),
            text: Some("busy before quit [slow]".to_string()),
            images: None,
            provider: None,
            model_id: None,
            level: None,
            include_models: None,
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "text_delta");
        let pid = session.child_pid().expect("running Pi child PID");
        assert!(is_pid_running(pid));
        assert_eq!(session.on_close_requested(), CloseDecision::PromptUser);
        assert!(session.on_exit_prompt_choice(Some(1)));
        session.shut_down();
        assert!(!session.is_busy());
        assert!(!is_pid_running(pid), "confirmed exit shut_down must kill Pi child PID {pid}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    struct NoopHandler;
    impl PiEventHandler for NoopHandler {
        fn on_event(&self, _record: Value) {}
        fn on_exit(&self, _message: String) {}
    }

    const FAKE_PI_SWITCH: &str = r#"
let buf = '';
let currentModel = { provider: 'opencode-go', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1000000 };
let currentThinking = 'medium';
const models = [
  { provider: 'opencode-go', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1000000, levels: ['off', 'low', 'medium', 'high'] },
  { provider: 'opencode-go', id: 'deepseek-v4.1-lite', name: 'DeepSeek V4.1 Lite', contextWindow: 500000, levels: ['off', 'low', 'medium', 'high'] },
  { provider: 'openai-codex', id: 'gpt-5.4', name: 'GPT-5.4', contextWindow: 200000, levels: ['off', 'medium', 'high', 'xhigh'] },
];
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
    const id = String(rec.id ?? '');
    if (rec.type === 'get_state') {
      if (currentModel.id === 'missing-status') {
        send({ id, type: 'response', command: 'get_state', success: false, error: '状态不可用' });
      } else {
        send({ id, type: 'response', command: 'get_state', success: true, data: { model: currentModel, thinkingLevel: currentThinking, isStreaming: false, sessionId: 'sess-chat-1', sessionName: 'Chat 1' } });
      }
    } else if (rec.type === 'get_available_models') {
      send({ id, type: 'response', command: 'get_available_models', success: true, data: { models: models.map(({ provider, id: mid, name, contextWindow }) => ({ provider, id: mid, name, contextWindow })) } });
    } else if (rec.type === 'get_available_thinking_levels') {
      if (currentModel.id === 'missing-status') {
        send({ id, type: 'response', command: 'get_available_thinking_levels', success: false, error: '档位不可用' });
      } else {
        const m = models.find(x => x.provider === currentModel.provider && x.id === currentModel.id);
        send({ id, type: 'response', command: 'get_available_thinking_levels', success: true, data: { levels: m ? m.levels : ['off'] } });
      }
    } else if (rec.type === 'get_session_stats') {
      if (currentModel.id === 'missing-status') {
        send({ id, type: 'response', command: 'get_session_stats', success: false, error: '统计不可用' });
      } else {
        send({ id, type: 'response', command: 'get_session_stats', success: true, data: { tokens: { input: 500, output: 200, cacheRead: 300, cacheWrite: 50, total: 1050 }, cost: 0.005, contextUsage: { tokens: 50000, contextWindow: currentModel.contextWindow, percent: 5 } } });
      }
    } else if (rec.type === 'set_model') {
      if (rec.modelId === 'missing-status') {
        currentModel = { provider: rec.provider, id: rec.modelId, name: 'Missing Status', contextWindow: 1000 };
        currentThinking = 'off';
        send({ id, type: 'response', command: 'set_model', success: true, data: currentModel });
      } else {
        const m = models.find(x => x.provider === rec.provider && x.id === rec.modelId);
        if (!m) {
          send({ id, type: 'response', command: 'set_model', success: false, error: '目标模型不可用' });
        } else {
          currentModel = { provider: m.provider, id: m.id, name: m.name, contextWindow: m.contextWindow };
          if (!m.levels.includes(currentThinking)) currentThinking = m.levels[0];
          send({ id, type: 'response', command: 'set_model', success: true, data: currentModel });
        }
      }
    } else if (rec.type === 'set_thinking_level') {
      const m = models.find(x => x.provider === currentModel.provider && x.id === currentModel.id);
      if (!m || !m.levels.includes(rec.level)) {
        send({ id, type: 'response', command: 'set_thinking_level', success: false, error: '不支持该档位' });
      } else {
        currentThinking = rec.level;
        send({ id, type: 'response', command: 'set_thinking_level', success: true });
      }
    }
  }
});
process.stdin.on('end', () => process.exit(0));
"#;

    fn usage_ready_json(
        provider: &str,
        model: &str,
        captured_at: u64,
        published_at: u64,
        remaining: f64,
    ) -> String {
        json!({
            "v": 1,
            "status": "ready",
            "providerId": provider,
            "capturedAt": captured_at,
            "publishedAtMs": published_at,
            "model": model,
            "windows": [
                {
                    "kind": "hourly",
                    "label": "5h",
                    "remainingPercent": remaining,
                    "usedPercent": 100.0 - remaining,
                    "windowMinutes": 300,
                    "resetsAt": 1700001800,
                    "resetCountdown": "30m"
                },
                {
                    "kind": "weekly",
                    "label": "1w",
                    "remainingPercent": 37,
                    "usedPercent": 63,
                    "windowMinutes": 10080
                }
            ]
        })
        .to_string()
    }

    #[test]
    fn usage_status_guards_model_switch_and_same_provider_late_events() {
        let dir = std::env::temp_dir().join(format!("myfigma-pi-chat-usage-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-pi-usage.mjs");
        std::fs::write(&script, FAKE_PI_SWITCH).unwrap();

        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();
        let client = PiRpcClient::start(&launch, Arc::new(NoopHandler)).unwrap();
        let state = Mutex::new(ChatState::default());

        let initial = refresh_status_with_client(&state, &client, &dir, true);
        assert_eq!(initial.usage, SubscriptionUsage::unavailable());

        let old_usage = parse_usage_status_text(&usage_ready_json(
            "opencode-go",
            "opencode-go/deepseek-v4.1-flash",
            1000,
            1000,
            84.0,
        ))
        .unwrap();
        let shown = apply_usage_event(&state, old_usage.clone()).unwrap();
        assert!(shown.usage.available);
        assert_eq!(shown.usage.windows.len(), 2);
        assert_eq!(shown.usage.windows[0].remaining_percent, 84.0);

        let unchanged = switch_model_with_client_observing(
            &state,
            &client,
            &dir,
            "opencode-go",
            "deepseek-v4.1-flash",
            || panic!("selecting the current model must not start a switch"),
        )
        .unwrap();
        assert_eq!(unchanged.usage, shown.usage);
        assert_eq!(unchanged.usage_revision, shown.usage_revision);
        assert_eq!(unchanged.model_changed_at_ms, shown.model_changed_at_ms);

        // Switch to another model served by the same provider: old value clears immediately
        // while set_model is pending, and cached republished usage for the targeted model is
        // accepted with its real old capturedAt preserved.
        let mut saw_cleared_and_pending = false;
        let switched = switch_model_with_client_observing(
            &state,
            &client,
            &dir,
            "opencode-go",
            "deepseek-v4.1-lite",
            || {
                {
                    let guard = state.lock().unwrap();
                    assert!(!guard.status.usage.available, "switching model must clear old usage");
                    assert_eq!(
                        guard.pending_model_target.as_deref(),
                        Some("opencode-go/deepseek-v4.1-lite")
                    );
                }
                let cached = parse_usage_status_text(&usage_ready_json(
                    "opencode-go",
                    "opencode-go/deepseek-v4.1-lite",
                    1000,
                    now_unix_ms(),
                    55.0,
                ))
                .unwrap();
                let accepted = apply_usage_event(&state, cached).unwrap();
                assert!(accepted.usage.available, "pending target must accept cached republish during set_model");
                saw_cleared_and_pending = true;
            },
        )
        .unwrap();
        assert!(saw_cleared_and_pending);
        assert_eq!(switched.model.as_ref().unwrap().id, "deepseek-v4.1-lite");
        let switch_started = switched.model_changed_at_ms.unwrap();
        assert!(
            switched.usage.available,
            "genuinely republished cached observation for targeted current model must be accepted"
        );
        assert_eq!(switched.usage.captured_at_ms, 1000, "must retain real capturedAt for display");
        assert!(
            switched.usage.published_at_ms.is_some_and(|published| published >= switch_started),
            "cached republish must carry publication time at/after the switch barrier"
        );
        assert_eq!(switched.usage.model.as_deref(), Some("opencode-go/deepseek-v4.1-lite"));
        assert_eq!(switched.usage.windows[0].remaining_percent, 55.0);
        assert!(state.lock().unwrap().pending_model_target.is_none());

        let revision_before_late = state.lock().unwrap().status.usage_revision;
        let late_old_model = parse_usage_status_text(&usage_ready_json(
            "opencode-go",
            "opencode-go/deepseek-v4.1-flash",
            1000,
            switch_started + 100,
            99.0,
        ))
        .unwrap();
        assert!(
            apply_usage_event(&state, late_old_model).is_none(),
            "late event from previous same-provider model must be ignored even with newer publication"
        );
        let late_stale_publication = parse_usage_status_text(&usage_ready_json(
            "opencode-go",
            "opencode-go/deepseek-v4.1-lite",
            999,
            switch_started - 1,
            98.0,
        ))
        .unwrap();
        assert!(
            apply_usage_event(&state, late_stale_publication).is_none(),
            "target model event published before the switch barrier must be ignored"
        );
        let late_cross_provider = parse_usage_status_text(&usage_ready_json(
            "openai-codex",
            "openai-codex/gpt-5.4",
            1000,
            switch_started + 100,
            97.0,
        ))
        .unwrap();
        assert!(apply_usage_event(&state, late_cross_provider).is_none());
        {
            let guard = state.lock().unwrap();
            assert_eq!(
                guard.status.usage_revision, revision_before_late,
                "rejected late events must not bump usageRevision"
            );
            assert_eq!(guard.status.usage.windows[0].remaining_percent, 55.0);
        }

        let fresh_usage = parse_usage_status_text(&usage_ready_json(
            "opencode-go",
            "opencode-go/deepseek-v4.1-lite",
            switch_started + 500,
            switch_started + 500,
            55.0,
        ))
        .unwrap();
        let updated = apply_usage_event(&state, fresh_usage.clone()).unwrap();
        assert!(updated.usage.available);
        assert_eq!(updated.usage.windows[0].remaining_percent, 55.0);
        assert_eq!(
            updated.usage_revision,
            revision_before_late + 1,
            "accepted usage event increments usageRevision once"
        );

        // Failed switch accepted a target-tagged event during set_model, then rolled back
        // previous usage selection, timestamp, and pending target.
        let fail_err = switch_model_with_client_observing(
            &state,
            &client,
            &dir,
            "bad",
            "unknown",
            || {
                let cached = parse_usage_status_text(&usage_ready_json(
                    "bad",
                    "bad/unknown",
                    1000,
                    now_unix_ms(),
                    77.0,
                ))
                .unwrap();
                let accepted = apply_usage_event(&state, cached).unwrap();
                assert!(accepted.usage.available);
                assert_eq!(accepted.usage.windows[0].remaining_percent, 77.0);
            },
        )
        .unwrap_err();
        assert!(fail_err.contains("目标模型不可用"), "fail_err={fail_err}");
        {
            let guard = state.lock().unwrap();
            assert!(!guard.switching);
            assert!(guard.pending_model_target.is_none());
            assert_eq!(guard.status.usage, fresh_usage);
            assert_eq!(guard.status.model_changed_at_ms, Some(switch_started));
        }

        // Unavailable status clears displayed usage without blocking anything.
        let unavailable = parse_usage_status_text(r#"{"v":1,"status":"unavailable"}"#).unwrap();
        let cleared = apply_usage_event(&state, unavailable).unwrap();
        assert!(!cleared.usage.available);

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn usage_accepts_startup_ready_and_new_session_republish_after_barrier() {
        let state = Mutex::new(ChatState::default());

        // Startup readiness: usage can arrive before the status RPC knows the active model.
        let startup = parse_usage_status_text(&usage_ready_json(
            "opencode-go",
            "opencode-go/deepseek-v4.1-flash",
            100,
            1000,
            80.0,
        ))
        .unwrap();
        let shown = apply_usage_event(&state, startup).unwrap();
        assert!(shown.usage.available);
        assert!(shown.model.is_none());
        assert_eq!(shown.usage.captured_at_ms, 100);

        {
            let mut guard = state.lock().unwrap();
            guard.status.model = Some(ModelOption {
                provider: "opencode-go".to_string(),
                id: "deepseek-v4.1-flash".to_string(),
                name: "DeepSeek V4.1 Flash".to_string(),
                context_window: Some(1_000_000.0),
            });
            guard.status.model_changed_at_ms = Some(900);
        }
        let late_old = parse_usage_status_text(&usage_ready_json(
            "opencode-go",
            "opencode-go/deepseek-v4.1-lite",
            100,
            1000,
            70.0,
        ))
        .unwrap();
        assert!(apply_usage_event(&state, late_old).is_none());

        // New session resets displayed usage and bumps revision; a fresh publication for the
        // current model after the existing barrier is accepted with its real capturedAt.
        let before_reset = state.lock().unwrap().status.usage_revision;
        {
            let mut guard = state.lock().unwrap();
            guard.pending_model_target = None;
            guard.status.set_usage(SubscriptionUsage::unavailable());
        }
        assert_eq!(state.lock().unwrap().status.usage_revision, before_reset + 1);
        let republished = parse_usage_status_text(&usage_ready_json(
            "opencode-go",
            "opencode-go/deepseek-v4.1-flash",
            50,
            1200,
            75.0,
        ))
        .unwrap();
        let after = apply_usage_event(&state, republished).unwrap();
        assert!(after.usage.available);
        assert_eq!(after.usage.captured_at_ms, 50);
        assert_eq!(after.usage_revision, before_reset + 2);
        assert_eq!(after.usage.windows[0].remaining_percent, 75.0);
    }

    #[test]
    fn idle_only_switch_guards_and_failure_preservation() {
        let dir = std::env::temp_dir().join(format!("myfigma-pi-chat-switch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-pi-switch.mjs");
        std::fs::write(&script, FAKE_PI_SWITCH).unwrap();

        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();
        let client = PiRpcClient::start(&launch, Arc::new(NoopHandler)).unwrap();
        let state = Mutex::new(ChatState::default());

        // Initial refresh populates models, levels, state, stats
        let initial = refresh_status_with_client(&state, &client, &dir, true);
        assert_eq!(initial.model.as_ref().unwrap().id, "deepseek-v4.1-flash");
        assert_eq!(initial.thinking_level.as_deref(), Some("medium"));
        assert_eq!(initial.available_models.len(), 3);
        assert_eq!(initial.available_thinking_levels, vec!["off", "low", "medium", "high"]);
        assert_eq!(initial.model_changed_at_ms, None);

        // Busy rejects model & thinking switch cleanly
        state.lock().unwrap().busy = true;
        let busy_err = switch_model_with_client(&state, &client, &dir, "openai-codex", "gpt-5.4").unwrap_err();
        assert!(busy_err.contains("运行中"), "busy_err={busy_err}");
        let busy_think_err = switch_thinking_level_with_client(&state, &client, &dir, "high").unwrap_err();
        assert!(busy_think_err.contains("运行中"), "busy_think_err={busy_think_err}");
        state.lock().unwrap().busy = false;

        // Sending rejects switch cleanly
        state.lock().unwrap().sending = true;
        assert!(switch_model_with_client(&state, &client, &dir, "openai-codex", "gpt-5.4").is_err());
        state.lock().unwrap().sending = false;

        // Unsupported thinking level rejected cleanly before RPC, previous preserved
        let unsupported = switch_thinking_level_with_client(&state, &client, &dir, "xhigh").unwrap_err();
        assert!(unsupported.contains("不支持"), "unsupported={unsupported}");
        assert_eq!(state.lock().unwrap().status.thinking_level.as_deref(), Some("medium"));

        // Failed set_model preserves previous selection and model_changed_at_ms
        let fail_err = switch_model_with_client(&state, &client, &dir, "bad", "unknown").unwrap_err();
        assert!(fail_err.contains("目标模型不可用"), "fail_err={fail_err}");
        {
            let guard = state.lock().unwrap();
            assert!(!guard.switching);
            assert_eq!(guard.status.model.as_ref().unwrap().id, "deepseek-v4.1-flash");
            assert_eq!(guard.status.thinking_level.as_deref(), Some("medium"));
            assert_eq!(guard.status.available_thinking_levels, vec!["off", "low", "medium", "high"]);
            assert_eq!(
                guard.status.stats.as_ref().unwrap().context_usage.as_ref().unwrap().context_window,
                Some(1000000.0)
            );
            assert_eq!(guard.status.model_changed_at_ms, None);
        }

        // Successful set_model updates state, levels, stats, and stamps model_changed_at_ms
        let switched = switch_model_with_client(&state, &client, &dir, "openai-codex", "gpt-5.4").unwrap();
        assert_eq!(switched.model.as_ref().unwrap().id, "gpt-5.4");
        assert!(switched.available_thinking_levels.contains(&"xhigh".to_string()));
        assert!(switched.model_changed_at_ms.is_some(), "must emit model_changed_at_ms hook for #100");
        assert_eq!(
            switched.stats.as_ref().unwrap().context_usage.as_ref().unwrap().context_window,
            Some(200000.0)
        );

        // Successful thinking level switch
        let updated = switch_thinking_level_with_client(&state, &client, &dir, "xhigh").unwrap();
        assert_eq!(updated.thinking_level.as_deref(), Some("xhigh"));

        // Successful cross-model switch with absent status RPCs clears old model-derived values
        let missing = switch_model_with_client(&state, &client, &dir, "openai-codex", "missing-status").unwrap();
        assert_eq!(missing.model.as_ref().unwrap().id, "missing-status");
        assert_eq!(missing.thinking_level, None, "状态 RPC 缺失不得保留旧推理档位");
        assert!(
            missing.available_thinking_levels.is_empty(),
            "档位 RPC 缺失不得保留旧模型档位"
        );
        assert!(missing.stats.is_none(), "统计 RPC 缺失不得保留旧模型统计");
        assert!(missing.model_changed_at_ms.is_some(), "成功切换仍须更新 model_changed_at_ms");

        client.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn switch_command_reports_switching_state_before_and_after_ack() {
        use std::time::Instant;

        const FAKE_PI_SWITCH_ORDER: &str = r#"
let buf = '';
let currentModel = { provider: 'p', id: 'm1', name: 'M1', contextWindow: 1000 };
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
    const id = String(rec.id ?? '');
    if (rec.type === 'set_model') {
      if (rec.modelId === 'bad') {
        send({ id, type: 'response', command: 'set_model', success: false, error: '目标模型不可用' });
      } else {
        currentModel = { provider: rec.provider, id: rec.modelId, name: rec.modelId, contextWindow: 1000 };
        send({ id, type: 'response', command: 'set_model', success: true, data: currentModel });
      }
    } else if (rec.type === 'get_state') {
      send({ id, type: 'response', command: 'get_state', success: true, data: { model: currentModel, thinkingLevel: 'low', isStreaming: false, sessionId: 's1', sessionName: 'S' } });
    } else if (rec.type === 'get_available_thinking_levels') {
      send({ id, type: 'response', command: 'get_available_thinking_levels', success: true, data: { levels: ['low', 'high'] } });
    } else if (rec.type === 'get_session_stats') {
      send({ id, type: 'response', command: 'get_session_stats', success: true, data: { tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 }, cost: 0, contextUsage: { tokens: 1, contextWindow: 1000, percent: 1 } } });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
"#;

        struct TestTransport {
            events: Mutex<Vec<Value>>,
            launch: PiLaunch,
        }
        impl PanelTransport for TestTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Ok(self.launch.clone())
            }
        }

        let dir = std::env::temp_dir().join(format!("myfigma-pi-chat-switch-order-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-pi-switch-order.mjs");
        std::fs::write(&script, FAKE_PI_SWITCH_ORDER).unwrap();
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();
        let transport = Arc::new(TestTransport {
            events: Mutex::new(Vec::new()),
            launch,
        });
        let session = PiChatSession::new(transport.clone());

        let wait_until = |pred: &dyn Fn(&[Value]) -> bool| {
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                if pred(&transport.events.lock().unwrap()) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            panic!("timed out waiting for switch events; seen={:?}", transport.events.lock().unwrap());
        };

        let dispatch_switch = |request_id: &str, model_id: &str| {
            session.dispatch_command(Envelope {
                channel: Some(CHANNEL.to_string()),
                cmd: Some("set_model".to_string()),
                request_id: Some(request_id.to_string()),
                text: None,
                images: None,
                provider: Some("p".to_string()),
                model_id: Some(model_id.to_string()),
                level: None,
                include_models: None,
                ..Envelope::default()
            });
        };

        for (request_id, model_id, expected_ok) in [("sw-order-ok", "m2", true), ("sw-order-bad", "bad", false)] {
            transport.events.lock().unwrap().clear();
            dispatch_switch(request_id, model_id);
            wait_until(&|events| {
                let Some(result_idx) = events
                    .iter()
                    .position(|e| e["event"] == "switch_result" && e["requestId"] == request_id)
                else {
                    return false;
                };
                events.iter().enumerate().skip(result_idx + 1).any(|(_, e)| {
                    e["event"] == "state" && e["switching"] == false
                })
            });
            let events = transport.events.lock().unwrap().clone();
            let result_idx = events
                .iter()
                .position(|e| e["event"] == "switch_result" && e["requestId"] == request_id)
                .expect("switch_result");
            let start_idx = events
                .iter()
                .position(|e| e["event"] == "state" && e["switching"] == true)
                .expect("switching=true state before switch_result");
            let final_idx = events
                .iter()
                .enumerate()
                .rev()
                .find(|(_, e)| e["event"] == "state" && e["switching"] == false)
                .map(|(i, _)| i)
                .expect("final switching=false state");
            assert_eq!(events[result_idx]["ok"], expected_ok, "request={request_id}");
            assert!(
                start_idx < result_idx && result_idx < final_idx,
                "expected state(true) -> switch_result -> state(false); request={request_id} events={events:?}"
            );
        }

        session.shut_down();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn truncate_chars_preserves_chinese_utf8_boundaries_and_bounds_length() {
        let short = "中文短文本";
        assert_eq!(truncate_chars(short, 20), short);

        let long = "中文日志".repeat(200);
        let bounded = truncate_chars(&long, 30);
        assert!(bounded.chars().count() < long.chars().count());
        assert!(bounded.starts_with("中文日志"));
        assert!(bounded.contains("已截断"));
    }

    #[test]
    fn build_tool_execution_event_forwards_duration_and_bounded_args() {
        let start_record = json!({
            "type": "tool_execution_start",
            "toolCallId": "call-1",
            "toolName": "inspect_node",
            "args": { "nodeId": "1:23", "payload": "A".repeat(2000) }
        });
        let start_ev = build_tool_execution_event("tool_execution_start", Some(7), &start_record);
        assert_eq!(start_ev["event"], "tool_start");
        assert_eq!(start_ev["name"], "inspect_node");
        assert!(start_ev["args"].as_str().unwrap().contains("1:23"));
        assert!(start_ev["args"].as_str().unwrap().contains("已截断"));

        let end_record = json!({
            "type": "tool_execution_end",
            "toolCallId": "call-1",
            "toolName": "inspect_node",
            "isError": false,
            "durationMs": 245,
            "result": { "content": [{ "type": "text", "text": "ok" }] }
        });
        let end_ev = build_tool_execution_event("tool_execution_end", Some(7), &end_record);
        assert_eq!(end_ev["event"], "tool_end");
        assert_eq!(end_ev["durationMs"], 245);
        assert_eq!(end_ev["text"], "ok");
    }

    #[test]
    fn build_tool_execution_event_forwards_progress_details_and_aspect_ratio() {
        let start_record = json!({
            "type": "tool_execution_start",
            "toolCallId": "img-1",
            "toolName": "generate_image",
            "args": {
                "prompt": "赛博朋克城市夜景",
                "aspectRatio": "16:9"
            }
        });
        let start_ev = build_tool_execution_event("tool_execution_start", Some(12), &start_record);
        assert_eq!(start_ev["channel"], CHANNEL);
        assert_eq!(start_ev["event"], "tool_start");
        assert_eq!(start_ev["messageId"], 12);
        assert_eq!(start_ev["id"], "img-1");
        assert_eq!(start_ev["name"], "generate_image");
        assert_eq!(start_ev["aspectRatio"], "16:9");

        let update_record = json!({
            "type": "tool_execution_update",
            "toolCallId": "img-1",
            "toolName": "generate_image",
            "args": { "aspectRatio": "1:1" },
            "partialResult": {
                "content": [{ "type": "text", "text": "GPT Image 2 绘制中…" }],
                "details": {
                    "status": "GPT Image 2 绘制中…",
                    "stage": "generating",
                    "aspectRatio": "9:16",
                    "effort": "high",
                    "threadId": "thread-abc",
                    "nested": { "skip": true },
                    "note": "长".repeat(400)
                }
            }
        });
        let update_ev =
            build_tool_execution_event("tool_execution_update", Some(12), &update_record);
        assert_eq!(update_ev["event"], "tool_update");
        assert_eq!(update_ev["text"], "GPT Image 2 绘制中…");
        assert_eq!(update_ev["stage"], "generating");
        assert_eq!(update_ev["status"], "GPT Image 2 绘制中…");
        assert_eq!(update_ev["aspectRatio"], "9:16");
        assert_eq!(update_ev["details"]["effort"], "high");
        assert_eq!(update_ev["details"]["threadId"], "thread-abc");
        assert!(update_ev["details"].get("nested").is_none());
        assert!(update_ev["details"]["note"].as_str().unwrap().contains("已截断"));

        let end_record = json!({
            "type": "tool_execution_end",
            "toolCallId": "img-1",
            "toolName": "generate_image",
            "isError": false,
            "durationMs": 12345,
            "result": {
                "content": [{ "type": "text", "text": "done" }],
                "details": {
                    "width": 1024,
                    "height": 1536,
                    "format": "PNG",
                    "elapsedMs": 12345
                }
            }
        });
        let end_ev = build_tool_execution_event("tool_execution_end", Some(12), &end_record);
        assert_eq!(end_ev["event"], "tool_end");
        assert_eq!(end_ev["durationMs"], 12345);
        assert_eq!(end_ev["details"]["width"], 1024);
        assert_eq!(end_ev["details"]["height"], 1536);
        assert_eq!(end_ev["details"]["format"], "PNG");
        assert_eq!(end_ev["details"]["elapsedMs"], 12345);
    }

    #[test]
    fn build_theme_event_wraps_theme_on_pi_chat_channel() {
        let theme = json!({ "bg": "#2c2c2c", "text": "#ffffff", "font": null });
        let ev = build_theme_event(&theme);
        assert_eq!(ev["channel"], CHANNEL);
        assert_eq!(ev["event"], "theme");
        assert_eq!(ev["theme"]["bg"], "#2c2c2c");
    }

    fn make_solid_png_b64(width: u32, height: u32, rgba: [u8; 4]) -> String {
        use std::io::Cursor;
        let img = image::RgbaImage::from_pixel(width, height, image::Rgba(rgba));
        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png)
            .unwrap();
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    #[test]
    fn generated_image_classification_and_turn_scoping() {
        struct CaptureTransport {
            events: Mutex<Vec<Value>>,
        }
        impl PanelTransport for CaptureTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Err("unused".to_string())
            }
        }

        let transport = Arc::new(CaptureTransport {
            events: Mutex::new(Vec::new()),
        });
        let session = PiChatSession::new(transport.clone());

        let ref_png = make_solid_png_b64(16, 16, [10, 20, 30, 255]);
        let existing_png = make_solid_png_b64(20, 12, [40, 50, 60, 255]);
        let rendered_png = make_solid_png_b64(24, 18, [200, 80, 40, 255]);
        let tool_png = make_solid_png_b64(32, 24, [30, 180, 90, 255]);
        let inline_png = make_solid_png_b64(12, 10, [90, 60, 220, 255]);

        let generated_events = || -> Vec<Value> {
            transport
                .events
                .lock()
                .unwrap()
                .iter()
                .filter(|e| e["event"] == "generated_image")
                .cloned()
                .collect()
        };

        // Case 1: Ordinary `read` without any prior production tool -> ZERO generated_image events
        session.handle_rpc_record(json!({
            "type": "message_start",
            "message": { "role": "assistant" }
        }));
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-read-1",
                "toolName": "read",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": existing_png }]
            }
        }));
        assert_eq!(generated_events().len(), 0, "ordinary read must not promote image");

        // Case 2: Production tool (`bash`) then re-reading the SAME pre-production image -> ZERO generated_image
        session.handle_rpc_record(json!({
            "type": "tool_execution_end",
            "toolCallId": "tc-bash-1",
            "toolName": "bash",
            "isError": false,
            "result": { "content": [{ "type": "text", "text": "ok" }] }
        }));
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-read-2",
                "toolName": "tools/READ",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": existing_png }]
            }
        }));
        assert_eq!(generated_events().len(), 0, "re-reading pre-production image must not promote");

        // Case 3: New rendered PNG via `read` after production tool -> promotes 1 `code-render` card
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-read-3",
                "toolName": "read",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": rendered_png }]
            }
        }));
        let gen = generated_events();
        assert_eq!(gen.len(), 1, "code-rendered PNG read after bash must promote");
        assert_eq!(gen[0]["width"], 24);
        assert_eq!(gen[0]["height"], 18);
        assert_eq!(gen[0]["source"], "code-render");
        assert_eq!(gen[0]["toolName"], "read");
        assert_eq!(gen[0]["mimeType"], "image/png");
        assert!(gen[0]["imageId"].as_u64().unwrap_or(0) >= 1);

        // Case 4: Duplicate read of same rendered PNG in same turn -> deduplicated
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-read-4",
                "toolName": "read",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": rendered_png }]
            }
        }));
        assert_eq!(generated_events().len(), 1, "duplicate generated image in same turn must deduplicate");

        // Case 5: Dedicated tool returning image (even in fresh turn without production tool) -> promotes `tool`
        let _ = ref_png;
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-gen-1",
                "toolName": "generate_image",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": tool_png }]
            }
        }));
        let gen = generated_events();
        assert_eq!(gen.len(), 2);
        assert_eq!(gen[1]["source"], "tool");
        assert_eq!(gen[1]["toolName"], "generate_image");
        assert_eq!(gen[1]["width"], 32);
        assert_eq!(gen[1]["height"], 24);

        // Case 6: Assistant inline image block -> promotes `assistant`
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "stopReason": "stop",
                "content": [
                    { "type": "text", "text": "done" },
                    { "type": "image", "mimeType": "image/png", "data": inline_png }
                ]
            }
        }));
        let gen = generated_events();
        assert_eq!(gen.len(), 3);
        assert_eq!(gen[2]["source"], "assistant");
        assert_eq!(gen[2]["width"], 12);
        assert_eq!(gen[2]["height"], 10);

        // Case 7: isError toolResult and corrupt/SVG images are rejected
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-err",
                "toolName": "generate_image",
                "isError": true,
                "content": [{ "type": "image", "mimeType": "image/png", "data": make_solid_png_b64(8, 8, [1, 2, 3, 255]) }]
            }
        }));
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-svg",
                "toolName": "generate_image",
                "isError": false,
                "content": [
                    { "type": "image", "mimeType": "image/svg+xml", "data": base64::engine::general_purpose::STANDARD.encode(b"<svg xmlns='http://www.w3.org/2000/svg'/>") },
                    { "type": "image", "mimeType": "image/png", "data": base64::engine::general_purpose::STANDARD.encode(b"corrupt-bytes") }
                ]
            }
        }));
        assert_eq!(generated_events().len(), 3, "isError, SVG, and corrupt images must not promote");

        // Verify tool_result and assistant_end do not leak raw image bytes
        for ev in transport.events.lock().unwrap().iter() {
            if ev["event"] == "tool_result" {
                assert!(ev.get("images").is_none(), "tool_result must not leak raw image payloads");
            }
            if ev["event"] == "assistant_end" {
                assert_eq!(ev["images"], json!([]), "assistant_end must not duplicate promoted images");
            }
        }

        // Case 8: JPEG from dedicated tool is re-encoded to PNG with real dimensions
        let jpeg_b64 = {
            let img = image::RgbImage::from_pixel(14, 10, image::Rgb([120, 40, 200]));
            let mut bytes = Vec::new();
            image::DynamicImage::ImageRgb8(img)
                .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Jpeg)
                .unwrap();
            base64::engine::general_purpose::STANDARD.encode(bytes)
        };
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-jpeg",
                "toolName": "render_image",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/jpeg", "data": jpeg_b64 }]
            }
        }));
        let gen = generated_events();
        assert_eq!(gen.len(), 4);
        assert_eq!(gen[3]["mimeType"], "image/png");
        assert_eq!(gen[3]["width"], 14);
        assert_eq!(gen[3]["height"], 10);
        let decoded_reencoded = base64::engine::general_purpose::STANDARD
            .decode(gen[3]["data"].as_str().unwrap())
            .unwrap();
        assert!(decoded_reencoded.starts_with(&PNG_SIGNATURE));
    }

    #[test]
    fn generate_image_suppresses_inspection_read_in_live_and_hydrated_turns_and_resets() {
        struct CaptureTransport {
            events: Mutex<Vec<Value>>,
        }
        impl PanelTransport for CaptureTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Err("unused".to_string())
            }
        }

        let transport = Arc::new(CaptureTransport {
            events: Mutex::new(Vec::new()),
        });
        let session = PiChatSession::new(transport.clone());

        let generated_events = || -> Vec<Value> {
            transport
                .events
                .lock()
                .unwrap()
                .iter()
                .filter(|e| e["event"] == "generated_image")
                .cloned()
                .collect()
        };

        let inspected_png = make_solid_png_b64(32, 32, [180, 90, 40, 255]);
        let next_turn_png = make_solid_png_b64(28, 20, [40, 140, 210, 255]);

        // Turn 1: bash + generate_image (with details) + read inspection image -> ZERO emitted cards
        session.handle_rpc_record(json!({
            "type": "message_start",
            "message": { "role": "assistant" }
        }));
        session.handle_rpc_record(json!({
            "type": "tool_execution_end",
            "toolCallId": "tc-bash",
            "toolName": "bash",
            "isError": false,
            "result": { "content": [{ "type": "text", "text": "ok" }] }
        }));
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-gen",
                "toolName": "generate_image",
                "isError": false,
                "content": [{ "type": "text", "text": "saved" }],
                "details": {
                    "relativePath": "artwork\\hero-banner.png",
                    "threadId": "thread-abc-123",
                    "threadTurn": 2
                }
            }
        }));
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-inspect",
                "toolName": "read",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": inspected_png }]
            }
        }));
        assert_eq!(
            generated_events().len(),
            0,
            "inspection read after generate_image must not emit a duplicate card"
        );
        {
            let state = session.state.lock().unwrap();
            assert!(state.turn_had_generate_image);
            assert!(!state.turn_excluded_image_hashes.is_empty());
            let by_rel = state
                .lookup_generate_image_meta("./artwork/hero-banner.png")
                .expect("meta matched by normalized relative path");
            assert_eq!(by_rel.thread_id.as_deref(), Some("thread-abc-123"));
            assert_eq!(by_rel.thread_turn, Some(2));
            let by_base = state
                .lookup_generate_image_meta("hero-banner.png")
                .expect("meta matched by basename");
            assert_eq!(by_base.thread_id.as_deref(), Some("thread-abc-123"));
            let fallback = state
                .lookup_generate_image_meta("other/name.png")
                .expect("falls back to latest generate_image meta");
            assert_eq!(fallback.thread_id.as_deref(), Some("thread-abc-123"));
        }

        // Turn 2 after reset_turn_image_state: bash + read works normally again
        session.state.lock().unwrap().reset_turn_image_state();
        {
            let state = session.state.lock().unwrap();
            assert!(!state.turn_had_generate_image);
            assert!(state.turn_generated_image_meta.is_empty());
            assert!(state.latest_generate_image_meta.is_none());
            assert!(state.turn_excluded_image_hashes.is_empty());
        }
        session.handle_rpc_record(json!({
            "type": "tool_execution_end",
            "toolCallId": "tc-bash-2",
            "toolName": "bash",
            "isError": false,
            "result": { "content": [{ "type": "text", "text": "ok" }] }
        }));
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-read-2",
                "toolName": "read",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": next_turn_png }]
            }
        }));
        assert_eq!(generated_events().len(), 1);
        assert_eq!(generated_events()[0]["source"], "code-render");

        // Hydration applies the same generate_image suppression
        let mut hydrate_state = ChatState::default();
        let hydrated = build_hydrated_event(
            &mut hydrate_state,
            &[
                json!({ "role": "user", "content": "画一张图" }),
                json!({
                    "role": "assistant",
                    "content": [{ "type": "toolCall", "id": "b1", "name": "bash", "arguments": {} }]
                }),
                json!({
                    "role": "toolResult",
                    "toolCallId": "b1",
                    "toolName": "bash",
                    "isError": false,
                    "content": [{ "type": "text", "text": "ok" }]
                }),
                json!({
                    "role": "toolResult",
                    "toolCallId": "g1",
                    "toolName": "generate_image",
                    "isError": false,
                    "content": [{ "type": "text", "text": "saved" }],
                    "details": { "relativePath": "artwork/hero.png", "threadId": "t-1", "threadTurn": 1 }
                }),
                json!({
                    "role": "toolResult",
                    "toolCallId": "r1",
                    "toolName": "read",
                    "isError": false,
                    "content": [{ "type": "image", "mimeType": "image/png", "data": inspected_png }]
                }),
                json!({ "role": "user", "content": "下一轮代码渲染" }),
                json!({
                    "role": "toolResult",
                    "toolCallId": "b2",
                    "toolName": "bash",
                    "isError": false,
                    "content": [{ "type": "text", "text": "ok" }]
                }),
                json!({
                    "role": "toolResult",
                    "toolCallId": "r2",
                    "toolName": "read",
                    "isError": false,
                    "content": [{ "type": "image", "mimeType": "image/png", "data": next_turn_png }]
                }),
            ],
        );
        let msgs = hydrated["messages"].as_array().unwrap();
        assert_eq!(msgs[1]["generatedImages"].as_array().unwrap().len(), 0);
        assert_eq!(msgs[3]["generatedImages"].as_array().unwrap().len(), 1);
        assert_eq!(msgs[3]["generatedImages"][0]["source"], "code-render");
    }

    #[test]
    fn reference_staging_generate_inspect_publish_hydrate_and_reset_end_to_end() {
        const FAKE_PI_REF_PUBLISH: &str = r#"
import fs from 'node:fs';
import path from 'node:path';
let buf = '';
let pendingPublish = null;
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
    const id = String(rec.id ?? '');
    if (rec.type === 'new_session') {
      send({ id, type: 'response', command: 'new_session', success: true, data: { cancelled: false } });
    } else if (rec.type === 'prompt') {
      send({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
      send({ type: 'message_start', message: { role: 'assistant' } });
      if (!rec.message.includes('EXPLICIT_THREAD')) {
        fs.writeFileSync(
          path.join('__CAPTURE_DIR__', 'captured-prompt.json'),
          JSON.stringify({ message: rec.message, imageCount: (rec.images || []).length }),
        );
      }
      if (rec.message.includes('EXPLICIT_THREAD')) {
        pendingPublish = { callId: 'pub-2', path: 'artwork/explicit.png', threadId: 'thread-override-9' };
        send({
          type: 'extension_ui_request',
          id: 'ui-pub-2',
          method: 'input',
          title: 'pigma:image:1',
          placeholder: JSON.stringify({ path: 'artwork/explicit.png', threadId: 'thread-override-9' })
        });
      } else {
        send({
          type: 'message_end',
          message: {
            role: 'toolResult',
            toolCallId: 'gen-1',
            toolName: 'generate_image',
            isError: false,
            content: [{ type: 'text', text: 'generated' }],
            details: { relativePath: 'artwork/banner.png', threadId: 'thread-from-gen-1', threadTurn: 4 }
          }
        });
        send({
          type: 'message_end',
          message: {
            role: 'toolResult',
            toolCallId: 'read-inspect-1',
            toolName: 'read',
            isError: false,
            content: [{ type: 'image', mimeType: 'image/png', data: '__GEN_PNG__' }]
          }
        });
        pendingPublish = { callId: 'pub-1', path: 'artwork/banner.png' };
        send({
          type: 'extension_ui_request',
          id: 'ui-pub-1',
          method: 'input',
          title: 'pigma:image:1',
          placeholder: 'artwork/banner.png'
        });
      }
    } else if (rec.type === 'extension_ui_response' && pendingPublish) {
      const parsed = JSON.parse(rec.value || '{"ok":false}');
      const { callId } = pendingPublish;
      pendingPublish = null;
      send({
        type: 'message_end',
        message: {
          role: 'toolResult',
          toolCallId: callId,
          toolName: 'publish_generated_image',
          isError: !parsed.ok,
          content: [{ type: 'text', text: parsed.ok ? 'published' : (parsed.error || 'failed') }],
          details: parsed.ok ? { pigmaOriginal: parsed.token } : {}
        }
      });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done' }] } });
      send({ type: 'agent_end', messages: [], willRetry: false });
      send({ type: 'agent_settled', aborted: false });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
"#;

        struct RefPublishTransport {
            events: Mutex<Vec<Value>>,
            launch: PiLaunch,
            support_dir: PathBuf,
        }
        impl PanelTransport for RefPublishTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Ok(self.launch.clone())
            }
            fn session_dir(&self) -> Result<PathBuf, String> {
                Ok(self.support_dir.clone())
            }
        }

        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-ref-publish-e2e-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        let workspace = dir.join("workspace");
        let support = dir.join("support");
        std::fs::create_dir_all(workspace.join("artwork")).unwrap();
        std::fs::create_dir_all(&support).unwrap();

        let ref_png = make_solid_png_b64(48, 36, [12, 34, 56, 255]);
        let ref_bytes = base64::engine::general_purpose::STANDARD
            .decode(&ref_png)
            .unwrap();
        let gen_png = make_solid_png_b64(64, 48, [220, 80, 30, 255]);
        let gen_bytes = base64::engine::general_purpose::STANDARD
            .decode(&gen_png)
            .unwrap();
        std::fs::write(workspace.join("artwork/banner.png"), &gen_bytes).unwrap();
        std::fs::write(workspace.join("artwork/explicit.png"), &gen_bytes).unwrap();

        let script = dir.join("fake-pi-ref-pub.mjs");
        let capture_dir = dir.to_string_lossy().replace('\\', "/");
        std::fs::write(
            &script,
            FAKE_PI_REF_PUBLISH
                .replace("__GEN_PNG__", &gen_png)
                .replace("__CAPTURE_DIR__", &capture_dir),
        )
        .unwrap();
        let launch = PiLaunch::resolve(
            support.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(workspace.clone()),
        )
        .unwrap();
        let transport = Arc::new(RefPublishTransport {
            events: Mutex::new(Vec::new()),
            launch,
            support_dir: support.clone(),
        });
        let session = PiChatSession::new(transport.clone());
        {
            let mut state = session.state.lock().unwrap();
            state.workspace = Some(workspace.clone());
            state.artifact_scope = Some(artifact::Scope::new(workspace.clone(), support.clone()));
        }

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            panic!("timed out waiting for event; seen={:?}", transport.events.lock().unwrap());
        };

        // Turn 1: send reference PNG -> generate_image -> read inspection -> publish_generated_image (plain path)
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("send".to_string()),
            request_id: Some("s1".to_string()),
            text: Some("帮我基于参考图重绘横幅".to_string()),
            images: Some(vec![PromptImage {
                mime_type: "image/png".to_string(),
                data: ref_png.clone(),
            }]),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "agent_settled");

        // Verify reference image was staged losslessly inside support/attachments/ (not workspace)
        let staged_entries: Vec<PathBuf> = std::fs::read_dir(support.join("attachments"))
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .collect();
        assert_eq!(staged_entries.len(), 1);
        assert_eq!(std::fs::read(&staged_entries[0]).unwrap(), ref_bytes);
        let ws_top: Vec<String> = std::fs::read_dir(&workspace)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(ws_top, vec!["artwork"]);

        // Verify Pi received BOTH inline image AND structured [用户参考图原件] prompt block
        let captured: Value = serde_json::from_slice(
            &std::fs::read(dir.join("captured-prompt.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(captured["imageCount"], 1);
        let sent_msg = captured["message"].as_str().unwrap();
        assert!(sent_msg.contains("[用户参考图原件]"));
        assert!(sent_msg.contains("图 1（PNG，48 × 36）"));
        assert!(sent_msg.contains(&staged_entries[0].to_string_lossy().into_owned()));
        assert!(sent_msg.ends_with("帮我基于参考图重绘横幅"));

        // Exactly ONE generated_image card (inspection read was suppressed!)
        let gen_events: Vec<Value> = transport
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e["event"] == "generated_image")
            .cloned()
            .collect();
        assert_eq!(gen_events.len(), 1, "only published original should emit a card");
        assert_eq!(gen_events[0]["source"], "published");
        assert_eq!(gen_events[0]["toolName"], "publish_generated_image");
        assert_eq!(gen_events[0]["original"]["available"], true);
        assert_eq!(gen_events[0]["original"]["path"], "artwork/banner.png");
        assert_eq!(gen_events[0]["original"]["threadId"], "thread-from-gen-1");
        assert_eq!(gen_events[0]["original"]["threadTurn"], 4);

        let first_token = {
            let entries: Vec<PathBuf> = std::fs::read_dir(support.join("original-image-index"))
                .unwrap()
                .flatten()
                .map(|e| e.path())
                .collect();
            assert_eq!(entries.len(), 1);
            entries[0].file_stem().unwrap().to_string_lossy().into_owned()
        };

        // Hydration preserves published source, toolName, path, threadId, threadTurn
        let hydrated = {
            let mut state = session.state.lock().unwrap();
            build_hydrated_event(
                &mut state,
                &[
                    json!({ "role": "user", "content": "帮我重绘" }),
                    json!({
                        "role": "toolResult",
                        "toolCallId": "gen-1",
                        "toolName": "generate_image",
                        "isError": false,
                        "content": [{ "type": "text", "text": "generated" }],
                        "details": { "relativePath": "artwork/banner.png", "threadId": "thread-from-gen-1", "threadTurn": 4 }
                    }),
                    json!({
                        "role": "toolResult",
                        "toolCallId": "read-inspect-1",
                        "toolName": "read",
                        "isError": false,
                        "content": [{ "type": "image", "mimeType": "image/png", "data": gen_png }]
                    }),
                    json!({
                        "role": "toolResult",
                        "toolCallId": "pub-1",
                        "toolName": "publish_generated_image",
                        "isError": false,
                        "content": [{ "type": "text", "text": "published" }],
                        "details": { "pigmaOriginal": first_token }
                    }),
                ],
            )
        };
        let cards = hydrated["messages"][1]["generatedImages"].as_array().unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0]["source"], "published");
        assert_eq!(cards[0]["toolName"], "publish_generated_image");
        assert_eq!(cards[0]["original"]["path"], "artwork/banner.png");
        assert_eq!(cards[0]["original"]["threadId"], "thread-from-gen-1");
        assert_eq!(cards[0]["original"]["threadTurn"], 4);

        // Turn 2: explicit threadId JSON payload in pigma:image:1 overrides fallback
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("send".to_string()),
            request_id: Some("s2".to_string()),
            text: Some("EXPLICIT_THREAD".to_string()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "agent_settled");
        let gen2 = wait_event(&|e| e["event"] == "generated_image");
        assert_eq!(gen2["source"], "published");
        assert_eq!(gen2["toolName"], "publish_generated_image");
        assert_eq!(gen2["original"]["path"], "artwork/explicit.png");
        assert_eq!(gen2["original"]["threadId"], "thread-override-9");
        assert!(gen2["original"].get("threadTurn").is_none());

        // new_session clears all turn-scoped flags and metadata
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("new_session".to_string()),
            request_id: Some("ns-1".to_string()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "new_session_result" && e["requestId"] == "ns-1");
        {
            let state = session.state.lock().unwrap();
            assert!(!state.turn_had_generate_image);
            assert!(state.turn_generated_image_meta.is_empty());
            assert!(state.latest_generate_image_meta.is_none());
            assert!(state.turn_input_image_hashes.is_empty());
        }

        session.shut_down();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn image_thread_context_sanitizes_formats_and_strips_prefixes() {
        assert!(ImageThreadContext::from_envelope(None, Some("artwork/a.png"), Some(2)).is_none());
        assert!(ImageThreadContext::from_envelope(Some("   "), None, None).is_none());
        assert!(ImageThreadContext::from_envelope(Some("bad\nid"), None, None).is_none());
        assert!(ImageThreadContext::from_envelope(Some("bad\x07id"), None, None).is_none());
        let too_long = "a".repeat(MAX_IMAGE_THREAD_ID_LEN + 1);
        assert!(ImageThreadContext::from_envelope(Some(&too_long), None, None).is_none());

        let ctx = ImageThreadContext::from_envelope(
            Some("  thread-cont-42  "),
            Some("  artwork/hero.png  "),
            Some(3),
        )
        .expect("valid image thread context");
        assert_eq!(ctx.thread_id, "thread-cont-42");
        assert_eq!(ctx.source_path.as_deref(), Some("artwork/hero.png"));
        assert_eq!(ctx.thread_turn, Some(3));

        // Control chars in source_path are dropped without rejecting a valid thread_id
        let ctx_bad_path = ImageThreadContext::from_envelope(
            Some("thread-ok"),
            Some("artwork/\nbad.png"),
            Some(1),
        )
        .expect("valid thread_id survives bad path");
        assert_eq!(ctx_bad_path.thread_id, "thread-ok");
        assert!(ctx_bad_path.source_path.is_none());

        let base = format_prompt_with_attachments(
            "把背景换成暖橙色",
            &[StagedImage {
                index: 1,
                format: "PNG",
                dimensions: Some((64, 48)),
                path: PathBuf::from("C:/tmp/ref.png"),
            }],
            &[StagedAttachment {
                name: "notes.md".to_string(),
                size: 16,
                path: PathBuf::from("C:/tmp/notes.md"),
            }],
        );
        let combined = format_prompt_with_image_thread(&base, Some(&ctx));
        assert!(combined.starts_with("[续改生图线程]\n"));
        assert!(combined.contains("continueThreadId：thread-cont-42"));
        assert!(combined.contains("sourcePath：artwork/hero.png"));
        assert!(combined.contains("threadTurn：3"));
        assert!(combined.contains("[用户参考图原件]\n"));
        assert!(combined.contains("[用户附件文件]\n"));
        assert!(combined.ends_with("把背景换成暖橙色"));

        // Prefix stripping cleanly removes all structured host blocks in combination
        assert_eq!(strip_staged_files_prefix(&combined), "把背景换成暖橙色");
        let thread_and_ref = format_prompt_with_image_thread(
            "[用户参考图原件]\n- 图 1（PNG）：C:/tmp/ref.png\n提示\n\n让标题更醒目",
            Some(&ctx),
        );
        assert_eq!(strip_staged_files_prefix(&thread_and_ref), "让标题更醒目");
        let ref_then_thread = "[用户参考图原件]\n- 图 1（PNG）：C:/tmp/ref.png\n\n[续改生图线程]\n- continueThreadId：t-1\n\n再亮一点";
        assert_eq!(strip_staged_files_prefix(ref_then_thread), "再亮一点");
        let only_thread = format_prompt_with_image_thread("", Some(&ctx));
        assert_eq!(strip_staged_files_prefix(&only_thread), "");

        let mut hydrate_state = ChatState::default();
        let hydrated = build_hydrated_event(
            &mut hydrate_state,
            &[
                json!({ "role": "user", "content": combined }),
                json!({ "role": "user", "content": [{ "type": "text", "text": ref_then_thread }] }),
                json!({ "role": "user", "content": only_thread }),
            ],
        );
        let msgs = hydrated["messages"].as_array().expect("hydrated messages");
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[0]["text"], "把背景换成暖橙色");
        assert_eq!(msgs[1]["text"], "再亮一点");
        assert_eq!(msgs[2]["text"], "");
    }

    #[test]
    fn lookup_generate_image_meta_avoids_misbinding_on_multi_image_turns() {
        let mut state = ChatState::default();
        state.record_generate_image_meta(GeneratedImageMeta {
            relative_path: "artwork/a.png".to_string(),
            thread_id: Some("thread-a".to_string()),
            thread_turn: Some(1),
        });
        state.record_generate_image_meta(GeneratedImageMeta {
            relative_path: "artwork/b.png".to_string(),
            thread_id: Some("thread-b".to_string()),
            thread_turn: Some(2),
        });

        assert_eq!(
            state
                .lookup_generate_image_meta("./artwork/a.png")
                .and_then(|m| m.thread_id.as_deref()),
            Some("thread-a")
        );
        assert_eq!(
            state
                .lookup_generate_image_meta("b.png")
                .and_then(|m| m.thread_id.as_deref()),
            Some("thread-b")
        );
        assert!(
            state.lookup_generate_image_meta("other/unmatched.png").is_none(),
            "multi-image turn must not fall back to latest meta for an unmatched path"
        );

        state.reset_turn_image_state();
        state.record_generate_image_meta(GeneratedImageMeta {
            relative_path: "dir1/hero.png".to_string(),
            thread_id: Some("thread-1".to_string()),
            thread_turn: Some(1),
        });
        state.record_generate_image_meta(GeneratedImageMeta {
            relative_path: "dir2/hero.png".to_string(),
            thread_id: Some("thread-2".to_string()),
            thread_turn: Some(1),
        });
        assert_eq!(
            state
                .lookup_generate_image_meta("dir1/hero.png")
                .and_then(|m| m.thread_id.as_deref()),
            Some("thread-1")
        );
        assert_eq!(
            state
                .lookup_generate_image_meta("dir2/hero.png")
                .and_then(|m| m.thread_id.as_deref()),
            Some("thread-2")
        );
        assert!(
            state.lookup_generate_image_meta("hero.png").is_none(),
            "ambiguous basename across distinct paths must not misbind"
        );

        let (_, tid, _) = parse_publish_request(r#"{"path":"artwork/a.png","threadId":"bad\nid"}"#)
            .expect("publish request parses path even with invalid threadId");
        assert!(tid.is_none(), "parse_publish_request must reject control chars in threadId");
    }

    #[test]
    fn continue_edit_prepare_fallback_and_send_thread_hint_end_to_end() {
        const FAKE_PI_CONTINUE: &str = r#"
import fs from 'node:fs';
import path from 'node:path';
let buf = '';
let pendingPublish = null;
const captured = [];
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
    const id = String(rec.id ?? '');
    if (rec.type === 'prompt') {
      captured.push({ message: rec.message, imageCount: (rec.images || []).length });
      fs.writeFileSync(path.join('__CAPTURE_DIR__', 'prompts.json'), JSON.stringify(captured));
      send({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
      send({ type: 'message_start', message: { role: 'assistant' } });
      if (rec.message.includes('CREATE_ORIGINAL')) {
        send({
          type: 'message_end',
          message: {
            role: 'toolResult',
            toolCallId: 'gen-c1',
            toolName: 'generate_image',
            isError: false,
            content: [{ type: 'text', text: 'generated' }],
            details: { relativePath: 'artwork/poster.png', threadId: 'thread-cont-77', threadTurn: 2 }
          }
        });
        pendingPublish = { callId: 'pub-c1' };
        send({
          type: 'extension_ui_request',
          id: 'ui-pub-c1',
          method: 'input',
          title: 'pigma:image:1',
          placeholder: 'artwork/poster.png'
        });
      } else {
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'ok' }] } });
        send({ type: 'agent_end', messages: [], willRetry: false });
        send({ type: 'agent_settled', aborted: false });
      }
    } else if (rec.type === 'extension_ui_response' && pendingPublish) {
      const parsed = JSON.parse(rec.value || '{"ok":false}');
      const { callId } = pendingPublish;
      pendingPublish = null;
      send({
        type: 'message_end',
        message: {
          role: 'toolResult',
          toolCallId: callId,
          toolName: 'publish_generated_image',
          isError: !parsed.ok,
          content: [{ type: 'text', text: parsed.ok ? 'published' : 'failed' }],
          details: parsed.ok ? { pigmaOriginal: parsed.token } : {}
        }
      });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done' }] } });
      send({ type: 'agent_end', messages: [], willRetry: false });
      send({ type: 'agent_settled', aborted: false });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
"#;

        struct ContinueTransport {
            events: Mutex<Vec<Value>>,
            launch: PiLaunch,
            support_dir: PathBuf,
        }
        impl PanelTransport for ContinueTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Ok(self.launch.clone())
            }
            fn session_dir(&self) -> Result<PathBuf, String> {
                Ok(self.support_dir.clone())
            }
        }

        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-continue-edit-e2e-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        let workspace = dir.join("workspace");
        let support = dir.join("support");
        std::fs::create_dir_all(workspace.join("artwork")).unwrap();
        std::fs::create_dir_all(&support).unwrap();

        let original_png_b64 = make_solid_png_b64(64, 48, [40, 140, 220, 255]);
        let original_png = base64::engine::general_purpose::STANDARD
            .decode(&original_png_b64)
            .unwrap();
        let orig_file = workspace.join("artwork/poster.png");
        std::fs::write(&orig_file, &original_png).unwrap();

        let script = dir.join("fake-pi-continue.mjs");
        let capture_dir = dir.to_string_lossy().replace('\\', "/");
        std::fs::write(&script, FAKE_PI_CONTINUE.replace("__CAPTURE_DIR__", &capture_dir))
            .unwrap();
        let launch = PiLaunch::resolve(
            support.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(workspace.clone()),
        )
        .unwrap();
        let transport = Arc::new(ContinueTransport {
            events: Mutex::new(Vec::new()),
            launch,
            support_dir: support.clone(),
        });
        let session = PiChatSession::new(transport.clone());
        {
            let mut state = session.state.lock().unwrap();
            state.workspace = Some(workspace.clone());
            state.artifact_scope = Some(artifact::Scope::new(workspace.clone(), support.clone()));
        }

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            panic!("timed out waiting for event; seen={:?}", transport.events.lock().unwrap());
        };

        // Missing imageId returns ok: false
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("prepare_continue_edit".to_string()),
            request_id: Some("prep-missing".to_string()),
            image_id: Some(999),
            ..Envelope::default()
        });
        let missing = wait_event(&|e| e["event"] == "continue_edit_prepared" && e["requestId"] == "prep-missing");
        assert_eq!(missing["ok"], false);
        assert!(missing["error"].as_str().is_some_and(|s| !s.is_empty()));

        // Turn 1: generate and publish original with threadId & threadTurn
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("send".to_string()),
            request_id: Some("s1".to_string()),
            text: Some("CREATE_ORIGINAL".to_string()),
            ..Envelope::default()
        });
        let gen_ev = wait_event(&|e| e["event"] == "generated_image");
        wait_event(&|e| e["event"] == "agent_settled");
        let image_id = gen_ev["imageId"].as_u64().unwrap();

        // Prepare continue edit while original is intact -> lossless bytes + metadata
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("prepare_continue_edit".to_string()),
            request_id: Some("prep-ok".to_string()),
            image_id: Some(image_id),
            ..Envelope::default()
        });
        let prep_ok = wait_event(&|e| e["event"] == "continue_edit_prepared" && e["requestId"] == "prep-ok");
        assert_eq!(prep_ok["ok"], true);
        assert_eq!(prep_ok["usedPreview"], false);
        assert_eq!(prep_ok["image"]["mimeType"], "image/png");
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(prep_ok["image"]["data"].as_str().unwrap())
                .unwrap(),
            original_png
        );
        assert_eq!(prep_ok["sourcePath"], "artwork/poster.png");
        assert_eq!(prep_ok["threadId"], "thread-cont-77");
        assert_eq!(prep_ok["threadTurn"], 2);
        assert!(prep_ok.get("note").is_none());

        // Turn 2: send continue-edit prompt with imageThread* and returned image
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("send".to_string()),
            request_id: Some("s2".to_string()),
            text: Some("把右上角高光再柔和一点".to_string()),
            images: Some(vec![PromptImage {
                mime_type: prep_ok["image"]["mimeType"].as_str().unwrap().to_string(),
                data: prep_ok["image"]["data"].as_str().unwrap().to_string(),
            }]),
            image_thread_id: prep_ok["threadId"].as_str().map(str::to_string),
            image_thread_path: prep_ok["sourcePath"].as_str().map(str::to_string),
            image_thread_turn: prep_ok["threadTurn"].as_u64().and_then(|v| u32::try_from(v).ok()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "agent_settled");

        let prompts: Vec<Value> = serde_json::from_slice(
            &std::fs::read(dir.join("prompts.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(prompts.len(), 2);
        let follow_msg = prompts[1]["message"].as_str().unwrap();
        assert_eq!(prompts[1]["imageCount"], 1);
        assert!(follow_msg.contains("[续改生图线程]"));
        assert!(follow_msg.contains("continueThreadId：thread-cont-77"));
        assert!(follow_msg.contains("sourcePath：artwork/poster.png"));
        assert!(follow_msg.contains("threadTurn：2"));
        assert!(follow_msg.contains("[用户参考图原件]"));
        assert!(follow_msg.ends_with("把右上角高光再柔和一点"));

        // Remove original file -> prepare_continue_edit safely falls back to preview PNG with note
        std::fs::remove_file(&orig_file).unwrap();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("prepare_continue_edit".to_string()),
            request_id: Some("prep-fallback".to_string()),
            image_id: Some(image_id),
            ..Envelope::default()
        });
        let fallback = wait_event(&|e| e["event"] == "continue_edit_prepared" && e["requestId"] == "prep-fallback");
        assert_eq!(fallback["ok"], true);
        assert_eq!(fallback["usedPreview"], true);
        assert_eq!(fallback["image"]["mimeType"], "image/png");
        assert!(fallback["note"].as_str().is_some_and(|s| s.contains("预览")));
        assert_eq!(fallback["sourcePath"], "artwork/poster.png");
        assert_eq!(fallback["threadId"], "thread-cont-77");
        assert_eq!(fallback["threadTurn"], 2);

        session.shut_down();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn generated_image_excludes_user_reference_png_and_handles_insert_copy_and_reset_flows() {
        use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

        const FAKE_PI_GEN_FLOW: &str = r#"
let buf = '';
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
    const id = String(rec.id ?? '');
    if (rec.type === 'new_session') {
      send({ id, type: 'response', command: 'new_session', success: true, data: { cancelled: false } });
    } else if (rec.type === 'prompt') {
      const refImg = (rec.images && rec.images[0]) ? rec.images[0].data : '';
      const rendered = '__RENDERED_PNG__';
      send({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
      send({ type: 'message_start', message: { role: 'assistant' } });
      send({ type: 'tool_execution_end', toolCallId: 'w1', toolName: 'write', isError: false, result: { content: [{ type: 'text', text: 'wrote svg' }] } });
      send({ type: 'tool_execution_end', toolCallId: 'b1', toolName: 'bash', isError: false, result: { content: [{ type: 'text', text: 'converted png' }] } });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse', content: [] } });
      send({ type: 'message_start', message: { role: 'assistant' } });
      send({ type: 'message_end', message: { role: 'toolResult', toolCallId: 'r-ref', toolName: 'read', isError: false, content: [{ type: 'image', mimeType: 'image/png', data: refImg }] } });
      send({ type: 'message_end', message: { role: 'toolResult', toolCallId: 'r-out', toolName: 'read', isError: false, content: [{ type: 'image', mimeType: 'image/png', data: rendered }] } });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '已生成 ![out](out.png)' }] } });
      send({ type: 'agent_end', messages: [], willRetry: false });
      send({ type: 'agent_settled', aborted: false });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
"#;

        struct InsertMockTransport {
            events: Mutex<Vec<Value>>,
            launch: PiLaunch,
            propose_result: Mutex<Result<InsertProposal, &'static str>>,
            commit_outcome: Mutex<InsertOutcome>,
            commit_calls: Mutex<Vec<(u64, u32, String, u32, u32)>>,
            cancelled_tickets: Mutex<Vec<u32>>,
            copied_bytes: Mutex<Vec<Vec<u8>>>,
            invalidate_count: AtomicUsize,
        }
        impl PanelTransport for InsertMockTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Ok(self.launch.clone())
            }
            fn copy_png(&self, png_bytes: &[u8]) -> bool {
                self.copied_bytes.lock().unwrap().push(png_bytes.to_vec());
                true
            }
            fn propose_generated_insert(&self, _image_id: u64) -> Result<InsertProposal, &'static str> {
                self.propose_result.lock().unwrap().clone()
            }
            fn commit_generated_insert(
                &self,
                image_id: u64,
                ticket: u32,
                image: GeneratedImagePayload<'_>,
            ) -> InsertOutcome {
                self.commit_calls.lock().unwrap().push((
                    image_id,
                    ticket,
                    image.png_base64.to_string(),
                    image.width,
                    image.height,
                ));
                *self.commit_outcome.lock().unwrap()
            }
            fn cancel_generated_insert(&self, ticket: u32) {
                self.cancelled_tickets.lock().unwrap().push(ticket);
            }
            fn invalidate_insert(&self) {
                self.invalidate_count.fetch_add(1, AtomicOrdering::SeqCst);
            }
        }

        let ref_png = make_solid_png_b64(16, 16, [10, 20, 30, 255]);
        let rendered_png = make_solid_png_b64(24, 18, [220, 90, 40, 255]);
        let rendered_bytes = base64::engine::general_purpose::STANDARD
            .decode(&rendered_png)
            .unwrap();

        let dir = std::env::temp_dir().join(format!(
            "myfigma-pi-chat-gen-insert-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-pi-gen.mjs");
        std::fs::write(&script, FAKE_PI_GEN_FLOW.replace("__RENDERED_PNG__", &rendered_png)).unwrap();
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let sample_proposal = InsertProposal {
            ticket: 7,
            tab: 2,
            target: insert::Target {
                file_key: "Abc123Key".to_string(),
                file_name: "Demo File".to_string(),
                page_id: "1:2".to_string(),
                page_name: "Page Two".to_string(),
                document_epoch: 1234.5,
            },
        };
        let transport = Arc::new(InsertMockTransport {
            events: Mutex::new(Vec::new()),
            launch,
            propose_result: Mutex::new(Ok(sample_proposal.clone())),
            commit_outcome: Mutex::new(InsertOutcome::Written),
            commit_calls: Mutex::new(Vec::new()),
            cancelled_tickets: Mutex::new(Vec::new()),
            copied_bytes: Mutex::new(Vec::new()),
            invalidate_count: AtomicUsize::new(0),
        });
        let session = PiChatSession::new(transport.clone());

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            panic!(
                "timed out waiting for event; seen={:?}",
                transport.events.lock().unwrap()
            );
        };

        // 1. Send with reference PNG; fake Pi reads BOTH ref PNG and new rendered PNG after write+bash.
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("send".to_string()),
            request_id: Some("send-gen".to_string()),
            text: Some("generate icon".to_string()),
            images: Some(vec![PromptImage {
                data: ref_png.clone(),
                mime_type: "image/png".to_string(),
            }]),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "agent_settled");

        let gen_events: Vec<Value> = transport
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e["event"] == "generated_image")
            .cloned()
            .collect();
        assert_eq!(
            gen_events.len(),
            1,
            "reference PNG returned by read must be excluded; only new rendered PNG promotes"
        );
        let image_id = gen_events[0]["imageId"].as_u64().unwrap();
        assert_eq!(gen_events[0]["width"], 24);
        assert_eq!(gen_events[0]["height"], 18);
        assert_eq!(gen_events[0]["source"], "code-render");
        assert!(
            transport.commit_calls.lock().unwrap().is_empty(),
            "receiving generated_image must never auto-insert"
        );

        // 2. Propose -> Cancel
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("propose_generated_insert".to_string()),
            request_id: Some("prop-1".to_string()),
            image_id: Some(image_id),
            ..Envelope::default()
        });
        let confirm = wait_event(&|e| e["event"] == "generated_insert_confirm" && e["requestId"] == "prop-1");
        assert_eq!(confirm["ticket"], 7);
        assert_eq!(confirm["target"]["fileKey"], "Abc123Key");

        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("cancel_generated_insert".to_string()),
            ticket: Some(7),
            ..Envelope::default()
        });
        assert_eq!(*transport.cancelled_tickets.lock().unwrap(), vec![7]);

        // 3. Confirm Written uses server-stored PNG bytes & real (24, 18) dimensions
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("confirm_generated_insert".to_string()),
            request_id: Some("conf-ok".to_string()),
            image_id: Some(image_id),
            ticket: Some(7),
            ..Envelope::default()
        });
        let written = wait_event(&|e| e["event"] == "generated_insert_status" && e["requestId"] == "conf-ok");
        assert_eq!(written["ok"], true);
        assert_eq!(written["outcome"], "written");
        {
            let calls = transport.commit_calls.lock().unwrap();
            assert_eq!(calls.len(), 1);
            assert_eq!(calls[0].0, image_id);
            assert_eq!(calls[0].1, 7);
            assert_eq!(calls[0].2, rendered_png);
            assert_eq!(calls[0].3, 24);
            assert_eq!(calls[0].4, 18);
        }

        // 4. Stale / Unavailable / Unknown outcomes never auto-retry
        for (req_id, outcome, expected_str) in [
            ("conf-stale", InsertOutcome::Stale, "stale"),
            ("conf-unavail", InsertOutcome::Unavailable, "unavailable"),
            ("conf-unknown", InsertOutcome::Unknown, "unknown"),
        ] {
            let before = transport.commit_calls.lock().unwrap().len();
            *transport.commit_outcome.lock().unwrap() = outcome;
            session.dispatch_command(Envelope {
                channel: Some(CHANNEL.to_string()),
                cmd: Some("confirm_generated_insert".to_string()),
                request_id: Some(req_id.to_string()),
                image_id: Some(image_id),
                ticket: Some(7),
                ..Envelope::default()
            });
            let ev = wait_event(&|e| e["event"] == "generated_insert_status" && e["requestId"] == req_id);
            assert_eq!(ev["ok"], false);
            assert_eq!(ev["outcome"], expected_str);
            assert_eq!(
                transport.commit_calls.lock().unwrap().len(),
                before + 1,
                "{expected_str} must not auto-retry"
            );
        }

        // 5. Copy uses server-stored PNG bytes
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("copy_generated_image".to_string()),
            request_id: Some("copy-1".to_string()),
            image_id: Some(image_id),
            ..Envelope::default()
        });
        let copied = wait_event(&|e| e["event"] == "generated_copy_result" && e["requestId"] == "copy-1");
        assert_eq!(copied["ok"], true);
        assert_eq!(transport.copied_bytes.lock().unwrap().as_slice(), &[rendered_bytes]);

        // 6. new_session clears GeneratedImageStore and invalidates insert gate
        let inv_before = transport.invalidate_count.load(AtomicOrdering::SeqCst);
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("new_session".to_string()),
            request_id: Some("ns-clear".to_string()),
            ..Envelope::default()
        });
        let ns_res = wait_event(&|e| e["event"] == "new_session_result" && e["requestId"] == "ns-clear");
        assert_eq!(ns_res["ok"], true);
        assert!(transport.invalidate_count.load(AtomicOrdering::SeqCst) > inv_before);

        // Stale imageId after new_session is rejected cleanly on propose, confirm, and copy
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("propose_generated_insert".to_string()),
            request_id: Some("prop-stale".to_string()),
            image_id: Some(image_id),
            ..Envelope::default()
        });
        let prop_stale = wait_event(&|e| e["event"] == "generated_insert_status" && e["requestId"] == "prop-stale");
        assert_eq!(prop_stale["ok"], false);

        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("copy_generated_image".to_string()),
            request_id: Some("copy-stale".to_string()),
            image_id: Some(image_id),
            ..Envelope::default()
        });
        let copy_stale = wait_event(&|e| e["event"] == "generated_copy_result" && e["requestId"] == "copy-stale");
        assert_eq!(copy_stale["ok"], false);

        // 7. Bounded GeneratedImageStore evicts oldest beyond 32 and never reuses IDs
        let mut store = GeneratedImageStore::default();
        let mut ids = Vec::new();
        for _ in 0..35 {
            ids.push(store.insert(vec![1, 2, 3], "AQID".to_string(), 1, 1));
        }
        assert_eq!(ids.first().copied(), Some(1));
        assert_eq!(ids.last().copied(), Some(35));
        assert!(store.get(1).is_none(), "oldest image evicted past 32");
        assert!(store.get(3).is_none());
        assert!(store.get(4).is_some());
        store.clear();
        assert!(store.get(35).is_none());
        assert_eq!(store.insert(vec![1], "AQ==".to_string(), 1, 1), 36, "IDs are monotonic and never reused");

        session.shut_down();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn generated_image_code_render_rejects_preexisting_disk_png_after_bash_and_accepts_newly_created_png()
    {
        struct CaptureTransport {
            events: Mutex<Vec<Value>>,
        }
        impl PanelTransport for CaptureTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Err("unused".to_string())
            }
        }

        let dir = std::env::temp_dir().join(format!(
            "myfigma-pi-chat-mtime-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let existing_png_b64 = make_solid_png_b64(20, 12, [40, 50, 60, 255]);
        let existing_png_bytes = base64::engine::general_purpose::STANDARD
            .decode(&existing_png_b64)
            .unwrap();
        let existing_path = dir.join("existing.png");
        std::fs::write(&existing_path, &existing_png_bytes).unwrap();
        let old_mtime = SystemTime::now() - Duration::from_secs(60);
        std::fs::OpenOptions::new()
            .write(true)
            .open(&existing_path)
            .unwrap()
            .set_modified(old_mtime)
            .unwrap();

        let rendered_png_b64 = make_solid_png_b64(24, 18, [220, 90, 40, 255]);
        let rendered_png_bytes = base64::engine::general_purpose::STANDARD
            .decode(&rendered_png_b64)
            .unwrap();

        let transport = Arc::new(CaptureTransport {
            events: Mutex::new(Vec::new()),
        });
        let session = PiChatSession::new(transport.clone());
        session.state.lock().unwrap().workspace = Some(dir.clone());

        let generated_events = || -> Vec<Value> {
            transport
                .events
                .lock()
                .unwrap()
                .iter()
                .filter(|e| e["event"] == "generated_image")
                .cloned()
                .collect()
        };

        // Case A: bash("git status") + read("existing.png") whose mtime is 60s old -> ZERO generated_image
        session.handle_rpc_record(json!({
            "type": "message_start",
            "message": { "role": "assistant" }
        }));
        session.handle_rpc_record(json!({
            "type": "message_update",
            "assistantMessageEvent": {
                "type": "toolcall_end",
                "toolCall": { "id": "tc-git", "name": "bash", "arguments": { "command": "git status" } }
            }
        }));
        session.handle_rpc_record(json!({
            "type": "tool_execution_start",
            "toolCallId": "tc-git",
            "toolName": "bash",
            "args": { "command": "git status" }
        }));
        session.handle_rpc_record(json!({
            "type": "tool_execution_end",
            "toolCallId": "tc-git",
            "toolName": "bash",
            "isError": false,
            "result": { "content": [{ "type": "text", "text": "On branch main" }] }
        }));
        session.handle_rpc_record(json!({
            "type": "message_update",
            "assistantMessageEvent": {
                "type": "toolcall_end",
                "toolCall": { "id": "tc-read-old", "name": "read", "arguments": { "path": "existing.png" } }
            }
        }));
        session.handle_rpc_record(json!({
            "type": "tool_execution_start",
            "toolCallId": "tc-read-old",
            "toolName": "read",
            "args": { "path": "existing.png" }
        }));
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-read-old",
                "toolName": "read",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": existing_png_b64 }]
            }
        }));
        assert_eq!(
            generated_events().len(),
            0,
            "bash('git status') + read of pre-existing 60s-old disk PNG must emit ZERO generated_image events"
        );

        // Excluded pre-existing image must also not be re-emitted by a non-read tool in the same turn
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-nonread-dup",
                "toolName": "inspect_image",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": existing_png_b64 }]
            }
        }));
        assert_eq!(
            generated_events().len(),
            0,
            "non-read tool returning an already-excluded image must not promote it"
        );

        // Case B: write("a.svg") + bash("render a.svg out.png") + read of newly created disk PNG -> 1 code-render event
        let out_path = dir.join("out.png");
        std::fs::write(&out_path, &rendered_png_bytes).unwrap();
        session.handle_rpc_record(json!({
            "type": "message_update",
            "assistantMessageEvent": {
                "type": "toolcall_end",
                "toolCall": { "id": "tc-w", "name": "write", "arguments": { "path": "a.svg" } }
            }
        }));
        session.handle_rpc_record(json!({
            "type": "tool_execution_end",
            "toolCallId": "tc-w",
            "toolName": "write",
            "isError": false,
            "result": { "content": [{ "type": "text", "text": "wrote a.svg" }] }
        }));
        session.handle_rpc_record(json!({
            "type": "message_update",
            "assistantMessageEvent": {
                "type": "toolcall_end",
                "toolCall": { "id": "tc-b", "name": "bash", "arguments": { "command": "render a.svg out.png" } }
            }
        }));
        session.handle_rpc_record(json!({
            "type": "tool_execution_end",
            "toolCallId": "tc-b",
            "toolName": "bash",
            "isError": false,
            "result": { "content": [{ "type": "text", "text": "rendered out.png" }] }
        }));
        session.handle_rpc_record(json!({
            "type": "message_update",
            "assistantMessageEvent": {
                "type": "toolcall_end",
                "toolCall": { "id": "tc-read-new", "name": "read", "arguments": { "path": "out.png" } }
            }
        }));
        session.handle_rpc_record(json!({
            "type": "tool_execution_start",
            "toolCallId": "tc-read-new",
            "toolName": "read",
            "args": { "path": "out.png" }
        }));
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-read-new",
                "toolName": "read",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": rendered_png_b64 }]
            }
        }));
        let gen = generated_events();
        assert_eq!(gen.len(), 1, "newly created disk PNG read after write+bash must emit 1 code-render event");
        assert_eq!(gen[0]["source"], "code-render");
        assert_eq!(gen[0]["width"], 24);
        assert_eq!(gen[0]["height"], 18);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn generated_image_preserved_across_process_exit_while_invalidating_insert_gate() {
        use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

        struct ExitMockTransport {
            events: Mutex<Vec<Value>>,
            copied_bytes: Mutex<Vec<Vec<u8>>>,
            invalidate_count: AtomicUsize,
            proposal: InsertProposal,
        }
        impl PanelTransport for ExitMockTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Err("unused".to_string())
            }
            fn copy_png(&self, png_bytes: &[u8]) -> bool {
                self.copied_bytes.lock().unwrap().push(png_bytes.to_vec());
                true
            }
            fn propose_generated_insert(&self, _image_id: u64) -> Result<InsertProposal, &'static str> {
                Ok(self.proposal.clone())
            }
            fn invalidate_insert(&self) {
                self.invalidate_count.fetch_add(1, AtomicOrdering::SeqCst);
            }
        }

        let png_b64 = make_solid_png_b64(24, 18, [80, 140, 220, 255]);
        let png_bytes = base64::engine::general_purpose::STANDARD
            .decode(&png_b64)
            .unwrap();
        let transport = Arc::new(ExitMockTransport {
            events: Mutex::new(Vec::new()),
            copied_bytes: Mutex::new(Vec::new()),
            invalidate_count: AtomicUsize::new(0),
            proposal: InsertProposal {
                ticket: 11,
                tab: 1,
                target: insert::Target {
                    file_key: "KeyExit1".to_string(),
                    file_name: "Exit File".to_string(),
                    page_id: "1:1".to_string(),
                    page_name: "Page One".to_string(),
                    document_epoch: 777.0,
                },
            },
        });
        let session = PiChatSession::new(transport.clone());

        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-gen-exit",
                "toolName": "generate_image",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": png_b64 }]
            }
        }));
        let image_id = transport
            .events
            .lock()
            .unwrap()
            .iter()
            .find(|e| e["event"] == "generated_image")
            .expect("generated_image event")["imageId"]
            .as_u64()
            .unwrap();

        let inv_before = transport.invalidate_count.load(AtomicOrdering::SeqCst);
        session.handle_process_exit("Pi 进程意外退出".to_string());
        assert!(
            transport.invalidate_count.load(AtomicOrdering::SeqCst) > inv_before,
            "handle_process_exit must invalidate pending insert gate"
        );

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            panic!("timed out waiting for event");
        };

        // Existing generated image remains copyable after process_exited
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("copy_generated_image".to_string()),
            request_id: Some("copy-after-exit".to_string()),
            image_id: Some(image_id),
            ..Envelope::default()
        });
        let copy_res = wait_event(&|e| e["event"] == "generated_copy_result" && e["requestId"] == "copy-after-exit");
        assert_eq!(copy_res["ok"], true, "process_exited must preserve generated_images for copy");
        assert_eq!(transport.copied_bytes.lock().unwrap().as_slice(), &[png_bytes]);

        // Existing generated image remains re-confirmable after process_exited
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("propose_generated_insert".to_string()),
            request_id: Some("prop-after-exit".to_string()),
            image_id: Some(image_id),
            ..Envelope::default()
        });
        let prop_res = wait_event(&|e| e["event"] == "generated_insert_confirm" && e["requestId"] == "prop-after-exit");
        assert_eq!(prop_res["ticket"], 11, "process_exited must preserve generated_images for re-propose");
    }

    #[test]
    fn copy_image_png_and_drag_commands_validate_payloads_and_use_server_owned_bytes() {
        use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

        struct DragCopyTransport {
            events: Mutex<Vec<Value>>,
            copied_bytes: Mutex<Vec<Vec<u8>>>,
            drag_calls: Mutex<Vec<(String, u64, Vec<u8>)>>,
            cleanup_count: AtomicUsize,
        }
        impl PanelTransport for DragCopyTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Err("unused".to_string())
            }
            fn copy_png(&self, png_bytes: &[u8]) -> bool {
                self.copied_bytes.lock().unwrap().push(png_bytes.to_vec());
                true
            }
            fn start_drag_png(&self, prefix: &str, id: u64, png_bytes: &[u8]) -> bool {
                self.drag_calls
                    .lock()
                    .unwrap()
                    .push((prefix.to_string(), id, png_bytes.to_vec()));
                true
            }
            fn cleanup_drag(&self) {
                self.cleanup_count.fetch_add(1, AtomicOrdering::SeqCst);
            }
        }

        let transport = Arc::new(DragCopyTransport {
            events: Mutex::new(Vec::new()),
            copied_bytes: Mutex::new(Vec::new()),
            drag_calls: Mutex::new(Vec::new()),
            cleanup_count: AtomicUsize::new(0),
        });
        let session = PiChatSession::new(transport.clone());

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            panic!("timed out waiting for event");
        };

        let ref_png_b64 = make_solid_png_b64(12, 10, [10, 120, 240, 255]);
        let ref_png_bytes = base64::engine::general_purpose::STANDARD
            .decode(&ref_png_b64)
            .unwrap();

        // 1. copy_image_png accepts valid PNG and rejects non-PNG / invalid base64
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("copy_image_png".to_string()),
            request_id: Some("copy-ref-ok".to_string()),
            data: Some(ref_png_b64.clone()),
            ..Envelope::default()
        });
        let ok_ev = wait_event(&|e| e["event"] == "copy_image_result" && e["requestId"] == "copy-ref-ok");
        assert_eq!(ok_ev["ok"], true);
        assert_eq!(transport.copied_bytes.lock().unwrap().as_slice(), &[ref_png_bytes.clone()]);

        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("copy_image_png".to_string()),
            request_id: Some("copy-ref-bad".to_string()),
            data: Some(base64::engine::general_purpose::STANDARD.encode(b"not a png")),
            ..Envelope::default()
        });
        let bad_ev = wait_event(&|e| e["event"] == "copy_image_result" && e["requestId"] == "copy-ref-bad");
        assert_eq!(bad_ev["ok"], false);
        assert_eq!(transport.copied_bytes.lock().unwrap().len(), 1, "invalid PNG must not call copy_png");

        // 2. start_generated_image_drag uses server-owned bytes and ignores unknown/cleared imageId
        let gen_png_b64 = make_solid_png_b64(20, 14, [200, 50, 90, 255]);
        let gen_png_bytes = base64::engine::general_purpose::STANDARD
            .decode(&gen_png_b64)
            .unwrap();
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-drag-gen",
                "toolName": "generate_image",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": gen_png_b64 }]
            }
        }));
        let image_id = transport
            .events
            .lock()
            .unwrap()
            .iter()
            .find(|e| e["event"] == "generated_image")
            .unwrap()["imageId"]
            .as_u64()
            .unwrap();

        // Even if untrusted frontend passes fake data alongside imageId, server ignores it and uses stored bytes
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("start_generated_image_drag".to_string()),
            image_id: Some(image_id),
            data: Some(ref_png_b64.clone()),
            ..Envelope::default()
        });
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("start_generated_image_drag".to_string()),
            image_id: Some(9999),
            ..Envelope::default()
        });
        // Wait briefly for spawned drag dispatch
        let deadline = Instant::now() + Duration::from_secs(2);
        while transport.drag_calls.lock().unwrap().is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        {
            let calls = transport.drag_calls.lock().unwrap();
            assert_eq!(calls.len(), 1, "only valid stored imageId must trigger drag");
            assert_eq!(calls[0].0, "Pi-生成图");
            assert_eq!(calls[0].1, image_id);
            assert_eq!(calls[0].2, gen_png_bytes);
        }

        // 3. start_image_drag validates PNG & rejects non-PNG
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("start_image_drag".to_string()),
            data: Some(base64::engine::general_purpose::STANDARD.encode(b"plain text")),
            ..Envelope::default()
        });
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("start_image_drag".to_string()),
            data: Some(ref_png_b64),
            ..Envelope::default()
        });
        let deadline2 = Instant::now() + Duration::from_secs(2);
        while transport.drag_calls.lock().unwrap().len() < 2 && Instant::now() < deadline2 {
            std::thread::sleep(Duration::from_millis(10));
        }
        {
            let calls = transport.drag_calls.lock().unwrap();
            assert_eq!(calls.len(), 2, "invalid non-PNG drag must be ignored; valid PNG must start drag");
            assert_eq!(calls[1].0, "Pi-参考图");
            assert!(calls[1].1 >= 1);
            assert_eq!(calls[1].2, ref_png_bytes);
        }

        // 4. shut_down triggers drag cleanup
        session.shut_down();
        assert!(transport.cleanup_count.load(AtomicOrdering::SeqCst) >= 1);
    }

    #[test]
    fn session_history_auto_resumes_hydrates_renames_lists_and_switches_strictly_within_session_dir()
    {
        use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

        let temp = std::env::temp_dir().join(format!(
            "myfigma-pi-chat-sessions-{}",
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let session_dir = temp.join("sessions");
        std::fs::create_dir_all(&session_dir).unwrap();

        let ref_png = make_solid_png_b64(10, 10, [20, 40, 200, 255]);
        let pre_read_png = make_solid_png_b64(12, 12, [100, 100, 100, 255]);
        let rendered_png = make_solid_png_b64(24, 18, [220, 110, 45, 255]);
        let tool_gen_png = make_solid_png_b64(20, 16, [45, 175, 120, 255]);

        let sess_cancel = session_dir.join("2026-01-00_cancel.jsonl");
        std::fs::write(
            &sess_cancel,
            "{\"type\":\"session\",\"id\":\"sess-cancel\"}\n{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"取消测试\"}}\n",
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(30));
        let sess_a = session_dir.join("2026-01-01_sess_a.jsonl");
        std::fs::write(
            &sess_a,
            concat!(
                "{\"type\":\"session\",\"id\":\"sess-a\",\"timestamp\":\"2026-01-01T00:00:00Z\"}\n",
                "{\"type\":\"session_info\",\"name\":\"历史方案A\"}\n",
                "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"先看方案 A\"}]}}\n",
            ),
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(30));
        let sess_b = session_dir.join("2026-01-02_sess_b.jsonl");
        std::fs::write(
            &sess_b,
            concat!(
                "{\"type\":\"session\",\"id\":\"sess-b\",\"timestamp\":\"2026-01-02T00:00:00Z\"}\n",
                "{\"type\":\"session_info\",\"name\":\"最近会话B\"}\n",
                "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"帮我生成图标\"}]}}\n",
            ),
        )
        .unwrap();

        // Fake Pi script that reads --session arg, tracks active session/name/messages, and supports set_session_name, switch_session, get_messages
        let fake_script = temp.join("fake-pi-sessions.mjs");
        let fake_body = format!(
            r#"
const REF_PNG = {ref_png:?};
const PRE_READ_PNG = {pre_read_png:?};
const RENDERED_PNG = {rendered_png:?};
const TOOL_GEN_PNG = {tool_gen_png:?};
const argv = process.argv.slice(2);
const sessIdx = argv.indexOf('--session');
let sessionFile = sessIdx >= 0 ? argv[sessIdx + 1] : '';
const db = {{
  '2026-01-02_sess_b.jsonl': {{
    id: 'sess-b',
    name: '最近会话B',
    messages: [
      {{ role: 'user', content: [{{ type: 'text', text: '帮我生成图标' }}, {{ type: 'image', mimeType: 'image/png', data: REF_PNG }}] }},
      {{ role: 'assistant', stopReason: 'toolUse', content: [{{ type: 'toolCall', id: 'tc-r0', name: 'read', arguments: {{ path: 'old.png' }} }}] }},
      {{ role: 'toolResult', toolCallId: 'tc-r0', toolName: 'read', isError: false, content: [{{ type: 'text', text: 'Read old.png' }}, {{ type: 'image', mimeType: 'image/png', data: PRE_READ_PNG }}] }},
      {{ role: 'assistant', stopReason: 'toolUse', content: [{{ type: 'toolCall', id: 'tc-w', name: 'write', arguments: {{ path: 'out.svg' }} }}, {{ type: 'toolCall', id: 'tc-b', name: 'bash', arguments: {{ command: 'render out.svg out.png' }} }}] }},
      {{ role: 'toolResult', toolCallId: 'tc-w', toolName: 'write', isError: false, content: [{{ type: 'text', text: 'Wrote out.svg' }}] }},
      {{ role: 'toolResult', toolCallId: 'tc-b', toolName: 'bash', isError: false, content: [{{ type: 'text', text: 'Rendered out.png' }}] }},
      {{ role: 'assistant', stopReason: 'toolUse', content: [{{ type: 'toolCall', id: 'tc-r1', name: 'read', arguments: {{ path: 'out.png' }} }}] }},
      {{ role: 'toolResult', toolCallId: 'tc-r1', toolName: 'read', isError: false, content: [{{ type: 'text', text: 'Read out.png' }}, {{ type: 'image', mimeType: 'image/png', data: RENDERED_PNG }}, {{ type: 'image', mimeType: 'image/png', data: REF_PNG }}, {{ type: 'image', mimeType: 'image/png', data: PRE_READ_PNG }}] }},
      {{ role: 'assistant', stopReason: 'stop', content: [{{ type: 'thinking', thinking: '先分析参考图' }}, {{ type: 'text', text: '已完成代码绘制' }}] }},
    ],
  }},
  '2026-01-01_sess_a.jsonl': {{
    id: 'sess-a',
    name: '历史方案A',
    messages: [
      {{ role: 'user', content: [{{ type: 'text', text: '先看方案 A' }}] }},
      {{ role: 'assistant', stopReason: 'toolUse', content: [{{ type: 'toolCall', id: 'tc-g', name: 'generate_image', arguments: {{ prompt: 'icon' }} }}] }},
      {{ role: 'toolResult', toolCallId: 'tc-g', toolName: 'generate_image', isError: false, content: [{{ type: 'text', text: 'ok' }}, {{ type: 'image', mimeType: 'image/png', data: TOOL_GEN_PNG }}] }},
      {{ role: 'assistant', stopReason: 'stop', content: [{{ type: 'text', text: '方案 A 结果如下' }}] }},
    ],
  }},
}};
function baseName(p) {{ return String(p || '').split(/[\\/]/).pop() || ''; }}
let activeKey = baseName(sessionFile) || '2026-01-02_sess_b.jsonl';
let buf = '';
const send = o => process.stdout.write(JSON.stringify(o) + '\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {{
  buf += chunk;
  while (true) {{
    const i = buf.indexOf('\n');
    if (i === -1) break;
    let line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line) continue;
    const rec = JSON.parse(line);
    const id = String(rec.id ?? '');
    const cur = db[activeKey] || {{ id: 'new', name: null, messages: [] }};
    if (rec.type === 'get_state') {{
      send({{ id, type: 'response', command: 'get_state', success: true, data: {{ sessionId: cur.id, sessionFile, sessionName: cur.name, isStreaming: false }} }});
    }} else if (rec.type === 'get_available_models') {{
      send({{ id, type: 'response', command: 'get_available_models', success: true, data: {{ models: [] }} }});
    }} else if (rec.type === 'get_available_thinking_levels') {{
      send({{ id, type: 'response', command: 'get_available_thinking_levels', success: true, data: {{ levels: ['off'] }} }});
    }} else if (rec.type === 'get_session_stats') {{
      send({{ id, type: 'response', command: 'get_session_stats', success: true, data: {{}} }});
    }} else if (rec.type === 'get_messages') {{
      send({{ id, type: 'response', command: 'get_messages', success: true, data: {{ messages: cur.messages }} }});
    }} else if (rec.type === 'set_session_name') {{
      const name = String(rec.name ?? '').trim();
      if (!name) {{
        send({{ id, type: 'response', command: 'set_session_name', success: false, error: 'empty' }});
      }} else {{
        cur.name = name;
        send({{ id, type: 'response', command: 'set_session_name', success: true }});
      }}
    }} else if (rec.type === 'switch_session') {{
      const nextBase = baseName(rec.sessionPath);
      if (nextBase.includes('cancel')) {{
        send({{ id, type: 'response', command: 'switch_session', success: true, data: {{ cancelled: true }} }});
      }} else {{
        sessionFile = String(rec.sessionPath || '');
        activeKey = nextBase;
        send({{ id, type: 'response', command: 'switch_session', success: true, data: {{ cancelled: false }} }});
      }}
    }} else {{
      send({{ id, type: 'response', command: String(rec.type || ''), success: false, error: 'unsupported' }});
    }}
  }}
}});
"#
        );
        std::fs::write(&fake_script, fake_body).unwrap();

        struct SessionTestTransport {
            session_dir: PathBuf,
            fake_script: PathBuf,
            events: Mutex<Vec<Value>>,
            copied_bytes: Mutex<Vec<Vec<u8>>>,
            invalidate_count: AtomicUsize,
        }
        impl PanelTransport for SessionTestTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                PiLaunch::resolve(
                    self.session_dir.clone(),
                    Some(self.fake_script.to_string_lossy().into_owned()),
                    None,
                )
            }
            fn session_dir(&self) -> Result<PathBuf, String> {
                Ok(self.session_dir.clone())
            }
            fn copy_png(&self, png_bytes: &[u8]) -> bool {
                self.copied_bytes.lock().unwrap().push(png_bytes.to_vec());
                true
            }
            fn invalidate_insert(&self) {
                self.invalidate_count.fetch_add(1, AtomicOrdering::SeqCst);
            }
        }

        let transport = Arc::new(SessionTestTransport {
            session_dir: session_dir.clone(),
            fake_script: fake_script.clone(),
            events: Mutex::new(Vec::new()),
            copied_bytes: Mutex::new(Vec::new()),
            invalidate_count: AtomicUsize::new(0),
        });
        let session = PiChatSession::new(transport.clone());

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(6);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            panic!(
                "timed out waiting for event; events={:?}",
                transport.events.lock().unwrap()
            );
        };

        // 1. Initial `ready` auto-resumes newest session B and hydrates messages + 1 generated image (excluding ref & pre-read!)
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("ready".to_string()),
            ..Envelope::default()
        });
        let hydrated = wait_event(&|e| e["event"] == "session_hydrated");
        assert_eq!(hydrated["sessionId"], "sess-b");
        assert_eq!(hydrated["sessionName"], "最近会话B");
        let msgs = hydrated["messages"].as_array().unwrap();
        assert!(msgs.iter().any(|m| m["role"] == "user" && m["text"] == "帮我生成图标"));
        let all_gen_imgs: Vec<&Value> = msgs
            .iter()
            .filter_map(|m| m["generatedImages"].as_array())
            .flatten()
            .collect();
        assert_eq!(
            all_gen_imgs.len(),
            1,
            "hydration must promote only the 1 code-rendered PNG and exclude user ref + pre-production read PNG"
        );
        let first_img_id = all_gen_imgs[0]["imageId"].as_u64().unwrap();
        assert_eq!(all_gen_imgs[0]["width"], 24);
        assert_eq!(all_gen_imgs[0]["height"], 18);

        // Copy hydrated generated image works via GeneratedImageStore
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("copy_generated_image".to_string()),
            request_id: Some("copy-hydrated-1".to_string()),
            image_id: Some(first_img_id),
            ..Envelope::default()
        });
        let copy_ok = wait_event(&|e| e["event"] == "generated_copy_result" && e["requestId"] == "copy-hydrated-1");
        assert_eq!(copy_ok["ok"], true);

        // Duplicate `ready` must NOT re-emit session_hydrated
        let hydrated_count_before = transport
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e["event"] == "session_hydrated")
            .count();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("ready".to_string()),
            ..Envelope::default()
        });
        std::thread::sleep(Duration::from_millis(80));
        let hydrated_count_after = transport
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e["event"] == "session_hydrated")
            .count();
        assert_eq!(hydrated_count_after, hydrated_count_before, "duplicate ready must not wipe/re-hydrate");

        // 2. list_sessions returns isolated sessions without exposing raw paths
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("list_sessions".to_string()),
            request_id: Some("list-1".to_string()),
            ..Envelope::default()
        });
        let list_ev = wait_event(&|e| e["event"] == "sessions_list" && e["requestId"] == "list-1");
        assert_eq!(list_ev["ok"], true);
        let list_json = list_ev.to_string();
        assert!(
            !list_json.contains(&session_dir.to_string_lossy().as_ref()),
            "sessions_list must NEVER expose raw filesystem paths"
        );
        let sessions_arr = list_ev["sessions"].as_array().unwrap();
        assert_eq!(sessions_arr.len(), 3);
        assert_eq!(sessions_arr[0]["key"], "2026-01-02_sess_b.jsonl");
        assert_eq!(sessions_arr[0]["isCurrent"], true);

        // 3. rename_session rejects empty, rejects busy, succeeds when idle
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("rename_session".to_string()),
            request_id: Some("ren-empty".to_string()),
            name: Some("   ".to_string()),
            ..Envelope::default()
        });
        let ren_empty = wait_event(&|e| e["event"] == "rename_session_result" && e["requestId"] == "ren-empty");
        assert_eq!(ren_empty["ok"], false);

        session.state.lock().unwrap().busy = true;
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("rename_session".to_string()),
            request_id: Some("ren-busy".to_string()),
            name: Some("忙碌改名".to_string()),
            ..Envelope::default()
        });
        let ren_busy = wait_event(&|e| e["event"] == "rename_session_result" && e["requestId"] == "ren-busy");
        assert_eq!(ren_busy["ok"], false);
        session.state.lock().unwrap().busy = false;

        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("rename_session".to_string()),
            request_id: Some("ren-ok".to_string()),
            name: Some("重命名后的B".to_string()),
            ..Envelope::default()
        });
        let ren_ok = wait_event(&|e| e["event"] == "rename_session_result" && e["requestId"] == "ren-ok");
        assert_eq!(ren_ok["ok"], true);
        assert_eq!(ren_ok["name"], "重命名后的B");

        // 4. switch_session rejects path traversal & handles cancelled without clearing cards
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("switch_session".to_string()),
            request_id: Some("sw-bad".to_string()),
            key: Some("../outside.jsonl".to_string()),
            ..Envelope::default()
        });
        let sw_bad = wait_event(&|e| e["event"] == "switch_session_result" && e["requestId"] == "sw-bad");
        assert_eq!(sw_bad["ok"], false);

        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("switch_session".to_string()),
            request_id: Some("sw-cancel".to_string()),
            key: Some("2026-01-00_cancel.jsonl".to_string()),
            ..Envelope::default()
        });
        let sw_cancel = wait_event(&|e| e["event"] == "switch_session_result" && e["requestId"] == "sw-cancel");
        assert_eq!(sw_cancel["ok"], false);
        assert_eq!(sw_cancel["cancelled"], true);

        // 5. switch_session to sess-a succeeds, invalidates insert, clears old store, saves last-session.txt, hydrates sess-a!
        let inv_before = transport.invalidate_count.load(AtomicOrdering::SeqCst);
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("switch_session".to_string()),
            request_id: Some("sw-a".to_string()),
            key: Some("2026-01-01_sess_a.jsonl".to_string()),
            ..Envelope::default()
        });
        let sw_ok = wait_event(&|e| e["event"] == "switch_session_result" && e["requestId"] == "sw-a");
        assert_eq!(sw_ok["ok"], true);
        assert_eq!(sw_ok["cancelled"], false);
        assert!(transport.invalidate_count.load(AtomicOrdering::SeqCst) > inv_before);
        assert_eq!(
            std::fs::read_to_string(session_dir.join("last-session.txt")).unwrap().trim(),
            "2026-01-01_sess_a.jsonl"
        );
        let hydrated_a = wait_event(&|e| e["event"] == "session_hydrated" && e["sessionId"] == "sess-a");
        assert_eq!(hydrated_a["sessionName"], "历史方案A");
        let gen_a: Vec<&Value> = hydrated_a["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|m| m["generatedImages"].as_array())
            .flatten()
            .collect();
        assert_eq!(gen_a.len(), 1);
        assert_eq!(gen_a[0]["width"], 20);
        assert_eq!(gen_a[0]["height"], 16);

        // Old imageId from sess-b is now evicted/invalid
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.to_string()),
            cmd: Some("copy_generated_image".to_string()),
            request_id: Some("copy-old-gone".to_string()),
            image_id: Some(first_img_id),
            ..Envelope::default()
        });
        let copy_gone = wait_event(&|e| e["event"] == "generated_copy_result" && e["requestId"] == "copy-old-gone");
        assert_eq!(copy_gone["ok"], false);

        session.shut_down();
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn panel_figwright_bridge_and_pi_indicator_cover_full_lifecycle() {
        struct BridgeHost {
            files: Mutex<Vec<canvas::ConnectedFile>>,
            calls: Mutex<Vec<(u32, String, String, Value)>>,
        }

        impl canvas::FigwrightHost for BridgeHost {
            fn connected_files(&self) -> Vec<canvas::ConnectedFile> {
                self.files.lock().unwrap().clone()
            }

            fn run_tool(
                &self,
                tab: u32,
                expected_file_key: &str,
                method: &str,
                params: Value,
                _timeout: Duration,
            ) -> Result<Result<Value, (String, String)>, String> {
                self.calls.lock().unwrap().push((
                    tab,
                    expected_file_key.to_string(),
                    method.to_string(),
                    params.clone(),
                ));
                match method {
                    "list_files" => {
                        let name = if expected_file_key == "libKey" {
                            "Shared UI Kit"
                        } else {
                            "Feature Draft"
                        };
                        let page = if expected_file_key == "libKey" {
                            json!({ "id": "20:1", "name": "Components" })
                        } else {
                            json!({ "id": "10:1", "name": "Test Sandbox" })
                        };
                        Ok(Ok(json!({
                            "files": [{ "fileKey": null, "fileName": name, "currentPage": page }]
                        })))
                    }
                    "get_local_components" => Ok(Ok(json!({
                        "fileKey": expected_file_key,
                        "components": [{ "id": "20:99", "name": "Primary Button" }]
                    }))),
                    "create_instance" => Ok(Ok(json!({
                        "ok": true,
                        "nodeId": "10:500",
                        "fileKey": expected_file_key,
                        "parentId": params["parentId"]
                    }))),
                    _ => Ok(Ok(json!({ "ok": true, "method": method, "fileKey": expected_file_key }))),
                }
            }
        }

        const FAKE_PI_FIGWRIGHT_AND_INDICATOR: &str = r#"
const pendingUi = new Map();
let buf = '';
let activeRun = null;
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
    const rec = JSON.parse(line);
    void handle(rec);
  }
});
process.stdin.on('end', () => process.exit(0));
async function askHost(title, payload) {
  const uiId = 'fw-' + Math.random().toString(36).slice(2);
  const wait = new Promise(resolve => pendingUi.set(uiId, resolve));
  send({ type: 'extension_ui_request', id: uiId, method: 'input', title, placeholder: JSON.stringify(payload) });
  const reply = await wait;
  return JSON.parse(reply.value);
}
async function handle(rec) {
  if (rec.type === 'extension_ui_response' && typeof rec.id === 'string') {
    const fn = pendingUi.get(rec.id);
    if (fn) { pendingUi.delete(rec.id); fn(rec); }
    return;
  }
  const id = String(rec.id ?? '');
  if (rec.type === 'clear_queue') {
    send({ id, type: 'response', command: 'clear_queue', success: true, data: { steering: [], followUp: [] } });
    return;
  }
  if (rec.type === 'abort') {
    if (activeRun) { const fn = activeRun; activeRun = null; fn(); }
    send({ id, type: 'response', command: 'abort', success: true });
    return;
  }
  if (rec.type === 'get_state' || rec.type === 'get_available_models' || rec.type === 'get_available_thinking_levels' || rec.type === 'get_session_stats' || rec.type === 'get_messages' || rec.type === 'get_tree') {
    send({ id, type: 'response', command: rec.type, success: true, data: {} });
    return;
  }
  if (rec.type === 'prompt') {
    const msg = String(rec.message ?? '');
    if (msg === '[fail-prompt]') {
      await new Promise(r => setTimeout(r, 80));
      send({ id, type: 'response', command: 'prompt', success: false, error: '模拟发送失败' });
      return;
    }
    send({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
    send({ type: 'message_start', message: { role: 'assistant' } });
    if (msg === '[figwright-cross-file]') {
      const files = await askHost('pigma:figwright:1', { tool: 'list_files', params: {} });
      const claim = await askHost('pigma:figwright:1', { tool: 'use_file', params: { fileName: 'Shared UI Kit' } });
      const comps = await askHost('pigma:figwright:1', { tool: 'get_local_components', params: { nodeId: '20-1' } });
      const back = await askHost('pigma:figwright:1', { tool: 'use_file', params: { release: true } });
      const created = await askHost('pigma:figwright:1', { tool: 'create_instance', params: { componentId: '20-99', parentId: '10-1' } });
      const summary = JSON.stringify({ filesCount: files.result.files.length, claimed: claim.result.bound.fileName, compFile: comps.result.fileKey, released: back.result.bound, createdNode: created.result.nodeId, createdFile: created.result.fileKey });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: summary }] } });
      send({ type: 'agent_settled', aborted: false });
      return;
    }
    if (msg === '[bg-slow-ok]' || msg === '[bg-slow-abort]' || msg === '[bg-slow-crash]' || msg === '[bg-slow-model-err]') {
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'working' } });
      await new Promise(resolve => {
        let done = false;
        const finish = (aborted, crashed, modelErr) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          activeRun = null;
          if (crashed) {
            process.exit(2);
            return;
          }
          send({
            type: 'message_end',
            message: {
              role: 'assistant',
              stopReason: aborted ? 'aborted' : (modelErr ? 'error' : 'stop'),
              errorMessage: modelErr ? '上游模型报错' : undefined,
              content: [{ type: 'text', text: aborted ? 'stopped' : 'done' }]
            }
          });
          send({ type: 'agent_settled', aborted });
          resolve();
        };
        const delay = msg === '[bg-slow-abort]' ? 10000 : 120;
        const timer = setTimeout(() => finish(false, msg === '[bg-slow-crash]', msg === '[bg-slow-model-err]'), delay);
        activeRun = () => finish(true, false, false);
      });
      return;
    }
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'ok' }] } });
    send({ type: 'agent_settled', aborted: false });
  }
}
"#;

        struct FullSeamTransport {
            launch: PiLaunch,
            host: Arc<BridgeHost>,
            events: Mutex<Vec<Value>>,
            indicators: Mutex<Vec<PiIndicatorState>>,
        }

        impl PanelTransport for FullSeamTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Ok(self.launch.clone())
            }
            fn figwright_host(&self) -> Option<Arc<dyn canvas::FigwrightHost>> {
                Some(self.host.clone())
            }
            fn on_indicator_changed(&self, state: PiIndicatorState) {
                self.indicators.lock().unwrap().push(state);
            }
        }

        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-figwright-seam-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-pi-seam.mjs");
        std::fs::write(&script, FAKE_PI_FIGWRIGHT_AND_INDICATOR).unwrap();
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let host = Arc::new(BridgeHost {
            files: Mutex::new(vec![
                canvas::ConnectedFile {
                    tab: 1,
                    file_key: "draftKey".into(),
                    name: "Feature Draft".into(),
                    shown: true,
                },
                canvas::ConnectedFile {
                    tab: 2,
                    file_key: "libKey".into(),
                    name: "Shared UI Kit".into(),
                    shown: false,
                },
            ]),
            calls: Mutex::new(Vec::new()),
        });
        let transport = Arc::new(FullSeamTransport {
            launch,
            host: host.clone(),
            events: Mutex::new(Vec::new()),
            indicators: Mutex::new(Vec::new()),
        });
        let session = PiChatSession::new(transport.clone());

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(8);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            panic!("timed out waiting for event; seen={:?}", transport.events.lock().unwrap());
        };
        let wait_indicator = |expected: PiIndicatorState| {
            let deadline = Instant::now() + Duration::from_secs(8);
            while Instant::now() < deadline {
                if session.indicator_state() == expected {
                    return;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            panic!(
                "timed out waiting for indicator {:?}; current={:?}; history={:?}",
                expected,
                session.indicator_state(),
                transport.indicators.lock().unwrap()
            );
        };

        // 1. Panel open: cross-file Figwright workflow succeeds without unread dot
        session.set_panel_open(true);
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("fw-1".into()),
            text: Some("[figwright-cross-file]".into()),
            ..Envelope::default()
        });
        let end_ev = wait_event(&|e| e["event"] == "assistant_end");
        let summary: Value = serde_json::from_str(end_ev["text"].as_str().unwrap()).unwrap();
        assert_eq!(summary["filesCount"], 2);
        assert_eq!(summary["claimed"], "Shared UI Kit");
        assert_eq!(summary["compFile"], "libKey");
        assert!(summary["released"].is_null());
        assert_eq!(summary["createdNode"], "10:500");
        assert_eq!(summary["createdFile"], "draftKey");
        wait_event(&|e| e["event"] == "agent_settled");
        wait_indicator(PiIndicatorState { running: false, unread: false });

        // 2. Background success sets unread dot, and opening panel clears it
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("bg-ok".into()),
            text: Some("[bg-slow-ok]".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "text_delta");
        session.set_panel_open(false);
        assert_eq!(session.indicator_state(), PiIndicatorState { running: true, unread: false });
        wait_event(&|e| e["event"] == "agent_settled");
        wait_indicator(PiIndicatorState { running: false, unread: true });

        session.set_panel_open(true);
        assert_eq!(session.indicator_state(), PiIndicatorState { running: false, unread: false });

        // 3. Background failure (model error) sets unread dot, opening clears it
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("bg-err".into()),
            text: Some("[bg-slow-model-err]".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "text_delta");
        session.set_panel_open(false);
        wait_event(&|e| e["event"] == "agent_settled");
        wait_indicator(PiIndicatorState { running: false, unread: true });
        session.set_panel_open(true);
        assert_eq!(session.indicator_state(), PiIndicatorState { running: false, unread: false });

        // 4. Active user stop does NOT add unread dot (even if panel collapses)
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("bg-ab".into()),
            text: Some("[bg-slow-abort]".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "text_delta");
        session.set_panel_open(false);
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("abort".into()),
            request_id: Some("ab-req".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "agent_settled" && e["aborted"] == true);
        wait_indicator(PiIndicatorState { running: false, unread: false });

        // 5. Background send rejection sets unread dot
        transport.events.lock().unwrap().clear();
        session.set_panel_open(false);
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("bg-fail".into()),
            text: Some("[fail-prompt]".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "send_result" && e["requestId"] == "bg-fail");
        wait_indicator(PiIndicatorState { running: false, unread: true });
        session.set_panel_open(true);
        assert_eq!(session.indicator_state(), PiIndicatorState { running: false, unread: false });

        // 6. Background process crash while running sets unread dot
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("bg-crash".into()),
            text: Some("[bg-slow-crash]".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "text_delta");
        session.set_panel_open(false);
        wait_event(&|e| e["event"] == "process_exited");
        wait_indicator(PiIndicatorState { running: false, unread: true });

        // 7. Figwright get_screenshot image result must NOT pollute generated_image cards
        transport.events.lock().unwrap().clear();
        let png_b64 = make_solid_png_b64(16, 16, [12, 130, 240, 255]);
        session.handle_rpc_record(json!({
            "type": "message_end",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc-shot",
                "toolName": "get_screenshot",
                "isError": false,
                "content": [{ "type": "image", "mimeType": "image/png", "data": png_b64 }]
            }
        }));
        assert!(
            transport.events.lock().unwrap().iter().all(|e| e["event"] != "generated_image"),
            "Figwright get_screenshot must not create AI generated_image cards"
        );

        session.shut_down();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fork_regenerate_and_edit_resend_flow() {
        const FAKE_PI_FORK: &str = r#"
import readline from 'node:readline';

const send = obj => process.stdout.write(JSON.stringify(obj) + '\n');
let seq = 0;
let forkCount = 0;
const archiveBranches = [];
let active = [];
let currentModel = { provider: 'openai', id: 'gpt-5.4' };

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const { id, type } = msg;
  if (type === 'get_state') {
    send({ type: 'response', id, command: type, success: true, data: { model: currentModel, thinkingLevel: 'medium', sessionId: 'sess-fork', sessionFile: 'sess-fork.jsonl', sessionName: '分叉测试' } });
    return;
  }
  if (type === 'get_available_models') {
    send({ type: 'response', id, command: type, success: true, data: { models: [currentModel] } });
    return;
  }
  if (type === 'get_available_thinking_levels') {
    send({ type: 'response', id, command: type, success: true, data: { levels: ['medium'] } });
    return;
  }
  if (type === 'get_session_stats') {
    send({ type: 'response', id, command: type, success: true, data: { tokens: 100 } });
    return;
  }
  if (type === 'get_messages') {
    send({ type: 'response', id, command: type, success: true, data: { messages: active.map(e => e.msg) } });
    return;
  }
  if (type === 'get_fork_messages') {
    const messages = active
      .filter(e => e.msg.role === 'user')
      .map(e => ({ entryId: e.entryId, text: e.rawText }));
    send({ type: 'response', id, command: type, success: true, data: { messages } });
    return;
  }
  if (type === 'fork') {
    const targetIdx = active.findIndex(e => e.entryId === msg.entryId);
    if (targetIdx < 0) {
      send({ type: 'response', id, command: type, success: false, error: 'entry not found' });
      return;
    }
    const target = active[targetIdx];
    if (target.rawText.includes('[cancel-fork]')) {
      send({ type: 'response', id, command: type, success: true, data: { text: target.rawText, cancelled: true } });
      return;
    }
    forkCount += 1;
    archiveBranches.push(active.slice(targetIdx));
    active = active.slice(0, targetIdx);
    send({ type: 'response', id, command: type, success: true, data: { text: target.rawText, cancelled: false } });
    return;
  }
  if (type === 'prompt') {
    const text = msg.message || '';
    const entryId = 'entry-' + (++seq);
    active.push({ entryId, rawText: text, msg: { role: 'user', content: [{ type: 'text', text }] } });
    send({ type: 'response', id, command: type, success: true });
    if (text.includes('[slow-turn]')) {
      setTimeout(() => {
        const reply = 'slow-reply-' + forkCount;
        active.push({ entryId: 'entry-' + (++seq), rawText: reply, msg: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: reply }] } });
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: reply }] } });
        send({ type: 'agent_settled', aborted: false });
      }, 250);
      return;
    }
    const reply = `reply:${text}:forks=${forkCount}:archived=${archiveBranches.length}`;
    active.push({ entryId: 'entry-' + (++seq), rawText: reply, msg: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: reply }] } });
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: reply }] } });
    send({ type: 'agent_settled', aborted: false });
    return;
  }
  send({ type: 'response', id, command: type, success: true, data: {} });
});
"#;

        struct ForkTestTransport {
            launch: PiLaunch,
            events: Mutex<Vec<Value>>,
        }
        impl PanelTransport for ForkTestTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Ok(self.launch.clone())
            }
        }

        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-fork-test-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-pi-fork.mjs");
        std::fs::write(&script, FAKE_PI_FORK).unwrap();
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let transport = Arc::new(ForkTestTransport {
            launch,
            events: Mutex::new(Vec::new()),
        });
        let session = PiChatSession::new(transport.clone());

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(8);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            panic!("timed out waiting for event; seen={:?}", transport.events.lock().unwrap());
        };

        // Send turn 0 and turn 1 (turn 1 has staged file prefix)
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("s0".into()),
            text: Some("第一轮问题".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "agent_settled");

        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("s1".into()),
            text: Some("[用户附件文件]\n- spec.md（12 B）：C:\\tmp\\spec.md\n\n第二轮原问题".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "agent_settled");

        // 1. Regenerate turn 1 matches despite stripped staged file prefix
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("regenerate_turn".into()),
            request_id: Some("regen-1".into()),
            user_turn_index: Some(1),
            text: Some("第二轮原问题".into()),
            ..Envelope::default()
        });
        let hyd1 = wait_event(&|e| e["event"] == "session_hydrated");
        let hyd1_msgs = hyd1["messages"].as_array().unwrap();
        assert_eq!(hyd1_msgs.len(), 2, "only turn 0 user+assistant should remain after forking turn 1");
        assert_eq!(hyd1_msgs[0]["userTurnIndex"], 0);
        assert_eq!(hyd1_msgs[1]["userTurnIndex"], 0);
        let fork_ok1 = wait_event(&|e| e["event"] == "fork_action_result" && e["requestId"] == "regen-1");
        assert_eq!(fork_ok1["ok"], true);
        let end1 = wait_event(&|e| e["event"] == "assistant_end");
        assert!(end1["text"].as_str().unwrap().contains("forks=1"));
        assert!(end1["text"].as_str().unwrap().contains("archived=1"));
        wait_event(&|e| e["event"] == "agent_settled");

        // 2. Edit and resend turn 1 with new text
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("edit_and_resend".into()),
            request_id: Some("edit-1".into()),
            user_turn_index: Some(1),
            original_text: Some("第二轮原问题".into()),
            new_text: Some("第二轮新问题".into()),
            ..Envelope::default()
        });
        let fork_ok2 = wait_event(&|e| e["event"] == "fork_action_result" && e["requestId"] == "edit-1");
        assert_eq!(fork_ok2["ok"], true);
        assert_eq!(fork_ok2["text"], "第二轮新问题");
        let end2 = wait_event(&|e| e["event"] == "assistant_end");
        assert!(end2["text"].as_str().unwrap().contains("reply:第二轮新问题:forks=2"));
        wait_event(&|e| e["event"] == "agent_settled");

        // 3. Unmatchable entry degrades gracefully to fallback
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("regenerate_turn".into()),
            request_id: Some("regen-miss".into()),
            user_turn_index: Some(99),
            text: Some("不存在的消息".into()),
            ..Envelope::default()
        });
        let fork_miss = wait_event(&|e| e["event"] == "fork_action_result" && e["requestId"] == "regen-miss");
        assert_eq!(fork_miss["ok"], false);
        assert_eq!(fork_miss["fallback"], true);
        assert_eq!(fork_miss["text"], "不存在的消息");

        // 4. Duplicate prompts with mismatched index must not fork wrong turn
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("dup-1".into()),
            text: Some("继续".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "agent_settled");
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("dup-2".into()),
            text: Some("继续".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "agent_settled");
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("regenerate_turn".into()),
            request_id: Some("dup-wrong".into()),
            user_turn_index: Some(0),
            text: Some("继续".into()),
            ..Envelope::default()
        });
        let fork_dup = wait_event(&|e| e["event"] == "fork_action_result" && e["requestId"] == "dup-wrong");
        assert_eq!(fork_dup["ok"], false);
        assert_eq!(fork_dup["fallback"], true);

        // 5. Cancelled fork returns fallback: true
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("cf-send".into()),
            text: Some("[cancel-fork]".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "agent_settled");
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("regenerate_turn".into()),
            request_id: Some("cf-regen".into()),
            user_turn_index: Some(4),
            text: Some("[cancel-fork]".into()),
            ..Envelope::default()
        });
        let fork_cancel = wait_event(&|e| e["event"] == "fork_action_result" && e["requestId"] == "cf-regen");
        assert_eq!(fork_cancel["ok"], false);
        assert_eq!(fork_cancel["fallback"], true);
        assert_eq!(fork_cancel["text"], "[cancel-fork]");

        // 6. Idle guard rejects fork while busy
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("slow-1".into()),
            text: Some("[slow-turn]".into()),
            ..Envelope::default()
        });
        wait_event(&|e| e["event"] == "send_result" && e["requestId"] == "slow-1");
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("regenerate_turn".into()),
            request_id: Some("busy-regen".into()),
            user_turn_index: Some(0),
            text: Some("第一轮问题".into()),
            ..Envelope::default()
        });
        let fork_busy = wait_event(&|e| e["event"] == "fork_action_result" && e["requestId"] == "busy-regen");
        assert_eq!(fork_busy["ok"], false);
        assert_eq!(fork_busy["fallback"], false);
        wait_event(&|e| e["event"] == "agent_settled");

        // 7. Empty new_text rejected cleanly
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("edit_and_resend".into()),
            request_id: Some("edit-empty".into()),
            user_turn_index: Some(0),
            original_text: Some("第一轮问题".into()),
            new_text: Some("   ".into()),
            ..Envelope::default()
        });
        let fork_empty = wait_event(&|e| e["event"] == "fork_action_result" && e["requestId"] == "edit-empty");
        assert_eq!(fork_empty["ok"], false);
        assert_eq!(fork_empty["fallback"], false);

        session.shut_down();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn selection_context_requests_keep_component_lineage() {
        let request: Envelope = serde_json::from_value(json!({
            "cmd": "steer",
            "selectionContext": {
                "selection": [{
                    "id": "I12:34;56:78", "type": "TEXT",
                    "owningInstanceId": "12:34", "owningInstanceName": "Button",
                    "mainComponentId": "8:2", "mainComponentName": "Primary",
                    "mainComponentPageName": "Components", "isRemoteComponent": false,
                    "samePageInstanceCount": 2
                }]
            }
        }))
        .unwrap();
        let context = request.selection_context.unwrap();
        let node = &context.selection[0];
        assert_eq!(node.id, "I12:34;56:78");
        assert_eq!(
            node.lineage,
            canvas::ComponentLineage {
                owning_instance_id: Some("12:34".into()),
                owning_instance_name: Some("Button".into()),
                main_component_id: Some("8:2".into()),
                main_component_name: Some("Primary".into()),
                main_component_page_name: Some("Components".into()),
                is_remote_component: Some(false),
                same_page_instance_count: Some(2),
            }
        );
    }

    #[test]
    fn selection_context_prompt_formatting_and_display_stripping() {
        let ctx = SelectionContext {
            file_key: Some("fileAbc".into()),
            file_name: Some("Design System".into()),
            page_id: Some("0:1".into()),
            page_name: Some("Components".into()),
            selection_count: Some(2),
            selection: vec![
                SelectionContextNode {
                    id: "12:34".into(),
                    name: "Primary Button".into(),
                    node_type: "COMPONENT".into(),
                    width: 120,
                    height: 40,
                    ..SelectionContextNode::default()
                },
                SelectionContextNode {
                    id: "12:35".into(),
                    name: "Label".into(),
                    node_type: "TEXT".into(),
                    width: 64,
                    height: 20,
                    ..SelectionContextNode::default()
                },
            ],
            ..SelectionContext::default()
        };

        let formatted = format_prompt_with_selection_context("把按钮圆角改成 8px", Some(&ctx));
        assert!(formatted.starts_with("[当前 Figma 选区上下文]\n"));
        assert!(formatted.contains("文件：Design System (fileAbc)"));
        assert!(formatted.contains("页面：Components (0:1)"));
        assert!(formatted.contains("选中图层 (2)："));
        assert!(formatted.contains("- Primary Button (COMPONENT, 12:34, 120x40)"));
        assert!(formatted.contains("- Label (TEXT, 12:35, 64x20)"));
        assert!(formatted.ends_with("\n\n把按钮圆角改成 8px"));

        // Hydrated/fork display strips the injected metadata block cleanly
        assert_eq!(strip_staged_files_prefix(&formatted), "把按钮圆角改成 8px");

        // Empty selection leaves prompt untouched
        let empty = SelectionContext {
            file_key: Some("fileAbc".into()),
            selection: Vec::new(),
            ..SelectionContext::default()
        };
        assert_eq!(
            format_prompt_with_selection_context("原样保留", Some(&empty)),
            "原样保留"
        );
        assert_eq!(
            format_prompt_with_selection_context("原样保留", None),
            "原样保留"
        );
    }

    #[test]
    fn pi_selection_scope_and_cross_page_lineage_reach_the_model_but_not_the_thread() {
        let ctx = serde_json::from_value(json!({
            "fileKey": "design123", "scope": "main_component", "selection": [{
                "id": "I12:34;56:1", "name": "Button label", "type": "TEXT", "pageId": "0:2",
                "owningInstanceId": "12:34", "mainComponentId": "8:1", "mainComponentPageName": "Library",
                "isRemoteComponent": false, "samePageInstanceCount": 3
            }]
        })).unwrap();
        let prompt = format_prompt_with_selection_context("改按钮文字", Some(&ctx));
        assert!(prompt.contains("\"scope\":\"main_component\""));
        assert!(prompt.contains("\"mainComponentPageName\":\"Library\""));
        assert!(prompt.contains("\"samePageInstanceCount\":3"));
        let hydrated = build_hydrated_event(&mut ChatState::default(), &[json!({
            "role": "user", "content": prompt,
        })]);
        assert_eq!(hydrated["messages"][0]["text"], "改按钮文字");
        assert_eq!(hydrated["messages"][0]["nodePills"], json!([
            {"nodeId": "I12:34;56:1", "label": "Button label", "fileKey": "design123"}
        ]));
    }

    #[test]
    fn pi_selection_prompt_hydrates_thirty_file_scoped_node_pills() {
        let selection = (1..=30)
            .map(|i| json!({"id": format!("I12:34;56:{i}"), "name": "Button (small, blue)\nPressed", "type": "FRAME",
                "pageId": if i < 16 { "0:1" } else { "0:2" }, "pageName": if i < 16 { "Main" } else { "Variants" },
            }))
            .collect::<Vec<_>>();
        let ctx = serde_json::from_value(json!({
            "fileKey": "design123", "fileName": "UI Kit (new)", "selection": selection,
        })).unwrap();
        let prompt = format_prompt_with_selection_context("检查图层", Some(&ctx));
        assert!(prompt.contains("I12:34;56:1, 0x0)\n  页面：Main (0:1)"));
        assert!(prompt.contains("I12:34;56:30, 0x0)\n  页面：Variants (0:2)"));
        let raw = format!("[用户附件文件]\n- notes.txt\n\n{prompt}");
        let hydrated = build_hydrated_event(&mut ChatState::default(), &[json!({
            "role": "user", "content": raw,
        })]);
        assert_eq!(hydrated["messages"][0]["text"], "检查图层");
        let pills = hydrated["messages"][0]["nodePills"].as_array().unwrap();
        assert_eq!(pills.len(), 30);
        assert_eq!(pills[29], json!({
            "nodeId": "I12:34;56:30", "label": "Button (small, blue) Pressed", "fileKey": "design123",
        }));
    }

    #[test]
    fn toggle_properties_panel_and_reveal_node_missing_and_snapshot_commands() {
        const OTHER_PAGE_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

        struct SelectionBridgeHost {
            files: Vec<canvas::ConnectedFile>,
            reveal_result: Mutex<Result<canvas::RevealOutcome, String>>,
            screenshot_requests: Mutex<Vec<(u32, String, Value)>>,
        }

        impl canvas::FigwrightHost for SelectionBridgeHost {
            fn connected_files(&self) -> Vec<canvas::ConnectedFile> {
                self.files.clone()
            }

            fn run_tool(
                &self,
                tab: u32,
                expected_file_key: &str,
                method: &str,
                params: Value,
                _timeout: Duration,
            ) -> Result<Result<Value, (String, String)>, String> {
                if method == "get_screenshot" {
                    let images: Vec<_> = params["nodeIds"].as_array().unwrap().iter().rev().map(|id| json!({
                        "nodeId": id,
                        "format": "PNG",
                        "base64": if id == "17:9" { OTHER_PAGE_PNG } else { VALID_PNG_B64 },
                    })).collect();
                    self.screenshot_requests.lock().unwrap().push((tab, expected_file_key.into(), params));
                    return Ok(Ok(json!({ "images": images })));
                }
                Ok(Ok(json!({})))
            }

            fn read_selection_snapshot(
                &self,
                _tab: u32,
                expected_file_key: &str,
            ) -> Result<canvas::SelectionSnapshot, String> {
                Ok(canvas::SelectionSnapshot {
                    file_key: expected_file_key.to_string(),
                    file_name: "Demo".into(),
                    page_id: "0:1".into(),
                    page_name: "Page 1".into(),
                    selection_count: 1,
                    selection: vec![canvas::SelectionNode {
                        id: "12:34".into(),
                        name: "Card".into(),
                        node_type: "INSTANCE".into(),
                        width: 320,
                        height: 180,
                        lineage: canvas::ComponentLineage {
                            owning_instance_id: Some("12:34".into()),
                            owning_instance_name: Some("Card".into()),
                            main_component_id: Some("8:9".into()),
                            main_component_name: Some("Library card".into()),
                            is_remote_component: Some(true),
                            same_page_instance_count: Some(1),
                            ..canvas::ComponentLineage::default()
                        },
                    }],
                })
            }

            fn reveal_nodes(
                &self,
                _tab: u32,
                _expected_file_key: &str,
                _node_ids: &[String],
                _timeout: Duration,
            ) -> Result<canvas::RevealOutcome, String> {
                self.reveal_result.lock().unwrap().clone()
            }
        }

        struct BridgeTransport {
            events: Mutex<Vec<Value>>,
            toggled_properties: AtomicU64,
            host: Arc<SelectionBridgeHost>,
        }

        impl PanelTransport for BridgeTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }

            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Err("unused".into())
            }

            fn figwright_host(&self) -> Option<Arc<dyn canvas::FigwrightHost>> {
                Some(self.host.clone())
            }

            fn toggle_properties_panel(&self) {
                self.toggled_properties.fetch_add(1, Ordering::Relaxed);
            }
        }

        let host = Arc::new(SelectionBridgeHost {
            files: vec![canvas::ConnectedFile {
                tab: 1,
                file_key: "fileKey1".into(),
                name: "Demo".into(),
                shown: true,
            }],
            reveal_result: Mutex::new(Ok(canvas::RevealOutcome {
                revealed: 0,
                switched_page: false,
            })),
            screenshot_requests: Mutex::new(Vec::new()),
        });
        let transport = Arc::new(BridgeTransport {
            events: Mutex::new(Vec::new()),
            toggled_properties: AtomicU64::new(0),
            host: Arc::clone(&host),
        });
        let session = PiChatSession::new(transport.clone());

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if let Some(ev) = transport.events.lock().unwrap().iter().find(|e| pred(e)).cloned() {
                    return ev;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            panic!("timed out waiting for event; got: {:?}", transport.events.lock().unwrap());
        };

        // 1. toggle_properties_panel dispatches to PanelTransport
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("toggle_properties_panel".into()),
            ..Envelope::default()
        });
        assert_eq!(transport.toggled_properties.load(Ordering::Relaxed), 1);

        // 2. reveal_node with revealed == 0 emits missing-node error
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("reveal_node".into()),
            request_id: Some("rev-missing".into()),
            node_id: Some("99-99".into()),
            ..Envelope::default()
        });
        let missing = wait_event(&|e| e["event"] == "reveal_node_result" && e["requestId"] == "rev-missing");
        assert_eq!(missing["ok"], false);
        assert_eq!(missing["revealed"], 0);
        assert_eq!(missing["error"], "该图层在当前画布中已不存在");

        // 3. reveal_node succeeding with cross-page switch
        *host.reveal_result.lock().unwrap() = Ok(canvas::RevealOutcome {
            revealed: 1,
            switched_page: true,
        });
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("reveal_node".into()),
            request_id: Some("rev-ok".into()),
            node_id: Some("12-34".into()),
            ..Envelope::default()
        });
        let ok_rev = wait_event(&|e| e["event"] == "reveal_node_result" && e["requestId"] == "rev-ok");
        assert_eq!(ok_rev["ok"], true);
        assert_eq!(ok_rev["revealed"], 1);
        assert_eq!(ok_rev["switchedPage"], true);

        // 4. get_selection emits selection_changed
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("get_selection".into()),
            ..Envelope::default()
        });
        let sel = wait_event(&|e| e["event"] == "selection_changed");
        assert_eq!(sel["fileKey"], "fileKey1");
        assert_eq!(sel["selectionCount"], 1);
        assert_eq!(
            sel["selection"][0],
            json!({
                "id": "12:34", "name": "Card", "type": "INSTANCE", "width": 320, "height": 180,
                "owningInstanceId": "12:34", "owningInstanceName": "Card", "mainComponentId": "8:9",
                "mainComponentName": "Library card", "isRemoteComponent": true, "samePageInstanceCount": 1
            })
        );

        // Locked layers can be on other pages instead of the native selection above
        session.dispatch_command(serde_json::from_value(json!({
            "channel": CHANNEL, "cmd": "capture_selection_snapshot", "requestId": "snap-1",
            "tabId": 1, "fileKey": "fileKey1", "nodeIds": ["17:9", "I20:12;1:2", "12:34"],
            "remainingImageSlots": 2,
        })).unwrap());
        let snap = wait_event(&|e| e["event"] == "selection_snapshot_result" && e["requestId"] == "snap-1");
        assert_eq!(snap["ok"], true);
        assert_eq!(snap["images"], json!([
            { "mimeType": "image/png", "data": OTHER_PAGE_PNG },
            { "mimeType": "image/png", "data": VALID_PNG_B64 },
        ]));
        assert_eq!(*host.screenshot_requests.lock().unwrap(), vec![(1, "fileKey1".into(), json!({
            "nodeIds": ["17:9", "I20:12;1:2"], "format": "PNG", "forVision": true,
        }))]);
    }

    #[test]
    fn extract_branch_info_identifies_sibling_branches_and_deepest_newest_leaves() {
        let tree = vec![json!({
            "entry": {
                "id": "u0",
                "parentId": null,
                "type": "message",
                "message": { "role": "user", "content": "turn 0" }
            },
            "children": [
                {
                    "entry": {
                        "id": "a0",
                        "parentId": "u0",
                        "type": "message",
                        "message": { "role": "assistant", "content": "ans 0" }
                    },
                    "children": [
                        {
                            "entry": {
                                "id": "u1-a",
                                "parentId": "a0",
                                "type": "message",
                                "message": { "role": "user", "content": "branch A" }
                            },
                            "children": [
                                {
                                    "entry": {
                                        "id": "a1-a",
                                        "parentId": "u1-a",
                                        "type": "message",
                                        "message": { "role": "assistant", "content": "ans A" }
                                    },
                                    "children": [
                                        {
                                            "entry": {
                                                "id": "u2-a1",
                                                "parentId": "a1-a",
                                                "type": "message",
                                                "message": { "role": "user", "content": "follow-up A1" }
                                            },
                                            "children": []
                                        },
                                        {
                                            "entry": {
                                                "id": "u2-a2",
                                                "parentId": "a1-a",
                                                "type": "message",
                                                "message": { "role": "user", "content": "follow-up A2" }
                                            },
                                            "children": [
                                                {
                                                    "entry": {
                                                        "id": "a2-a2",
                                                        "parentId": "u2-a2",
                                                        "type": "message",
                                                        "message": { "role": "assistant", "content": "ans A2" }
                                                    },
                                                    "children": []
                                                }
                                            ]
                                        }
                                    ]
                                }
                            ]
                        },
                        {
                            "entry": {
                                "id": "u1-b",
                                "parentId": "a0",
                                "type": "message",
                                "message": { "role": "user", "content": "branch B" }
                            },
                            "children": [
                                {
                                    "entry": {
                                        "id": "a1-b",
                                        "parentId": "u1-b",
                                        "type": "message",
                                        "message": { "role": "assistant", "content": "ans B" }
                                    },
                                    "children": []
                                }
                            ]
                        }
                    ]
                }
            ]
        })];

        // Active leaf on branch B -> turn 1 has 2 siblings (index 2 of 2)
        let branches_b = extract_branch_info(&tree, Some("a1-b"));
        assert!(!branches_b.contains_key(&0));
        let b1 = branches_b.get(&1).expect("turn 1 branch meta");
        assert_eq!(b1.index, 2);
        assert_eq!(b1.total, 2);
        assert_eq!(b1.entry_id, "u1-b");
        assert_eq!(b1.parent_id.as_deref(), Some("a0"));
        assert_eq!(b1.sibling_leaf_ids, vec!["a2-a2", "a1-b"]);

        // Active leaf on branch A2 -> both turn 1 and turn 2 have branch metadata
        let branches_a2 = extract_branch_info(&tree, Some("a2-a2"));
        assert_eq!(branches_a2.get(&1).unwrap().index, 1);
        assert_eq!(branches_a2.get(&1).unwrap().total, 2);
        let b2 = branches_a2.get(&2).expect("turn 2 branch meta");
        assert_eq!(b2.index, 2);
        assert_eq!(b2.total, 2);
        assert_eq!(b2.sibling_leaf_ids, vec!["u2-a1", "a2-a2"]);

        // Empty or unknown leaf returns empty map
        assert!(extract_branch_info(&tree, None).is_empty());
        assert!(extract_branch_info(&tree, Some("nonexistent")).is_empty());
    }

    #[test]
    fn steps_updated_and_compaction_hydration_formatting() {
        // Steps Bar parser handles valid steps and empty/null clear
        let steps_json = json!({
            "v": 1,
            "steps": [
                { "title": "分析选区", "status": "done" },
                { "title": "生成组件", "status": "in_progress" },
                { "title": "校验排版", "status": "pending" }
            ]
        })
        .to_string();
        let parsed = parse_steps_status_text(Some(&steps_json)).expect("valid steps");
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0]["title"], "分析选区");
        assert_eq!(parsed[0]["status"], "done");
        assert_eq!(parsed[1]["status"], "in_progress");
        assert_eq!(parse_steps_status_text(Some("")), Some(Vec::new()));
        assert_eq!(parse_steps_status_text(None), Some(Vec::new()));
        assert_eq!(parse_steps_status_text(Some("not-json")), None);

        // Compaction payload extraction and event formatting
        let fields = extract_compaction_fields(Some(&json!({
            "tokensBefore": 92000,
            "estimatedTokensAfter": 14500,
            "summary": "已保留核心设计规范与当前任务进度"
        })));
        let manual_ev = build_compaction_event(&fields, false);
        assert_eq!(manual_ev["event"], "compaction_event");
        assert_eq!(manual_ev["tokensBefore"], 92000);
        assert_eq!(manual_ev["estimatedTokensAfter"], 14500);
        assert_eq!(manual_ev["summary"], "已保留核心设计规范与当前任务进度");
        assert_eq!(manual_ev["auto"], false);

        let auto_ev = build_compaction_event(&fields, true);
        assert_eq!(auto_ev["auto"], true);

        // Hydration includes both branches and compaction markers from get_tree
        let mut state = ChatState::default();
        let raw_messages = vec![
            json!({ "role": "user", "content": "第一轮" }),
            json!({ "role": "assistant", "stopReason": "stop", "content": [{ "type": "text", "text": "回答一" }] }),
            json!({ "role": "user", "content": "第二轮" }),
            json!({ "role": "assistant", "stopReason": "stop", "content": [{ "type": "text", "text": "回答二" }] }),
        ];
        let tree_snap = SessionTreeSnapshot {
            leaf_id: Some("a1".into()),
            tree: vec![json!({
                "entry": { "id": "u0", "parentId": null, "type": "message", "message": { "role": "user", "content": "第一轮" } },
                "children": [{
                    "entry": { "id": "a0", "parentId": "u0", "type": "message", "message": { "role": "assistant", "content": "回答一" } },
                    "children": [{
                        "entry": { "id": "c1", "parentId": "a0", "type": "compaction", "tokensBefore": 80000, "estimatedTokensAfter": 12000, "summary": "压缩摘要" },
                        "children": [
                            {
                                "entry": { "id": "u1-old", "parentId": "c1", "type": "message", "message": { "role": "user", "content": "旧第二轮" } },
                                "children": []
                            },
                            {
                                "entry": { "id": "u1", "parentId": "c1", "type": "message", "message": { "role": "user", "content": "第二轮" } },
                                "children": [{
                                    "entry": { "id": "a1", "parentId": "u1", "type": "message", "message": { "role": "assistant", "content": "回答二" } },
                                    "children": []
                                }]
                            }
                        ]
                    }]
                }]
            })],
        };
        let hydrated = build_hydrated_event_with_tree(&mut state, &raw_messages, Some(&tree_snap));
        let msgs = hydrated["messages"].as_array().unwrap();
        assert_eq!(msgs.len(), 5, "compaction divider should be inserted between turn 0 and turn 1");
        assert_eq!(msgs[2]["role"], "compaction");
        assert_eq!(msgs[2]["tokensBefore"], 80000);
        assert_eq!(msgs[2]["estimatedTokensAfter"], 12000);
        assert_eq!(msgs[2]["summary"], "压缩摘要");
        assert_eq!(hydrated["branches"]["1"]["index"], 2);
        assert_eq!(hydrated["branches"]["1"]["total"], 2);
        assert_eq!(hydrated["branches"]["1"]["siblingLeafIds"], json!(["u1-old", "a1"]));
    }

    #[test]
    fn p1_bridge_steps_question_abort_branch_switch_and_compaction() {
        const FAKE_PI_P1: &str = r#"
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\n');
const pendingUi = new Map();
let activeRun = null;
let leafId = 'a1-b';
let tree = [
  {
    entry: { id: 'u0', parentId: null, type: 'message', message: { role: 'user', content: '第一轮' } },
    children: [
      {
        entry: { id: 'a0', parentId: 'u0', type: 'message', message: { role: 'assistant', content: '回答零' } },
        children: [
          {
            entry: { id: 'u1-a', parentId: 'a0', type: 'message', message: { role: 'user', content: '方案 A' } },
            children: [
              {
                entry: { id: 'a1-a', parentId: 'u1-a', type: 'message', message: { role: 'assistant', content: '结果 A' } },
                children: [],
              },
            ],
          },
          {
            entry: { id: 'u1-b', parentId: 'a0', type: 'message', message: { role: 'user', content: '方案 B' } },
            children: [
              {
                entry: { id: 'a1-b', parentId: 'u1-b', type: 'message', message: { role: 'assistant', content: '结果 B' } },
                children: [],
              },
            ],
          },
        ],
      },
    ],
  },
];
function messagesForLeaf(target) {
  if (target === 'a1-a') {
    return [
      { role: 'user', content: '第一轮' },
      { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '回答零' }] },
      { role: 'user', content: '方案 A' },
      { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '结果 A' }] },
    ];
  }
  return [
    { role: 'user', content: '第一轮' },
    { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '回答零' }] },
    { role: 'user', content: '方案 B' },
    { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '结果 B' }] },
  ];
}

rl.on('line', async line => {
  if (!line.trim()) return;
  const rec = JSON.parse(line);
  if (rec.type === 'extension_ui_response' && typeof rec.id === 'string') {
    const fn = pendingUi.get(rec.id);
    if (fn) { pendingUi.delete(rec.id); fn(rec); }
    return;
  }
  const id = String(rec.id ?? '');
  if (rec.type === 'get_state') {
    send({ id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'sess-p1', isStreaming: Boolean(activeRun) } });
    return;
  }
  if (rec.type === 'get_available_models' || rec.type === 'get_available_thinking_levels' || rec.type === 'get_session_stats') {
    send({ id, type: 'response', command: rec.type, success: true, data: {} });
    return;
  }
  if (rec.type === 'get_messages') {
    send({ id, type: 'response', command: 'get_messages', success: true, data: { messages: messagesForLeaf(leafId) } });
    return;
  }
  if (rec.type === 'get_tree') {
    send({ id, type: 'response', command: 'get_tree', success: true, data: { tree, leafId } });
    return;
  }
  if (rec.type === 'compact') {
    send({
      id,
      type: 'response',
      command: 'compact',
      success: true,
      data: { tokensBefore: 88000, estimatedTokensAfter: 11000, summary: '手动压缩摘要' },
    });
    return;
  }
  if (rec.type === 'clear_queue') {
    send({ id, type: 'response', command: 'clear_queue', success: true, data: {} });
    return;
  }
  if (rec.type === 'abort') {
    if (activeRun) {
      const fn = activeRun;
      activeRun = null;
      fn();
    }
    send({ id, type: 'response', command: 'abort', success: true });
    return;
  }
  if (rec.type === 'prompt') {
    const msg = String(rec.message ?? '');
    if (msg.startsWith('/pigma-nav-tree ')) {
      const arg = JSON.parse(msg.slice('/pigma-nav-tree '.length));
      leafId = arg.targetId;
      send({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'handled' } });
      send({
        type: 'extension_ui_request',
        method: 'setStatus',
        statusKey: 'pigma-nav-tree',
        statusText: JSON.stringify({ requestId: arg.requestId, ok: true, cancelled: false, leafId }),
      });
      return;
    }
    send({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
    send({ type: 'message_start', message: { role: 'assistant' } });
    if (msg === '[steps-and-ask]') {
      send({
        type: 'extension_ui_request',
        method: 'setStatus',
        statusKey: 'pigma-steps',
        statusText: JSON.stringify({ v: 1, steps: [{ title: '第一步', status: 'in_progress' }] }),
      });
      const uiId = 'dlg-' + id;
      const resp = await new Promise(resolve => {
        pendingUi.set(uiId, resolve);
        send({
          type: 'extension_ui_request',
          id: uiId,
          method: 'input',
          title: 'pigma:ask:1',
          placeholder: JSON.stringify({ kind: 'ask_question', questions: [{ question: '选风格', options: ['极简', '拟物'] }] }),
        });
      });
      const reply = resp && resp.cancelled ? 'cancelled' : String(resp && resp.value);
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'ask-result:' + reply }] } });
      send({ type: 'agent_settled', aborted: false });
      return;
    }
    if (msg === '[ask-then-abort]') {
      const uiId = 'dlg-abort-' + id;
      let aborted = false;
      const resp = await new Promise(resolve => {
        activeRun = () => { aborted = true; };
        pendingUi.set(uiId, resolve);
        send({
          type: 'extension_ui_request',
          id: uiId,
          method: 'input',
          title: 'pigma:ask:1',
          placeholder: JSON.stringify({ kind: 'confirm_destructive', summary: '删除页面' }),
        });
      });
      activeRun = null;
      const cancelled = Boolean(resp && resp.cancelled);
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'aborted', content: [{ type: 'text', text: 'abort-cancelled:' + cancelled + ':' + aborted }] } });
      send({ type: 'agent_settled', aborted: true });
      return;
    }
    if (msg === '[auto-compact]') {
      send({
        type: 'auto_compaction_end',
        aborted: false,
        result: { tokensBefore: 95000, estimatedTokensAfter: 16000, summary: '自动压缩摘要' },
      });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done' }] } });
      send({ type: 'agent_settled', aborted: false });
      return;
    }
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'ok' }] } });
    send({ type: 'agent_settled', aborted: false });
    return;
  }
  send({ id, type: 'response', command: rec.type, success: true, data: {} });
});
"#;

        struct P1Transport {
            launch: PiLaunch,
            events: Mutex<Vec<Value>>,
        }
        impl PanelTransport for P1Transport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Ok(self.launch.clone())
            }
        }

        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-p1-bridge-test-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-pi-p1.mjs");
        std::fs::write(&script, FAKE_PI_P1).unwrap();
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let transport = Arc::new(P1Transport {
            launch,
            events: Mutex::new(Vec::new()),
        });
        let session = PiChatSession::new(transport.clone());

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(8);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            panic!("timed out waiting for event; seen={:?}", transport.events.lock().unwrap());
        };

        // 1. Steps Bar + Question Card answer flow
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("p1-1".into()),
            text: Some("[steps-and-ask]".into()),
            ..Envelope::default()
        });
        let steps_ev = wait_event(&|e| e["event"] == "steps_updated");
        assert_eq!(steps_ev["steps"][0]["title"], "第一步");
        assert_eq!(steps_ev["steps"][0]["status"], "in_progress");

        let q_ev = wait_event(&|e| e["event"] == "question_prompt");
        let dialog_id = q_ev["dialogId"].as_str().unwrap().to_string();
        assert_eq!(q_ev["payload"]["kind"], "ask_question");

        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("answer_question".into()),
            dialog_id: Some(dialog_id.clone()),
            value: Some(r#"{"answers":["极简"]}"#.into()),
            cancelled: Some(false),
            ..Envelope::default()
        });
        let ans_ev = wait_event(&|e| e["event"] == "question_answered" && e["dialogId"] == dialog_id);
        assert_eq!(ans_ev["ok"], true);
        assert_eq!(ans_ev["cancelled"], false);

        let end1 = wait_event(&|e| e["event"] == "assistant_end");
        assert!(end1["text"].as_str().unwrap().contains(r#"ask-result:{"answers":["极简"]}"#));
        wait_event(&|e| e["event"] == "agent_settled");

        // 2. Abort auto-cancels pending Question Card dialog
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("p1-2".into()),
            text: Some("[ask-then-abort]".into()),
            ..Envelope::default()
        });
        let q_abort = wait_event(&|e| e["event"] == "question_prompt");
        let abort_dlg_id = q_abort["dialogId"].as_str().unwrap().to_string();

        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("abort".into()),
            request_id: Some("abort-1".into()),
            ..Envelope::default()
        });
        let auto_cancelled = wait_event(&|e| e["event"] == "question_answered" && e["dialogId"] == abort_dlg_id);
        assert_eq!(auto_cancelled["ok"], true);
        assert_eq!(auto_cancelled["cancelled"], true);
        wait_event(&|e| e["event"] == "abort_result" && e["requestId"] == "abort-1");

        // 3. Single-file Session Tree switch_branch re-hydrates with updated branches
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("switch_branch".into()),
            request_id: Some("sw-1".into()),
            target_leaf_id: Some("a1-a".into()),
            ..Envelope::default()
        });
        let hyd = wait_event(&|e| e["event"] == "session_hydrated");
        assert_eq!(hyd["messages"][2]["text"], "方案 A");
        assert_eq!(hyd["branches"]["1"]["index"], 1);
        assert_eq!(hyd["branches"]["1"]["total"], 2);
        let sw_res = wait_event(&|e| e["event"] == "switch_branch_result" && e["requestId"] == "sw-1");
        assert_eq!(sw_res["ok"], true);

        // 4. Manual compact emits enriched compact_result and compaction_event(auto: false)
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("compact".into()),
            request_id: Some("cmp-1".into()),
            ..Envelope::default()
        });
        let cmp_res = wait_event(&|e| e["event"] == "compact_result" && e["requestId"] == "cmp-1");
        assert_eq!(cmp_res["ok"], true);
        assert_eq!(cmp_res["tokensBefore"], 88000);
        assert_eq!(cmp_res["estimatedTokensAfter"], 11000);
        assert_eq!(cmp_res["summary"], "手动压缩摘要");
        let cmp_ev = wait_event(&|e| e["event"] == "compaction_event" && e["auto"] == false);
        assert_eq!(cmp_ev["tokensBefore"], 88000);

        // 5. auto_compaction_end emits compaction_event(auto: true)
        transport.events.lock().unwrap().clear();
        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("send".into()),
            request_id: Some("p1-auto-cmp".into()),
            text: Some("[auto-compact]".into()),
            ..Envelope::default()
        });
        let auto_ev = wait_event(&|e| e["event"] == "compaction_event" && e["auto"] == true);
        assert_eq!(auto_ev["tokensBefore"], 95000);
        assert_eq!(auto_ev["estimatedTokensAfter"], 16000);
        assert_eq!(auto_ev["summary"], "自动压缩摘要");
        wait_event(&|e| e["event"] == "agent_settled");

        session.shut_down();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fork_to_new_session_does_not_auto_resend() {
        const FAKE_PI_FORK_ONLY: &str = r#"
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\n');
let forked = false;
let promptCalls = 0;

rl.on('line', line => {
  if (!line.trim()) return;
  const rec = JSON.parse(line);
  const id = String(rec.id ?? '');
  if (rec.type === 'get_state') {
    send({
      id,
      type: 'response',
      command: 'get_state',
      success: true,
      data: { sessionId: forked ? 'sess-forked' : 'sess-origin', isStreaming: false },
    });
    return;
  }
  if (rec.type === 'get_available_models' || rec.type === 'get_available_thinking_levels' || rec.type === 'get_session_stats') {
    send({ id, type: 'response', command: rec.type, success: true, data: {} });
    return;
  }
  if (rec.type === 'get_fork_messages') {
    send({
      id,
      type: 'response',
      command: 'get_fork_messages',
      success: true,
      data: { messages: [{ entryId: 'e-u1', text: '保存为新会话的提示' }] },
    });
    return;
  }
  if (rec.type === 'fork') {
    forked = true;
    send({
      id,
      type: 'response',
      command: 'fork',
      success: true,
      data: { cancelled: false, text: '保存为新会话的提示' },
    });
    return;
  }
  if (rec.type === 'get_messages') {
    send({
      id,
      type: 'response',
      command: 'get_messages',
      success: true,
      data: {
        messages: [
          { role: 'user', content: '保存为新会话的提示' },
          { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '已有回复' }] },
        ],
      },
    });
    return;
  }
  if (rec.type === 'get_tree') {
    send({ id, type: 'response', command: 'get_tree', success: true, data: { tree: [], leafId: null } });
    return;
  }
  if (rec.type === 'prompt') {
    promptCalls += 1;
    send({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started', promptCalls } });
    send({ type: 'message_start', message: { role: 'assistant' } });
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'unexpected-resend' }] } });
    send({ type: 'agent_settled', aborted: false });
    return;
  }
  send({ id, type: 'response', command: rec.type, success: true, data: {} });
});
"#;

        struct ForkOnlyTransport {
            launch: PiLaunch,
            events: Mutex<Vec<Value>>,
        }
        impl PanelTransport for ForkOnlyTransport {
            fn post(&self, payload: Value) {
                self.events.lock().unwrap().push(payload);
            }
            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Ok(self.launch.clone())
            }
        }

        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-fork-only-test-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-pi-fork-only.mjs");
        std::fs::write(&script, FAKE_PI_FORK_ONLY).unwrap();
        let launch = PiLaunch::resolve(
            dir.clone(),
            Some(script.to_string_lossy().into_owned()),
            Some(dir.clone()),
        )
        .unwrap();

        let transport = Arc::new(ForkOnlyTransport {
            launch,
            events: Mutex::new(Vec::new()),
        });
        let session = PiChatSession::new(transport.clone());

        let wait_event = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = Instant::now() + Duration::from_secs(8);
            while Instant::now() < deadline {
                if let Some(found) = transport.events.lock().unwrap().iter().find(|e| pred(e)) {
                    return found.clone();
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            panic!(
                "timed out waiting for event; seen={:?}",
                transport.events.lock().unwrap()
            );
        };

        session.dispatch_command(Envelope {
            channel: Some(CHANNEL.into()),
            cmd: Some("fork_to_new_session".into()),
            request_id: Some("fork-new-1".into()),
            user_turn_index: Some(0),
            text: Some("保存为新会话的提示".into()),
            ..Envelope::default()
        });

        let fork_res = wait_event(&|e| {
            e["event"] == "fork_action_result"
                && e["requestId"] == "fork-new-1"
                && e["action"] == "fork_to_new_session"
        });
        assert_eq!(fork_res["ok"], true);
        assert_eq!(fork_res["fallback"], false);

        // Wait for the trailing idle state event posted right after fork_action_result
        let idle_state = wait_event(&|e| {
            e["event"] == "state" && e["switching"] == false && e["sending"] == false
        });
        assert_eq!(idle_state["switching"], false);
        assert_eq!(idle_state["sending"], false);

        // Brief settle window to confirm no background prompt dispatch occurs
        std::thread::sleep(Duration::from_millis(150));

        let events = transport.events.lock().unwrap().clone();
        assert!(
            events.iter().any(|e| e["event"] == "session_hydrated"),
            "fork_to_new_session should hydrate the new session"
        );
        assert!(
            !events
                .iter()
                .any(|e| e["event"] == "send_result" || e["event"] == "assistant_start"),
            "fork_to_new_session must not auto-resend prompt; events={events:?}"
        );
        {
            let state = session.state.lock().unwrap();
            assert!(!state.switching);
            assert!(!state.sending);
            assert!(!state.prompt_dispatched);
        }

        session.shut_down();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sessions_meta_pin_sort_and_delete_preserves_order_and_cleans_up() {
        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-sessions-meta-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        let support_dir = dir.join("support");
        let session_dir = dir.join("sessions");
        std::fs::create_dir_all(&support_dir).unwrap();
        std::fs::create_dir_all(&session_dir).unwrap();

        let write_sess = |name: &str, id: &str, text: &str| {
            let content = format!(
                "{{\"type\":\"session\",\"id\":\"{id}\",\"timestamp\":\"2026-01-01T00:00:00Z\"}}\n{{\"type\":\"message\",\"id\":\"m1\",\"message\":{{\"role\":\"user\",\"content\":\"{text}\"}}}}\n"
            );
            std::fs::write(session_dir.join(name), content).unwrap();
        };
        write_sess("older.jsonl", "s-old", "Old session");
        write_sess("newer.jsonl", "s-new", "New session");

        // Pin older.jsonl -> persists to support_dir/sessions-meta.json
        let meta = set_session_pinned(&support_dir, "older.jsonl", true).unwrap();
        assert_eq!(meta.pinned, vec!["older.jsonl".to_string()]);
        assert!(support_dir.join(SESSIONS_META_FILE).is_file());
        // Unsafe key is rejected
        assert!(set_session_pinned(&support_dir, "../evil.jsonl", true).is_err());

        // Sorting puts pinned session first regardless of updated_at_ms
        let mut items = list_sessions_in_dir(&session_dir);
        for item in &mut items {
            item.updated_at_ms = if item.file_name == "newer.jsonl" { 2000 } else { 1000 };
        }
        let pinned_set: HashSet<String> = load_sessions_meta(&support_dir).pinned.into_iter().collect();
        sort_sessions_with_pins(&mut items, &pinned_set);
        assert_eq!(items[0].file_name, "older.jsonl");
        assert_eq!(items[1].file_name, "newer.jsonl");

        // Unpinning and removing cleans up sessions-meta.json
        let meta = set_session_pinned(&support_dir, "older.jsonl", false).unwrap();
        assert!(meta.pinned.is_empty());
        set_session_pinned(&support_dir, "newer.jsonl", true).unwrap();
        remove_session_from_meta(&support_dir, "newer.jsonl");
        assert!(load_sessions_meta(&support_dir).pinned.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn open_external_url_strictly_allows_only_https() {
        assert_eq!(
            validate_external_https_url("https://www.figma.com/file/abc?node-id=1-2").unwrap(),
            "https://www.figma.com/file/abc?node-id=1-2"
        );
        assert!(validate_external_https_url("http://example.com").is_err());
        assert!(validate_external_https_url("javascript:alert(1)").is_err());
        assert!(validate_external_https_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_external_https_url("https://example.com/\nfoo").is_err());
        assert!(validate_external_https_url("https://example.com/\x00bar").is_err());
        let too_long = format!("https://example.com/{}", "a".repeat(2040));
        assert!(validate_external_https_url(&too_long).is_err());
        assert!(validate_external_https_url("").is_err());
    }

    #[test]
    fn list_mention_targets_searches_workspace_without_accessing_canvas() {
        struct MentionTransport {
            events: mpsc::Sender<Value>,
            workspace_root: Option<PathBuf>,
            canvas_requests: AtomicU64,
        }

        impl PanelTransport for MentionTransport {
            fn post(&self, payload: Value) {
                self.events.send(payload).unwrap();
            }

            fn resolve_launch(&self) -> Result<PiLaunch, String> {
                Err("unused".into())
            }

            fn workspace_root(&self) -> Option<PathBuf> {
                self.workspace_root.clone()
            }

            fn figwright_host(&self) -> Option<Arc<dyn canvas::FigwrightHost>> {
                self.canvas_requests.fetch_add(1, Ordering::Relaxed);
                None
            }
        }

        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-mention-command-{}-{}",
            std::process::id(),
            now_unix_ms()
        ));
        let support = dir.join("support");
        let workspace = dir.join("workspace");
        std::fs::create_dir_all(&support).unwrap();
        std::fs::create_dir_all(workspace.join("src")).unwrap();
        std::fs::write(workspace.join("src/Button.tsx"), "fixture").unwrap();
        std::fs::write(workspace.join("README.md"), "fixture").unwrap();
        std::fs::write(
            support.join("workspaces.json"),
            json!({ "default": workspace, "recent": [] }).to_string(),
        )
        .unwrap();

        let search = |workspace_root, query: &str| {
            let (events, receiver) = mpsc::channel();
            let transport = Arc::new(MentionTransport {
                events,
                workspace_root,
                canvas_requests: AtomicU64::new(0),
            });
            let session = PiChatSession::new(transport.clone());
            session.dispatch_command(Envelope {
                cmd: Some("list_mention_targets".into()),
                request_id: Some("mention-1".into()),
                query: Some(query.into()),
                ..Default::default()
            });
            let response = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
            assert_eq!(transport.canvas_requests.load(Ordering::Relaxed), 0);
            response
        };

        let found = search(Some(support.clone()), "BUTTON");
        let unmatched = search(Some(support), "missing");
        let no_workspace = search(None, "");
        std::fs::remove_dir_all(dir).unwrap();

        assert_eq!(
            found,
            json!({
                "channel": CHANNEL, "event": "mention_targets_result", "requestId": "mention-1",
                "ok": true, "workspaceSelected": true, "files": ["src/Button.tsx"],
            })
        );
        assert_eq!(unmatched["workspaceSelected"], true);
        assert_eq!(unmatched["files"], json!([]));
        assert_eq!(no_workspace["workspaceSelected"], false);
        assert_eq!(no_workspace["files"], json!([]));
    }

    #[test]
    fn list_mention_targets_bounded_workspace_walk_skips_ignored_dirs_and_respects_depth_and_limit() {
        let dir = std::env::temp_dir().join(format!(
            "pigma-pi-mention-walk-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(dir.join("src/components/deep/level4")).unwrap();
        std::fs::create_dir_all(dir.join(".git/objects")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
        std::fs::create_dir_all(dir.join("target/debug")).unwrap();
        std::fs::create_dir_all(dir.join("dist")).unwrap();
        std::fs::create_dir_all(dir.join(".next")).unwrap();
        std::fs::create_dir_all(dir.join("build")).unwrap();

        std::fs::write(dir.join("README.md"), "hi").unwrap();
        std::fs::write(dir.join("src/app.ts"), "hi").unwrap();
        std::fs::write(dir.join("src/components/Button.tsx"), "hi").unwrap();
        std::fs::write(dir.join("src/components/deep/level4/too_deep.ts"), "hi").unwrap();
        std::fs::write(dir.join(".git/objects/x"), "hi").unwrap();
        std::fs::write(dir.join("node_modules/pkg/index.js"), "hi").unwrap();
        std::fs::write(dir.join("target/debug/bin"), "hi").unwrap();
        std::fs::write(dir.join("dist/bundle.js"), "hi").unwrap();
        std::fs::write(dir.join(".next/cache.json"), "hi").unwrap();
        std::fs::write(dir.join("build/out.js"), "hi").unwrap();

        let files = collect_workspace_mention_files(&dir, "");
        assert!(files.contains(&"README.md".to_string()));
        assert!(files.contains(&"src/app.ts".to_string()));
        assert!(files.contains(&"src/components/Button.tsx".to_string()));
        // Depth > 4 is excluded
        assert!(!files.iter().any(|f| f.ends_with("too_deep.ts")));
        // Ignored directories are excluded
        for skipped in [".git", "node_modules", "target", "dist", ".next", "build"] {
            assert!(
                !files.iter().any(|f| f.starts_with(&format!("{skipped}/"))),
                "must skip {skipped}, got {files:?}"
            );
        }
        // Query filtering works case-insensitively with POSIX slashes
        let filtered = collect_workspace_mention_files(&dir, "button");
        assert_eq!(filtered, vec!["src/components/Button.tsx".to_string()]);

        // Bound at 120 files
        let many_dir = dir.join("many");
        std::fs::create_dir_all(&many_dir).unwrap();
        for i in 0..140 {
            std::fs::write(many_dir.join(format!("f-{i:03}.txt")), "x").unwrap();
        }
        let capped = collect_workspace_mention_files(&dir, "");
        assert_eq!(capped.len(), MAX_MENTION_FILES);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn derive_auto_session_title_strips_prefixes_markdown_and_bounds_length() {
        // Strips staged selection + attachment prefixes and markdown headings
        let raw = "[当前 Figma 选区上下文]\n文件：App\n选中图层 (1)：\n- Card (FRAME, 1:2, 300x200)\n\n[用户附件文件]\n- spec.md（1 KB）：C:\\tmp\\spec.md\n请按需直接读取上述本地文件。\n\n## 请帮我优化按钮的 **圆角** 与配色";
        let title = derive_auto_session_title(raw, "好的，我来优化").unwrap();
        assert!(title.chars().count() <= MAX_AUTO_TITLE_CHARS);
        assert_eq!(title, "请帮我优化按钮的 圆角 与配");

        // Falls back to assistant text when user sent only staged attachments
        let only_staged = "[用户附件文件]\n- doc.pdf（10 KB）：C:\\tmp\\doc.pdf";
        let fallback = derive_auto_session_title(only_staged, "# 登录页表单重构方案\n详细步骤如下").unwrap();
        assert_eq!(fallback, "登录页表单重构方案");
        assert!(fallback.chars().count() <= MAX_AUTO_TITLE_CHARS);

        // Preserves English word boundaries cleanly
        let eng = derive_auto_session_title("Fix navigation sidebar alignment issue", "").unwrap();
        assert!(eng.chars().count() <= MAX_AUTO_TITLE_CHARS);
        assert_eq!(eng, "Fix navigation");

        // Strips links and URLs
        let linked = derive_auto_session_title("Check [Design Tokens](https://example.com/a) https://foo.bar", "").unwrap();
        assert_eq!(linked, "Check Design");

        // Empty / noise-only returns None
        assert_eq!(derive_auto_session_title("   \n```js\n```\n", "   "), None);
    }

    #[test]
    fn load_session_from_jsonl_hydrates_compaction_and_branches_matching_rpc() {
        let dir = std::env::temp_dir().join(format!(
            "myfigma-pi-chat-jsonl-hydrate-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("2026-02-05_fast_hydrate.jsonl");
        std::fs::write(
            &path,
            concat!(
                "{\"type\":\"session\",\"version\":3,\"id\":\"sess-fast\"}\n",
                "{\"type\":\"session_info\",\"id\":\"si0\",\"parentId\":null,\"name\":\"快速切换测试\"}\n",
                "{\"type\":\"message\",\"id\":\"u0\",\"parentId\":\"si0\",\"message\":{\"role\":\"user\",\"content\":\"第一轮\"}}\n",
                "{\"type\":\"message\",\"id\":\"a0\",\"parentId\":\"u0\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"stop\",\"content\":[{\"type\":\"text\",\"text\":\"回答一\"}]}}\n",
                "{\"type\":\"compaction\",\"id\":\"c1\",\"parentId\":\"a0\",\"tokensBefore\":80000,\"estimatedTokensAfter\":12000,\"summary\":\"压缩摘要\"}\n",
                "{\"type\":\"message\",\"id\":\"u1-old\",\"parentId\":\"c1\",\"message\":{\"role\":\"user\",\"content\":\"旧第二轮\"}}\n",
                "{\"type\":\"message\",\"id\":\"a1-old\",\"parentId\":\"u1-old\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"stop\",\"content\":[{\"type\":\"text\",\"text\":\"旧回答二\"}]}}\n",
                "{\"type\":\"message\",\"id\":\"u1\",\"parentId\":\"c1\",\"message\":{\"role\":\"user\",\"content\":\"第二轮\"}}\n",
                "{\"type\":\"message\",\"id\":\"a1\",\"parentId\":\"u1\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"stop\",\"content\":[{\"type\":\"text\",\"text\":\"回答二\"}]}}\n",
            ),
        )
        .unwrap();

        let (messages, tree_snap) = load_session_from_jsonl(&path).expect("should parse jsonl");
        let meta = read_session_list_item(&path).expect("should read cached meta");
        let mut state = ChatState::default();
        state.status.session_id = Some(meta.id);
        state.status.session_name = meta.name;
        state.status.session_file = Some(path.to_string_lossy().into_owned());

        let hydrated = build_hydrated_event_with_tree(&mut state, &messages, Some(&tree_snap));
        assert_eq!(hydrated["sessionId"], "sess-fast");
        assert_eq!(hydrated["sessionName"], "快速切换测试");
        assert_eq!(hydrated["sessionFile"], "2026-02-05_fast_hydrate.jsonl");

        let msgs = hydrated["messages"].as_array().unwrap();
        assert_eq!(msgs.len(), 5, "compaction divider should be inserted between turn 0 and turn 1");
        assert_eq!(msgs[0]["role"], "user");
        assert_eq!(msgs[0]["text"], "第一轮");
        assert_eq!(msgs[1]["role"], "assistant");
        assert_eq!(msgs[1]["text"], "回答一");
        assert_eq!(msgs[2]["role"], "compaction");
        assert_eq!(msgs[2]["tokensBefore"], 80000);
        assert_eq!(msgs[2]["estimatedTokensAfter"], 12000);
        assert_eq!(msgs[2]["summary"], "压缩摘要");
        assert_eq!(msgs[3]["role"], "user");
        assert_eq!(msgs[3]["text"], "第二轮");
        assert_eq!(msgs[4]["role"], "assistant");
        assert_eq!(msgs[4]["text"], "回答二");

        assert_eq!(hydrated["branches"]["1"]["index"], 2);
        assert_eq!(hydrated["branches"]["1"]["total"], 2);
        assert_eq!(
            hydrated["branches"]["1"]["siblingLeafIds"],
            json!(["a1-old", "a1"])
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
