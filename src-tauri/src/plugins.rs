//! Development plugins: Figma plugins on this computer, imported from their
//! `manifest.json` like the Figma desktop app's Plugins > Development >
//! Import plugin from manifest…, which figma.com doesn't have
//!
//! The list is `plugins.json` next to `settings.json`, and Settings >
//! Plugins (`dist/settings.html`) imports, switches on and off, and removes
//! them. Enabled plugins show in Figma's own Actions panel, under Plugins &
//! widgets, like in the desktop app: marked Development, with a Development
//! filter that lists only them and Import from manifest…, and Remove in
//! their … menu. `PAGE_JS` draws them there and reports clicks by opening
//! `SIGNAL_HOST` links, which `on_signal` handles. It also puts them, and
//! the plugins and widgets saved to the user's Figma account, in the
//! editor's left rail
//!
//! Figma's web editor offers its plugin API on the page as `window.figma`,
//! for the developer console, in files the user can edit. `RUNNER_JS` runs
//! the plugin's `main` against it, with `__html__` and `__uiFiles__` from
//! its `ui`, so `figma.showUI` and messages to and from the UI work as in
//! the desktop app. Unlike there, the code isn't sandboxed: it runs with
//! the page's own access, which Settings says. The files are read on every
//! run, so a rebuilt plugin runs its new code

use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Url, Webview, Window};
use tauri_plugin_opener::OpenerExt;
use tungstenite::protocol::frame::coding::CloseCode;
use tungstenite::protocol::CloseFrame;
use tungstenite::Message;

const FILE: &str = "plugins.json";

/// An imported plugin, as kept in `plugins.json`
#[derive(Clone, Deserialize, Serialize)]
struct Entry {
    /// Its `manifest.json`
    manifest: PathBuf,
    enabled: bool,
}

/// What a manifest says, with paths resolved next to it
struct Manifest {
    name: String,
    id: Option<String>,
    main: PathBuf,
    ui: Ui,
    /// Editors it runs in: "figma", "figjam", "dev", "slides", "buzz"
    editor_types: Vec<String>,
    /// Its menu's commands as (text, command), submenus flattened into
    /// "Submenu › Command", and None for a separator. Empty if it has no
    /// menu
    commands: Vec<Option<(String, String)>>,
    /// Domains allowed by `networkAccess.allowedDomains` and `devAllowedDomains`
    allowed_domains: Vec<String>,
}

enum Ui {
    None,
    /// One page, the plugin's `__html__`
    Page(PathBuf),
    /// Named pages, its `__uiFiles__`
    Pages(Vec<(String, PathBuf)>),
}

/// Reads and checks the manifest at `path`
fn read_manifest(path: &Path) -> Result<Manifest, String> {
    let text = std::fs::read_to_string(path).map_err(|error| format!("无法读取 manifest.json：{error}"))?;
    let json: Value = serde_json::from_str(&text).map_err(|error| format!("manifest.json 不是有效的 JSON：{error}"))?;
    let dir = path.parent().unwrap_or(Path::new(""));
    let name = json["name"].as_str().filter(|name| !name.trim().is_empty());
    let name = name.ok_or("manifest.json 缺少 name 字段")?.trim().to_owned();
    if json["containsWidget"].as_bool() == Some(true) || json.get("widgetApi").is_some() {
        return Err("暂不支持小组件，仅支持插件".into());
    }
    let main = json["main"].as_str().ok_or("manifest.json 缺少 main 字段")?;
    let ui = match &json["ui"] {
        Value::String(page) => Ui::Page(dir.join(page)),
        Value::Object(pages) => Ui::Pages(
            pages
                .iter()
                .filter_map(|(name, page)| Some((name.clone(), dir.join(page.as_str()?))))
                .collect(),
        ),
        _ => Ui::None,
    };
    let editor_types = match json["editorType"].as_array() {
        Some(types) => types.iter().filter_map(|t| t.as_str().map(str::to_owned)).collect(),
        None => vec!["figma".to_owned()],
    };
    let mut commands = Vec::new();
    if let Some(menu) = json["menu"].as_array() {
        flatten_menu(menu, "", &mut commands);
    }
    let mut allowed_domains = Vec::new();
    for key in ["allowedDomains", "devAllowedDomains"] {
        if let Some(domains) = json["networkAccess"][key].as_array() {
            for domain in domains.iter().filter_map(Value::as_str) {
                let trimmed = domain.trim();
                if !trimmed.is_empty() && !allowed_domains.iter().any(|d| d == trimmed) {
                    allowed_domains.push(trimmed.to_owned());
                }
            }
        }
    }
    Ok(Manifest {
        name,
        id: json["id"].as_str().map(str::to_owned),
        main: dir.join(main),
        ui,
        editor_types,
        commands,
        allowed_domains,
    })
}

fn flatten_menu(menu: &[Value], prefix: &str, commands: &mut Vec<Option<(String, String)>>) {
    for item in menu {
        if item["separator"].as_bool() == Some(true) {
            commands.push(None);
            continue;
        }
        let Some(name) = item["name"].as_str() else {
            continue;
        };
        let text = format!("{prefix}{name}");
        if let Some(submenu) = item["menu"].as_array() {
            flatten_menu(submenu, &format!("{text} › "), commands);
        } else if let Some(command) = item["command"].as_str() {
            commands.push(Some((text, command.to_owned())));
        }
    }
}

/// Why a readable manifest's plugin can't run yet, if it can't
fn problem(manifest: &Manifest) -> Option<String> {
    let file = |path: &Path| path.file_name().map_or_else(String::new, |name| name.to_string_lossy().into_owned());
    if !manifest.main.is_file() {
        return Some(format!("找不到 {}。请先构建该插件。", file(&manifest.main)));
    }
    let pages = match &manifest.ui {
        Ui::None => vec![],
        Ui::Page(page) => vec![page],
        Ui::Pages(pages) => pages.iter().map(|(_, page)| page).collect(),
    };
    pages.into_iter().find(|page| !page.is_file()).map(|page| format!("找不到 {}", file(page)))
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join(FILE))
}

fn load(app: &AppHandle) -> Vec<Entry> {
    path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default()
}

fn save(app: &AppHandle, entries: &[Entry]) -> Result<(), String> {
    let path = path(app).ok_or("找不到配置文件夹")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, serde_json::to_string_pretty(entries).unwrap()).map_err(|e| e.to_string())?;
    push(app);
    // Settings, if open, lists them too
    if let Some(window) = app.get_webview_window(crate::settings::WINDOW) {
        let _ = window.eval("window.showPlugins?.()");
    }
    Ok(())
}

/// Origin of the links `PAGE_JS` opens to report a click
pub const SIGNAL_HOST: &str = "plugins.ligma.invalid";

struct BuiltinPlugin {
    id: &'static str,
    name: &'static str,
    code: &'static str,
    html: &'static str,
}

const BUILTIN_PLUGINS: &[BuiltinPlugin] = &[
    BuiltinPlugin {
        id: "figma-project-assets-image-matting",
        name: "图片工具箱",
        code: include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/image-matting-code.js")),
        html: include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/image-matting-ui.html")),
    },
    BuiltinPlugin {
        id: "figma-project-assets-nine-slice",
        name: "Power-Slice",
        code: include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/nine-slice-code.js")),
        html: include_str!(concat!(env!("OUT_DIR"), "/pigma-image-tools/nine-slice-ui.html")),
    },
];

fn find_builtin(id: &str) -> Option<&'static BuiltinPlugin> {
    BUILTIN_PLUGINS.iter().find(|plugin| plugin.id == id)
}

/// A secret for this run of Ligma, in `PAGE_JS` and every link it opens, so
/// only that script can run or remove plugins: other frames, like plugin
/// UIs, can open links too but can't read it
fn token() -> &'static str {
    static TOKEN: OnceLock<String> = OnceLock::new();
    TOKEN.get_or_init(|| {
        use std::hash::{BuildHasher, Hasher};
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_nanos());
        (0..2)
            .map(|round| {
                let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
                hasher.write_u128(nanos + round);
                format!("{:016x}", hasher.finish())
            })
            .collect()
    })
}

/// Initialization script for Figma tabs (see `PAGE_JS`)
pub fn page_js() -> String {
    PAGE_JS.replace("__LIGMA_TOKEN__", token())
}

/// What `PAGE_JS` shows of the enabled plugins
fn page_list(app: &AppHandle) -> (Value, Vec<crate::plugin_dock::DevIconMeta>) {
    let mut dev_items = Vec::new();
    let plugins = load(app)
        .into_iter()
        .filter(|entry| entry.enabled)
        .map(|entry| {
            let plugin = describe(&entry);
            let (id, editor_types, commands) = match read_manifest(&entry.manifest) {
                Ok(manifest) => (manifest.id, manifest.editor_types, manifest.commands),
                Err(_) => (None, vec!["figma".to_owned()], vec![]),
            };
            dev_items.push(crate::plugin_dock::DevIconMeta {
                manifest: entry.manifest.clone(),
                id: id.clone(),
                name: plugin.name.clone(),
            });
            serde_json::json!({
                "id": id,
                "manifest": plugin.manifest,
                "name": plugin.name,
                "folder": plugin.folder,
                "editorTypes": editor_types,
                "commands": commands,
                "problem": plugin.problem,
            })
        })
        .collect();
    (Value::Array(plugins), dev_items)
}

/// The script sending `PAGE_JS` the enabled plugins, what the left rail
/// shows, which tab the Actions panel opens on, and the Plugin Dock state
fn page_update(app: &AppHandle) -> String {
    let (list, dev_items) = page_list(app);
    let settings = crate::settings::current(app);
    let rail = serde_json::json!({ "plugins": settings.rail_plugins, "widgets": settings.rail_widgets });
    let plugins_tab = settings.actions_plugins_tab;
    let dock = crate::plugin_dock::page_state(app, &dev_items);
    format!("window.__ligmaDevPlugins?.set({list}, {rail}, {plugins_tab}, {dock})")
}

/// Sends them to Figma tab `webview`
pub fn push_to(webview: &Webview) {
    let _ = webview.eval(page_update(webview.app_handle()));
}

/// Sends them to every loaded Figma tab
pub fn push(app: &AppHandle) {
    let script = page_update(app);
    for webview in crate::tabs::scriptable_tabs(app) {
        let _ = webview.eval(&script);
    }
}

/// A click in the Actions panel, from `PAGE_JS` in tab `tab`:
/// `/run?manifest=…&command=…`, `/remove?manifest=…` or `/import`
pub fn on_signal(app: &AppHandle, tab: u32, url: &Url) {
    let param = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    if param("token").as_deref() != Some(token()) {
        return;
    }
    let manifest = param("manifest").map(PathBuf::from);
    match url.path() {
        "/run" => {
            let known = load(app).into_iter().any(|entry| entry.enabled && Some(&entry.manifest) == manifest.as_ref());
            if let (true, Some(manifest)) = (known, manifest) {
                run(app, tab, &manifest, param("command").filter(|command| !command.is_empty()));
            }
        }
        "/run-builtin" => {
            if let Some(id) = param("id") {
                if let Some(builtin) = find_builtin(&id) {
                    run_builtin(
                        app,
                        tab,
                        builtin.id,
                        builtin.name,
                        builtin.code,
                        builtin.html,
                        param("command").filter(|command| !command.is_empty()),
                    );
                }
            }
        }
        "/remove" => {
            let mut entries = load(app);
            entries.retain(|entry| Some(&entry.manifest) != manifest.as_ref());
            if let Err(error) = save(app, &entries) {
                log::error!("Couldn't remove plugin: {error}");
            }
        }
        "/import" => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let Some(window) = crate::tabs::focused_window(&app) else {
                    return;
                };
                if let Err(error) = import(&app, &window).await {
                    crate::prompt::show(&app, "无法导入插件", error, &["确定"], |_| {});
                }
            });
        }
        "/ws-open" => {
            if let (Some(id), Some(ws_url)) = (param("id"), param("url")) {
                ws_open(app, tab, id, ws_url);
            }
        }
        "/ws-poll" => {
            ws_poll(app, tab);
        }
        "/ws-close" => {
            if let Some(id) = param("id") {
                let code = param("code").and_then(|c| c.parse::<u16>().ok());
                let reason = param("reason").unwrap_or_default();
                ws_close(tab, &id, code, reason);
            }
        }
        "/ws-close-all" => {
            close_tab_ws(tab);
        }
        "/dock-pin" => {
            let Some(id) = param("id").filter(|s| !s.trim().is_empty()) else {
                return;
            };
            let Some(name) = param("name").filter(|s| !s.trim().is_empty()) else {
                return;
            };
            let mut store = crate::plugin_dock::load(app);
            if crate::plugin_dock::pin_entry(
                &mut store,
                &id,
                &name,
                param("source").as_deref(),
                param("manifest").as_deref(),
                param("iconUrl").as_deref(),
                param("command").as_deref(),
            ) {
                if let Err(error) = crate::plugin_dock::save(app, &store) {
                    log::error!("Couldn't pin plugin in dock: {error}");
                } else {
                    push(app);
                }
            }
        }
        "/dock-unpin" => {
            let Some(id) = param("id").filter(|s| !s.trim().is_empty()) else {
                return;
            };
            let mut store = crate::plugin_dock::load(app);
            if crate::plugin_dock::unpin_entry(&mut store, &id) {
                if let Err(error) = crate::plugin_dock::save(app, &store) {
                    log::error!("Couldn't unpin plugin in dock: {error}");
                } else {
                    push(app);
                }
            }
        }
        "/dock-move" => {
            let (Some(id), Some(dir)) = (param("id"), param("dir")) else {
                return;
            };
            let mut store = crate::plugin_dock::load(app);
            if crate::plugin_dock::move_entry(&mut store, &id, &dir) {
                if let Err(error) = crate::plugin_dock::save(app, &store) {
                    log::error!("Couldn't reorder plugin dock: {error}");
                } else {
                    push(app);
                }
            }
        }
        "/dock-command" => {
            let Some(id) = param("id").filter(|s| !s.trim().is_empty()) else {
                return;
            };
            let command = param("command").unwrap_or_default();
            let mut store = crate::plugin_dock::load(app);
            if crate::plugin_dock::set_entry_command(&mut store, &id, &command) {
                if let Err(error) = crate::plugin_dock::save(app, &store) {
                    log::error!("Couldn't update plugin dock command: {error}");
                } else {
                    push(app);
                }
            }
        }
        "/dock-refresh" => {
            push(app);
        }
        _ => {}
    }
}

enum WsOutgoing {
    Text(String),
    Binary(Vec<u8>),
    Close(Option<u16>, String),
}

struct WsConn {
    tx: mpsc::Sender<WsOutgoing>,
    stop: Arc<AtomicBool>,
}

fn ws_sockets() -> &'static Mutex<HashMap<(u32, String), WsConn>> {
    static SOCKETS: OnceLock<Mutex<HashMap<(u32, String), WsConn>>> = OnceLock::new();
    SOCKETS.get_or_init(Mutex::default)
}

fn active_domains() -> &'static Mutex<HashMap<u32, Vec<String>>> {
    static DOMAINS: OnceLock<Mutex<HashMap<u32, Vec<String>>>> = OnceLock::new();
    DOMAINS.get_or_init(Mutex::default)
}

/// Closes all bridged dev-plugin WebSockets owned by `tab`
pub fn close_tab_ws(tab: u32) {
    active_domains().lock().unwrap().remove(&tab);
    let mut sockets = ws_sockets().lock().unwrap();
    let keys: Vec<_> = sockets.keys().filter(|(t, _)| *t == tab).cloned().collect();
    for key in keys {
        if let Some(conn) = sockets.remove(&key) {
            conn.stop.store(true, Ordering::Relaxed);
            let _ = conn.tx.send(WsOutgoing::Close(Some(1000), String::new()));
        }
    }
}

fn ws_allowed_for_url(allowed: &[String], url: &Url) -> bool {
    if !matches!(url.scheme(), "ws" | "wss") {
        return false;
    }
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };
    let port = url.port_or_known_default();
    for entry in allowed {
        let pattern = entry.trim();
        if pattern.is_empty() || pattern.eq_ignore_ascii_case("none") {
            continue;
        }
        if pattern == "*" {
            return true;
        }
        let normalized = if pattern.contains("://") {
            pattern.to_owned()
        } else {
            format!("http://{pattern}")
        };
        let Ok(parsed) = Url::parse(&normalized) else {
            continue;
        };
        let Some(pat_host) = parsed.host_str().map(str::to_ascii_lowercase) else {
            continue;
        };
        let host_match = if let Some(suffix) = pat_host.strip_prefix("*.") {
            host == suffix || host.ends_with(&format!(".{suffix}"))
        } else {
            host == pat_host
        };
        if !host_match {
            continue;
        }
        if parsed.port().is_some() && parsed.port() != port {
            continue;
        }
        return true;
    }
    false
}

fn deliver_ws(app: &AppHandle, tab: u32, payload: Value) {
    if let Some(webview) = crate::tabs::scriptable(app, tab) {
        let script = format!("window.__pigmaWsDeliver?.({})", payload);
        let _ = webview.eval(script);
    }
}

fn ws_open(app: &AppHandle, tab: u32, id: String, raw_url: String) {
    let parsed = match Url::parse(&raw_url) {
        Ok(url) => url,
        Err(_) => {
            deliver_ws(app, tab, serde_json::json!({ "id": id, "type": "error" }));
            deliver_ws(app, tab, serde_json::json!({ "id": id, "type": "close", "code": 1006, "reason": "invalid url" }));
            return;
        }
    };
    let allowed = active_domains().lock().unwrap().get(&tab).cloned().unwrap_or_default();
    if !ws_allowed_for_url(&allowed, &parsed) {
        deliver_ws(app, tab, serde_json::json!({ "id": id, "type": "error" }));
        deliver_ws(app, tab, serde_json::json!({ "id": id, "type": "close", "code": 1008, "reason": "blocked by networkAccess" }));
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let host = match parsed.host_str() {
            Some(h) => h.to_owned(),
            None => {
                deliver_ws(&app, tab, serde_json::json!({ "id": id, "type": "error" }));
                deliver_ws(&app, tab, serde_json::json!({ "id": id, "type": "close", "code": 1006, "reason": "" }));
                return;
            }
        };
        let port = parsed.port_or_known_default().unwrap_or(80);
        let addrs: Vec<SocketAddr> = (host.as_str(), port)
            .to_socket_addrs()
            .map(|iter| iter.collect())
            .unwrap_or_default();
        let Some(stream) = addrs
            .into_iter()
            .find_map(|addr| TcpStream::connect_timeout(&addr, Duration::from_secs(3)).ok())
        else {
            deliver_ws(&app, tab, serde_json::json!({ "id": id, "type": "error" }));
            deliver_ws(&app, tab, serde_json::json!({ "id": id, "type": "close", "code": 1006, "reason": "" }));
            return;
        };
        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
        let Ok((mut socket, _)) = tungstenite::client(parsed.as_str(), stream) else {
            deliver_ws(&app, tab, serde_json::json!({ "id": id, "type": "error" }));
            deliver_ws(&app, tab, serde_json::json!({ "id": id, "type": "close", "code": 1006, "reason": "" }));
            return;
        };
        let _ = socket.get_ref().set_read_timeout(Some(Duration::from_millis(25)));
        let (tx, rx) = mpsc::channel::<WsOutgoing>();
        let stop = Arc::new(AtomicBool::new(false));
        let key = (tab, id.clone());
        ws_sockets().lock().unwrap().insert(key.clone(), WsConn { tx, stop: Arc::clone(&stop) });
        deliver_ws(&app, tab, serde_json::json!({ "id": id, "type": "open" }));

        let mut close_code: u16 = 1006;
        let mut close_reason = String::new();
        while !stop.load(Ordering::Relaxed) {
            let mut client_closed = false;
            while let Ok(out) = rx.try_recv() {
                match out {
                    WsOutgoing::Text(text) => {
                        if socket.send(Message::text(text)).is_err() {
                            stop.store(true, Ordering::Relaxed);
                            break;
                        }
                    }
                    WsOutgoing::Binary(bytes) => {
                        if socket.send(Message::binary(bytes)).is_err() {
                            stop.store(true, Ordering::Relaxed);
                            break;
                        }
                    }
                    WsOutgoing::Close(code, reason) => {
                        let frame = code.map(|c| CloseFrame {
                            code: CloseCode::from(c),
                            reason: reason.clone().into(),
                        });
                        let _ = socket.close(frame);
                        close_code = code.unwrap_or(1000);
                        close_reason = reason;
                        client_closed = true;
                        stop.store(true, Ordering::Relaxed);
                        break;
                    }
                }
            }
            if client_closed || stop.load(Ordering::Relaxed) {
                break;
            }
            match socket.read() {
                Ok(Message::Text(text)) => {
                    deliver_ws(
                        &app,
                        tab,
                        serde_json::json!({ "id": id, "type": "message", "binary": false, "data": text.as_str() }),
                    );
                }
                Ok(Message::Binary(bytes)) => {
                    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
                    deliver_ws(
                        &app,
                        tab,
                        serde_json::json!({ "id": id, "type": "message", "binary": true, "data": encoded }),
                    );
                }
                Ok(Message::Ping(payload)) => {
                    let _ = socket.send(Message::Pong(payload));
                }
                Ok(Message::Pong(_)) | Ok(Message::Frame(_)) => {}
                Ok(Message::Close(frame)) => {
                    if let Some(frame) = frame {
                        close_code = u16::from(frame.code);
                        close_reason = frame.reason.to_string();
                    } else {
                        close_code = 1000;
                    }
                    break;
                }
                Err(tungstenite::Error::Io(err))
                    if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
                Err(_) => {
                    deliver_ws(&app, tab, serde_json::json!({ "id": id, "type": "error" }));
                    break;
                }
            }
        }
        ws_sockets().lock().unwrap().remove(&key);
        deliver_ws(
            &app,
            tab,
            serde_json::json!({ "id": id, "type": "close", "code": close_code, "reason": close_reason }),
        );
    });
}

fn ws_poll(app: &AppHandle, tab: u32) {
    let Some(webview) = crate::tabs::scriptable(app, tab) else {
        return;
    };
    let _ = webview.eval_with_callback("JSON.stringify(window.__pigmaWsDrain?.() ?? [])", move |raw| {
        let Ok(json_str) = serde_json::from_str::<String>(&raw) else {
            return;
        };
        let Ok(items) = serde_json::from_str::<Vec<Value>>(&json_str) else {
            return;
        };
        let sockets = ws_sockets().lock().unwrap();
        for item in items {
            let Some(id) = item["id"].as_str() else {
                continue;
            };
            let Some(conn) = sockets.get(&(tab, id.to_owned())) else {
                continue;
            };
            let binary = item["binary"].as_bool().unwrap_or(false);
            let Some(data) = item["data"].as_str() else {
                continue;
            };
            if binary {
                if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) {
                    let _ = conn.tx.send(WsOutgoing::Binary(bytes));
                }
            } else {
                let _ = conn.tx.send(WsOutgoing::Text(data.to_owned()));
            }
        }
    });
}

fn ws_close(tab: u32, id: &str, code: Option<u16>, reason: String) {
    let sockets = ws_sockets().lock().unwrap();
    if let Some(conn) = sockets.get(&(tab, id.to_owned())) {
        let _ = conn.tx.send(WsOutgoing::Close(code, reason));
    }
}

/// The script that runs a plugin, from `RUNNER_JS`, its code and what it's
/// given
fn script(manifest: &Manifest, command: Option<String>) -> Result<String, String> {
    let read = |path: &Path| {
        std::fs::read_to_string(path).map_err(|error| format!("无法读取 {}：{error}", path.display()))
    };
    let code = read(&manifest.main)?;
    let (html, ui_files) = match &manifest.ui {
        Ui::None => (Value::Null, Value::Null),
        Ui::Page(page) => (Value::String(read(page)?), Value::Null),
        Ui::Pages(pages) => {
            let mut files = serde_json::Map::new();
            for (name, page) in pages {
                files.insert(name.clone(), Value::String(read(page)?));
            }
            (Value::Null, Value::Object(files))
        }
    };
    let spec = serde_json::json!({
        "name": manifest.name,
        // Keeps each plugin's `figma.clientStorage` apart
        "storage": manifest.id.clone().unwrap_or_else(|| manifest.name.clone()),
        "editorTypes": manifest.editor_types,
        "command": command.unwrap_or_default(),
        "html": html,
        "uiFiles": ui_files,
        "wsEnabled": !manifest.allowed_domains.is_empty(),
        "wsToken": token(),
    });
    // The code goes in as written, not through `eval`, which Figma's
    // content security policy may block. A new line ends a last `//`
    // comment
    let runner = RUNNER_JS.replace("__FIND_HOST__", FIND_HOST_JS);
    Ok(format!(
        "({runner})({spec}, function (figma, __html__, __uiFiles__, setTimeout, setInterval, clearTimeout, clearInterval) {{\n{code}\n}})"
    ))
}

fn eval_plugin(app: &AppHandle, tab: u32, name: &str, script: String) {
    let Some(webview) = crate::tabs::scriptable(app, tab) else {
        return;
    };
    let (handle, name_owned) = (app.clone(), name.to_owned());
    let result = webview.eval_with_callback(script, move |result| {
        let message = match serde_json::from_str::<Value>(&result).ok().as_ref().and_then(Value::as_str) {
            Some("ok") => return,
            Some("unavailable") => "插件仅可在已加载且可编辑的文件中运行，且不能与其他插件同时运行",
            Some("reload") => "此标签页中的 Figma 插件连接已关闭。请重新加载标签页（右键点击标签页后选择“重新加载”）再试。",
            // A syntax error stops the whole script, so nothing comes back
            _ => "无法加载插件代码。请检查 manifest.json 中的 main 是否指向已构建的 JavaScript 文件。",
        };
        fail(&handle, &name_owned, message);
    });
    if let Err(error) = result {
        log::error!("Couldn't run plugin {name}: {error}");
    }
}

/// Runs the plugin at `manifest` in tab `tab`, with menu command `command`
fn run(app: &AppHandle, tab: u32, manifest_path: &Path, command: Option<String>) {
    let manifest = match read_manifest(manifest_path) {
        Ok(manifest) => manifest,
        Err(error) => return fail(app, "此插件", &error),
    };
    if let Some(problem) = problem(&manifest) {
        return fail(app, &manifest.name, &problem);
    }
    let script = match script(&manifest, command) {
        Ok(script) => script,
        Err(error) => return fail(app, &manifest.name, &error),
    };
    close_tab_ws(tab);
    if !manifest.allowed_domains.is_empty() {
        active_domains().lock().unwrap().insert(tab, manifest.allowed_domains.clone());
    }
    eval_plugin(app, tab, &manifest.name, script);
}

/// Runs a built-in plugin bundled with Pigma, preferring an enabled local dev
/// plugin with the same manifest `id` when present so developers can test edits
/// without rebuilding Pigma.
pub fn run_builtin(
    app: &AppHandle,
    tab: u32,
    id: &str,
    name: &str,
    code: &str,
    html: &str,
    command: Option<String>,
) {
    if let Some(entry) = load(app).into_iter().find(|entry| {
        entry.enabled
            && read_manifest(&entry.manifest).ok().is_some_and(|manifest| {
                manifest.id.as_deref() == Some(id) && problem(&manifest).is_none()
            })
    }) {
        run(app, tab, &entry.manifest, command);
        return;
    }
    if code.trim().is_empty() || html.trim().is_empty() || code.contains("pigma-image-tools stub:") {
        fail(app, name, "内置插件产物未打包，请先运行 prepare-image-tools.mjs 再编译 Pigma。");
        return;
    }
    let spec = serde_json::json!({
        "name": name,
        "storage": id,
        "editorTypes": ["figma"],
        "command": command.unwrap_or_default(),
        "html": html,
        "uiFiles": Value::Null,
    });
    let runner = RUNNER_JS.replace("__FIND_HOST__", FIND_HOST_JS);
    let script = format!(
        "({runner})({spec}, function (figma, __html__, __uiFiles__, setTimeout, setInterval, clearTimeout, clearInterval) {{\n{code}\n}})"
    );
    eval_plugin(app, tab, name, script);
}

fn fail(app: &AppHandle, name: &str, message: &str) {
    log::warn!("Plugin {name} didn't run: {message}");
    crate::prompt::show(app, &format!("无法运行 {name}"), message, &["确定"], |_| {});
}

/// Finds Figma's own code that closes the console plugin API and makes a
/// new one, by text in its modules, as `{ isConsole, close, reset }`, or
/// null. Pages keep it in `window.__ligmaPluginHost`
pub const FIND_HOST_JS: &str = r#"() => {
  const chunks = globalThis.rspackChunk_figma_web_bundler ?? globalThis.webpackChunk_figma_web_bundler;
  let require;
  try {
    chunks?.push([[Symbol("ligma")], {}, (r) => { require = r; }]);
  } catch {}
  if (!require?.m) return null;
  const id = Object.keys(require.m).find((id) => String(require.m[id]).includes("Did not close the previous plugin"));
  if (id == null) return null;
  const fns = Object.values(require(id)).filter((v) => typeof v === "function");
  const text = (fn) => Function.prototype.toString.call(fn);
  const host = {
    isConsole: fns.find((fn) => /^function \w*\(\)\{return \w+\?\.type==="global"\}$/.test(text(fn))),
    close: fns.find((fn) => text(fn).includes("closePluginFunc") && text(fn).includes('"global"===')),
    reset: fns.find((fn) => text(fn).includes("resetGlobalPluginAPI?.(")),
  };
  return host.isConsole && host.close && host.reset ? host : null;
}"#;

/// Runs a plugin's code against Figma's console plugin API, `window.figma`,
/// and returns "ok", "unavailable" (no API: the file can't be edited, isn't
/// loaded, or another plugin is running) or "reload" (the API was closed
/// and can't be had again)
///
/// The API lasts until a plugin closes it, and closing the plugin window's
/// X closes it for good, so each run starts on a new one: Figma's own code
/// closes the old one and makes another, as it does after a plugin from its
/// menu ends. Ligma finds that code by text in Figma's modules, and without
/// it falls back on the API as it is. While a plugin from Figma's menu is
/// open, `window.figma` is instead a stand-in for debugging that plugin
/// (Figma's "CONSOLE_SHIM", which refuses `figma.ui.onmessage`), so that
/// plugin is closed first, as Figma does when another plugin starts
///
/// The plugin gets the API with `figma.command`, the `run` and `close`
/// events, `closePlugin`, its own `clientStorage` and timers that stop when
/// it closes. `showUI` titles the window with the plugin's name
const RUNNER_JS: &str = r#"(spec, main) => {
  const host = window.__ligmaPluginHost ??= (__FIND_HOST__)();
  const alive = (api) => {
    try {
      return api != null && api.currentPage != null;
    } catch {
      return false;
    }
  };
  // A new API, unless a plugin from Figma's menu holds it
  const renew = () => {
    if (!host?.isConsole()) return;
    host.close();
    host.reset();
  };

  // The stand-in for a running plugin from Figma's menu
  const isStandIn = (api) => {
    try {
      api.ui.onmessage;
      return false;
    } catch (error) {
      return /developer tools console/.test(error?.message ?? "");
    }
  };

  const begin = (api) => {
  const PRODUCTS = { figma: "Figma Design", figjam: "FigJam", dev: "Dev Mode", slides: "Figma Slides", buzz: "Figma Buzz" };
  if (!spec.editorTypes.includes(api.editorType)) {
    api.notify(`${spec.name} 不支持在 ${PRODUCTS[api.editorType] ?? api.editorType} 中运行`, { error: true });
    return "ok";
  }

  const handlers = {
    run: new Set(),
    close: new Set(),
    selectionchange: new Set(),
    currentpagechange: new Set(),
  };
  const forwarded = [];
  const timers = new Set();
  let closed = false;
  let watch;
  let eventTimer = null;
  let nativeBridged = false;
  let lastPageId = null;
  let lastSelectionKey = "";
  const readState = () => {
    const page = api.currentPage;
    const pageId = page?.id ?? null;
    const selection = page?.selection;
    const selectionKey = Array.isArray(selection) ? selection.map((node) => node?.id ?? "").join(",") : "";
    return { pageId, selectionKey };
  };
  const dispatch = (type) => {
    for (const handler of [...handlers[type]]) {
      try {
        handler();
      } catch (error) {
        console.error(error);
      }
    }
  };
  const stopEventSync = () => {
    if (eventTimer != null) {
      clearInterval(eventTimer);
      eventTimer = null;
    }
  };
  // Figma's console plugin API does not reliably emit selectionchange or
  // currentpagechange, so bridge native events and fall back to lightweight
  // polling while deduplicating via the latest observed page and selection keys
  const syncEvents = () => {
    if (closed || !alive(api)) return;
    let pageId;
    let selectionKey;
    try {
      ({ pageId, selectionKey } = readState());
    } catch {
      return;
    }
    const pageChanged = pageId !== lastPageId;
    const selectionChanged = selectionKey !== lastSelectionKey;
    if (!pageChanged && !selectionChanged) return;
    lastPageId = pageId;
    lastSelectionKey = selectionKey;
    if (pageChanged && handlers.currentpagechange.size > 0) dispatch("currentpagechange");
    if (!closed && selectionChanged && handlers.selectionchange.size > 0) dispatch("selectionchange");
    if (handlers.selectionchange.size === 0 && handlers.currentpagechange.size === 0) stopEventSync();
  };
  const ensureEventSync = () => {
    const needed = handlers.selectionchange.size > 0 || handlers.currentpagechange.size > 0;
    if (!needed) {
      stopEventSync();
      return;
    }
    if (eventTimer == null) {
      try {
        ({ pageId: lastPageId, selectionKey: lastSelectionKey } = readState());
      } catch {}
      eventTimer = setInterval(syncEvents, 150);
    }
    if (!nativeBridged) {
      nativeBridged = true;
      for (const type of ["selectionchange", "currentpagechange"]) {
        try {
          api.on(type, syncEvents);
          forwarded.push([type, syncEvents]);
        } catch {}
      }
    }
  };
  const wsSignal = (action, params = {}) => {
    const url = `https://plugins.ligma.invalid/${action}?` + new URLSearchParams({ token: spec.wsToken || "", ...params });
    if (navigator.userAgent.includes("Mac")) {
      const frame = document.createElement("iframe");
      frame.style.display = "none";
      frame.src = url;
      document.documentElement.appendChild(frame);
      setTimeout(() => frame.remove(), 1000);
    } else {
      window.open(url, "_blank");
    }
  };
  let wsOutbox = [];
  let wsPollScheduled = false;
  let pluginOnMessage = null;
  const uiListenerMap = new Map();
  const handleWsFromUi = (msg) => {
    if (!spec.wsEnabled || closed) return;
    if (msg.op === "open" && msg.id && msg.url) {
      wsSignal("ws-open", { id: String(msg.id), url: String(msg.url) });
    } else if (msg.op === "send" && msg.id) {
      wsOutbox.push({ id: String(msg.id), binary: !!msg.binary, data: String(msg.data ?? "") });
      if (!wsPollScheduled) {
        wsPollScheduled = true;
        wsSignal("ws-poll");
      }
    } else if (msg.op === "close" && msg.id) {
      const params = { id: String(msg.id) };
      if (msg.code != null) params.code = String(msg.code);
      if (msg.reason) params.reason = String(msg.reason);
      wsSignal("ws-close", params);
    }
  };
  const wsDrain = () => {
    const items = wsOutbox;
    wsOutbox = [];
    wsPollScheduled = false;
    return items;
  };
  const wsDeliver = (msg) => {
    if (closed) return;
    try { api.ui.postMessage({ __pigmaWs: true, ...msg }); } catch {}
  };
  const dispatchUiMessage = (msg, props) => {
    if (msg && typeof msg === "object" && msg.__pigmaWs === true) {
      handleWsFromUi(msg);
      return;
    }
    if (typeof pluginOnMessage === "function") pluginOnMessage(msg, props);
  };
  if (spec.wsEnabled) {
    window.__pigmaWsDrain = wsDrain;
    window.__pigmaWsDeliver = wsDeliver;
    try { api.ui.onmessage = dispatchUiMessage; } catch {}
  }
  const injectWsShim = (html) => {
    if (!spec.wsEnabled || typeof html !== "string") return html;
    const shim = `<script>(function(){
const NativeWS=globalThis.WebSocket;
const sockets=new Map();
let seq=0;
const toB64=(buf)=>{
  const bytes=buf instanceof Uint8Array?buf:new Uint8Array(buf);
  let bin="";
  for(let i=0;i<bytes.length;i+=0x8000)bin+=String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000));
  return btoa(bin);
};
const fromB64=(b64)=>{
  const bin=atob(b64);
  const bytes=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
  return bytes.buffer;
};
const emit=(ws,type,ev)=>{
  const fn=ws["on"+type];
  if(typeof fn==="function"){try{fn.call(ws,ev);}catch(e){console.error(e);}}
  const set=ws._l.get(type);
  if(set){for(const h of [...set]){try{h.call(ws,ev);}catch(e){console.error(e);}}}
};
window.addEventListener("message",(event)=>{
  const msg=event.data&&event.data.pluginMessage;
  if(!msg||msg.__pigmaWs!==true)return;
  event.stopImmediatePropagation();
  const ws=sockets.get(msg.id);
  if(!ws)return;
  if(msg.type==="open"){
    ws.readyState=1;
    emit(ws,"open",new Event("open"));
  }else if(msg.type==="message"){
    let data=msg.data;
    if(msg.binary){
      const ab=fromB64(msg.data);
      data=ws.binaryType==="blob"?new Blob([ab]):ab;
    }
    emit(ws,"message",new MessageEvent("message",{data}));
  }else if(msg.type==="error"){
    emit(ws,"error",new Event("error"));
  }else if(msg.type==="close"){
    sockets.delete(msg.id);
    ws.readyState=3;
    const code=typeof msg.code==="number"?msg.code:1006;
    const reason=typeof msg.reason==="string"?msg.reason:"";
    emit(ws,"close",new CloseEvent("close",{code,reason,wasClean:code===1000}));
  }
},true);
class PigmaWebSocket{
  constructor(url,protocols){
    const raw=String(url);
    if(!/^ws:\\/\\//i.test(raw)&&NativeWS)return new NativeWS(url,protocols);
    this.url=raw;
    this.protocol="";
    this.extensions="";
    this.bufferedAmount=0;
    this.binaryType="blob";
    this.readyState=0;
    this.onopen=null;
    this.onmessage=null;
    this.onerror=null;
    this.onclose=null;
    this._l=new Map();
    this._id="ws-"+(++seq);
    sockets.set(this._id,this);
    parent.postMessage({pluginMessage:{__pigmaWs:true,op:"open",id:this._id,url:raw}},"*");
  }
  addEventListener(type,fn){
    if(typeof fn!=="function")return;
    let set=this._l.get(type);
    if(!set){set=new Set();this._l.set(type,set);}
    set.add(fn);
  }
  removeEventListener(type,fn){
    const set=this._l.get(type);
    if(set)set.delete(fn);
  }
  send(data){
    if(this.readyState!==1)throw new DOMException("WebSocket is not open","InvalidStateError");
    if(typeof data==="string"){
      parent.postMessage({pluginMessage:{__pigmaWs:true,op:"send",id:this._id,binary:false,data}},"*");
    }else if(data instanceof ArrayBuffer){
      parent.postMessage({pluginMessage:{__pigmaWs:true,op:"send",id:this._id,binary:true,data:toB64(data)}},"*");
    }else if(ArrayBuffer.isView(data)){
      const bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
      parent.postMessage({pluginMessage:{__pigmaWs:true,op:"send",id:this._id,binary:true,data:toB64(bytes)}},"*");
    }else if(typeof Blob!=="undefined"&&data instanceof Blob){
      data.arrayBuffer().then((ab)=>{
        if(this.readyState===1)parent.postMessage({pluginMessage:{__pigmaWs:true,op:"send",id:this._id,binary:true,data:toB64(ab)}},"*");
      });
    }else{
      parent.postMessage({pluginMessage:{__pigmaWs:true,op:"send",id:this._id,binary:false,data:String(data)}},"*");
    }
  }
  close(code,reason){
    if(this.readyState>=2)return;
    this.readyState=2;
    parent.postMessage({pluginMessage:{__pigmaWs:true,op:"close",id:this._id,code:code==null?1000:code,reason:reason==null?"":String(reason)}},"*");
  }
}
PigmaWebSocket.CONNECTING=PigmaWebSocket.prototype.CONNECTING=0;
PigmaWebSocket.OPEN=PigmaWebSocket.prototype.OPEN=1;
PigmaWebSocket.CLOSING=PigmaWebSocket.prototype.CLOSING=2;
PigmaWebSocket.CLOSED=PigmaWebSocket.prototype.CLOSED=3;
globalThis.WebSocket=PigmaWebSocket;
})();</script>`;
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + shim) : shim + html;
  };
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(watch);
    stopEventSync();
    if (spec.wsEnabled) {
      wsOutbox = [];
      wsPollScheduled = false;
      if (window.__pigmaWsDrain === wsDrain) delete window.__pigmaWsDrain;
      if (window.__pigmaWsDeliver === wsDeliver) delete window.__pigmaWsDeliver;
      wsSignal("ws-close-all");
    }
    if (window.__ligmaClosePlugin === close) delete window.__ligmaClosePlugin;
    for (const handler of handlers.close) {
      try { handler(); } catch (error) { console.error(error); }
    }
    for (const [type, handler] of forwarded) {
      try { api.off(type, handler); } catch {}
    }
    for (const [id, clear] of timers) clear(id);
    try { api.ui.close(); } catch {}
    renew();
  };
  window.__ligmaClosePlugin = close;
  // Closing the plugin's window closes the API. Its close handlers still
  // run, and its timers stop
  watch = setInterval(() => { if (!alive(api)) close(); }, 1000);

  const listen = (type, handler, once) => {
    if (type in handlers) {
      const wrapped = once ? (...args) => { handlers[type].delete(wrapped); handler(...args); } : handler;
      wrapped.original = handler;
      handlers[type].add(wrapped);
      if (type === "selectionchange" || type === "currentpagechange") ensureEventSync();
      return;
    }
    if (once) api.once(type, handler);
    else api.on(type, handler);
    forwarded.push([type, handler]);
  };
  // The console API has no `clientStorage` (it has no plugin ID). Keep
  // each plugin's in figma.com's IndexedDB instead, which clones values
  // like Figma does
  const storagePrefix = `${spec.storage}:`;
  const storage = (mode, use) =>
    new Promise((resolve, reject) => {
      const open = indexedDB.open("ligma-plugins", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("clientStorage");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const request = use(db.transaction("clientStorage", mode).objectStore("clientStorage"));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.transaction.oncomplete = () => db.close();
      };
    });
  const failed = (error) => {
    console.error(error);
    api.notify(`${spec.name}: ${error?.message ?? error}`, { error: true });
  };
  const wrappedUi = spec.wsEnabled
    ? new Proxy({}, {
        get(_, key) {
          if (key === "onmessage") return pluginOnMessage;
          if (key === "on" || key === "once") {
            return (type, handler) => {
              if (type === "message" && typeof handler === "function") {
                const wrapped = (msg, props) => {
                  if (msg && typeof msg === "object" && msg.__pigmaWs === true) return;
                  handler(msg, props);
                };
                uiListenerMap.set(handler, wrapped);
                return api.ui[key](type, wrapped);
              }
              return api.ui[key](type, handler);
            };
          }
          if (key === "off") {
            return (type, handler) => {
              if (type === "message" && uiListenerMap.has(handler)) {
                const wrapped = uiListenerMap.get(handler);
                uiListenerMap.delete(handler);
                return api.ui.off(type, wrapped);
              }
              return api.ui.off(type, handler);
            };
          }
          const value = Reflect.get(api.ui, key);
          return typeof value === "function" ? value.bind(api.ui) : value;
        },
        set(_, key, value) {
          if (key === "onmessage") {
            pluginOnMessage = typeof value === "function" ? value : null;
            api.ui.onmessage = dispatchUiMessage;
            return true;
          }
          return Reflect.set(api.ui, key, value);
        },
      })
    : null;
  const overrides = {
    __pigmaNoPluginId: true,
    command: spec.command,
    parameters: { on() {}, off() {}, once() {} },
    closePlugin(message) {
      if (message) api.notify(String(message));
      close();
    },
    showUI(html, options) {
      const result = api.showUI(injectWsShim(html), { title: spec.name, ...options });
      if (spec.wsEnabled) {
        try { api.ui.onmessage = dispatchUiMessage; } catch {}
      }
      return result;
    },
    ...(wrappedUi ? { ui: wrappedUi } : {}),
    on: (type, handler) => listen(type, handler, false),
    once: (type, handler) => listen(type, handler, true),
    off(type, handler) {
      if (type in handlers) {
        for (const wrapped of handlers[type]) {
          if (wrapped.original === handler || wrapped === handler) handlers[type].delete(wrapped);
        }
        if (type === "selectionchange" || type === "currentpagechange") ensureEventSync();
        return;
      }
      api.off(type, handler);
    },
    clientStorage: {
      getAsync: (key) => storage("readonly", (store) => store.get(storagePrefix + key)),
      setAsync: async (key, value) => {
        await storage("readwrite", (store) => store.put(value, storagePrefix + key));
      },
      deleteAsync: async (key) => {
        await storage("readwrite", (store) => store.delete(storagePrefix + key));
      },
      keysAsync: async () => {
        const keys = await storage("readonly", (store) => store.getAllKeys());
        return keys.filter((key) => String(key).startsWith(storagePrefix)).map((key) => key.slice(storagePrefix.length));
      },
    },
  };
  // Over an empty object: the API's own properties are frozen, and a proxy
  // of it would have to return them unchanged
  const figma = new Proxy({}, {
    get(_, key) {
      if (Object.hasOwn(overrides, key)) return overrides[key];
      const value = Reflect.get(api, key);
      return typeof value === "function" ? value.bind(api) : value;
    },
    set: (_, key, value) => Reflect.set(api, key, value),
    has: (_, key) => Object.hasOwn(overrides, key) || Reflect.has(api, key),
  });
  const timer = (start, clear) => (...args) => {
    const id = start(...args);
    timers.add([id, clear]);
    return id;
  };

  try {
    main(
      figma,
      spec.html ?? undefined,
      spec.uiFiles ?? undefined,
      timer(window.setTimeout.bind(window), window.clearTimeout.bind(window)),
      timer(window.setInterval.bind(window), window.clearInterval.bind(window)),
      window.clearTimeout.bind(window),
      window.clearInterval.bind(window),
    );
  } catch (error) {
    failed(error);
    close();
    return "ok";
  }
  // Like Figma: `run` comes after the code has set up its handlers
  window.setTimeout(() => {
    for (const handler of handlers.run) {
      try {
        Promise.resolve(handler({ command: spec.command, parameters: undefined })).catch(failed);
      } catch (error) {
        failed(error);
      }
    }
  });
  return "ok";
  };

  let api = window.figma;
  if (api == null) return "unavailable";
  window.__ligmaClosePlugin?.();
  if (isStandIn(api)) {
    if (!host) return "unavailable";
    // Its closing finishes later; then a new API takes its place
    (async () => {
      try {
        await host.close({});
      } catch {}
      host.reset();
      const fresh = window.figma;
      if (alive(fresh) && !isStandIn(fresh)) begin(fresh);
      else console.error(`Ligma: couldn't start ${spec.name} after closing the open plugin`);
    })();
    return "ok";
  }
  if (host) {
    renew();
    api = window.figma;
  }
  if (!alive(api)) return host ? "unavailable" : "reload";
  return begin(api);
}"#;

/// Shows the enabled plugins (sent by `push`) in Figma's Actions panel,
/// under Plugins & widgets, the way the desktop app shows development
/// plugins: each with a Development badge, its commands in a menu when it
/// has some, and Remove in its … menu. The panel's filter gets a
/// Development option that lists only them, with Import from manifest…
/// A search on All shows the ones that match first among its results,
/// where Figma lists the saved plugins that match
///
/// Figma's panel is React's, so this only adds its own nodes next to
/// Figma's and styles them with the class names Figma's rows use (taken
/// from a row on screen when there is one). The Development filter hides
/// Figma's rows and relabels the filter button with CSS, leaving Figma's
/// nodes alone. Clicks go to Ligma as `SIGNAL_HOST` links: through
/// `window.open` (`on_new_window`) on Windows and Linux, and on macOS as an iframe
/// load, which WKWebView reports to `on_navigation`
///
/// The editor's left rail hosts Pigma's manual-pin Plugin Dock: empty state
/// shows only a minimal `+` button, clicking `+` opens a search-and-pin popover
/// merging local development plugins and saved Figma plugins, clicking a pinned
/// icon runs it (remembering the default command for multi-command plugins),
/// and right-clicking offers move up, move down, choose command… and unpin
const PAGE_JS: &str = r##"(() => {
  if (location.hostname !== "www.figma.com" || window.top !== window) return;
  const TOKEN = "__LIGMA_TOKEN__";
  const signal = (action, params = {}) => {
    const url = `https://plugins.ligma.invalid/${action}?` + new URLSearchParams({ token: TOKEN, ...params });
    if (navigator.userAgent.includes("Mac")) {
      const frame = document.createElement("iframe");
      frame.style.display = "none";
      frame.src = url;
      document.documentElement.appendChild(frame);
      setTimeout(() => frame.remove(), 1000);
    } else {
      window.open(url, "_blank");
    }
  };

  let plugins = [];
  // Manual-pin Plugin Dock state and local icon data URLs from Rust
  let dockState = { pinned: [], localIcons: { byManifest: {}, byId: {}, byName: {} } };
  // What the left rail shows, from Settings
  let railShows = { plugins: true, widgets: true };
  // The Actions panel opens on Plugins & widgets, from Settings
  let pluginsTab = false;
  // The panel was open at the last render
  let actionsOpen = false;
  // The Development filter is on
  let devOnly = false;
  // The rows are among the results of a search on All
  let onAll = false;
  // Figma's own filter: 0 All, 1 Plugins, 2 Widgets
  let figmaFilter = 0;

  // Figma's class names, as seen on 2026-10-24. Rows take theirs from a
  // Figma row on screen, if there is one, in case these change
  const CLASSES = {
    row: "cx_flex--tV5oZ cx_alignCenter--1v4xl cx_bRadius5--JCLrp cx_ml8--SwsTN cx_mr8--aRua- cx_p4--Ckaol cx_flexGrow1--IRFtW cx_flexShrink1--HTMk6 cx_flexBasis0--xUinj",
    rowHover: "cx_colorBgHover--S-Hsw",
    column: "x78zum5 xdt5ytf xh8yej3",
    line: "x78zum5 x6s0dn4 x1qughib xh8yej3",
    button: "x78zum5 x6s0dn4 x1md70p1 x1iyjqo2",
    nameWrap: "x163pfp xy13l1i xw5ewwj",
    name: "xuxw1ft xb3r6kr xlyipyv",
    chevron: "xjbqb8w x1bawvfr",
    menu: "base--dropdown--fDh-M _overlayBase--_overlayBase--lIllh pointing--content--5emtR",
    option: "multilevel--option--6Kfme multilevel--optionBase--9MgmU base--_optionBase--elGk- text--ui2FontSize12--AJ7ld text--_fontBase--Qq3Bi",
    optionActive: "multilevel--optionActive--fVOZg multilevel--optionBase--9MgmU base--_optionBase--elGk- text--ui2FontSize12--AJ7ld text--_fontBase--Qq3Bi",
    optionName: "multilevel--name--XnFDS ellipsis--ellipsis--IdJAr",
    separator: "base--separator--F9VEK",
    separatorLine: "base--separatorLine--7cveq",
    filterOption: "base--option--6qoop base--_optionBase--elGk- text--ui2FontSize12--AJ7ld text--_fontBase--Qq3Bi base--checkableOption--onu9O",
    filterHover: "base--optionHover--2xcwm",
    filterLabel: "xb3r6kr xlyipyv x1lliihq",
    check: "base--check--OK8b1",
  };
  // The Actions panel's list in `root`, which holds its sections of plugins
  // (saved, suggested, from Community) and, first, Ligma's
  const actionsList = (root) =>
    root?.querySelector('[data-testid$="-extensions-section"]')?.parentElement ?? root?.querySelector('[class*="list--list"]') ?? null;
  // The list of results of a search on All, its rows Figma's menu items
  const allResults = (root) => root?.querySelector('[data-testid^="fullscreen-menu-item-"]')?.parentElement?.parentElement ?? null;
  // Figma's rows in either list
  const FIGMA_ROW = '[data-testid="extension-list-item"], button:has(> [data-testid^="fullscreen-menu-item-"])';
  const harvest = (list) => {
    const row = list.querySelector('div[data-testid="extension-list-item"]');
    const button = row?.querySelector("button");
    const name = button?.querySelector("div[aria-label]");
    if (!row || !button || !name) return;
    const tokens = row.className.split(/\s+/);
    CLASSES.row = tokens.filter((token) => !token.includes("colorBgHover")).join(" ");
    CLASSES.column = row.firstElementChild?.className || CLASSES.column;
    CLASSES.line = row.firstElementChild?.firstElementChild?.className || CLASSES.line;
    CLASSES.button = button.className;
    CLASSES.nameWrap = name.parentElement.className;
    CLASSES.name = name.className;
  };

  const ICONS = {
    plugin: '<svg class="ligma-icon" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor"><rect x=".5" y=".5" width="19" height="19" rx="4.5" stroke-dasharray="2.5 2"/><path d="M8 7 5 10l3 3M12 7l3 3-3 3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    import: '<svg class="ligma-icon ligma-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v7M5.5 7 8 9.5 10.5 7"/><path d="M3.5 9.5v2.5a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5V9.5"/></svg>',
    chevron: '<svg width="16" height="16" fill="none" viewBox="0 0 16 16"><path fill="var(--fpl-icon-color, var(--color-icon))" d="M9.768 6.768a.5.5 0 0 1 .707.707l-2.12 2.121a.5.5 0 0 1-.708 0L5.525 7.475a.5.5 0 0 1 .708-.707l1.768 1.767z"/></svg>',
    dots: '<svg width="24" height="24" fill="none" viewBox="0 0 24 24"><path fill="var(--fpl-icon-color, var(--color-icon))" fill-rule="evenodd" d="M7 11.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0m6 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0m4.5 1.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3" clip-rule="evenodd"/></svg>',
    check: '<svg width="24" height="24" fill="none" viewBox="0 0 24 24"><path fill="var(--fpl-icon-color, var(--color-icon))" d="M15.584 7.722a.5.5 0 0 1 .832.555l-5 7.5a.502.502 0 0 1-.77.076l-3-3a.5.5 0 0 1 .708-.707l2.568 2.569z"/></svg>',
  };

  const STYLE = `
    #ligma-dev-plugins { display: flex; flex-direction: column; }
    :has(> #ligma-dev-plugins.ligma-only) > :not(#ligma-dev-plugins) { display: none !important; }
    html.ligma-dev-filter #extensions-filter-dropdown-button div > span:first-child { display: none; }
    html.ligma-dev-filter #extensions-filter-dropdown-button div::before { content: "开发中"; white-space: nowrap; }
    html.ligma-dev-filter #extensions-filter-dropdown-menu [role="menuitem"][aria-checked="true"]:not([data-ligma-dev]) > svg { visibility: hidden; }
    /* Where Figma's 20px plugin icons go, with their 2px margin */
    .ligma-icon { flex: none; box-sizing: border-box; width: 20px; height: 20px; margin: 2px; color: var(--color-icon-tertiary, var(--color-text-tertiary)); }
    .ligma-icon.ligma-glyph { padding: 2px; color: var(--color-icon-secondary, var(--color-text-secondary)); }
    .ligma-text { min-width: 0; }
    .ligma-name-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .ligma-name-line > :first-child { min-width: 0; }
    .ligma-badge { flex: none; padding: 0 4px; border: 1px solid var(--color-border); border-radius: 4px; font-size: 11px; line-height: 14px; color: var(--color-text-secondary); }
    .ligma-path { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11px; line-height: 16px; color: var(--color-text-secondary); }
    .ligma-trail { flex: none; display: flex; align-items: center; }
    .ligma-kind { font-size: 11px; line-height: 16px; color: var(--color-text-tertiary); }
    .ligma-options { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 5px; background: none; }
    .ligma-options:hover { background: var(--color-bg-hover, rgba(127, 127, 127, 0.15)); }
    .ligma-row:not(:hover):not(.ligma-open):not(.ligma-selected) .ligma-options { display: none; }
    .ligma-row:hover .ligma-kind, .ligma-row.ligma-open .ligma-kind, .ligma-row.ligma-selected .ligma-kind { display: none; }
    html.ligma-selecting :is(${FIGMA_ROW})[class*="colorBgHover"] { background-color: transparent !important; }
    html.ligma-selecting [data-testid="extension-list-item"] [data-testid="extension-options-button"] { visibility: hidden; }
    .ligma-menu { position: fixed; z-index: 2147483000; max-width: 400px; }
    /* Under Figma's rail buttons, scrolling if they don't fit */
    #ligma-rail { display: flex; flex-direction: column; align-items: center; flex: 0 1 auto; min-height: 0; margin-bottom: auto; overflow-y: auto; scrollbar-width: none; }
    #ligma-rail > button { flex: none; }
    #ligma-rail .ligma-icon { width: 24px; height: 24px; margin: 0; }
    #ligma-rail button.ligma-open > div { background: var(--color-bg-hover, rgba(127, 127, 127, 0.15)); }
    #ligma-rail > button > div > * { transition: transform 120ms ease-out; }
    #ligma-rail > button:hover > div > *, #ligma-rail > button.ligma-open > div > * { transform: scale(1.08); }
    #ligma-rail > button.ligma-dock-missing { opacity: 0.45; }
    #ligma-rail > button.ligma-dock-add { color: var(--color-icon-secondary, var(--color-text-secondary)); }
    #ligma-rail > button.ligma-dock-add:hover { color: var(--color-icon, var(--color-text)); }
    @media (prefers-reduced-motion: reduce) { #ligma-rail > button > div > * { transition: none; } }
    .ligma-rail-image { display: block; width: 24px; height: 24px; border-radius: 6px; object-fit: cover; }
    .ligma-dock-letter { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 6px; font-size: 12px; font-weight: 600; line-height: 1; background: var(--color-bg-tertiary, rgba(127, 127, 127, 0.18)); color: var(--color-text, inherit); user-select: none; }
    .ligma-dock-popover { position: fixed; z-index: 2147483000; width: 280px; max-height: 420px; display: flex; flex-direction: column; border-radius: 10px; border: 1px solid var(--color-border, rgba(127, 127, 127, 0.25)); background: var(--color-bg, #2c2c2c); color: var(--color-text, #fff); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28); overflow: hidden; font-family: inherit; font-size: 12px; }
    .ligma-dock-header { display: flex; align-items: center; gap: 6px; padding: 8px 10px 6px; border-bottom: 1px solid var(--color-border, rgba(127, 127, 127, 0.18)); }
    .ligma-dock-title { flex: 1; font-weight: 600; font-size: 12px; }
    .ligma-dock-action { padding: 2px 8px; border: 1px solid var(--color-border, rgba(127, 127, 127, 0.25)); border-radius: 5px; background: transparent; color: inherit; font-size: 11px; cursor: pointer; }
    .ligma-dock-action:hover { background: var(--color-bg-hover, rgba(127, 127, 127, 0.15)); }
    .ligma-dock-search-wrap { padding: 8px 10px 6px; }
    .ligma-dock-search { width: 100%; box-sizing: border-box; height: 28px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--color-border, rgba(127, 127, 127, 0.28)); background: var(--color-bg-secondary, rgba(127, 127, 127, 0.08)); color: inherit; font-size: 12px; outline: none; }
    .ligma-dock-search:focus { border-color: var(--color-border-selected, #0d99ff); }
    .ligma-dock-list { flex: 1; min-height: 0; overflow-y: auto; padding: 0 6px 8px; display: flex; flex-direction: column; gap: 2px; }
    .ligma-dock-item { display: flex; align-items: center; gap: 8px; padding: 6px; border-radius: 6px; }
    .ligma-dock-item:hover { background: var(--color-bg-hover, rgba(127, 127, 127, 0.12)); }
    .ligma-dock-item-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .ligma-dock-item-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; }
    .ligma-dock-item-badge { font-size: 10px; color: var(--color-text-secondary, rgba(127, 127, 127, 0.85)); }
    .ligma-dock-pin-btn { flex: none; height: 24px; padding: 0 8px; border-radius: 5px; border: 1px solid var(--color-border, rgba(127, 127, 127, 0.25)); background: transparent; color: inherit; font-size: 11px; cursor: pointer; }
    .ligma-dock-pin-btn:hover { background: var(--color-bg-hover, rgba(127, 127, 127, 0.18)); }
    .ligma-dock-pin-btn.is-pinned { border-color: var(--color-bg-brand, #0d99ff); color: var(--color-bg-brand, #0d99ff); }
    .ligma-dock-empty { padding: 18px 10px; text-align: center; color: var(--color-text-secondary, rgba(127, 127, 127, 0.85)); font-size: 12px; }
    .ligma-dock-toast { position: fixed; left: 56px; bottom: 16px; z-index: 2147483001; max-width: 320px; padding: 8px 12px; border-radius: 8px; background: rgba(30, 30, 30, 0.94); color: #fff; font-size: 12px; line-height: 1.4; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3); pointer-events: none; }
    html.ligma-hide-options [data-testid="extensionOptionsDropdown"] { opacity: 0 !important; pointer-events: none !important; }
  `;

  const el = (tag, className = "", html = "") => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (html) node.innerHTML = html;
    return node;
  };
  const rowButton = (icon) => el("button", CLASSES.button, icon);

  // Which plugins run in this file's editor
  const editorTypes = () =>
    ({ design: ["figma", "dev"], file: ["figma", "dev"], board: ["figjam"], slides: ["slides"], buzz: ["buzz"] })[location.pathname.split("/")[1]] ?? [];

  // Closes the Actions panel, as Figma does when a plugin starts
  const closeActions = () => {
    const button = [...document.querySelectorAll('[aria-label="Actions"]')].find((button) => button.offsetParent);
    if (document.querySelector('[data-testid="tab-extensions"]')) button?.click();
  };

  // A menu like Figma's (the … and command menus) under `anchor`, an
  // element or a rect, or `beside` it, to its right. `items` are [text,
  // action], or null for a separator
  let menu = null;
  let menuOptions = [];
  let menuIndex = -1;
  const activate = (index) => {
    menuIndex = index;
    menuOptions.forEach((option, i) => (option.className = i === index ? CLASSES.optionActive : CLASSES.option));
  };
  const closeMenu = () => {
    menu?.remove();
    menu = null;
    menuOptions = [];
    menuIndex = -1;
    for (const node of document.querySelectorAll(".ligma-open")) node.classList.remove("ligma-open");
  };
  const openMenu = (anchor, items, owner, { alignEnd = false, byKeyboard = false, beside = false } = {}) => {
    closeMenu();
    menu = el("div", `${CLASSES.menu} ligma-menu`);
    menu.setAttribute("role", "menu");
    const list = el("div");
    // No separator first, last or after another
    items = items.filter((item, i) => item || (i > 0 && items[i - 1] && items.slice(i + 1).some(Boolean)));
    for (const item of items) {
      if (!item) {
        list.append(el("div", CLASSES.separator, `<div class="${CLASSES.separatorLine}"></div>`));
        continue;
      }
      const [text, action] = item;
      const option = el("div", CLASSES.option, `<div class="${CLASSES.optionName}"></div>`);
      option.setAttribute("role", "menuitem");
      option.firstChild.textContent = text;
      const index = menuOptions.length;
      option.addEventListener("mouseenter", () => activate(index));
      option.addEventListener("mouseleave", () => activate(-1));
      option.addEventListener("click", (e) => {
        e.stopPropagation();
        closeMenu();
        action();
      });
      list.append(option);
      menuOptions.push(option);
    }
    menu.append(list);
    document.body.append(menu);
    const at = anchor.getBoundingClientRect?.() ?? anchor;
    const size = menu.getBoundingClientRect();
    const below = at.bottom + 4 + size.height > innerHeight ? at.top - size.height - 4 : at.bottom + 4;
    const top = beside ? Math.min(at.top, innerHeight - size.height - 8) : below;
    menu.style.top = `${Math.max(8, top)}px`;
    const left = beside ? at.right + 4 : alignEnd ? at.right - size.width : at.left;
    menu.style.left = `${Math.max(8, Math.min(left, innerWidth - size.width - 8))}px`;
    owner?.classList.add("ligma-open");
    if (byKeyboard) activate(0);
  };
  // A press in the menu mustn't reach Figma or move focus out of its
  // panel, which closes it
  for (const type of ["pointerdown", "mousedown"]) {
    addEventListener(type, (e) => {
      if (!menu) return;
      if (menu.contains(e.target)) {
        e.stopPropagation();
        e.preventDefault();
      } else if (type === "pointerdown") {
        closeMenu();
      }
    }, true);
  }

  // The rows take part in Figma's keyboard selection: Figma selects its
  // first row when the panel opens, ↑ and ↓ move through the rows and
  // Enter runs the selected one. Ligma's rows come first, so they get the
  // selection first, and give it back to Figma's first row past their last
  // (Figma keeps its selection there meanwhile, its highlight hidden). ↑
  // from Figma's first row, or with nothing selected, comes back to them.
  // On All, Figma selects nothing until ↓, so ↓ past their last goes to it
  let selected = -1;
  const rows = () => [...(document.getElementById("ligma-dev-plugins")?.querySelectorAll(".ligma-row") ?? [])];
  const figmaRows = () => [...document.querySelectorAll(FIGMA_ROW)].filter((node) => node.offsetParent);
  const select = (index) => {
    selected = index;
    rows().forEach((node, i) => {
      node.classList.toggle("ligma-selected", i === index);
      node.classList.toggle(CLASSES.rowHover, i === index);
    });
    document.documentElement.classList.toggle("ligma-selecting", index >= 0);
    if (index >= 0) rows()[index]?.scrollIntoView({ block: "nearest" });
  };
  // Pointing at one of Figma's rows selects it, in Figma
  addEventListener("mouseover", (e) => {
    if (selected >= 0 && e.target.closest?.(FIGMA_ROW)) select(-1);
  }, true);

  addEventListener("keydown", (e) => {
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (menu) {
      if (e.key === "Escape") {
        stop();
        closeMenu();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        stop();
        const step = e.key === "ArrowDown" ? 1 : -1;
        activate(menuIndex < 0 ? (step > 0 ? 0 : menuOptions.length - 1) : (menuIndex + step + menuOptions.length) % menuOptions.length);
      } else if (e.key === "Enter" && menuIndex >= 0) {
        stop();
        menuOptions[menuIndex].click();
      }
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
    if (!onAll && !document.querySelector('[data-testid="tab-extensions"][aria-selected="true"]')) return;
    const mine = rows();
    if (!mine.length) return;
    if (selected >= 0) {
      const theirs = figmaRows();
      if (e.key === "ArrowDown" && selected === mine.length - 1 && !devOnly && theirs.length) {
        select(-1);
        if (theirs.some((node) => /colorBgHover/.test(node.className))) stop();
        return;
      }
      stop();
      if (e.key === "Enter") mine[selected].querySelector("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      else if (e.key === "ArrowUp") select(Math.max(0, selected - 1));
      else if (selected < mine.length - 1) select(selected + 1);
      return;
    }
    if (e.key === "ArrowUp") {
      const theirs = figmaRows();
      const at = theirs.findIndex((node) => /colorBgHover/.test(node.className));
      if (at <= 0) {
        stop();
        select(mine.length - 1);
      }
    }
  }, true);

  const run = (plugin, command) => {
    signal("run", { manifest: plugin.manifest, command: command ?? "" });
    closeActions();
  };
  const commandItems = (plugin) => (plugin.commands ?? []).map((command) => command && [command[0], () => run(plugin, command[1])]);
  const devOptions = (plugin) => [["移除", () => signal("remove", { manifest: plugin.manifest })]];

  const selectable = (node) => {
    node.addEventListener("mouseenter", () => select(rows().indexOf(node)));
    return node;
  };

  const row = (plugin) => {
    const node = selectable(el("div", `${CLASSES.row} ligma-row`));
    const column = el("div", CLASSES.column);
    const line = el("div", CLASSES.line);
    const button = rowButton(ICONS.plugin);
    const text = el("div", `${CLASSES.nameWrap} ligma-text`);
    const nameLine = el("div", "ligma-name-line");
    const name = el("div", CLASSES.name);
    name.textContent = plugin.problem ? `⚠  ${plugin.name}` : plugin.name;
    if (plugin.problem) node.title = plugin.problem;
    nameLine.append(name, Object.assign(el("span", "ligma-badge"), { textContent: "开发中" }));
    const commands = plugin.commands ?? [];
    if (commands.length) nameLine.append(el("span", CLASSES.chevron, ICONS.chevron));
    text.append(nameLine);
    if (devOnly) text.append(Object.assign(el("div", "ligma-path"), { textContent: plugin.folder, title: plugin.folder }));
    button.append(text);
    button.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!commands.length) return run(plugin);
      // From Enter (no mouse), with the first command active
      openMenu(text, commandItems(plugin), node, { byKeyboard: e.detail === 0 });
    });
    const trail = el("div", "ligma-trail");
    if (!devOnly && !onAll) trail.append(Object.assign(el("span", "ligma-kind"), { textContent: "插件" }));
    const options = el("button", "ligma-options", ICONS.dots);
    options.setAttribute("aria-label", `${plugin.name} 的更多选项`);
    options.addEventListener("click", (e) => {
      e.stopPropagation();
      openMenu(options, devOptions(plugin), node, { alignEnd: true });
    });
    trail.append(options);
    line.append(button, trail);
    column.append(line);
    node.append(column);
    return node;
  };

  const importRow = () => {
    const node = selectable(el("div", `${CLASSES.row} ligma-row`));
    const button = rowButton(ICONS.import);
    const text = el("div", CLASSES.nameWrap);
    text.append(Object.assign(el("div", CLASSES.name), { textContent: "从 manifest 导入…" }));
    button.append(text);
    button.addEventListener("click", (e) => {
      e.stopPropagation();
      signal("import");
    });
    const line = el("div", CLASSES.line);
    line.append(button);
    node.append(line);
    return node;
  };

  // The Development option in the filter's menu, while it's open
  const filterOption = () => {
    const items = document.getElementById("extensions-filter-dropdown-menu")?.firstElementChild;
    if (!items) return;
    let option = items.querySelector("[data-ligma-dev]");
    if (!option) {
      option = el("a", CLASSES.filterOption);
      option.dataset.ligmaDev = "";
      option.setAttribute("role", "menuitem");
      option.tabIndex = -1;
      option.addEventListener("mouseenter", () => option.classList.add(CLASSES.filterHover));
      option.addEventListener("mouseleave", () => option.classList.remove(CLASSES.filterHover));
      option.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        devOnly = true;
        document.getElementById("extensions-filter-dropdown-button")?.click();
        schedule();
      });
      items.append(option);
    }
    if (option.getAttribute("aria-checked") !== String(devOnly) || !option.firstChild) {
      option.setAttribute("aria-checked", String(devOnly));
      option.innerHTML = (devOnly ? ICONS.check : `<span class="${CLASSES.check}"></span>`) + `<div class="${CLASSES.filterLabel}">开发中</div>`;
    }
  };
  // Figma's own filter options turn Development off
  addEventListener("click", (e) => {
    const item = e.target.closest?.('#extensions-filter-dropdown-menu [role="menuitem"]:not([data-ligma-dev])');
    if (!item) return;
    figmaFilter = [...item.parentElement.querySelectorAll('[role="menuitem"]:not([data-ligma-dev])')].indexOf(item);
    devOnly = false;
    schedule();
  }, true);

  // Figma's own code for saved plugins, found by text in its modules like
  // `RUNNER_JS` finds its plugin host. Each piece is looked up when first
  // needed, as some load with the panels that use them. One pass over the
  // modules (some 60 ms) looks for all that are missing, at most every 5
  // seconds unless `now`, for a click
  const SIGNS = {
    store: "This API is intended only for debugging",
    runner: "runExtensionMenuAction: Expected PluginsMenuArgs",
    shortcuts: "[CustomKeyboardShortcuts] no menu action found",
    setup: "is disabled in release builds",
    // Not Figma's whole plugins menu, which builds the same submenus inline
    manifestMenu: 'return{type:"submenu",subtype:"manifest",name:',
    unsave: '"UNSAVE_EXTENSION"',
    options: '"EXTENSION_OPTIONS_DROPDOWN"',
    saves: '"manifest schema parse error"',
    livegraph: "[livegraph] userId changed after",
    views: '"SavedResources",["orgId"]',
  };
  let figmaRequire = null;
  const modules = {};
  let scanned = -Infinity;
  const figmaModule = (key, now = false) => {
    if (modules[key]) return modules[key];
    if (!now && performance.now() - scanned < 5000) return null;
    scanned = performance.now();
    if (!figmaRequire) {
      const chunks = globalThis.rspackChunk_figma_web_bundler ?? globalThis.webpackChunk_figma_web_bundler;
      try {
        chunks?.push([[Symbol("ligma")], {}, (r) => { figmaRequire = r; }]);
      } catch {}
    }
    const require = figmaRequire;
    if (!require?.m) return null;
    const missing = Object.keys(SIGNS).filter((name) => !modules[name]);
    for (const id of Object.keys(require.m)) {
      const source = String(require.m[id]);
      for (const name of missing) {
        if (modules[name] || !source.includes(SIGNS[name])) continue;
        // What the module calls `alias.name`, imported from another
        const load = source.match(/^[^(]*\([\w$]+,[\w$]+,([\w$]+)\)/)?.[1];
        const quote = (name) => name.replace(/\$/g, "\\$");
        const resolve = (alias, name) => {
          const module = load && source.match(new RegExp(`[,;\\s]${quote(alias)}=${quote(load)}\\((\\d+)\\)`))?.[1];
          return module && require(module)[name];
        };
        // What the module calls `(0,alias.name)(…)` in the part matching
        // `pattern`, with the alias and name captured in pairs
        const imported = (pattern) => {
          const match = source.match(pattern);
          if (!match) return [];
          const values = [];
          for (let i = 1; i < match.length; i += 2) values.push(resolve(match[i], match[i + 1]));
          return values;
        };
        modules[name] = { exports: require(id), source, resolve, imported };
      }
    }
    return modules[key] ?? null;
  };
  const functionText = (fn) => Function.prototype.toString.call(fn);
  // The store (not `window.store`, which is for debugging and stalls the
  // page), running a plugin and its menu, as Figma's keyboard shortcuts for
  // plugins do
  let figmaCore = null;
  const internals = () => {
    if (figmaCore) return figmaCore;
    const store = figmaModule("store")?.exports;
    const runner = figmaModule("runner");
    const manifestMenu = figmaModule("manifestMenu");
    if (!store || !runner || !manifestMenu) return null;
    const fns = (module) => Object.values(module.exports).filter((value) => typeof value === "function");
    // The Redux store, whose export Figma no longer names. `window.store`
    // has no `subscribe`, so it never matches
    const reduxStore = Object.values(store).find((value) => typeof value?.getState === "function" && typeof value.subscribe === "function");
    // Figma's shortcuts run `run(context(state, editor(), ...extra),
    // "quick-actions", action)`, set up with the app in newer builds and in
    // the shortcuts module in older ones. Newer builds also pass values
    // read from atoms, `atoms.get(atom)`
    const setup = figmaModule("setup");
    const call = setup?.source.match(
      /\(0,[\w$]+\.[\w$]+\)\(\(0,([\w$]+)\.([\w$]+)\)\([\w$]+\.getState\(\),\(0,([\w$]+)\.([\w$]+)\)\(\)((?:,[\w$]+\.[\w$]+\.get\([\w$]+\.[\w$]+\))*)\),"quick-actions",/,
    );
    let context = call && setup.resolve(call[1], call[2]);
    let editor = call && setup.resolve(call[3], call[4]);
    const extra = [...(call?.[5] ?? "").matchAll(/([\w$]+)\.([\w$]+)\.get\(([\w$]+)\.([\w$]+)\)/g)].map(([, a, b, c, d]) => [
      setup.resolve(a, b),
      setup.resolve(c, d),
    ]);
    if (!context || !editor) {
      [context, editor] = figmaModule("shortcuts")?.imported(/\(0,([\w$]+)\.([\w$]+)\)\([\w$]+,\(0,([\w$]+)\.([\w$]+)\)\(\)\)/) ?? [];
    }
    if (!reduxStore || extra.some(([atoms, atom]) => typeof atoms?.get !== "function" || atom == null)) return null;
    const core = {
      store: () => reduxStore,
      context: context && ((state, view) => context(state, view, ...extra.map(([atoms, atom]) => atoms.get(atom)))),
      editor,
      run: fns(runner).find((fn) => functionText(fn).includes("runExtensionMenuAction")),
      menuItem: fns(runner).find((fn) => functionText(fn).includes('case"run-menu-action":return{displayText:')),
      menu: fns(manifestMenu).find((fn) => functionText(fn).includes('subtype:"manifest"')),
    };
    if (Object.values(core).some((value) => typeof value !== "function")) return null;
    return (figmaCore = core);
  };

  // Which plugins go in the rail: the editor's, Dev Mode's in Dev Mode
  const railTypes = () =>
    document.body?.dataset.editorTheme === "dev-handoff" ? ["dev"] : editorTypes().filter((type) => type !== "dev");
  // The saved plugins and widgets, as the Actions panel has them: from
  // Figma's live view of what the user (and their org) saved. The store's
  // `installedPluginVersions` is older and misses newer saves, so it only
  // stands in until the view loads
  let saves = {};
  const watchSaves = (core) => {
    const [holder] = figmaModule("livegraph")?.imported(/let [\w$]+=([\w$]+)\.([\w$]+)\.get\(\);if\([\w$]+\)\{[^]{0,400}?===[\w$]+\.userId/) ?? [];
    const views = figmaModule("views")?.exports;
    const client = holder?.get?.();
    const view = views && Object.values(views).find((value) => value?._name === "SavedResources");
    if (!client || !view) return;
    const orgId = core.store().getState().currentUserOrgId ?? null;
    if (saves.client === client && saves.orgId === orgId) return;
    saves.unsubscribe?.();
    const query = view({ orgId });
    const mine = (saves = { client, orgId, data: null });
    try {
      mine.unsubscribe = client.subscribe(query.view, query.args, (result) => {
        if (saves !== mine || result?.status !== "loaded") return;
        mine.data = result.data;
        schedule();
      });
    } catch (error) {
      console.error("Ligma: couldn't watch saved plugins", error);
    }
  };
  const savedPlugins = (core, types) => {
    const state = core.store()?.getState();
    const convert = Object.values(figmaModule("saves")?.exports ?? {}).find(
      (value) => typeof value === "function" && functionText(value).includes("/community/icon"),
    );
    let saved;
    if (saves.data && convert) {
      // Figma's own conversion, into what the store has for each
      saved = [["user", saves.data.currentUser], ["org", saves.data.org]].flatMap(([source, owner]) =>
        (owner?.resourceSaves ?? []).map(({ resource }) => {
          const plugin = resource?.resourceToPluginContent?.plugin;
          if (!["plugin", "widget"].includes(resource?.resourceType) || !plugin?.viewableInEditor) return null;
          try {
            return convert(plugin, state.currentUserOrgId, state.user?.id, source, resource.communityPublishers ?? undefined);
          } catch {
            return null;
          }
        }),
      );
    } else if (state?.installedPluginVersions?.loaded) {
      saved = Object.values(state.installedPluginVersions.plugins);
    } else {
      return [];
    }
    const seen = new Set();
    return saved.filter(
      (plugin) => plugin && !seen.has(plugin.plugin_id) && seen.add(plugin.plugin_id) && (plugin.manifest?.editorType ?? ["figma"]).some((type) => types.includes(type)),
    );
  };
  const isWidget = (plugin) => !!plugin.manifest?.containsWidget;
  // Runs a menu action of a saved or recent community plugin, which Figma
  // looks for in the plugins map it was given
  const runSaved = (plugin, action) => {
    const core = internals();
    if (!core) return showDockToast(`无法运行「${plugin.name}」，请稍后重试`);
    try {
      const context = core.context(core.store().getState(), core.editor());
      const nextContext = {
        ...context,
        allSavedPlugins: { [plugin.plugin_id]: plugin, ...context.allSavedPlugins },
      };
      if (context.allPublishedPlugins && typeof context.allPublishedPlugins === "object") {
        nextContext.allPublishedPlugins = { [plugin.plugin_id]: plugin, ...context.allPublishedPlugins };
      }
      core.run(nextContext, "quick-actions", action);
    } catch (error) {
      console.error("Ligma: couldn't run plugin", error);
    }
  };
  // Puts a saved widget on the canvas, as its row in the Actions panel does
  // Figma fetches the widget's details first if it hasn't yet
  const insertWidget = async (core, widget) => {
    const store = core.store();
    const fetched = () => store.getState().publishedWidgets?.[widget.plugin_id];
    if (!fetched()) {
      const [fetch] = figmaModule("saves", true)?.imported(/\(0,([\w$]+)\.([\w$]+)\)\(\{widgetIds:/) ?? [];
      if (fetch) store.dispatch(fetch({ widgetIds: [widget.plugin_id] }));
      if (!(await until(fetched, 5000))) return console.error("Ligma: couldn't insert widget");
    }
    runSaved(widget, { type: "insert-installed-widget", pluginId: widget.plugin_id });
  };
  // A saved plugin's menu as [text, action] items, or null if it has none
  const savedCommands = (core, plugin) => {
    if (!plugin.manifest?.menu?.length) return null;
    const flatten = (items, prefix = "") =>
      items.flatMap((item) =>
        item.separator ? [null]
        : item.header ? []
        : item.children ? flatten(item.children, `${prefix}${item.displayText} › `)
        : [[prefix + item.displayText, item.callback]],
      );
    return flatten(core.menu(plugin.manifest.menu, plugin).map((item) => core.menuItem(item, ({ menuAction }) => () => runSaved(plugin, menuAction))));
  };
  // Running a saved or recent plugin without a menu, as its row in the Actions
  // panel does (plugins with parameters ask for them there)
  const savedAction = (core, plugin, command = "") => {
    const { parameters, parameterOnly } = plugin.manifest ?? {};
    const built = core?.menu?.([{ name: plugin.name, command: command || "", parameters, parameterOnly }], plugin);
    return built?.[0]?.menuAction ?? { type: "run-menu-action", pluginId: plugin.plugin_id, command: command || "" };
  };
  const removeSaved = (plugin) => {
    const unsave = figmaModule("unsave", true);
    const action = unsave && Object.values(unsave.exports).find((value) => value?.matches?.({ type: "UNSAVE_EXTENSION" }));
    if (!action) return console.error("Ligma: couldn't remove plugin");
    internals().store().dispatch(action({ id: plugin.plugin_id, resourceType: isWidget(plugin) ? "widget" : "plugin", source: "inserts_modal" }));
  };

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // A press, the way Figma's menus take one: all at once, it closes the
  // menu without choosing
  const press = async (node) => {
    const at = node.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, button: 0, clientX: at.x + 4, clientY: at.y + 4, pointerId: 1, pointerType: "mouse", isPrimary: true };
    for (const [Type, type] of [[PointerEvent, "pointerover"], [MouseEvent, "mouseover"], [PointerEvent, "pointermove"], [MouseEvent, "mousemove"], [PointerEvent, "pointerdown"], [MouseEvent, "mousedown"], [PointerEvent, "pointerup"], [MouseEvent, "mouseup"], [MouseEvent, "click"]]) {
      node.dispatchEvent(new Type(type, init));
      await wait(20);
    }
  };
  const until = async (find, ms) => {
    for (let waited = 0; waited <= ms; waited += 50) {
      const found = find();
      if (found) return found;
      await wait(50);
    }
    return null;
  };
  const panelRoot = (tab) => {
    let root = tab;
    while (root && !(root.querySelector("input") && actionsList(root))) root = root.parentElement;
    return root;
  };
  // View details: Figma's details view lives in the Actions panel, so this
  // opens Plugins & widgets there and picks View details from the plugin's
  // own … menu, kept out of sight. If its row isn't in the list, it
  // searches for it first
  let viewing = false;
  const viewDetails = async (plugin) => {
    if (viewing) return;
    viewing = true;
    const root = document.documentElement;
    root.classList.add("ligma-hide-options");
    try {
      const actions = () => [...document.querySelectorAll('[aria-label="Actions"]')].find((button) => button.offsetParent)?.click();
      // Another plugin's details are open, which has no way to the list
      // but back: close it to start over
      const details = () => document.querySelector('[data-testid="extension-details-view"]');
      if (details()) {
        actions();
        await until(() => !details(), 1000);
      }
      if (!document.querySelector('[data-testid="tab-extensions"]')) actions();
      // The first time, the panel's code loads first
      const tab = await until(() => document.querySelector('[data-testid="tab-extensions"]'), 5000);
      if (!tab) return;
      if (tab.getAttribute("aria-selected") !== "true") tab.click();
      if (!(await until(() => tab.getAttribute("aria-selected") === "true", 2000))) return;
      const rows = () => document.querySelector('[data-testid="extension-list-item"]');
      if (!(await until(rows, 5000))) return;
      const options = figmaModule("options", true);
      const [show] = options?.imported(/\(0,([\w$]+)\.([\w$]+)\)\(\{type:[\w$]+,data:\{extensionId:/) ?? [];
      const [translate] = options?.imported(/\(0,([\w$]+)\.([\w$]+)\)\("qa\.extensions\.view_details"\)/) ?? [];
      if (!show) return console.error("Ligma: couldn't open plugin details");
      const label = translate?.("qa.extensions.view_details") ?? "View details";
      for (const search of [false, true]) {
        if (search) {
          const input = panelRoot(tab)?.querySelector("input");
          if (!input) return;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, plugin.name);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          await wait(500);
          await until(rows, 3000);
        }
        internals().store().dispatch(show({ type: "EXTENSION_OPTIONS_DROPDOWN", data: { extensionId: plugin.plugin_id, localFileId: null, targetRect: new DOMRect() } }));
        const option = await until(
          () => [...document.querySelectorAll('[data-testid="extensionOptionsDropdown"] [role="menuitem"]')].find((node) => node.textContent.trim() === label),
          1000,
        );
        if (option) return await press(option);
      }
    } finally {
      root.classList.remove("ligma-hide-options");
      viewing = false;
    }
  };

  // Plugin Dock in the left rail: manual pins, search-and-pin popover,
  // icon fallback chain (Figma official icon → local icon.png → first char),
  // default remembered command on click, and right-click context menu
  const RAIL = {
    button: "_19xx72g0 x78zum5 x6s0dn4 xl56j7k xh8yej3 xbspwgj xd2jme7 xy8ggh3 xdt5ytf x1dbijih x1ned7t2",
    box: "x1467cpc xej7rzx x7r0jtz x78zum5 x6s0dn4 xl56j7k xkt69y7",
    separator: "xso031l x1q0q8m5 x1hxpj6c xtaulvc x5yfwti x15g3bpb",
  };
  const PLUS_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 3.25v9.5M3.25 8h9.5"/></svg>';
  const harvestRail = (top) => {
    const buttons = [...top.querySelectorAll(":scope > button")].filter((button) => button.firstElementChild?.tagName === "DIV");
    const count = (className) => buttons.filter((button) => button.firstElementChild.className === className).length;
    const usual = buttons.sort((a, b) => count(b.firstElementChild.className) - count(a.firstElementChild.className))[0];
    if (usual) {
      RAIL.button = usual.className;
      RAIL.box = usual.firstElementChild.className;
    }
    RAIL.separator = top.querySelector('[role="separator"]')?.className || RAIL.separator;
  };
  const BUILTIN_PLUGINS = [
    { id: "figma-project-assets-image-matting", name: "图片工具箱", editorTypes: ["figma"] },
    { id: "figma-project-assets-nine-slice", name: "Power-Slice", editorTypes: ["figma"] },
  ];
  const normName = (value) => String(value ?? "").trim().toLowerCase();
  const normPath = (value) => String(value ?? "").trim().replace(/\//g, "\\").toLowerCase();
  const firstChar = (name) => {
    const trimmed = String(name ?? "").trim();
    if (!trimmed) return "?";
    const ch = Array.from(trimmed)[0];
    return /^[a-z]$/.test(ch) ? ch.toUpperCase() : ch;
  };
  const lookupManifestIcon = (byManifest, manifest) => {
    if (!manifest || !byManifest) return "";
    if (byManifest[manifest]) return byManifest[manifest];
    const target = normPath(manifest);
    for (const [key, value] of Object.entries(byManifest)) {
      if (normPath(key) === target) return value;
    }
    return "";
  };
  const localIconFor = (entry, resolved) => {
    const icons = dockState?.localIcons ?? {};
    const resolvedDev = resolved?.kind === "dev" ? resolved.plugin : null;
    const entryId = String(entry?.id ?? "").trim();
    const manifestCandidates = [
      resolvedDev?.manifest,
      entry?.manifest,
      entryId.startsWith("dev:") ? entryId.slice(4) : "",
    ];
    for (const manifest of manifestCandidates) {
      const hit = lookupManifestIcon(icons.byManifest, manifest);
      if (hit) return hit;
    }
    const idCandidates = [
      resolvedDev?.id,
      resolved?.kind === "saved" || resolved?.kind === "recent" ? resolved.plugin.plugin_id : "",
      resolved?.kind === "builtin" ? resolved.plugin.id : "",
      entryId && !entryId.startsWith("name:") && !entryId.startsWith("dev:") ? entryId : "",
    ];
    for (const id of idCandidates) {
      const key = String(id ?? "").trim();
      if (key && icons.byId?.[key]) return icons.byId[key];
    }
    const nameCandidates = [
      resolvedDev?.name,
      resolved?.plugin?.name,
      entry?.name,
      entryId.startsWith("name:") ? entryId.slice(5) : "",
    ];
    for (const name of nameCandidates) {
      const key = normName(name);
      if (key && icons.byName?.[key]) return icons.byName[key];
    }
    return "";
  };
  const MAX_RECENT_IDS = 100;
  const absoluteFigmaUrl = (value) => {
    if (!value || typeof value !== "string") return "";
    const trimmed = value.trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.startsWith("/")) return `https://www.figma.com${trimmed}`;
    return "";
  };
  const savedIconUrl = (plugin) =>
    absoluteFigmaUrl(plugin?.redirect_icon_url || plugin?.icon_url || plugin?.direct_icon_url || "");
  const isValidCommunityPluginId = (value) => {
    const id = String(value ?? "").trim();
    if (!id || id.startsWith("dev:") || id.startsWith("name:")) return false;
    return /^(\d{6,25}|[a-z0-9][\w.-]{2,80})$/i.test(id);
  };
  const pickPluginVersion = (plugin) => {
    const versions = plugin?.versions;
    if (!versions || typeof versions !== "object") return {};
    const current = plugin.current_plugin_version_id ? versions[plugin.current_plugin_version_id] : null;
    if (current && typeof current === "object") return current;
    return Object.values(versions).find((value) => value && typeof value === "object") ?? {};
  };
  const parseManifest = (raw, fallbackName) => {
    let manifest = raw;
    if (typeof manifest === "string") {
      try { manifest = JSON.parse(manifest); } catch { manifest = null; }
    }
    if (!manifest || typeof manifest !== "object") {
      return { name: fallbackName, editorType: ["figma"] };
    }
    return manifest;
  };
  const normalizeCommunityPlugin = (raw, fallbackId = "") => {
    if (!raw || typeof raw !== "object") return null;
    const version = pickPluginVersion(raw);
    const pluginId = String(raw.plugin_id ?? version.plugin_id ?? raw.pluginId ?? raw.id ?? fallbackId ?? "").trim();
    if (!isValidCommunityPluginId(pluginId)) return null;
    const rawManifest = version.manifest ?? raw.manifest ?? null;
    const parsedManifest = parseManifest(rawManifest, "");
    const name = String(version.name || parsedManifest.name || raw.name || "").trim();
    if (!name) return null;
    const manifest = { ...parsedManifest, name: parsedManifest.name || name };
    if (!Array.isArray(manifest.editorType) || !manifest.editorType.length) {
      manifest.editorType = ["figma"];
    }
    const redirectIcon = absoluteFigmaUrl(
      version.redirect_icon_url || raw.redirect_icon_url || version.direct_icon_url || raw.direct_icon_url || "",
    );
    const iconUrl = absoluteFigmaUrl(
      version.icon_url || raw.icon_url || version.direct_icon_url || raw.direct_icon_url || redirectIcon,
    );
    return {
      ...raw,
      ...version,
      id: String(version.id ?? raw.current_plugin_version_id ?? raw.id ?? pluginId),
      plugin_id: pluginId,
      name,
      manifest,
      redirect_icon_url: redirectIcon || iconUrl,
      icon_url: iconUrl || redirectIcon,
    };
  };
  const readRecentStorageIds = () => {
    const ids = [];
    const seen = new Set();
    const pushId = (raw) => {
      const id = String(raw ?? "").trim();
      if (!isValidCommunityPluginId(id) || seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    };
    let storage;
    try {
      storage = globalThis.localStorage;
    } catch {
      return ids;
    }
    if (!storage) return ids;
    const keys = [];
    try {
      if (typeof storage.length === "number" && typeof storage.key === "function") {
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (typeof key === "string" && key.startsWith("recent-plugins-")) keys.push(key);
        }
      }
      if (!keys.length) {
        for (const key of Object.keys(storage)) {
          if (key.startsWith("recent-plugins-")) keys.push(key);
        }
      }
    } catch {
      return ids;
    }
    for (const key of keys) {
      let raw;
      try {
        raw = storage.getItem ? storage.getItem(key) : storage[key];
      } catch {
        continue;
      }
      if (!raw || typeof raw !== "string") continue;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object"
          ? Object.values(parsed)
          : [];
      for (const item of list) {
        if (typeof item === "string" || typeof item === "number") {
          pushId(item);
        } else if (item && typeof item === "object") {
          pushId(item.plugin_id ?? item.pluginId ?? item.id);
        }
      }
    }
    return ids.slice(0, MAX_RECENT_IDS);
  };
  const collectReduxRecent = (state) => {
    const records = [];
    const unresolvedIds = [];
    const seenIds = new Set();
    const lookupById = (id) =>
      state?.publishedPlugins?.[id] ??
      state?.installedPluginVersions?.plugins?.[id] ??
      null;
    const addRecord = (raw, fallbackId = "") => {
      const normalized = normalizeCommunityPlugin(raw, fallbackId);
      if (normalized && !seenIds.has(normalized.plugin_id)) {
        seenIds.add(normalized.plugin_id);
        records.push(normalized);
        return true;
      }
      return false;
    };
    const visitRecent = (value) => {
      if (!value) return;
      if (typeof value === "string" || typeof value === "number") {
        const id = String(value).trim();
        if (!isValidCommunityPluginId(id) || seenIds.has(id)) return;
        const found = lookupById(id);
        if (!found || !addRecord(found, id)) unresolvedIds.push(id);
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) visitRecent(item);
        return;
      }
      if (typeof value === "object") {
        const directId = String(value.plugin_id ?? value.pluginId ?? value.id ?? "").trim();
        if (directId && isValidCommunityPluginId(directId)) {
          if (!addRecord(value, directId)) {
            const found = lookupById(directId);
            if (!found || !addRecord(found, directId)) unresolvedIds.push(directId);
          }
          return;
        }
        for (const [key, entry] of Object.entries(value)) {
          if (Array.isArray(entry)) {
            visitRecent(entry);
          } else if (entry && typeof entry === "object") {
            if (!addRecord(entry, isValidCommunityPluginId(key) ? key : "")) {
              visitRecent(entry);
            }
          } else if (typeof entry === "string" || typeof entry === "number") {
            visitRecent(entry);
          }
        }
      }
    };
    visitRecent(state?.recentlyUsedPlugins);
    if (state?.publishedPlugins && typeof state.publishedPlugins === "object") {
      for (const [key, entry] of Object.entries(state.publishedPlugins)) {
        addRecord(entry, key);
      }
    }
    if (state?.installedPluginVersions?.plugins && typeof state.installedPluginVersions.plugins === "object") {
      for (const [key, entry] of Object.entries(state.installedPluginVersions.plugins)) {
        addRecord(entry, key);
      }
    }
    return { records, unresolvedIds };
  };
  const recentHydratedCache = new Map();
  const recentFailedIds = new Set();
  let recentHydratePending = null;
  let recentHydrateGeneration = 0;
  const parseBatchPlugins = (data) => {
    const items = Array.isArray(data?.meta)
      ? data.meta
      : Array.isArray(data?.meta?.plugins)
        ? data.meta.plugins
        : Array.isArray(data)
          ? data
          : [];
    const out = [];
    for (const raw of items) {
      const normalized = normalizeCommunityPlugin(raw);
      if (normalized) out.push(normalized);
    }
    return out;
  };
  const hydrateRecentPlugins = (ids, { force = false } = {}) => {
    if (typeof fetch !== "function") return Promise.resolve();
    const generation = recentHydrateGeneration;
    const unique = [];
    const seen = new Set();
    for (const rawId of ids) {
      const id = String(rawId ?? "").trim();
      if (!isValidCommunityPluginId(id) || seen.has(id)) continue;
      if (!force && (recentHydratedCache.has(id) || recentFailedIds.has(id))) continue;
      seen.add(id);
      unique.push(id);
    }
    if (!unique.length) return Promise.resolve();
    if (recentHydratePending && !force) return recentHydratePending;
    const batchIds = unique.slice(0, MAX_RECENT_IDS);
    const task = (async () => {
      try {
        const state = internals()?.store?.()?.getState?.();
        const headers = {
          "Content-Type": "application/json",
          "x-csrf-bypass": "yes",
        };
        let userId = state?.user?.id ?? null;
        if (!userId) {
          try { userId = window.figma?.currentUser?.id ?? null; } catch {}
        }
        if (userId) headers["x-figma-user-id"] = String(userId);
        const response = await fetch("https://www.figma.com/api/plugins/batch", {
          method: "POST",
          credentials: "include",
          headers,
          body: JSON.stringify({
            ids: batchIds,
            org_id: state?.currentUserOrgId ?? null,
            include_pending: true,
          }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const records = parseBatchPlugins(await response.json());
        if (generation !== recentHydrateGeneration) return;
        const returnedIds = new Set();
        for (const record of records) {
          returnedIds.add(record.plugin_id);
          recentHydratedCache.set(record.plugin_id, record);
          recentFailedIds.delete(record.plugin_id);
        }
        for (const id of batchIds) {
          if (!returnedIds.has(id)) recentFailedIds.add(id);
        }
        if (records.length) {
          railDrawn = "";
          schedule();
        }
      } catch (error) {
        if (generation === recentHydrateGeneration) {
          for (const id of batchIds) recentFailedIds.add(id);
        }
        console.warn("Ligma: couldn't fetch recent plugins", error);
      } finally {
        if (recentHydratePending === task) recentHydratePending = null;
      }
    })();
    recentHydratePending = task;
    return task;
  };
  const recentCommunityPlugins = (core, types, excludedIds, excludedNames, pinned) => {
    const state = core?.store?.()?.getState?.();
    const { records: reduxRecords, unresolvedIds } = collectReduxRecent(state);
    const storageIds = readRecentStorageIds();
    const pinnedRecentIds = (pinned ?? [])
      .filter((entry) => entry?.source === "recent" && isValidCommunityPluginId(entry?.id))
      .map((entry) => String(entry.id).trim());
    hydrateRecentPlugins([...storageIds, ...unresolvedIds, ...pinnedRecentIds]);
    const list = [];
    const seenIds = new Set(excludedIds);
    const seenNames = new Set(excludedNames);
    const pushPlugin = (plugin) => {
      if (!plugin) return;
      const id = String(plugin.plugin_id ?? "").trim();
      const nameKey = normName(plugin.name);
      if (!id || !nameKey || seenIds.has(id) || seenNames.has(nameKey)) return;
      if (!(plugin.manifest?.editorType ?? ["figma"]).some((type) => types.includes(type))) return;
      if (!railShows.widgets && isWidget(plugin)) return;
      seenIds.add(id);
      seenNames.add(nameKey);
      list.push(plugin);
    };
    for (const id of storageIds) pushPlugin(recentHydratedCache.get(id));
    for (const plugin of reduxRecords) pushPlugin(plugin);
    for (const plugin of recentHydratedCache.values()) pushPlugin(plugin);
    return list;
  };
  const iconCandidates = (...urls) => {
    const list = [];
    for (const url of urls) {
      const value = typeof url === "string" ? url.trim() : "";
      if (value && !list.includes(value)) list.push(value);
    }
    return list;
  };
  const createDockIcon = (name, ...urls) => {
    const queue = iconCandidates(...urls);
    const makeLetter = () => {
      const letter = el("span", "ligma-dock-letter");
      letter.textContent = firstChar(name);
      return letter;
    };
    const next = () => {
      const url = queue.shift();
      if (!url) return makeLetter();
      const img = el("img", "ligma-rail-image");
      img.alt = "";
      img.draggable = false;
      img.src = url;
      img.addEventListener("error", () => {
        img.replaceWith(next());
      }, { once: true });
      return img;
    };
    return next();
  };
  let toastTimer = null;
  let toastNode = null;
  const showDockToast = (message) => {
    if (toastTimer) clearTimeout(toastTimer);
    if (!toastNode) {
      toastNode = el("div", "ligma-dock-toast");
      toastNode.setAttribute("role", "status");
    }
    toastNode.textContent = message;
    if (!toastNode.isConnected && document.body) document.body.append(toastNode);
    toastTimer = setTimeout(() => {
      toastNode?.remove();
      toastTimer = null;
    }, 3200);
  };
  const pickDefaultCommand = (entries, remembered) => {
    const list = (entries ?? []).filter(Boolean);
    if (!list.length) return null;
    if (remembered) {
      const matched = list.find((item) => item.key === remembered || item.label === remembered);
      if (matched) return matched;
    }
    return list.find((item) => !/^(设置|settings?)$/i.test(String(item.label).trim())) ?? list[0];
  };
  const devCommandEntries = (plugin) =>
    (plugin.commands ?? []).filter(Boolean).map(([label, command]) => ({
      label,
      key: command,
      run: () => run(plugin, command),
    }));
  const savedCommandEntries = (core, plugin) => {
    const raw = core ? savedCommands(core, plugin) : null;
    if (!raw?.length) return [];
    return raw.filter(Boolean).map(([label, callback]) => ({
      label,
      key: label,
      run: () => callback(),
    }));
  };
  const resolvePinned = (entry, devList, savedList, builtinList, recentList = []) => {
    const id = String(entry?.id ?? "").trim();
    const manifest = entry?.manifest ? String(entry.manifest).trim() : "";
    const manifestNorm = normPath(manifest || (id.startsWith("dev:") ? id.slice(4) : ""));
    const entryName = normName(entry?.name);
    const idName = id.startsWith("name:") ? normName(id.slice(5)) : "";
    const matchesName = (plugin) => {
      const pName = normName(plugin?.name);
      return !!pName && (pName === entryName || pName === idName);
    };
    // 1) Enabled local dev plugins (manifest, id, or trimmed case-insensitive name)
    const devMatch =
      (manifestNorm && devList.find((p) => normPath(p.manifest) === manifestNorm)) ||
      (id && devList.find((p) => (p.id && String(p.id) === id) || normPath(`dev:${p.manifest}`) === normPath(id))) ||
      devList.find(matchesName) ||
      null;
    if (devMatch) return { kind: "dev", plugin: devMatch };
    // 2) Figma saved plugins (id or trimmed case-insensitive name)
    const savedMatch =
      (id && savedList.find((p) => String(p.plugin_id) === id)) ||
      savedList.find(matchesName) ||
      null;
    if (savedMatch) return { kind: "saved", plugin: savedMatch };
    // 3) Recently used community plugins (id or trimmed case-insensitive name)
    const recentMatch =
      (id && recentList.find((p) => String(p.plugin_id) === id)) ||
      recentList.find(matchesName) ||
      null;
    if (recentMatch) return { kind: "recent", plugin: recentMatch };
    // 4) Pigma built-in plugins (id or trimmed case-insensitive name)
    const builtins = builtinList ?? BUILTIN_PLUGINS;
    const builtinMatch =
      (id && builtins.find((p) => p.id === id)) ||
      builtins.find(matchesName) ||
      null;
    if (builtinMatch) return { kind: "builtin", plugin: builtinMatch };
    // 5) Persisted recent community plugin fallback so pinned items stay runnable across restarts
    if (entry?.source === "recent" && isValidCommunityPluginId(id)) {
      const fallbackIcon = absoluteFigmaUrl(entry.iconUrl || "");
      return {
        kind: "recent",
        plugin: {
          id,
          plugin_id: id,
          name: entry.name,
          redirect_icon_url: fallbackIcon,
          icon_url: fallbackIcon,
          manifest: { name: entry.name, editorType: ["figma"] },
        },
      };
    }
    return null;
  };
  const dockCandidateId = (candidate) => {
    if (candidate.kind === "dev") return candidate.plugin.id || `dev:${candidate.plugin.manifest}`;
    if (candidate.kind === "builtin") return candidate.plugin.id;
    return String(candidate.plugin.plugin_id || candidate.plugin.id || "").trim();
  };
  const findPinnedForCandidate = (candidate) => {
    const pinned = dockState?.pinned ?? [];
    const cid = dockCandidateId(candidate);
    const candName = normName(candidate.plugin.name);
    return pinned.find((entry) => {
      const entryId = String(entry.id ?? "").trim();
      if (entryId === cid) return true;
      if (candidate.kind === "dev") {
        const candManifest = normPath(candidate.plugin.manifest);
        if (entry.manifest && normPath(entry.manifest) === candManifest) return true;
        if (entryId.startsWith("dev:") && normPath(entryId.slice(4)) === candManifest) return true;
        if (candidate.plugin.id && entryId === String(candidate.plugin.id)) return true;
      }
      if (candName && (normName(entry.name) === candName || (entryId.startsWith("name:") && normName(entryId.slice(5)) === candName))) {
        return true;
      }
      return false;
    }) ?? null;
  };
  const isCandidatePinned = (candidate) => !!findPinnedForCandidate(candidate);
  const togglePinCandidate = (candidate) => {
    const pinned = dockState?.pinned ?? [];
    const existing = findPinnedForCandidate(candidate);
    if (existing) {
      dockState.pinned = pinned.filter((entry) => entry.id !== existing.id);
      signal("dock-unpin", { id: existing.id });
    } else {
      const id = dockCandidateId(candidate);
      const rawIcon = candidate.kind === "saved" || candidate.kind === "recent" ? savedIconUrl(candidate.plugin) : "";
      const iconUrl = /^https?:\/\//i.test(rawIcon) ? rawIcon : "";
      const manifest = candidate.kind === "dev" ? candidate.plugin.manifest : "";
      const entry = {
        id,
        name: candidate.plugin.name,
        source: candidate.kind,
        manifest: manifest || undefined,
        iconUrl,
        development: candidate.kind === "dev",
      };
      dockState.pinned = [...pinned, entry];
      signal("dock-pin", {
        id,
        name: entry.name,
        source: entry.source,
        ...(manifest ? { manifest } : {}),
        ...(iconUrl ? { iconUrl } : {}),
      });
    }
    railDrawn = "";
    renderRail();
    renderDockPopoverList();
  };
  const railButton = (name, icon, onClick, options) => {
    const button = el("button", RAIL.button);
    button.type = "button";
    button.setAttribute("aria-label", name);
    Object.assign(button.dataset, { tooltip: name, tooltipType: "text", tooltipShowRight: "true", tooltipOffsetY: "0", tooltipTimeoutDelay: "500", showTooltip: "true" });
    const box = el("div", RAIL.box);
    box.append(icon);
    button.append(box);
    button.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick(button, e.detail === 0);
    });
    if (options) {
      button.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const at = e.clientX || e.clientY ? new DOMRect(e.clientX - 4, e.clientY, 0, 0) : button;
        openMenu(at, options(), button, { beside: true, byKeyboard: !(e.clientX || e.clientY) });
      });
    }
    return button;
  };
  const dockPinnedButton = (core, entry, index, total, resolved) => {
    const figmaIcon = resolved?.kind === "saved" || resolved?.kind === "recent" ? savedIconUrl(resolved.plugin) : "";
    const localIcon = localIconFor(entry, resolved);
    const icon = createDockIcon(entry.name, figmaIcon, entry.iconUrl, localIcon);
    const problem = resolved?.kind === "dev" ? resolved.plugin.problem : null;
    const label = !resolved ? `${entry.name}（未找到或已失效）` : problem ? `${entry.name}（${problem}）` : entry.name;
    const getCommands = () => {
      if (!resolved || resolved.kind === "builtin") return [];
      return resolved.kind === "dev"
        ? devCommandEntries(resolved.plugin)
        : savedCommandEntries(core, resolved.plugin);
    };
    const runEntry = () => {
      if (!resolved) return showDockToast(`找不到插件「${entry.name}」，可能已被移除或未启用`);
      if (resolved.kind === "dev") {
        if (resolved.plugin.problem) return showDockToast(`无法运行「${entry.name}」：${resolved.plugin.problem}`);
        const cmds = devCommandEntries(resolved.plugin);
        if (!cmds.length) return run(resolved.plugin);
        const picked = pickDefaultCommand(cmds, entry.command);
        return picked ? picked.run() : run(resolved.plugin);
      }
      if (resolved.kind === "builtin") {
        signal("run-builtin", { id: resolved.plugin.id, command: entry.command ?? "" });
        closeActions();
        return;
      }
      if (isWidget(resolved.plugin)) return insertWidget(core, resolved.plugin);
      const cmds = savedCommandEntries(core, resolved.plugin);
      if (cmds.length) {
        const picked = pickDefaultCommand(cmds, entry.command);
        if (picked) return picked.run();
      }
      return runSaved(resolved.plugin, savedAction(core, resolved.plugin, entry.command));
    };
    const button = railButton(label, icon, runEntry, () => {
      const items = [];
      if (index > 0) {
        items.push(["上移", () => {
          const list = [...dockState.pinned];
          [list[index - 1], list[index]] = [list[index], list[index - 1]];
          dockState.pinned = list;
          signal("dock-move", { id: entry.id, dir: "up" });
          railDrawn = "";
          renderRail();
        }]);
      }
      if (index + 1 < total) {
        items.push(["下移", () => {
          const list = [...dockState.pinned];
          [list[index], list[index + 1]] = [list[index + 1], list[index]];
          dockState.pinned = list;
          signal("dock-move", { id: entry.id, dir: "down" });
          railDrawn = "";
          renderRail();
        }]);
      }
      const cmds = getCommands();
      if (cmds.length) {
        items.push(["选择命令…", () => {
          openMenu(
            button,
            cmds.map((cmd) => [
              cmd.key === entry.command || cmd.label === entry.command ? `✓ ${cmd.label}` : cmd.label,
              () => {
                entry.command = cmd.key;
                signal("dock-command", { id: entry.id, command: cmd.key });
                cmd.run();
              },
            ]),
            button,
            { beside: true },
          );
        }]);
      }
      if (items.length) items.push(null);
      items.push(["取消固定", () => {
        dockState.pinned = dockState.pinned.filter((item) => item.id !== entry.id);
        signal("dock-unpin", { id: entry.id });
        railDrawn = "";
        renderRail();
        renderDockPopoverList();
      }]);
      return items;
    });
    if (!resolved || problem) button.classList.add("ligma-dock-missing");
    button.dataset.ligmaKey = entry.id;
    return button;
  };
  let dockPopover = null;
  let dockPopoverSearch = null;
  let dockPopoverList = null;
  let dockPopoverAnchor = null;
  let lastDockCandidates = [];
  const closeDockPopover = () => {
    dockPopover?.remove();
    dockPopover = null;
    dockPopoverSearch = null;
    dockPopoverList = null;
    dockPopoverAnchor?.classList.remove("ligma-open");
    dockPopoverAnchor = null;
  };
  const positionDockPopover = () => {
    if (!dockPopover || !dockPopoverAnchor) return;
    const margin = 12;
    const viewportHeight = Math.max(120, window.innerHeight || 800);
    const viewportWidth = Math.max(320, window.innerWidth || 1200);
    const maxHeight = Math.max(120, Math.min(420, viewportHeight - margin * 2));
    dockPopover.style.maxHeight = `${maxHeight}px`;

    const at = dockPopoverAnchor.getBoundingClientRect?.() ?? { top: 64, bottom: 96, right: 48 };
    const size = dockPopover.getBoundingClientRect?.() ?? { height: maxHeight, width: 280 };
    const popoverHeight = Math.min(maxHeight, size.height > 0 ? size.height : maxHeight);
    const popoverWidth = size.width > 0 ? size.width : 280;

    let top = at.top;
    if (top + popoverHeight > viewportHeight - margin) {
      const anchorBottom = Number.isFinite(at.bottom) ? at.bottom : at.top + 32;
      top = Math.min(anchorBottom - popoverHeight, viewportHeight - popoverHeight - margin);
    }
    top = Math.max(margin, Math.min(top, viewportHeight - popoverHeight - margin));
    const left = Math.max(margin, Math.min((at.right ?? 48) + 8, viewportWidth - popoverWidth - margin));
    dockPopover.style.top = `${Math.round(top)}px`;
    dockPopover.style.left = `${Math.round(left)}px`;
  };
  const candidateBadge = (candidate) =>
    candidate.kind === "dev"
      ? "开发中"
      : candidate.kind === "builtin"
        ? "内置"
        : candidate.kind === "recent"
          ? "最近使用"
          : isWidget(candidate.plugin)
            ? "小组件"
            : "已保存";
  const renderDockPopoverList = () => {
    if (!dockPopoverList) return;
    const query = (dockPopoverSearch?.value ?? "").trim().toLowerCase();
    const filtered = lastDockCandidates.filter((candidate) => {
      if (!query) return true;
      const badge = candidateBadge(candidate);
      return candidate.plugin.name.toLowerCase().includes(query) || badge.includes(query);
    });
    if (!filtered.length) {
      dockPopoverList.replaceChildren(Object.assign(el("div", "ligma-dock-empty"), { textContent: "未找到匹配的插件" }));
      positionDockPopover();
      return;
    }
    dockPopoverList.replaceChildren(
      ...filtered.map((candidate) => {
        const item = el("div", "ligma-dock-item");
        const figmaIcon = candidate.kind === "saved" || candidate.kind === "recent" ? savedIconUrl(candidate.plugin) : "";
        const localIcon = localIconFor(
          {
            id: dockCandidateId(candidate),
            name: candidate.plugin.name,
            manifest: candidate.kind === "dev" ? candidate.plugin.manifest : "",
          },
          candidate,
        );
        item.append(createDockIcon(candidate.plugin.name, figmaIcon, localIcon));
        const meta = el("div", "ligma-dock-item-meta");
        const nameEl = el("div", "ligma-dock-item-name");
        nameEl.textContent = candidate.plugin.name;
        const badgeEl = el("div", "ligma-dock-item-badge");
        badgeEl.textContent = candidateBadge(candidate);
        meta.append(nameEl, badgeEl);
        const pinnedNow = isCandidatePinned(candidate);
        const btn = el("button", `ligma-dock-pin-btn${pinnedNow ? " is-pinned" : ""}`);
        btn.type = "button";
        btn.textContent = pinnedNow ? "已固定" : "固定";
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          togglePinCandidate(candidate);
        });
        item.append(meta, btn);
        return item;
      }),
    );
    positionDockPopover();
  };
  const openDockPopover = (anchor) => {
    if (dockPopover && dockPopoverAnchor === anchor) {
      closeDockPopover();
      return;
    }
    closeMenu();
    closeDockPopover();
    renderRail();
    dockPopoverAnchor = anchor;
    anchor.classList.add("ligma-open");
    dockPopover = el("div", "ligma-dock-popover");
    dockPopover.setAttribute("role", "dialog");
    dockPopover.setAttribute("aria-label", "固定插件");
    const header = el("div", "ligma-dock-header");
    header.append(Object.assign(el("div", "ligma-dock-title"), { textContent: "固定插件" }));
    const refreshBtn = Object.assign(el("button", "ligma-dock-action"), { type: "button", textContent: "刷新" });
    refreshBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      recentHydrateGeneration += 1;
      recentHydratedCache.clear();
      recentFailedIds.clear();
      recentHydratePending = null;
      railDrawn = "";
      renderRail();
      signal("dock-refresh");
    });
    const closeBtn = Object.assign(el("button", "ligma-dock-action"), { type: "button", textContent: "关闭" });
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeDockPopover();
    });
    header.append(refreshBtn, closeBtn);
    const searchWrap = el("div", "ligma-dock-search-wrap");
    dockPopoverSearch = Object.assign(el("input", "ligma-dock-search"), {
      type: "search",
      placeholder: "搜索已保存、最近使用、内置或开发插件…",
    });
    dockPopoverSearch.addEventListener("input", () => renderDockPopoverList());
    dockPopoverSearch.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeDockPopover();
      } else if (e.key === "Enter") {
        e.preventDefault();
        const query = dockPopoverSearch.value.trim().toLowerCase();
        const first = lastDockCandidates.find(
          (candidate) => !query || candidate.plugin.name.toLowerCase().includes(query) || candidateBadge(candidate).includes(query),
        );
        if (first) togglePinCandidate(first);
      }
    });
    searchWrap.append(dockPopoverSearch);
    dockPopoverList = el("div", "ligma-dock-list");
    dockPopover.append(header, searchWrap, dockPopoverList);
    document.body.append(dockPopover);
    renderDockPopoverList();
    dockPopoverSearch.focus?.();
  };
  addEventListener("resize", () => {
    if (dockPopover) positionDockPopover();
  });
  addEventListener("pointerdown", (e) => {
    if (!dockPopover) return;
    if (dockPopover.contains(e.target) || dockPopoverAnchor?.contains(e.target)) return;
    closeDockPopover();
  }, true);
  addEventListener("keydown", (e) => {
    if (dockPopover && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeDockPopover();
    }
  }, true);
  let railDrawn = "";
  let watchedStore = null;
  const renderRail = () => {
    const top = document.querySelector('[data-testid="navigation-bar"] > [data-testid="navigation-bar-top-section"]');
    let rail = document.getElementById("ligma-rail");
    if (!top || !railShows.plugins) {
      rail?.remove();
      closeDockPopover();
      railDrawn = "";
      return;
    }
    const core = internals();
    const store = core?.store();
    if (core) watchSaves(core);
    if (store && store !== watchedStore) {
      watchedStore = store;
      const watched = (state) => [
        state.installedPluginVersions,
        state.currentUserOrgId,
        state.recentlyUsedPlugins,
        state.publishedPlugins,
      ];
      let last = watched(store.getState());
      store.subscribe(() => {
        const now = watched(store.getState());
        if (now.some((value, i) => value !== last[i])) {
          last = now;
          schedule();
        }
      });
    }
    const types = railTypes();
    const pinned = dockState?.pinned ?? [];
    const devList = plugins.filter((plugin) => plugin.editorTypes.some((type) => types.includes(type)));
    const devIds = new Set(devList.map((p) => p.id).filter(Boolean));
    const devNames = new Set(devList.map((p) => normName(p.name)).filter(Boolean));
    const builtinList = BUILTIN_PLUGINS.filter(
      (plugin) =>
        plugin.editorTypes.some((type) => types.includes(type)) &&
        !devIds.has(plugin.id) &&
        !devNames.has(normName(plugin.name)),
    );
    const savedList = (core ? savedPlugins(core, types) : []).filter((plugin) => railShows.widgets || !isWidget(plugin));
    const excludedRecentIds = new Set([
      ...devIds,
      ...builtinList.map((p) => p.id).filter(Boolean),
      ...savedList.map((p) => String(p.plugin_id ?? "").trim()).filter(Boolean),
    ]);
    const excludedRecentNames = new Set([
      ...devNames,
      ...builtinList.map((p) => normName(p.name)).filter(Boolean),
      ...savedList.map((p) => normName(p.name)).filter(Boolean),
    ]);
    const recentList = recentCommunityPlugins(core, types, excludedRecentIds, excludedRecentNames, pinned);
    lastDockCandidates = [
      ...devList.map((plugin) => ({ kind: "dev", plugin })),
      ...builtinList.map((plugin) => ({ kind: "builtin", plugin })),
      ...savedList.map((plugin) => ({ kind: "saved", plugin })),
      ...recentList.map((plugin) => ({ kind: "recent", plugin })),
    ];
    if (dockPopover) renderDockPopoverList();
    const state = JSON.stringify([
      pinned,
      dockState?.localIcons ?? {},
      devList.map((p) => [p.id, p.manifest, p.name, p.problem, p.commands]),
      builtinList.map((p) => [p.id, p.name]),
      savedList.map((p) => [p.plugin_id, p.name, p.redirect_icon_url, p.icon_url, p.installed_by]),
      recentList.map((p) => [p.plugin_id, p.name, p.redirect_icon_url, p.icon_url]),
    ]);
    if (rail?.previousElementSibling === top && state === railDrawn) return;
    railDrawn = state;
    harvestRail(top);
    if (!rail) {
      rail = el("div");
      rail.id = "ligma-rail";
    }
    const buttons = pinned.map((entry, index) => {
      const resolved = resolvePinned(entry, devList, savedList, builtinList, recentList);
      return dockPinnedButton(core, entry, index, pinned.length, resolved);
    });
    const addIcon = el("span", "", PLUS_ICON).firstChild;
    const addButton = railButton("固定插件", addIcon, (button) => openDockPopover(button));
    addButton.classList.add("ligma-dock-add");
    addButton.dataset.ligmaDockAdd = "true";
    rail.replaceChildren(
      Object.assign(el("div", RAIL.separator), { role: "separator" }),
      ...buttons,
      addButton,
    );
    if (rail.previousElementSibling !== top) top.after(rail);
    if (dockPopover) {
      dockPopoverAnchor = addButton;
      addButton.classList.add("ligma-open");
      positionDockPopover();
    }
  };

  let drawn = "";
  const render = () => {
    if (!document.getElementById("ligma-dev-style") && document.head) {
      document.head.append(Object.assign(el("style"), { id: "ligma-dev-style", textContent: STYLE }));
    }
    renderRail();
    const tab = document.querySelector('[data-testid="tab-extensions"]');
    // Just opened on All: over to Plugins & widgets, if so set. Opened on
    // another tab (Assets), it stays there
    const opened = !!tab && !actionsOpen;
    actionsOpen = !!tab;
    if (opened && pluginsTab && document.querySelector('[data-testid="tab-all"]')?.getAttribute("aria-selected") === "true") {
      tab.click();
    }
    const active = tab?.getAttribute("aria-selected") === "true";
    if (!active) {
      devOnly = false;
      figmaFilter = tab ? figmaFilter : 0;
    }
    document.documentElement.classList.toggle("ligma-dev-filter", devOnly);
    filterOption();
    let box = document.getElementById("ligma-dev-plugins");
    // The tabs are radio inputs, the search box the first other one
    const SEARCH = 'input:not([type="radio"])';
    let root = tab;
    while (root && !root.querySelector(SEARCH)) root = root.parentElement;
    const query = (root?.querySelector(SEARCH)?.value ?? "").trim().toLowerCase();
    // A search on All lists the saved plugins that match among its results,
    // so the development ones that match go first there
    onAll = !active && !!query && document.querySelector('[data-testid="tab-all"]')?.getAttribute("aria-selected") === "true";
    if (!active && !onAll) {
      box?.remove();
      drawn = "";
      if (selected >= 0) select(-1);
      return;
    }
    while (root && !(onAll ? allResults(root) : actionsList(root))) root = root.parentElement;
    const list = onAll ? allResults(root) : actionsList(root);
    if (!list) {
      // Rows from the last query mustn't stay, or stay selected
      box?.remove();
      drawn = "";
      if (selected >= 0) select(-1);
      return;
    }
    const types = editorTypes();
    const shown = devOnly || figmaFilter !== 2 || onAll
      ? plugins.filter((plugin) => plugin.editorTypes.some((type) => types.includes(type)) && (!query || plugin.name.toLowerCase().includes(query)))
      : [];
    const state = JSON.stringify([onAll, devOnly, query, shown]);
    if (box?.parentElement === list && list.firstElementChild === box && state === drawn) return;
    drawn = state;
    harvest(list);
    if (!box) {
      box = el("div");
      box.id = "ligma-dev-plugins";
    }
    box.classList.toggle("ligma-only", devOnly);
    box.replaceChildren(...shown.map(row), ...(devOnly && !query ? [importRow()] : []));
    if (list.firstElementChild !== box) list.prepend(box);
    select(rows().length ? 0 : -1);
  };
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      render();
    });
  };
  new MutationObserver((mutations) => {
    // Not for its own changes
    if (mutations.every((m) => m.target.closest?.("#ligma-dev-plugins, #ligma-rail, .ligma-menu, .ligma-dock-popover, .ligma-dock-toast, [data-ligma-dev]"))) return;
    schedule();
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-selected"] });
  addEventListener("input", schedule, true);

  Object.defineProperty(window, "__ligmaDevPlugins", {
    value: {
      set(list, rail, opensOnPlugins, dock) {
        plugins = list;
        if (rail) railShows = rail;
        pluginsTab = !!opensOnPlugins;
        if (dock) {
          dockState = {
            pinned: Array.isArray(dock.pinned) ? dock.pinned : [],
            localIcons: dock.localIcons ?? { byManifest: {}, byId: {}, byName: {} },
          };
        }
        drawn = "";
        railDrawn = "";
        schedule();
      },
    },
  });
})();"##;

// Settings > Plugins

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    /// Its `manifest.json`, which identifies it here
    manifest: String,
    /// The folder it's in, to show
    folder: String,
    name: String,
    enabled: bool,
    /// Editors it runs in, by name
    editors: Vec<&'static str>,
    /// Why it can't run, if it can't
    problem: Option<String>,
}

fn describe(entry: &Entry) -> Plugin {
    let folder = entry.manifest.parent().map_or_else(String::new, |dir| dir.display().to_string());
    let fallback_name = entry
        .manifest
        .parent()
        .and_then(Path::file_name)
        .map_or_else(|| "插件".to_owned(), |name| name.to_string_lossy().into_owned());
    let (name, editors, problem) = match read_manifest(&entry.manifest) {
        Ok(manifest) => {
            let editors = manifest
                .editor_types
                .iter()
                .filter_map(|t| match t.as_str() {
                    "figma" => Some("设计"),
                    "figjam" => Some("FigJam"),
                    "dev" => Some("Dev Mode"),
                    "slides" => Some("Slides"),
                    "buzz" => Some("Buzz"),
                    _ => None,
                })
                .collect();
            let problem = problem(&manifest);
            (manifest.name, editors, problem)
        }
        Err(error) => (fallback_name, vec![], Some(error)),
    };
    Plugin {
        manifest: entry.manifest.display().to_string(),
        folder,
        name,
        enabled: entry.enabled,
        editors,
        problem,
    }
}

fn from_settings_window(webview: &Webview) -> bool {
    webview.label() == crate::settings::WINDOW
}

#[tauri::command]
pub async fn get_plugins(app: AppHandle, webview: Webview) -> Vec<Plugin> {
    if !from_settings_window(&webview) {
        return vec![];
    }
    load(&app).iter().map(describe).collect()
}

/// Asks for a plugin's `manifest.json`, over `window`, and adds it,
/// enabled. Ok(false) if the dialog was cancelled
async fn import(app: &AppHandle, window: &Window) -> Result<bool, String> {
    let picked = rfd::AsyncFileDialog::new()
        .set_parent(window)
        .set_title("从 manifest 导入插件")
        .add_filter("插件 manifest", &["json"])
        .pick_file()
        .await;
    let Some(picked) = picked else {
        return Ok(false);
    };
    let manifest = picked.path().to_path_buf();
    if manifest.file_name().is_some_and(|name| name != "manifest.json") {
        return Err("请选择插件的 manifest.json 文件".into());
    }
    let name = read_manifest(&manifest)?.name;
    let mut entries = load(app);
    match entries.iter_mut().find(|entry| entry.manifest == manifest) {
        Some(entry) if entry.enabled => return Err(format!("{name} 已导入")),
        // Imported but switched off: switch it back on
        Some(entry) => entry.enabled = true,
        None => entries.push(Entry { manifest, enabled: true }),
    }
    save(app, &entries)?;
    Ok(true)
}

/// Asks for a plugin's `manifest.json` and adds it, enabled. Ok(false) if
/// the dialog was cancelled
#[tauri::command]
pub async fn import_plugin(app: AppHandle, webview: Webview) -> Result<bool, String> {
    if !from_settings_window(&webview) {
        return Err("not allowed".into());
    }
    import(&app, &webview.window()).await
}

#[tauri::command]
pub async fn set_plugin_enabled(app: AppHandle, webview: Webview, manifest: String, enabled: bool) -> Result<(), String> {
    if !from_settings_window(&webview) {
        return Err("not allowed".into());
    }
    let mut entries = load(&app);
    for entry in entries.iter_mut().filter(|entry| entry.manifest == Path::new(&manifest)) {
        entry.enabled = enabled;
    }
    save(&app, &entries)
}

#[tauri::command]
pub async fn remove_plugin(app: AppHandle, webview: Webview, manifest: String) -> Result<(), String> {
    if !from_settings_window(&webview) {
        return Err("not allowed".into());
    }
    let mut entries = load(&app);
    entries.retain(|entry| entry.manifest != Path::new(&manifest));
    save(&app, &entries)
}

/// Shows the plugin's manifest in Explorer or the Finder
#[tauri::command]
pub async fn reveal_plugin(app: AppHandle, webview: Webview, manifest: String) {
    let known = load(&app).iter().any(|entry| entry.manifest == Path::new(&manifest));
    if from_settings_window(&webview) && known {
        let _ = app.opener().reveal_item_in_dir(&manifest);
    }
}

#[cfg(test)]
mod tests {
    use super::{find_builtin, ws_allowed_for_url, RUNNER_JS};
    use tauri::Url;

    #[test]
    fn builtin_plugins_are_registered() {
        let matting = find_builtin("figma-project-assets-image-matting").expect("image-matting builtin");
        assert_eq!(matting.name, "图片工具箱");
        let slice = find_builtin("figma-project-assets-nine-slice").expect("nine-slice builtin");
        assert_eq!(slice.name, "Power-Slice");
        assert!(find_builtin("unknown-builtin").is_none());
    }

    #[test]
    fn runner_manages_selection_and_page_change_events() {
        assert!(RUNNER_JS.contains("selectionchange: new Set()"));
        assert!(RUNNER_JS.contains("currentpagechange: new Set()"));
        assert!(RUNNER_JS.contains("stopEventSync()"));
    }

    #[test]
    fn ws_allowed_matches_manifest_network_access() {
        let local = Url::parse("ws://127.0.0.1:3055").unwrap();
        let other = Url::parse("ws://example.com:8080").unwrap();
        assert!(ws_allowed_for_url(&["*".into()], &local));
        assert!(ws_allowed_for_url(&["http://127.0.0.1:3055".into()], &local));
        assert!(ws_allowed_for_url(&["ws://127.0.0.1".into()], &local));
        assert!(!ws_allowed_for_url(&["http://127.0.0.1:3056".into()], &local));
        assert!(!ws_allowed_for_url(&["none".into()], &local));
        assert!(!ws_allowed_for_url(&["http://127.0.0.1:3055".into()], &other));
        assert!(ws_allowed_for_url(&["https://*.example.com".into()], &Url::parse("wss://api.example.com").unwrap()));
    }
}
