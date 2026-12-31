//! Built-in Plugin Dock store persistence, one-time read-only migration from
//! legacy `figma-plugin-dock`, and strict local `icon.png` loading

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

pub const FILE: &str = "plugin-dock.json";
pub const STORE_VERSION: u32 = 1;
pub const MAX_PINNED: usize = 100;
const MAX_ID_LENGTH: usize = 200;
const MAX_NAME_LENGTH: usize = 200;
const MAX_ICON_URL_LENGTH: usize = 4096;
const MAX_COMMAND_LENGTH: usize = 120;
const MAX_MANIFEST_LENGTH: usize = 1024;
pub const MAX_ICON_BYTES: usize = 256 * 1024;
pub const MAX_ICON_DIMENSION: u32 = 2048;
const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedPlugin {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manifest: Option<String>,
    #[serde(default, rename = "iconUrl")]
    pub icon_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub development: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, rename = "addedAt")]
    pub added_at: u64,
    #[serde(default, rename = "lastSeenAt")]
    pub last_seen_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockStore {
    pub version: u32,
    #[serde(default)]
    pub pinned: Vec<PinnedPlugin>,
    #[serde(default, rename = "updatedAt")]
    pub updated_at: u64,
}

impl Default for DockStore {
    fn default() -> Self {
        Self {
            version: STORE_VERSION,
            pinned: Vec::new(),
            updated_at: 0,
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn clean_text(value: &str, max_len: usize) -> String {
    value
        .replace('\0', "")
        .trim()
        .chars()
        .take(max_len)
        .collect()
}

fn safe_icon_url(value: &str) -> String {
    let url = clean_text(value, MAX_ICON_URL_LENGTH);
    if url.is_empty() {
        return String::new();
    }
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        return url;
    }
    if lower.starts_with("data:image/") && lower.contains(";base64,") {
        return url;
    }
    String::new()
}

fn normalize_pinned_value(raw: &Value) -> Option<PinnedPlugin> {
    let obj = raw.as_object()?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(|s| clean_text(s, MAX_NAME_LENGTH))
        .unwrap_or_default();
    if name.is_empty() {
        return None;
    }
    let raw_id = obj
        .get("id")
        .or_else(|| obj.get("pluginId"))
        .or_else(|| obj.get("plugin_id"))
        .and_then(Value::as_str)
        .map(|s| clean_text(s, MAX_ID_LENGTH))
        .unwrap_or_default();
    let id = if raw_id.is_empty() {
        format!("name:{name}")
    } else {
        raw_id
    };
    let manifest = obj
        .get("manifest")
        .and_then(Value::as_str)
        .map(|s| clean_text(s, MAX_MANIFEST_LENGTH))
        .filter(|s| !s.is_empty());
    let development = obj.get("development").and_then(Value::as_bool);
    let source = obj
        .get("source")
        .and_then(Value::as_str)
        .map(|s| clean_text(s, 16))
        .filter(|s| matches!(s.as_str(), "dev" | "saved" | "builtin" | "recent"))
        .or_else(|| {
            if development == Some(true) || manifest.is_some() || id.starts_with("dev:") {
                Some("dev".to_owned())
            } else {
                Some("saved".to_owned())
            }
        });
    let command = obj
        .get("command")
        .and_then(Value::as_str)
        .map(|s| clean_text(s, MAX_COMMAND_LENGTH))
        .filter(|s| !s.is_empty());
    let icon_url = obj
        .get("iconUrl")
        .or_else(|| obj.get("icon_url"))
        .or_else(|| obj.get("redirect_icon_url"))
        .and_then(Value::as_str)
        .map(safe_icon_url)
        .unwrap_or_default();
    let timestamp = |key: &str| {
        obj.get(key)
            .and_then(Value::as_f64)
            .filter(|n| n.is_finite() && *n > 0.0)
            .map(|n| n.round() as u64)
            .unwrap_or(0)
    };
    let added_at = {
        let ts = timestamp("addedAt");
        if ts > 0 { ts } else { now_ms() }
    };
    let last_seen_at = timestamp("lastSeenAt");
    Some(PinnedPlugin {
        id,
        name,
        source,
        manifest,
        icon_url,
        development,
        command,
        added_at,
        last_seen_at,
    })
}

/// Coerces arbitrary JSON into a validated `DockStore`, dropping unknown keys
/// and duplicate ids
pub fn normalize_store_value(raw: &Value) -> DockStore {
    let Some(obj) = raw.as_object() else {
        return DockStore::default();
    };
    let mut pinned = Vec::new();
    let mut seen = HashSet::new();
    if let Some(items) = obj.get("pinned").and_then(Value::as_array) {
        for item in items {
            if pinned.len() >= MAX_PINNED {
                break;
            }
            let Some(entry) = normalize_pinned_value(item) else {
                continue;
            };
            if seen.insert(entry.id.clone()) {
                pinned.push(entry);
            }
        }
    }
    let updated_at = obj
        .get("updatedAt")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite() && *n > 0.0)
        .map(|n| n.round() as u64)
        .unwrap_or(0);
    DockStore {
        version: STORE_VERSION,
        pinned,
        updated_at,
    }
}

pub fn normalize_store(store: DockStore) -> DockStore {
    let raw = serde_json::to_value(store).unwrap_or(Value::Null);
    normalize_store_value(&raw)
}

fn quarantine_corrupt_file(path: &Path) {
    let stamp = now_ms();
    let mut candidate = path.with_file_name(format!(
        "{}.corrupt-{stamp}",
        path.file_name().unwrap_or_default().to_string_lossy()
    ));
    let mut suffix = 1u32;
    while candidate.exists() {
        candidate = path.with_file_name(format!(
            "{}.corrupt-{stamp}-{suffix}",
            path.file_name().unwrap_or_default().to_string_lossy()
        ));
        suffix += 1;
    }
    if let Err(err) = fs::rename(path, &candidate) {
        log::warn!("Couldn't quarantine corrupt dock store {}: {err}", path.display());
    } else {
        log::warn!("Quarantined corrupt dock store to {}", candidate.display());
    }
}

pub fn load_from_path(path: &Path) -> DockStore {
    let raw = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return DockStore::default(),
        Err(err) => {
            log::warn!("Couldn't read dock store {}: {err}", path.display());
            return DockStore::default();
        }
    };
    let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let parsed: Value = match serde_json::from_str::<Value>(trimmed) {
        Ok(value) if value.is_object() => value,
        _ => {
            quarantine_corrupt_file(path);
            return DockStore::default();
        }
    };
    normalize_store_value(&parsed)
}

pub fn save_to_path(path: &Path, store: &DockStore) -> Result<DockStore, String> {
    let mut normalized = normalize_store(store.clone());
    normalized.updated_at = now_ms();
    let dir = path.parent().ok_or("找不到配置文件夹")?;
    fs::create_dir_all(dir).map_err(|e| format!("无法创建配置文件夹：{e}"))?;
    let json = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    let counter = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = path.file_name().unwrap_or_default().to_string_lossy();
    let tmp_path = dir.join(format!("{file_name}.{}.{counter}.tmp", std::process::id()));
    fs::write(&tmp_path, json).map_err(|e| format!("无法写入插件栏临时文件：{e}"))?;
    if let Err(err) = fs::rename(&tmp_path, path) {
        // Windows refuses to rename over an existing file
        if err.kind() == std::io::ErrorKind::AlreadyExists
            || err.kind() == std::io::ErrorKind::PermissionDenied
        {
            let _ = fs::remove_file(path);
            if let Err(retry_err) = fs::rename(&tmp_path, path) {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("无法保存插件栏配置：{retry_err}"));
            }
        } else {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("无法保存插件栏配置：{err}"));
        }
    }
    Ok(normalized)
}

/// Loads Pigma's dock store, performing a one-time read-only migration from
/// `legacy_path` when Pigma's store does not exist yet
pub fn load_or_migrate(store_path: &Path, legacy_path: Option<&Path>) -> DockStore {
    if store_path.exists() {
        return load_from_path(store_path);
    }
    let Some(legacy) = legacy_path else {
        return DockStore::default();
    };
    let Ok(raw) = fs::read_to_string(legacy) else {
        return DockStore::default();
    };
    let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let Ok(parsed) = serde_json::from_str::<Value>(trimmed) else {
        log::warn!("Legacy figma-plugin-dock store is not valid JSON: {}", legacy.display());
        return DockStore::default();
    };
    if !parsed.is_object() {
        return DockStore::default();
    }
    let migrated = normalize_store_value(&parsed);
    match save_to_path(store_path, &migrated) {
        Ok(saved) => {
            log::info!(
                "Migrated {} pinned plugins from {}",
                saved.pinned.len(),
                legacy.display()
            );
            saved
        }
        Err(err) => {
            log::warn!("Couldn't persist migrated dock store: {err}");
            migrated
        }
    }
}

pub fn default_legacy_store_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        return Some(
            PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
                .join("figma-plugin-dock")
                .join("store.json"),
        );
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn store_path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join(FILE))
}

pub fn load(app: &AppHandle) -> DockStore {
    let Some(path) = store_path(app) else {
        return DockStore::default();
    };
    let legacy = default_legacy_store_path();
    load_or_migrate(&path, legacy.as_deref())
}

pub fn save(app: &AppHandle, store: &DockStore) -> Result<DockStore, String> {
    let path = store_path(app).ok_or("找不到配置文件夹")?;
    save_to_path(&path, store)
}

pub fn pin_entry(
    store: &mut DockStore,
    id: &str,
    name: &str,
    source: Option<&str>,
    manifest: Option<&str>,
    icon_url: Option<&str>,
    command: Option<&str>,
) -> bool {
    let id = clean_text(id, MAX_ID_LENGTH);
    let name = clean_text(name, MAX_NAME_LENGTH);
    if id.is_empty() || name.is_empty() {
        return false;
    }
    let clean_source = source
        .map(|s| clean_text(s, 16))
        .filter(|s| matches!(s.as_str(), "dev" | "saved" | "builtin" | "recent"));
    let clean_manifest = manifest
        .map(|s| clean_text(s, MAX_MANIFEST_LENGTH))
        .filter(|s| !s.is_empty());
    let clean_icon = icon_url.map(safe_icon_url).unwrap_or_default();
    let clean_command = command
        .map(|s| clean_text(s, MAX_COMMAND_LENGTH))
        .filter(|s| !s.is_empty());
    let now = now_ms();

    if let Some(existing) = store.pinned.iter_mut().find(|entry| entry.id == id) {
        existing.name = name;
        if let Some(s) = clean_source {
            existing.development = Some(s == "dev");
            existing.source = Some(s);
        }
        if clean_manifest.is_some() {
            existing.manifest = clean_manifest;
        }
        if !clean_icon.is_empty() {
            existing.icon_url = clean_icon;
        }
        if clean_command.is_some() {
            existing.command = clean_command;
        }
        existing.last_seen_at = now;
        return true;
    }
    if store.pinned.len() >= MAX_PINNED {
        return false;
    }
    let is_dev = clean_source.as_deref() == Some("dev")
        || (clean_source.is_none() && (clean_manifest.is_some() || id.starts_with("dev:")));
    store.pinned.push(PinnedPlugin {
        id,
        name,
        source: clean_source.or_else(|| Some(if is_dev { "dev" } else { "saved" }.to_owned())),
        manifest: clean_manifest,
        icon_url: clean_icon,
        development: Some(is_dev),
        command: clean_command,
        added_at: now,
        last_seen_at: now,
    });
    true
}

pub fn unpin_entry(store: &mut DockStore, id: &str) -> bool {
    let before = store.pinned.len();
    store.pinned.retain(|entry| entry.id != id);
    store.pinned.len() != before
}

pub fn move_entry(store: &mut DockStore, id: &str, dir: &str) -> bool {
    let Some(idx) = store.pinned.iter().position(|entry| entry.id == id) else {
        return false;
    };
    match dir {
        "up" if idx > 0 => {
            store.pinned.swap(idx, idx - 1);
            true
        }
        "down" if idx + 1 < store.pinned.len() => {
            store.pinned.swap(idx, idx + 1);
            true
        }
        _ => false,
    }
}

pub fn set_entry_command(store: &mut DockStore, id: &str, command: &str) -> bool {
    let Some(entry) = store.pinned.iter_mut().find(|entry| entry.id == id) else {
        return false;
    };
    let clean = clean_text(command, MAX_COMMAND_LENGTH);
    entry.command = if clean.is_empty() { None } else { Some(clean) };
    true
}

/// Validates PNG header, bounded dimensions (<= 2048x2048), IDAT presence and
/// trailing IEND chunk
pub fn is_bounded_png(bytes: &[u8]) -> bool {
    if bytes.len() < 57 || &bytes[..8] != PNG_SIGNATURE {
        return false;
    }
    let ihdr_len = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    if ihdr_len != 13 || &bytes[12..16] != b"IHDR" {
        return false;
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if width == 0 || height == 0 || width > MAX_ICON_DIMENSION || height > MAX_ICON_DIMENSION {
        return false;
    }
    let mut has_image_data = false;
    let mut offset = 33usize;
    while offset + 12 <= bytes.len() {
        let size = u32::from_be_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]) as usize;
        let chunk_type = &bytes[offset + 4..offset + 8];
        let Some(end) = offset.checked_add(12).and_then(|n| n.checked_add(size)) else {
            return false;
        };
        if end > bytes.len() {
            return false;
        }
        if chunk_type == b"IDAT" && size > 0 {
            has_image_data = true;
        }
        if chunk_type == b"IEND" {
            return has_image_data && size == 0 && end == bytes.len();
        }
        offset = end;
    }
    false
}

fn read_regular_bounded(path: &Path, max_bytes: usize) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.file_type().is_file() || meta.len() == 0 || meta.len() > max_bytes as u64 {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let opened = file.metadata().ok()?;
    if !opened.file_type().is_file() || opened.len() == 0 || opened.len() > max_bytes as u64 {
        return None;
    }
    let mut buf = Vec::with_capacity(opened.len() as usize);
    file.by_ref()
        .take((max_bytes + 1) as u64)
        .read_to_end(&mut buf)
        .ok()?;
    if buf.is_empty() || buf.len() > max_bytes {
        return None;
    }
    Some(buf)
}

/// Reads `icon.png` strictly from the same directory as `manifest_path`,
/// rejecting symlinks, non-PNG files, files > 256 KiB and dimensions > 2048x2048
pub fn read_local_icon_for_manifest(manifest_path: &Path) -> Option<String> {
    let ext = manifest_path.extension()?.to_str()?;
    if !ext.eq_ignore_ascii_case("json") {
        return None;
    }
    let manifest_meta = fs::symlink_metadata(manifest_path).ok()?;
    if !manifest_meta.file_type().is_file() {
        return None;
    }
    let dir = manifest_path.parent()?;
    let icon_path = dir.join("icon.png");
    let bytes = read_regular_bounded(&icon_path, MAX_ICON_BYTES)?;
    if !is_bounded_png(&bytes) {
        return None;
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:image/png;base64,{encoded}"))
}

pub struct DevIconMeta {
    pub manifest: PathBuf,
    pub id: Option<String>,
    pub name: String,
}

/// Builds the local icon lookup tables (`byManifest`, `byId`, `byName`) for
/// enabled dev plugins. Duplicate ids or names with conflicting icons are
/// excluded to avoid mismatches
pub fn build_local_icons(items: &[DevIconMeta]) -> Value {
    let mut loaded: Vec<(&DevIconMeta, String)> = Vec::new();
    let mut id_counts: HashMap<String, usize> = HashMap::new();
    let mut name_counts: HashMap<String, usize> = HashMap::new();

    for item in items {
        let Some(data_url) = read_local_icon_for_manifest(&item.manifest) else {
            continue;
        };
        if let Some(id) = item
            .id
            .as_deref()
            .map(|s| clean_text(s, MAX_ID_LENGTH))
            .filter(|s| !s.is_empty() && !s.starts_with("name:"))
        {
            *id_counts.entry(id).or_insert(0) += 1;
        }
        let name = clean_text(&item.name, MAX_NAME_LENGTH).to_lowercase();
        if !name.is_empty() {
            *name_counts.entry(name).or_insert(0) += 1;
        }
        loaded.push((item, data_url));
    }

    let mut by_manifest: HashMap<String, String> = HashMap::new();
    let mut by_id: HashMap<String, String> = HashMap::new();
    let mut by_name: HashMap<String, String> = HashMap::new();

    for (item, data_url) in loaded {
        by_manifest.insert(item.manifest.display().to_string(), data_url.clone());
        if let Some(id) = item
            .id
            .as_deref()
            .map(|s| clean_text(s, MAX_ID_LENGTH))
            .filter(|s| id_counts.get(s) == Some(&1))
        {
            by_id.insert(id, data_url.clone());
        }
        let name = clean_text(&item.name, MAX_NAME_LENGTH).to_lowercase();
        if name_counts.get(&name) == Some(&1) {
            by_name.insert(name, data_url);
        }
    }

    serde_json::json!({
        "byManifest": by_manifest,
        "byId": by_id,
        "byName": by_name,
    })
}

pub fn page_state(app: &AppHandle, dev_items: &[DevIconMeta]) -> Value {
    let store = load(app);
    let local_icons = build_local_icons(dev_items);
    serde_json::json!({
        "pinned": store.pinned,
        "localIcons": local_icons,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pigma-plugin-dock-{name}-{}-{}",
            std::process::id(),
            TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_png(width: u32, height: u32) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(PNG_SIGNATURE);
        // IHDR
        let mut ihdr = Vec::with_capacity(13);
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
        write_chunk(&mut out, b"IHDR", &ihdr);
        // Minimal non-empty IDAT payload (structure test, not full decode)
        write_chunk(&mut out, b"IDAT", &[0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]);
        // IEND
        write_chunk(&mut out, b"IEND", &[]);
        out
    }

    fn write_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]) {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(chunk_type);
        out.extend_from_slice(data);
        out.extend_from_slice(&[0, 0, 0, 0]);
    }

    #[test]
    fn normalize_store_sanitizes_and_deduplicates() {
        let raw = serde_json::json!({
            "version": 99,
            "unknownKey": "dropped",
            "pinned": [
                {
                    "id": "123",
                    "name": "Alpha\0",
                    "iconUrl": "https://cdn.example.com/a.png",
                    "command": "run",
                    "addedAt": 1000
                },
                {
                    "id": "123",
                    "name": "Duplicate Alpha"
                },
                {
                    "id": "",
                    "name": "Beta",
                    "iconUrl": "javascript:alert(1)"
                },
                {
                    "id": "bad",
                    "name": "   "
                }
            ],
            "updatedAt": 2000
        });
        let store = normalize_store_value(&raw);
        assert_eq!(store.version, STORE_VERSION);
        assert_eq!(store.pinned.len(), 2);
        assert_eq!(store.pinned[0].id, "123");
        assert_eq!(store.pinned[0].name, "Alpha");
        assert_eq!(store.pinned[0].icon_url, "https://cdn.example.com/a.png");
        assert_eq!(store.pinned[0].command.as_deref(), Some("run"));
        assert_eq!(store.pinned[1].id, "name:Beta");
        assert_eq!(store.pinned[1].icon_url, "");
        assert_eq!(store.updated_at, 2000);
    }

    #[test]
    fn atomic_save_and_load_roundtrip() {
        let dir = temp_dir("roundtrip");
        let path = dir.join(FILE);
        let mut store = DockStore::default();
        assert!(pin_entry(&mut store, "p1", "Plugin One", Some("saved"), None, Some("https://a/1.png"), Some("apply")));
        assert!(pin_entry(&mut store, "dev:a", "Dev A", Some("dev"), Some("C:\\a\\manifest.json"), None, None));

        let saved = save_to_path(&path, &store).unwrap();
        assert!(saved.updated_at > 0);
        let files: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(files, vec![FILE]);

        let loaded = load_from_path(&path);
        assert_eq!(loaded.pinned.len(), 2);
        assert_eq!(loaded.pinned[0].id, "p1");
        assert_eq!(loaded.pinned[0].command.as_deref(), Some("apply"));
        assert_eq!(loaded.pinned[1].id, "dev:a");
        assert_eq!(loaded.pinned[1].source.as_deref(), Some("dev"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_quarantines_corrupt_json() {
        let dir = temp_dir("corrupt");
        let path = dir.join(FILE);
        fs::write(&path, "{broken json").unwrap();

        let loaded = load_from_path(&path);
        assert!(loaded.pinned.is_empty());
        assert!(!path.exists());

        let backups: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(backups.len(), 1);
        assert!(backups[0].starts_with("plugin-dock.json.corrupt-"));
        assert_eq!(fs::read_to_string(dir.join(&backups[0])).unwrap(), "{broken json");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn one_time_migration_is_read_only_and_runs_only_once() {
        let dir = temp_dir("migrate");
        let legacy = dir.join("legacy-store.json");
        let target = dir.join("pigma").join(FILE);
        let legacy_json = serde_json::json!({
            "version": 1,
            "pinned": [
                {
                    "id": "999",
                    "name": "Power-Slice",
                    "iconUrl": "",
                    "development": true,
                    "command": "slice",
                    "addedAt": 1234,
                    "lastSeenAt": 5678
                }
            ],
            "catalog": { "updatedAt": 1, "plugins": [] },
            "hidden": false,
            "exclusive": true,
            "updatedAt": 5678
        })
        .to_string();
        fs::write(&legacy, &legacy_json).unwrap();

        let migrated = load_or_migrate(&target, Some(&legacy));
        assert_eq!(migrated.pinned.len(), 1);
        assert_eq!(migrated.pinned[0].id, "999");
        assert_eq!(migrated.pinned[0].name, "Power-Slice");
        assert_eq!(migrated.pinned[0].source.as_deref(), Some("dev"));
        assert_eq!(migrated.pinned[0].command.as_deref(), Some("slice"));
        assert_eq!(fs::read_to_string(&legacy).unwrap(), legacy_json);
        assert!(target.exists());

        // Subsequent load must read Pigma's store, not re-migrate legacy
        let mut empty = DockStore::default();
        empty.pinned.clear();
        save_to_path(&target, &empty).unwrap();
        let reloaded = load_or_migrate(&target, Some(&legacy));
        assert!(reloaded.pinned.is_empty());
        assert_eq!(fs::read_to_string(&legacy).unwrap(), legacy_json);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_icon_accepts_valid_png_in_manifest_dir() {
        let dir = temp_dir("icon-ok");
        let manifest = dir.join("manifest.json");
        fs::write(&manifest, "{}").unwrap();
        fs::write(dir.join("icon.png"), make_png(128, 128)).unwrap();

        let url = read_local_icon_for_manifest(&manifest).expect("valid icon should load");
        assert!(url.starts_with("data:image/png;base64,"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_icon_rejects_oversized_file_and_dimensions() {
        let dir = temp_dir("icon-limits");
        let manifest = dir.join("manifest.json");
        fs::write(&manifest, "{}").unwrap();

        // Dimension > 2048
        fs::write(dir.join("icon.png"), make_png(2049, 128)).unwrap();
        assert!(read_local_icon_for_manifest(&manifest).is_none());

        fs::write(dir.join("icon.png"), make_png(128, 2049)).unwrap();
        assert!(read_local_icon_for_manifest(&manifest).is_none());

        // File size > 256 KiB
        let mut big = make_png(64, 64);
        big.resize(MAX_ICON_BYTES + 1, 0);
        fs::write(dir.join("icon.png"), big).unwrap();
        assert!(read_local_icon_for_manifest(&manifest).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_icon_rejects_invalid_png_and_subdirectory_only_icon() {
        let dir = temp_dir("icon-boundary");
        let manifest = dir.join("manifest.json");
        fs::write(&manifest, "{}").unwrap();

        // Subdirectory icon must NOT be read
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(dir.join("assets").join("icon.png"), make_png(64, 64)).unwrap();
        assert!(read_local_icon_for_manifest(&manifest).is_none());

        // Non-PNG bytes at icon.png must be rejected
        fs::write(dir.join("icon.png"), b"not a png file at all").unwrap();
        assert!(read_local_icon_for_manifest(&manifest).is_none());

        // Non-.json manifest path must be rejected
        let txt_manifest = dir.join("manifest.txt");
        fs::write(&txt_manifest, "{}").unwrap();
        fs::write(dir.join("icon.png"), make_png(64, 64)).unwrap();
        assert!(read_local_icon_for_manifest(&txt_manifest).is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mutations_pin_unpin_move_and_set_command() {
        let mut store = DockStore::default();
        assert!(pin_entry(&mut store, "a", "A", Some("saved"), None, None, None));
        assert!(pin_entry(&mut store, "b", "B", Some("saved"), None, None, None));
        assert!(pin_entry(&mut store, "c", "C", Some("saved"), None, None, None));

        assert!(move_entry(&mut store, "c", "up"));
        assert_eq!(store.pinned.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["a", "c", "b"]);

        assert!(move_entry(&mut store, "a", "down"));
        assert_eq!(store.pinned.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["c", "a", "b"]);

        assert!(!move_entry(&mut store, "c", "up"));
        assert!(!move_entry(&mut store, "b", "down"));

        assert!(set_entry_command(&mut store, "a", "export"));
        assert_eq!(store.pinned[1].command.as_deref(), Some("export"));

        assert!(unpin_entry(&mut store, "c"));
        assert_eq!(store.pinned.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["a", "b"]);
    }

    #[test]
    fn normalize_supports_legacy_plugin_id_and_builtin_source() {
        let raw = serde_json::json!({
            "version": 1,
            "pinned": [
                {
                    "pluginId": "figma-project-assets-image-matting",
                    "name": "图片工具箱",
                    "source": "builtin"
                },
                {
                    "plugin_id": "saved-42",
                    "name": "Figwright",
                    "redirect_icon_url": "https://cdn.example.com/figwright.png"
                }
            ]
        });
        let store = normalize_store_value(&raw);
        assert_eq!(store.pinned.len(), 2);
        assert_eq!(store.pinned[0].id, "figma-project-assets-image-matting");
        assert_eq!(store.pinned[0].source.as_deref(), Some("builtin"));
        assert_eq!(store.pinned[1].id, "saved-42");
        assert_eq!(store.pinned[1].icon_url, "https://cdn.example.com/figwright.png");
    }

    #[test]
    fn recent_community_plugin_persists_source_icon_and_command() {
        let dir = temp_dir("recent-roundtrip");
        let path = dir.join(FILE);
        let mut store = DockStore::default();
        assert!(pin_entry(
            &mut store,
            "738806869514947557",
            "Mockplus for Enterprise",
            Some("recent"),
            None,
            Some("https://www.figma.com/community/plugin/738806869514947557/icon"),
            Some("upload"),
        ));
        save_to_path(&path, &store).unwrap();

        let loaded = load_from_path(&path);
        assert_eq!(loaded.pinned.len(), 1);
        assert_eq!(loaded.pinned[0].id, "738806869514947557");
        assert_eq!(loaded.pinned[0].name, "Mockplus for Enterprise");
        assert_eq!(loaded.pinned[0].source.as_deref(), Some("recent"));
        assert_eq!(loaded.pinned[0].development, Some(false));
        assert_eq!(
            loaded.pinned[0].icon_url,
            "https://www.figma.com/community/plugin/738806869514947557/icon"
        );
        assert_eq!(loaded.pinned[0].command.as_deref(), Some("upload"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_local_icons_keeps_unique_icon_when_duplicate_entry_has_no_icon() {
        let dir1 = temp_dir("dup-icon-with");
        let dir2 = temp_dir("dup-icon-without");
        let m1 = dir1.join("manifest.json");
        let m2 = dir2.join("manifest.json");
        fs::write(&m1, "{}").unwrap();
        fs::write(&m2, "{}").unwrap();
        fs::write(dir1.join("icon.png"), make_png(64, 64)).unwrap();

        let icons = build_local_icons(&[
            DevIconMeta { manifest: m1.clone(), id: Some("dup-id".into()), name: "SameName".into() },
            DevIconMeta { manifest: m2, id: Some("dup-id".into()), name: "SameName".into() },
        ]);
        assert!(icons["byManifest"][m1.display().to_string()].as_str().is_some());
        assert!(icons["byId"]["dup-id"].as_str().is_some());
        assert!(icons["byName"]["samename"].as_str().is_some());

        let _ = fs::remove_dir_all(&dir1);
        let _ = fs::remove_dir_all(&dir2);
    }
}
