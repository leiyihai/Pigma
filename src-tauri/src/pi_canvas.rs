//! Embedded Pi panel's Figwright router
//!
//! Aligns the panel with external `@figwright/mcp`: defaults to the foreground
//! connected file, supports explicit `list_files` / `use_file` switching across
//! connected files, pins each dispatched call to its target `(tab, file_key)` so
//! switching tabs mid-call never redirects it, and runs vendored Figwright plugin
//! tools directly through `mcp_bridge::run_for_file` on demand

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::AppHandle;

pub(super) const DIALOG: &str = "pigma:figwright:1";
pub(super) const PROTOCOL_VERSION: &str = "0.1.0";
const LIST_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const PING_TIMEOUT: Duration = Duration::from_secs(15);
const REVEAL_TIMEOUT: Duration = Duration::from_secs(15);
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(30);
const TOOL_TIMEOUT: Duration = Duration::from_secs(180);

const STRING_ID_FIELDS: &[&str] = &[
    "nodeId",
    "parentId",
    "newParentId",
    "pageId",
    "root",
    "componentId",
    "instanceId",
    "fromNodeId",
];

const WRITE_TOOLS: &[&str] = &[
    "set_fills",
    "set_text",
    "set_text_properties",
    "set_text_range",
    "create_frame",
    "set_opacity",
    "set_visible",
    "rename_node",
    "delete_nodes",
    "create_text",
    "create_rectangle",
    "set_corner_radius",
    "set_strokes",
    "move_nodes",
    "align_nodes",
    "create_shape",
    "boolean_nodes",
    "flatten_nodes",
    "repeat_nodes",
    "set_repeat",
    "create_text_path",
    "set_text_path",
    "set_complex_stroke",
    "create_vector",
    "set_vector",
    "outline_stroke",
    "set_position",
    "resize_nodes",
    "set_auto_layout",
    "set_layout_props",
    "set_layout_grids",
    "set_blend_mode",
    "set_mask",
    "set_arc",
    "set_constraints",
    "rotate_nodes",
    "flip_nodes",
    "lock_nodes",
    "unlock_nodes",
    "clone_node",
    "set_effects",
    "create_paint_style",
    "create_text_style",
    "create_effect_style",
    "create_grid_style",
    "update_paint_style",
    "update_text_style",
    "update_effect_style",
    "apply_style_to_node",
    "import_style",
    "delete_style",
    "create_variable_collection",
    "update_variable_collection",
    "add_variable_mode",
    "create_variable",
    "set_variable_value",
    "bind_variable_to_node",
    "bind_variable_to_paint",
    "import_variable",
    "set_node_variable_mode",
    "rename_variable",
    "set_variable_code_syntax",
    "delete_variable",
    "delete_variable_mode",
    "delete_variable_collection",
    "group_nodes",
    "ungroup_nodes",
    "reparent_nodes",
    "reorder_nodes",
    "find_replace_text",
    "batch_rename_nodes",
    "add_page",
    "delete_page",
    "rename_page",
    "navigate_to_page",
    "set_reactions",
    "remove_reactions",
    "update_flows",
    "swap_component",
    "set_instance_properties",
    "add_component_property",
    "bind_component_property",
    "edit_component_property",
    "delete_component_property",
    "detach_instance",
    "import_image",
    "set_image_fill",
    "import_svg",
    "create_ellipse",
    "create_component",
    "create_section",
    "create_instance",
    "combine_as_variants",
    "apply_animation_style",
    "remove_animation_style",
    "apply_manual_keyframe_track",
    "remove_manual_keyframe_track",
    "set_timeline_duration",
    "set_transform_3d",
    "update_grid_style",
    "update_variable",
    "set_annotations",
    "create_annotation_category",
    "update_annotation_category",
    "delete_annotation_category",
    "add_measurement",
    "update_measurement",
    "delete_measurement",
    "create_connector",
    "set_component_documentation",
    "batch",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ConnectedFile {
    pub tab: u32,
    pub file_key: String,
    pub name: String,
    pub shown: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ComponentLineage {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owning_instance_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owning_instance_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub main_component_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub main_component_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub main_component_page_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_remote_component: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub same_page_instance_count: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct SelectionNode {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub node_type: String,
    #[serde(default)]
    pub width: i64,
    #[serde(default)]
    pub height: i64,
    #[serde(flatten)]
    pub lineage: ComponentLineage,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct PageLayerSummary {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub node_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SelectionSnapshot {
    pub file_key: String,
    pub file_name: String,
    pub page_id: String,
    pub page_name: String,
    pub selection_count: usize,
    pub selection: Vec<SelectionNode>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RevealOutcome {
    pub revealed: usize,
    pub switched_page: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct SnapshotImage {
    pub data: String,
    pub mime_type: String,
}

pub(super) trait FigwrightHost: Send + Sync + 'static {
    fn connected_files(&self) -> Vec<ConnectedFile>;
    fn run_tool(
        &self,
        tab: u32,
        expected_file_key: &str,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Result<Value, (String, String)>, String>;
    fn run_nine_slice(
        &self,
        tab: u32,
        expected_file_key: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Result<Value, (String, String)>, String> {
        let _ = (tab, expected_file_key, params, timeout);
        Err("当前宿主未启用 Headless Nine-Slice".into())
    }
    fn select_tab(&self, _tab: u32) -> Result<(), String> {
        Ok(())
    }
    fn read_selection_snapshot(
        &self,
        _tab: u32,
        _expected_file_key: &str,
    ) -> Result<SelectionSnapshot, String> {
        Err("当前宿主不支持读取画布选区".into())
    }
    fn reveal_nodes(
        &self,
        _tab: u32,
        _expected_file_key: &str,
        _node_ids: &[String],
        _timeout: Duration,
    ) -> Result<RevealOutcome, String> {
        Err("当前宿主不支持画布图层定位".into())
    }
}

pub(super) struct TauriFigwrightHost {
    app: AppHandle,
}

impl TauriFigwrightHost {
    pub(super) fn new(app: AppHandle) -> Arc<Self> {
        Arc::new(Self { app })
    }
}

impl FigwrightHost for TauriFigwrightHost {
    fn connected_files(&self) -> Vec<ConnectedFile> {
        crate::tabs::editor_files(&self.app)
            .into_iter()
            .map(|file| ConnectedFile {
                tab: file.tab,
                file_key: file.key,
                name: file.name,
                shown: file.shown,
            })
            .collect()
    }

    fn run_tool(
        &self,
        tab: u32,
        expected_file_key: &str,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Result<Value, (String, String)>, String> {
        crate::mcp_bridge::run_for_file(&self.app, tab, expected_file_key, method, params, timeout)
    }

    fn run_nine_slice(
        &self,
        tab: u32,
        expected_file_key: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Result<Value, (String, String)>, String> {
        crate::pigma_image_tools::run_nine_slice(&self.app, tab, expected_file_key, params, timeout)
    }

    fn select_tab(&self, tab: u32) -> Result<(), String> {
        crate::tabs::select(&self.app, tab).map_err(|err| format!("切换页签失败：{err}"))
    }

    fn read_selection_snapshot(
        &self,
        tab: u32,
        expected_file_key: &str,
    ) -> Result<SelectionSnapshot, String> {
        let raw = crate::mcp_bridge::read_selection_snapshot(&self.app, tab, expected_file_key)?;
        parse_selection_snapshot(expected_file_key, &raw)
    }

    fn reveal_nodes(
        &self,
        tab: u32,
        expected_file_key: &str,
        node_ids: &[String],
        timeout: Duration,
    ) -> Result<RevealOutcome, String> {
        let normalized: Vec<String> = node_ids
            .iter()
            .map(|id| normalize_node_id(id))
            .filter(|id| !id.is_empty())
            .collect();
        let raw = crate::mcp_bridge::reveal_nodes(
            &self.app,
            tab,
            expected_file_key,
            &normalized,
            timeout,
        )?;
        Ok(RevealOutcome {
            revealed: raw
                .get("revealed")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize,
            switched_page: raw
                .get("switchedPage")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        })
    }
}

fn parse_selection_snapshot(file_key: &str, raw: &Value) -> Result<SelectionSnapshot, String> {
    let file_name = raw
        .get("fileName")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let page_id = raw
        .get("pageId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let page_name = raw
        .get("pageName")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let selection: Vec<SelectionNode> = raw
        .get("selection")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    let selection_count = raw
        .get("selectionCount")
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(selection.len());
    Ok(SelectionSnapshot {
        file_key: file_key.to_string(),
        file_name,
        page_id,
        page_name,
        selection_count,
        selection,
    })
}

pub(super) fn read_foreground_selection(
    host: &Arc<dyn FigwrightHost>,
) -> Result<SelectionSnapshot, String> {
    let files = host.connected_files();
    let Some(target) = files.into_iter().find(|f| f.shown) else {
        return Err("当前没有处于前台的 Figma 设计文件".into());
    };
    let mut snapshot = host.read_selection_snapshot(target.tab, &target.file_key)?;
    if snapshot.file_name.is_empty() {
        snapshot.file_name = target.name;
    }
    Ok(snapshot)
}

pub(super) fn capture_selection_snapshot(
    host: &Arc<dyn FigwrightHost>,
) -> Result<SnapshotImage, String> {
    let files = host.connected_files();
    let Some(target) = files.into_iter().find(|f| f.shown) else {
        return Err("当前没有处于前台的 Figma 设计文件".into());
    };
    let snapshot = host.read_selection_snapshot(target.tab, &target.file_key)?;
    let node_ids: Vec<String> = snapshot
        .selection
        .iter()
        .take(1)
        .map(|node| normalize_node_id(&node.id))
        .filter(|id| !id.is_empty())
        .collect();
    if node_ids.is_empty() {
        return Err("当前画布未选中任何图层".into());
    }
    let result = match host.run_tool(
        target.tab,
        &target.file_key,
        "get_screenshot",
        json!({
            "nodeIds": node_ids,
            "format": "PNG",
            "forVision": true,
        }),
        SNAPSHOT_TIMEOUT,
    ) {
        Ok(Ok(value)) => value,
        Ok(Err((_, message))) => return Err(message),
        Err(message) => return Err(message),
    };
    let data = result
        .get("images")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find_map(|item| item.get("base64").and_then(Value::as_str))
        })
        .filter(|b64| !b64.is_empty())
        .ok_or_else(|| "未能导出所选图层的截图".to_string())?;
    Ok(SnapshotImage {
        data: data.to_string(),
        mime_type: "image/png".to_string(),
    })
}

pub(super) fn reveal_node(
    host: &Arc<dyn FigwrightHost>,
    node_id: &str,
    file_key: Option<&str>,
) -> Result<RevealOutcome, String> {
    let normalized = normalize_node_id(node_id);
    if normalized.is_empty() {
        return Err("缺少图层 ID".into());
    }
    let files = host.connected_files();
    let target_file_key = file_key.map(str::trim).filter(|s| !s.is_empty());
    let target = if let Some(expected_key) = target_file_key {
        let Some(found) = files.into_iter().find(|f| f.file_key == expected_key) else {
            return Err("目标文件未在当前窗口打开".into());
        };
        if !found.shown {
            host.select_tab(found.tab)?;
        }
        found
    } else if let Some(shown) = files.iter().find(|f| f.shown).cloned() {
        shown
    } else if files.len() == 1 {
        files[0].clone()
    } else {
        return Err("当前没有处于前台的 Figma 设计文件".into());
    };
    host.reveal_nodes(target.tab, &target.file_key, &[normalized], REVEAL_TIMEOUT)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct BoundFile {
    session_id: String,
    file_key: String,
    file_name: String,
}

#[derive(Default)]
struct RouterState {
    bound: Option<BoundFile>,
    last_shown_key: Option<String>,
}

struct ProbedFile {
    file: ConnectedFile,
    session_id: String,
    file_name: String,
    current_page: Option<Value>,
    error: Option<String>,
}

pub(super) struct FigwrightSession {
    state: Mutex<RouterState>,
    request_seq: AtomicU64,
}

impl Default for FigwrightSession {
    fn default() -> Self {
        Self::new()
    }
}

impl FigwrightSession {
    pub(super) fn new() -> Self {
        Self {
            state: Mutex::new(RouterState::default()),
            request_seq: AtomicU64::new(0),
        }
    }

    pub(super) fn reset(&self) {
        let mut guard = self.state.lock().unwrap();
        guard.bound = None;
        guard.last_shown_key = None;
    }

    pub(super) fn list_foreground_top_layers(
        &self,
        host: &Arc<dyn FigwrightHost>,
    ) -> Vec<PageLayerSummary> {
        let files = host.connected_files();
        self.remember_shown(&files);
        let Some(target) = files
            .iter()
            .find(|f| f.shown)
            .cloned()
            .or_else(|| (files.len() == 1).then(|| files[0].clone()))
        else {
            return Vec::new();
        };
        let raw = match host.run_tool(
            target.tab,
            &target.file_key,
            "get_document",
            json!({ "depth": 2 }),
            LIST_PROBE_TIMEOUT,
        ) {
            Ok(Ok(value)) => value,
            _ => return Vec::new(),
        };
        extract_top_page_layers(&raw, 60)
    }

    pub(super) fn call(&self, host: &Arc<dyn FigwrightHost>, input: &Value) -> Value {
        let Some(tool) = input.get("tool").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            return failure("INVALID_PARAMS", "缺少 Figwright 工具名称");
        };
        let raw_params = input
            .get("params")
            .cloned()
            .unwrap_or_else(|| Value::Object(Map::new()));
        let params = normalize_id_args(raw_params);

        match tool {
            "list_files" => self.handle_list_files(host),
            "use_file" => self.handle_use_file(host, &params),
            "ping" => self.handle_ping(host),
            "nine_slice" => self.handle_nine_slice(host, params),
            _ => self.handle_plugin_tool(host, tool, params),
        }
    }

    fn next_request_id(&self) -> String {
        let seq = self.request_seq.fetch_add(1, Ordering::Relaxed) + 1;
        let ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        format!("pigma-req-{ms}-{seq}")
    }

    fn session_id_for(file_key: &str) -> String {
        format!("pigma-{file_key}")
    }

    fn remember_shown(&self, files: &[ConnectedFile]) {
        if let Some(shown) = files.iter().find(|file| file.shown) {
            self.state.lock().unwrap().last_shown_key = Some(shown.file_key.clone());
        }
    }

    fn default_routed_key(&self, files: &[ConnectedFile]) -> Option<String> {
        if let Some(shown) = files.iter().find(|file| file.shown) {
            return Some(shown.file_key.clone());
        }
        let last = self.state.lock().unwrap().last_shown_key.clone();
        if let Some(last_key) = last {
            if files.iter().any(|file| file.file_key == last_key) {
                return Some(last_key);
            }
        }
        if files.len() == 1 {
            return Some(files[0].file_key.clone());
        }
        None
    }

    fn probe_connected(&self, host: &Arc<dyn FigwrightHost>) -> Vec<ProbedFile> {
        let files = host.connected_files();
        self.remember_shown(&files);
        if files.is_empty() {
            return Vec::new();
        }
        let handles: Vec<_> = files
            .into_iter()
            .map(|file| {
                let host = Arc::clone(host);
                std::thread::spawn(move || probe_one(&host, file))
            })
            .collect();
        handles
            .into_iter()
            .filter_map(|handle| handle.join().ok())
            .collect()
    }

    fn format_files(&self, probed: &[ProbedFile]) -> Value {
        let files: Vec<ConnectedFile> = probed.iter().map(|entry| entry.file.clone()).collect();
        let routed_key = self.default_routed_key(&files);
        let bound_key = self
            .state
            .lock()
            .unwrap()
            .bound
            .as_ref()
            .map(|b| b.file_key.clone());
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for entry in probed {
            *counts.entry(entry.file_name.as_str()).or_insert(0) += 1;
        }
        let version = crate::mcp_bridge::VERSION.trim();
        let items: Vec<Value> = probed
            .iter()
            .map(|entry| {
                let mut obj = Map::new();
                obj.insert("sessionId".into(), json!(entry.session_id));
                obj.insert("fileName".into(), json!(entry.file_name));
                obj.insert(
                    "currentPage".into(),
                    entry.current_page.clone().unwrap_or(Value::Null),
                );
                obj.insert("pluginVersion".into(), json!(version));
                obj.insert(
                    "routed".into(),
                    json!(routed_key.as_deref() == Some(entry.file.file_key.as_str())),
                );
                obj.insert(
                    "bound".into(),
                    json!(bound_key.as_deref() == Some(entry.file.file_key.as_str())),
                );
                if counts.get(entry.file_name.as_str()).copied().unwrap_or(0) > 1 {
                    obj.insert("duplicateName".into(), json!(true));
                }
                if let Some(error) = &entry.error {
                    obj.insert("error".into(), json!(error));
                }
                Value::Object(obj)
            })
            .collect();
        json!(items)
    }

    fn bound_json(&self) -> Value {
        match self.state.lock().unwrap().bound.as_ref() {
            Some(bound) => json!({
                "sessionId": bound.session_id,
                "fileName": bound.file_name,
            }),
            None => Value::Null,
        }
    }

    fn handle_list_files(&self, host: &Arc<dyn FigwrightHost>) -> Value {
        let probed = self.probe_connected(host);
        success(json!({ "files": self.format_files(&probed) }))
    }

    fn handle_use_file(&self, host: &Arc<dyn FigwrightHost>, params: &Value) -> Value {
        let release = params
            .get("release")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let session_id = params
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let file_name = params
            .get("fileName")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if release {
            self.state.lock().unwrap().bound = None;
            let probed = self.probe_connected(host);
            return success(json!({
                "bound": Value::Null,
                "files": self.format_files(&probed),
            }));
        }

        if session_id.is_none() && file_name.is_none() {
            return failure(
                "INVALID_PARAMS",
                "use_file needs either fileName, sessionId, or release: true",
            );
        }

        let probed = self.probe_connected(host);
        if probed.is_empty() {
            return failure(
                "NO_FILE",
                "当前没有已连接的 Figma 编辑文件。请打开一个可编辑文件后再调用 use_file（无需手动启动插件）。",
            );
        }

        let chosen = if let Some(target_sid) = session_id {
            match probed.iter().find(|entry| entry.session_id == target_sid) {
                Some(entry) => entry,
                None => {
                    return failure(
                        "FILE_NOT_FOUND",
                        &format!(
                            "未找到已连接会话 {target_sid}。当前已连接：{}",
                            describe_probed(&probed)
                        ),
                    );
                }
            }
        } else {
            let target_name = file_name.unwrap();
            let matches: Vec<&ProbedFile> = probed
                .iter()
                .filter(|entry| entry.file_name == target_name)
                .collect();
            match matches.as_slice() {
                [] => {
                    return failure(
                        "FILE_NOT_FOUND",
                        &format!(
                            "未找到名为「{target_name}」的已连接文件。当前已连接：{}",
                            describe_probed(&probed)
                        ),
                    );
                }
                [only] => *only,
                many => {
                    let choices = many
                        .iter()
                        .map(|entry| {
                            let page = entry
                                .current_page
                                .as_ref()
                                .and_then(|p| p.get("name"))
                                .and_then(Value::as_str)
                                .unwrap_or("?");
                            format!("{} (page {page})", entry.session_id)
                        })
                        .collect::<Vec<_>>()
                        .join(", ");
                    return failure(
                        "AMBIGUOUS_FILE",
                        &format!(
                            "「{target_name}」匹配到 {} 个已打开文件，请使用 sessionId 显式选择：{choices}",
                            many.len()
                        ),
                    );
                }
            }
        };

        self.state.lock().unwrap().bound = Some(BoundFile {
            session_id: chosen.session_id.clone(),
            file_key: chosen.file.file_key.clone(),
            file_name: chosen.file_name.clone(),
        });

        success(json!({
            "bound": self.bound_json(),
            "files": self.format_files(&probed),
        }))
    }

    fn resolve_target(&self, host: &Arc<dyn FigwrightHost>) -> Result<(ConnectedFile, usize), (String, String)> {
        let files = host.connected_files();
        self.remember_shown(&files);
        let bound = self.state.lock().unwrap().bound.clone();
        if let Some(bound) = bound {
            if let Some(file) = files.iter().find(|f| f.file_key == bound.file_key).cloned() {
                return Ok((file, files.len()));
            }
            return Err((
                "TARGET_DISCONNECTED".into(),
                format!(
                    "已选定的目标文件「{}」({}) 已关闭、休眠或断开连接，未改投其他文件。请重新打开该文件，或调用 list_files / use_file 切换目标（或 use_file({{ release: true }}) 回到当前前台文件）。",
                    bound.file_name, bound.session_id
                ),
            ));
        }

        if files.is_empty() {
            return Err((
                "NO_FILE".into(),
                "当前没有已连接的 Figma 编辑文件。请打开一个可编辑的 Figma 文件后重试（无需手动启动插件）。".into(),
            ));
        }

        if let Some(key) = self.default_routed_key(&files) {
            if let Some(file) = files.iter().find(|f| f.file_key == key).cloned() {
                return Ok((file, files.len()));
            }
        }

        let names = files
            .iter()
            .map(|f| format!("{} ({})", f.name, Self::session_id_for(&f.file_key)))
            .collect::<Vec<_>>()
            .join(", ");
        Err((
            "AMBIGUOUS_FILE".into(),
            format!("当前没有处于前台的编辑文件，且存在多个已连接文件：{names}。请先切到目标文件，或调用 use_file 指定目标。"),
        ))
    }

    fn handle_ping(&self, host: &Arc<dyn FigwrightHost>) -> Value {
        let version = crate::mcp_bridge::VERSION.trim();
        let bound = self.bound_json();
        let (target, file_count) = match self.resolve_target(host) {
            Ok(resolved) => resolved,
            Err((code, message)) if code == "NO_FILE" => {
                return success(json!({
                    "ok": true,
                    "serverVersion": version,
                    "protocolVersion": PROTOCOL_VERSION,
                    "pluginConnected": false,
                    "fileCount": 0,
                    "bound": bound,
                    "message": message,
                }));
            }
            Err((code, message)) => return failure(&code, &message),
        };

        match host.run_tool(target.tab, &target.file_key, "ping", json!({}), PING_TIMEOUT) {
            Ok(Ok(mut result)) => {
                if let Some(obj) = result.as_object_mut() {
                    obj.insert("ok".into(), json!(true));
                    obj.insert("serverVersion".into(), json!(version));
                    obj.insert("protocolVersion".into(), json!(PROTOCOL_VERSION));
                    obj.insert("pluginConnected".into(), json!(true));
                    obj.insert("sessionId".into(), json!(Self::session_id_for(&target.file_key)));
                    obj.insert("fileName".into(), json!(target.name));
                    obj.insert("fileCount".into(), json!(file_count));
                    obj.insert("bound".into(), bound);
                }
                success(result)
            }
            Ok(Err((code, message))) => failure(&code, &message),
            Err(message) => failure("BRIDGE_ERROR", &message),
        }
    }

    fn handle_nine_slice(&self, host: &Arc<dyn FigwrightHost>, params: Value) -> Value {
        let (target, _) = match self.resolve_target(host) {
            Ok(resolved) => resolved,
            Err((code, message)) => return failure(&code, &message),
        };
        match host.run_nine_slice(target.tab, &target.file_key, params, TOOL_TIMEOUT) {
            Ok(Ok(result)) => success(result),
            Ok(Err((code, message))) => failure(&code, &message),
            Err(message) => failure("BRIDGE_ERROR", &message),
        }
    }

    fn handle_plugin_tool(
        &self,
        host: &Arc<dyn FigwrightHost>,
        tool: &str,
        mut params: Value,
    ) -> Value {
        let (target, _) = match self.resolve_target(host) {
            Ok(resolved) => resolved,
            Err((code, message)) => return failure(&code, &message),
        };

        if WRITE_TOOLS.contains(&tool) {
            if let Some(obj) = params.as_object_mut() {
                obj.entry("requestId".to_string())
                    .or_insert_with(|| Value::String(self.next_request_id()));
            }
        }

        // Dispatch is pinned to the resolved `(target.tab, target.file_key)`; switching tabs
        // while this call is in flight cannot redirect it to another file
        match host.run_tool(target.tab, &target.file_key, tool, params, TOOL_TIMEOUT) {
            Ok(Ok(result)) => success(result),
            Ok(Err((code, message))) => failure(&code, &message),
            Err(message) => failure("BRIDGE_ERROR", &message),
        }
    }
}

fn probe_one(host: &Arc<dyn FigwrightHost>, file: ConnectedFile) -> ProbedFile {
    let session_id = FigwrightSession::session_id_for(&file.file_key);
    match host.run_tool(
        file.tab,
        &file.file_key,
        "list_files",
        json!({}),
        LIST_PROBE_TIMEOUT,
    ) {
        Ok(Ok(value)) => {
            let entry = value
                .get("files")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first());
            let file_name = entry
                .and_then(|e| e.get("fileName"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| file.name.clone());
            let current_page = entry.and_then(|e| e.get("currentPage")).cloned();
            ProbedFile {
                file,
                session_id,
                file_name,
                current_page,
                error: None,
            }
        }
        Ok(Err((_, message))) | Err(message) => ProbedFile {
            file_name: file.name.clone(),
            file,
            session_id,
            current_page: None,
            error: Some(message),
        },
    }
}

fn describe_probed(probed: &[ProbedFile]) -> String {
    probed
        .iter()
        .map(|entry| format!("「{}」({})", entry.file_name, entry.session_id))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Normalizes Figma URL-style hyphen node IDs (`123-456` -> `123:456`), matching `@figwright/mcp`
fn normalize_node_id(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.contains(':') {
        return trimmed.to_string();
    }
    let parts: Vec<&str> = trimmed.split('-').collect();
    if parts.len() == 2
        && !parts[0].is_empty()
        && !parts[1].is_empty()
        && parts[0].chars().all(|c| c.is_ascii_digit())
        && parts[1].chars().all(|c| c.is_ascii_digit())
    {
        return format!("{}:{}", parts[0], parts[1]);
    }
    trimmed.to_string()
}

fn normalize_id_args(mut value: Value) -> Value {
    let Some(obj) = value.as_object_mut() else {
        return value;
    };
    for field in STRING_ID_FIELDS {
        if let Some(raw) = obj.get(*field).and_then(Value::as_str).map(str::to_owned) {
            let normalized = normalize_node_id(&raw);
            if normalized != raw {
                obj.insert((*field).to_string(), Value::String(normalized));
            }
        }
    }
    if let Some(ids) = obj.get_mut("nodeIds").and_then(Value::as_array_mut) {
        for item in ids.iter_mut() {
            if let Some(raw) = item.as_str() {
                let normalized = normalize_node_id(raw);
                if normalized != raw {
                    *item = Value::String(normalized);
                }
            }
        }
    }
    if let Some(ops) = obj.get_mut("ops").and_then(Value::as_array_mut) {
        for op in ops.iter_mut() {
            if let Some(params) = op.as_object_mut().and_then(|o| o.get_mut("params")) {
                let taken = std::mem::replace(params, Value::Null);
                *params = normalize_id_args(taken);
            }
        }
    }
    value
}

pub(super) fn success(result: Value) -> Value {
    json!({ "ok": true, "result": result })
}

pub(super) fn failure(code: &str, error: &str) -> Value {
    json!({ "ok": false, "code": code, "error": error })
}

fn json_dim(value: Option<&Value>) -> Option<i64> {
    let val = value?;
    val.as_i64()
        .or_else(|| val.as_f64().filter(|f| f.is_finite()).map(|f| f.round() as i64))
}

fn extract_node_dims(node: &Value) -> (Option<i64>, Option<i64>) {
    let direct_w = json_dim(node.get("width"));
    let direct_h = json_dim(node.get("height"));
    if direct_w.is_some() || direct_h.is_some() {
        return (direct_w, direct_h);
    }
    for container in ["absoluteBoundingBox", "bounds", "size"] {
        if let Some(obj) = node.get(container) {
            let w = json_dim(obj.get("width").or_else(|| obj.get("x")));
            let h = json_dim(obj.get("height").or_else(|| obj.get("y")));
            if w.is_some() || h.is_some() {
                return (w, h);
            }
        }
    }
    (None, None)
}

fn extract_top_page_layers(raw: &Value, limit: usize) -> Vec<PageLayerSummary> {
    let direct_children = raw.get("children").and_then(Value::as_array);
    let doc_children = raw
        .get("document")
        .and_then(|d| d.get("children"))
        .and_then(Value::as_array);
    let candidates = match direct_children.or(doc_children) {
        Some(list) => {
            // If get_document returned a DOCUMENT root whose children are PAGE/CANVAS nodes,
            // descend into the first page's children
            if list.iter().all(|item| {
                matches!(
                    item.get("type").and_then(Value::as_str),
                    Some("PAGE" | "CANVAS")
                )
            }) {
                list.first()
                    .and_then(|page| page.get("children"))
                    .and_then(Value::as_array)
            } else {
                Some(list)
            }
        }
        None => None,
    };
    let Some(nodes) = candidates else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for node in nodes {
        if out.len() >= limit {
            break;
        }
        let Some(node_type) = node.get("type").and_then(Value::as_str) else {
            continue;
        };
        if !matches!(
            node_type,
            "FRAME" | "COMPONENT" | "COMPONENT_SET" | "SECTION"
        ) {
            continue;
        }
        let Some(id) = node
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let name = node
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default()
            .to_string();
        let (width, height) = extract_node_dims(node);
        out.push(PageLayerSummary {
            id: id.to_string(),
            name,
            node_type: node_type.to_string(),
            width,
            height,
        });
    }
    out
}

/// Validates that the vendored tool catalog matches the vendored Figwright plugin version
#[cfg(test)]
fn vendored_tools_catalog() -> Value {
    serde_json::from_str(include_str!("../vendor/figwright/tools.json")).expect("valid tools.json")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use std::sync::Barrier;

    #[test]
    fn selection_snapshot_round_trips_optional_component_lineage() {
        let nodes = json!([
            {
                "id": "I12:34;56:78", "name": "Label", "type": "TEXT", "width": 64, "height": 18,
                "owningInstanceId": "12:34", "owningInstanceName": "Button",
                "mainComponentId": "8:2", "mainComponentName": "Primary",
                "mainComponentPageName": "Components", "isRemoteComponent": false,
                "samePageInstanceCount": 2
            },
            {
                "id": "12:35", "name": "Icon", "type": "INSTANCE", "width": 16, "height": 16,
                "owningInstanceId": "12:35", "owningInstanceName": "Icon",
                "mainComponentId": "8:3", "mainComponentName": "Library icon",
                "isRemoteComponent": true, "samePageInstanceCount": 1
            },
            {
                "id": "12:36", "name": "Missing", "type": "INSTANCE", "width": 16, "height": 16,
                "owningInstanceId": "12:36", "owningInstanceName": "Missing",
                "isRemoteComponent": false
            },
            { "id": "12:37", "name": "Card", "type": "FRAME", "width": 320, "height": 180 }
        ]);
        let raw = json!({"status": "ok", "selection": nodes});
        let snapshot = parse_selection_snapshot("demo", &raw).unwrap();
        assert_eq!(serde_json::to_value(snapshot).unwrap()["selection"], nodes);
    }

    struct FakeHost {
        files: Mutex<Vec<ConnectedFile>>,
        calls: Mutex<Vec<(u32, String, String, Value)>>,
        pages: Mutex<HashMap<String, (String, Value)>>,
        on_call: Mutex<Option<Box<dyn Fn(u32, &str, &str, &Value) -> Result<Result<Value, (String, String)>, String> + Send>>>,
    }

    impl FakeHost {
        fn new(files: Vec<ConnectedFile>) -> Arc<Self> {
            Arc::new(Self {
                files: Mutex::new(files),
                calls: Mutex::new(Vec::new()),
                pages: Mutex::new(HashMap::new()),
                on_call: Mutex::new(None),
            })
        }

        fn set_page(&self, file_key: &str, file_name: &str, page_id: &str, page_name: &str) {
            self.pages.lock().unwrap().insert(
                file_key.to_string(),
                (
                    file_name.to_string(),
                    json!({ "id": page_id, "name": page_name }),
                ),
            );
        }
    }

    impl FigwrightHost for FakeHost {
        fn connected_files(&self) -> Vec<ConnectedFile> {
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
            self.calls
                .lock()
                .unwrap()
                .push((tab, expected_file_key.to_string(), method.to_string(), params.clone()));
            if let Some(cb) = self.on_call.lock().unwrap().as_ref() {
                return cb(tab, expected_file_key, method, &params);
            }
            if method == "list_files" {
                let pages = self.pages.lock().unwrap();
                let (name, page) = pages
                    .get(expected_file_key)
                    .cloned()
                    .unwrap_or_else(|| ("Untitled".into(), json!({ "id": "0:1", "name": "Page 1" })));
                return Ok(Ok(json!({
                    "files": [{ "fileKey": null, "fileName": name, "currentPage": page }]
                })));
            }
            if method == "ping" {
                return Ok(Ok(json!({
                    "apiVersion": "1.0.0",
                    "editorType": "figma",
                    "currentPageId": "0:1",
                    "currentPageName": "Page 1",
                    "fileKey": expected_file_key
                })));
            }
            Ok(Ok(json!({ "echoMethod": method, "echoParams": params, "fileKey": expected_file_key, "tab": tab })))
        }

        fn run_nine_slice(
            &self,
            tab: u32,
            expected_file_key: &str,
            params: Value,
            _timeout: Duration,
        ) -> Result<Result<Value, (String, String)>, String> {
            self.calls.lock().unwrap().push((
                tab,
                expected_file_key.to_string(),
                "nine_slice".to_string(),
                params.clone(),
            ));
            if let Some(cb) = self.on_call.lock().unwrap().as_ref() {
                return cb(tab, expected_file_key, "nine_slice", &params);
            }
            Ok(Ok(json!({
                "ok": true,
                "componentId": "9:9",
                "name": params.get("name").and_then(Value::as_str).unwrap_or("Slice"),
                "width": 100,
                "height": 60,
                "margins": params.get("margins").cloned().unwrap_or(Value::Null),
                "mode": params.get("mode").and_then(Value::as_str).unwrap_or("direct"),
                "tab": tab,
                "fileKey": expected_file_key,
            })))
        }
    }

    #[test]
    fn vendored_tools_match_plugin_version_and_expose_full_figwright_contract() {
        let catalog = vendored_tools_catalog();
        assert_eq!(
            catalog["version"].as_str(),
            Some(crate::mcp_bridge::VERSION.trim()),
            "tools.json version must match vendored Figwright plugin VERSION"
        );
        let tools = catalog["tools"].as_array().unwrap();
        let names: HashSet<&str> = tools
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        for required in [
            "ping",
            "list_files",
            "use_file",
            "get_pages",
            "get_document",
            "get_node",
            "get_nodes_info",
            "get_local_components",
            "create_instance",
            "swap_component",
            "set_instance_properties",
            "add_page",
            "navigate_to_page",
            "get_screenshot",
            "batch",
        ] {
            assert!(names.contains(required), "missing Figwright tool {required}");
        }
        assert!(
            !names.contains("figwright_canvas"),
            "legacy restricted figwright_canvas tool must not exist"
        );
    }

    #[test]
    fn defaults_to_foreground_file_and_switches_across_connected_files_via_use_file() {
        let host = FakeHost::new(vec![
            ConnectedFile { tab: 1, file_key: "fileA".into(), name: "Design Draft".into(), shown: true },
            ConnectedFile { tab: 2, file_key: "fileB".into(), name: "Component Library".into(), shown: false },
        ]);
        host.set_page("fileA", "Design Draft", "1:1", "测试页面");
        host.set_page("fileB", "Component Library", "2:1", "Buttons");
        let host_dyn: Arc<dyn FigwrightHost> = host.clone();
        let session = FigwrightSession::new();

        // Default call targets foreground fileA without needing use_file
        let res = session.call(&host_dyn, &json!({ "tool": "get_pages", "params": {} }));
        assert_eq!(res["ok"], true);
        assert_eq!(res["result"]["fileKey"], "fileA");

        // list_files reports both connected files and marks fileA as routed
        let list = session.call(&host_dyn, &json!({ "tool": "list_files", "params": {} }));
        assert_eq!(list["ok"], true);
        let files = list["result"]["files"].as_array().unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0]["fileName"], "Design Draft");
        assert_eq!(files[0]["routed"], true);
        assert_eq!(files[0]["bound"], false);
        assert_eq!(files[1]["fileName"], "Component Library");
        assert_eq!(files[1]["routed"], false);

        // Claim component library by fileName -> subsequent reads go to fileB even though fileA is shown
        let claim = session.call(&host_dyn, &json!({
            "tool": "use_file",
            "params": { "fileName": "Component Library" }
        }));
        assert_eq!(claim["ok"], true);
        assert_eq!(claim["result"]["bound"]["sessionId"], "pigma-fileB");

        let comps = session.call(&host_dyn, &json!({
            "tool": "get_local_components",
            "params": { "nodeId": "2-1" }
        }));
        assert_eq!(comps["ok"], true);
        assert_eq!(comps["result"]["fileKey"], "fileB");
        // URL hyphen id normalized to colon id
        assert_eq!(comps["result"]["echoParams"]["nodeId"], "2:1");

        // Switch back to foreground file via release: true
        let released = session.call(&host_dyn, &json!({
            "tool": "use_file",
            "params": { "release": true }
        }));
        assert_eq!(released["ok"], true);
        assert!(released["result"]["bound"].is_null());

        // Write tool targets fileA and attaches requestId without any keyword authorization
        let inst = session.call(&host_dyn, &json!({
            "tool": "create_instance",
            "params": { "componentId": "9-10", "parentId": "1-1" }
        }));
        assert_eq!(inst["ok"], true);
        assert_eq!(inst["result"]["fileKey"], "fileA");
        assert_eq!(inst["result"]["echoParams"]["componentId"], "9:10");
        assert_eq!(inst["result"]["echoParams"]["parentId"], "1:1");
        assert!(inst["result"]["echoParams"]["requestId"].as_str().is_some());
    }

    #[test]
    fn duplicate_file_names_require_session_id_and_disconnected_bound_file_never_falls_back() {
        let host = FakeHost::new(vec![
            ConnectedFile { tab: 1, file_key: "dup1".into(), name: "Shared Name".into(), shown: true },
            ConnectedFile { tab: 2, file_key: "dup2".into(), name: "Shared Name".into(), shown: false },
        ]);
        host.set_page("dup1", "Shared Name", "1:1", "Page A");
        host.set_page("dup2", "Shared Name", "2:1", "Page B");
        let host_dyn: Arc<dyn FigwrightHost> = host.clone();
        let session = FigwrightSession::new();

        let list = session.call(&host_dyn, &json!({ "tool": "list_files", "params": {} }));
        assert_eq!(list["result"]["files"][0]["duplicateName"], true);
        assert_eq!(list["result"]["files"][1]["duplicateName"], true);

        // Claiming by ambiguous fileName fails clearly
        let ambig = session.call(&host_dyn, &json!({
            "tool": "use_file",
            "params": { "fileName": "Shared Name" }
        }));
        assert_eq!(ambig["ok"], false);
        assert_eq!(ambig["code"], "AMBIGUOUS_FILE");
        assert!(ambig["error"].as_str().unwrap().contains("pigma-dup2"));

        // Claiming by sessionId succeeds unambiguously
        let ok = session.call(&host_dyn, &json!({
            "tool": "use_file",
            "params": { "sessionId": "pigma-dup2" }
        }));
        assert_eq!(ok["ok"], true);

        // Close/disconnect dup2 -> tool call MUST fail explicitly and NOT fall back to dup1
        host.files.lock().unwrap().retain(|f| f.file_key != "dup2");
        let calls_before = host.calls.lock().unwrap().len();
        let err = session.call(&host_dyn, &json!({ "tool": "get_pages", "params": {} }));
        assert_eq!(err["ok"], false);
        assert_eq!(err["code"], "TARGET_DISCONNECTED");
        assert_eq!(
            host.calls.lock().unwrap().len(),
            calls_before,
            "disconnected bound file must never dispatch to another open file"
        );
    }

    #[test]
    fn inflight_call_stays_pinned_when_user_switches_tabs_mid_call() {
        let host = FakeHost::new(vec![
            ConnectedFile { tab: 10, file_key: "fileOne".into(), name: "One".into(), shown: true },
            ConnectedFile { tab: 20, file_key: "fileTwo".into(), name: "Two".into(), shown: false },
        ]);
        let entered = Arc::new(Barrier::new(2));
        let proceed = Arc::new(Barrier::new(2));
        let entered_cb = Arc::clone(&entered);
        let proceed_cb = Arc::clone(&proceed);
        *host.on_call.lock().unwrap() = Some(Box::new(move |tab, key, method, _params| {
            entered_cb.wait();
            proceed_cb.wait();
            Ok(Ok(json!({ "tab": tab, "fileKey": key, "method": method })))
        }));

        let session = Arc::new(FigwrightSession::new());
        let session_bg = Arc::clone(&session);
        let host_bg: Arc<dyn FigwrightHost> = host.clone();
        let handle = std::thread::spawn(move || {
            session_bg.call(&host_bg, &json!({ "tool": "swap_component", "params": { "instanceId": "1:2", "componentId": "3:4" } }))
        });

        // Wait until the call is in flight on tab 10 (fileOne), then switch foreground tab to tab 20 (fileTwo)
        entered.wait();
        {
            let mut files = host.files.lock().unwrap();
            files[0].shown = false;
            files[1].shown = true;
        }
        proceed.wait();

        let result = handle.join().unwrap();
        assert_eq!(result["ok"], true);
        assert_eq!(result["result"]["tab"], 10);
        assert_eq!(result["result"]["fileKey"], "fileOne");
    }

    #[test]
    fn nine_slice_routes_through_bound_file_and_normalizes_node_id() {
        let host = FakeHost::new(vec![
            ConnectedFile { tab: 1, file_key: "fileA".into(), name: "Draft".into(), shown: true },
            ConnectedFile { tab: 2, file_key: "fileB".into(), name: "UI Kit".into(), shown: false },
        ]);
        host.set_page("fileA", "Draft", "1:1", "Page 1");
        host.set_page("fileB", "UI Kit", "2:1", "Buttons");
        let host_dyn: Arc<dyn FigwrightHost> = host.clone();
        let session = FigwrightSession::new();

        // Bind to fileB and invoke nine_slice with URL-style hyphen nodeId
        let claim = session.call(&host_dyn, &json!({ "tool": "use_file", "params": { "fileName": "UI Kit" } }));
        assert_eq!(claim["ok"], true);

        let res = session.call(&host_dyn, &json!({
            "tool": "nine_slice",
            "params": {
                "action": "create",
                "nodeId": "123-456",
                "margins": { "left": 12, "top": 12, "right": 12, "bottom": 12 },
                "mode": "direct",
                "name": "Card"
            }
        }));
        assert_eq!(res["ok"], true);
        assert_eq!(res["result"]["componentId"], "9:9");
        assert_eq!(res["result"]["tab"], 2);
        assert_eq!(res["result"]["fileKey"], "fileB");

        let last_call = host.calls.lock().unwrap().last().cloned().unwrap();
        assert_eq!(last_call.2, "nine_slice");
        assert_eq!(last_call.3["nodeId"], "123:456");

        // Error from host propagates cleanly with Chinese error text
        *host.on_call.lock().unwrap() = Some(Box::new(|_tab, _key, _method, _params| {
            Ok(Err(("ROTATED".into(), "旋转图层不支持创建九宫格组件".into())))
        }));
        let err = session.call(&host_dyn, &json!({
            "tool": "nine_slice",
            "params": {
                "action": "create",
                "nodeId": "1:2",
                "margins": { "left": 4, "top": 4, "right": 4, "bottom": 4 }
            }
        }));
        assert_eq!(err["ok"], false);
        assert_eq!(err["code"], "ROTATED");
        assert_eq!(err["error"], "旋转图层不支持创建九宫格组件");
    }

    #[test]
    fn reveal_node_switches_background_tab_and_normalizes_hyphen_id() {
        struct RevealHost {
            files: Vec<ConnectedFile>,
            selected_tabs: Mutex<Vec<u32>>,
            revealed_calls: Mutex<Vec<(u32, String, Vec<String>)>>,
        }

        impl FigwrightHost for RevealHost {
            fn connected_files(&self) -> Vec<ConnectedFile> {
                self.files.clone()
            }

            fn run_tool(
                &self,
                _tab: u32,
                _expected_file_key: &str,
                _method: &str,
                _params: Value,
                _timeout: Duration,
            ) -> Result<Result<Value, (String, String)>, String> {
                Ok(Ok(json!({})))
            }

            fn select_tab(&self, tab: u32) -> Result<(), String> {
                self.selected_tabs.lock().unwrap().push(tab);
                Ok(())
            }

            fn reveal_nodes(
                &self,
                tab: u32,
                expected_file_key: &str,
                node_ids: &[String],
                _timeout: Duration,
            ) -> Result<RevealOutcome, String> {
                self.revealed_calls.lock().unwrap().push((
                    tab,
                    expected_file_key.to_string(),
                    node_ids.to_vec(),
                ));
                Ok(RevealOutcome {
                    revealed: node_ids.len(),
                    switched_page: true,
                })
            }
        }

        let host = Arc::new(RevealHost {
            files: vec![
                ConnectedFile { tab: 1, file_key: "fileA".into(), name: "A".into(), shown: true },
                ConnectedFile { tab: 2, file_key: "fileB".into(), name: "B".into(), shown: false },
            ],
            selected_tabs: Mutex::new(Vec::new()),
            revealed_calls: Mutex::new(Vec::new()),
        });
        let host_dyn: Arc<dyn FigwrightHost> = host.clone();

        let outcome = reveal_node(&host_dyn, "123-456", Some("fileB")).unwrap();
        assert_eq!(outcome, RevealOutcome { revealed: 1, switched_page: true });
        assert_eq!(*host.selected_tabs.lock().unwrap(), vec![2]);
        assert_eq!(
            *host.revealed_calls.lock().unwrap(),
            vec![(2, "fileB".to_string(), vec!["123:456".to_string()])]
        );
    }

    #[test]
    fn list_foreground_top_layers_filters_top_level_types_and_bounds_count() {
        let host = FakeHost::new(vec![
            ConnectedFile { tab: 1, file_key: "fileA".into(), name: "Draft".into(), shown: true },
            ConnectedFile { tab: 2, file_key: "fileB".into(), name: "Other".into(), shown: false },
        ]);
        *host.on_call.lock().unwrap() = Some(Box::new(|_tab, _key, method, params| {
            assert_eq!(method, "get_document");
            assert_eq!(params["depth"], 2);
            let mut children = vec![
                json!({ "id": "1:1", "name": "Hero Frame", "type": "FRAME", "width": 1440, "height": 900 }),
                json!({ "id": "1:2", "name": "Loose Text", "type": "TEXT", "width": 100, "height": 20 }),
                json!({ "id": "1:3", "name": "Primary Button", "type": "COMPONENT", "absoluteBoundingBox": { "width": 120.4, "height": 44.6 } }),
                json!({ "id": "1:4", "name": "Button Set", "type": "COMPONENT_SET" }),
                json!({ "id": "1:5", "name": "Checkout Flow", "type": "SECTION", "width": 2000, "height": 1200 }),
            ];
            for i in 0..70 {
                children.push(json!({ "id": format!("2:{i}"), "name": format!("Frame {i}"), "type": "FRAME" }));
            }
            Ok(Ok(json!({ "pageId": "0:1", "pageName": "Page 1", "children": children })))
        }));

        let host_dyn: Arc<dyn FigwrightHost> = host.clone();
        let session = FigwrightSession::new();
        let layers = session.list_foreground_top_layers(&host_dyn);
        assert_eq!(layers.len(), 60);
        assert_eq!(layers[0], PageLayerSummary {
            id: "1:1".into(),
            name: "Hero Frame".into(),
            node_type: "FRAME".into(),
            width: Some(1440),
            height: Some(900),
        });
        assert_eq!(layers[1], PageLayerSummary {
            id: "1:3".into(),
            name: "Primary Button".into(),
            node_type: "COMPONENT".into(),
            width: Some(120),
            height: Some(45),
        });
        assert_eq!(layers[2].node_type, "COMPONENT_SET");
        assert_eq!(layers[2].width, None);
        assert_eq!(layers[3].node_type, "SECTION");
    }
}
