use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url};

use super::{chat, Owner, LABEL};

const MIN_CANVAS_WIDTH: u16 = 420;
const UNAVAILABLE: &str = "当前没有可选层的 Figma 设计文件";

#[derive(Clone)]
pub(super) struct CanvasPick {
    pub(super) tab: u32,
    file_key: String,
    request_id: String,
    collapsed: Option<bool>,
    finishing: bool,
}

impl CanvasPick {
    fn current(&self, app: &AppHandle) -> bool {
        is_current_file(app, self.tab, &self.file_key)
    }

    fn matches(&self, tab: Option<u32>, request_id: &str) -> bool {
        tab.is_none_or(|tab| tab == self.tab) && self.request_id == request_id
    }

    pub(super) fn collapsed(&self) -> bool {
        self.collapsed == Some(true)
    }
}

pub(super) fn is_current_file(app: &AppHandle, tab: u32, file_key: &str) -> bool {
    crate::tabs::pi_panel_source(app, tab)
        && crate::tabs::file_key_of(app, tab).as_deref() == Some(file_key)
}

fn result(app: &AppHandle, request_id: &str, ok: bool, samples: Vec<Value>, error: Option<&str>) {
    chat::post_to_panel(
        app,
        json!({
            "channel": "pi-chat", "event": "canvas_pick_result", "requestId": request_id,
            "ok": ok, "samples": samples, "error": error,
        }),
    );
}

pub(super) fn start(app: &AppHandle, tab: u32, file_key: String, request_id: String) {
    if request_id.len() > 32
        || !request_id.strip_prefix("canvas-").is_some_and(|suffix| {
            !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit())
        })
    {
        return;
    }
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let editor = crate::tabs::scriptable(app, tab);
    let mut owner = state.0.lock().unwrap();
    let Some(editor) =
        editor.filter(|_| owner.tab == Some(tab) && is_current_file(app, tab, &file_key))
    else {
        drop(owner);
        result(app, &request_id, false, vec![], Some(UNAVAILABLE));
        return;
    };
    if owner.pick.is_some() {
        return;
    }
    let args = json!([request_id, file_key]);
    if editor
        .eval(&format!("window.__pigmaPiPickStart?.(...{args})"))
        .is_err()
    {
        drop(owner);
        result(app, &request_id, false, vec![], Some(UNAVAILABLE));
        return;
    }
    owner.pick = Some(CanvasPick {
        tab,
        file_key,
        request_id: request_id.clone(),
        collapsed: None,
        finishing: false,
    });
    drop(owner);
    let app = app.clone();
    std::thread::spawn(move || watch(&app, &request_id));
}

fn watch(app: &AppHandle, request_id: &str) {
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let token = json!(request_id);
    let read = format!("window.__pigmaPiPickRead?.({token}) ?? null");
    loop {
        let pick = state.0.lock().unwrap().pick.clone();
        let Some(pick) = pick.filter(|pick| pick.matches(None, request_id)) else {
            return;
        };
        let snapshots = match pick.current(app).then(|| read_samples(app, &pick, &read)) {
            Some(Ok(Some(samples))) => Some(samples),
            Some(Ok(None)) => {
                std::thread::sleep(Duration::from_millis(110));
                continue;
            }
            _ => None,
        };
        if !pick.finishing && snapshots.as_ref().is_some_and(Vec::is_empty) {
            std::thread::sleep(Duration::from_millis(110));
            continue;
        }
        let app_main = app.clone();
        let should_stop = snapshots.is_none() || pick.finishing;
        let _ = app.run_on_main_thread(move || {
            let still_active = app_main.state::<Owner>().0.lock().unwrap().pick.as_ref()
                .is_some_and(|active| active.matches(Some(pick.tab), &pick.request_id));
            if !still_active { return; }
            let current = pick.current(&app_main);
            if let Some(samples) = snapshots.filter(|_| current) {
                if pick.finishing {
                    end(&app_main, Some(pick.tab), &pick.request_id, true, Some(samples), None);
                } else if !samples.is_empty() {
                    chat::post_to_panel(&app_main, json!({
                        "channel": "pi-chat", "event": "canvas_pick_update", "requestId": pick.request_id,
                        "samples": samples,
                    }));
                }
            } else {
                end(&app_main, Some(pick.tab), &pick.request_id, current, None, current.then_some(UNAVAILABLE));
            }
        });
        if should_stop {
            return;
        }
        std::thread::sleep(Duration::from_millis(110));
    }
}

fn read_samples(app: &AppHandle, pick: &CanvasPick, script: &str) -> Result<Option<Vec<Value>>, ()> {
    let result = crate::mcp_bridge::eval(app, pick.tab, script).ok_or(())?;
    let text = serde_json::from_str::<String>(&result).map_err(|_| ())?;
    if text == "pending" {
        return Ok(None);
    }
    let mut samples = serde_json::from_str::<Vec<Value>>(&text).map_err(|_| ())?;
    for sample in &mut samples {
        let data = sample.as_object_mut().ok_or(())?;
        data.insert("fileKey".to_string(), json!(pick.file_key));
        data.insert("tabId".to_string(), json!(pick.tab));
    }
    Ok(Some(samples))
}

pub(super) fn finish(app: &AppHandle, tab: Option<u32>, request_id: &str) {
    if let Some(state) = app.try_state::<Owner>() {
        if let Some(pick) = state.0.lock().unwrap().pick.as_mut() {
            if pick.matches(tab, request_id) && pick.current(app) {
                // The watcher takes a final sample after this point before committing the lock
                pick.finishing = true;
            }
        }
    }
}

pub(super) fn count(app: &AppHandle, request_id: &str, count: u8, limited: bool) {
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let pick = state.0.lock().unwrap().pick.clone();
    if let Some(pick) = pick.filter(|pick| pick.matches(None, request_id) && pick.current(app)) {
        if let Some(editor) = crate::tabs::scriptable(app, pick.tab) {
            let args = json!([request_id, count.min(30), limited]);
            let _ = editor.eval(&format!("window.__pigmaPiPickCount?.(...{args})"));
        }
    }
}

fn layout(app: &AppHandle, tab: u32, token: &str, available: u16) {
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let mut owner = state.0.lock().unwrap();
    let Some(pick) = owner
        .pick
        .as_mut()
        .filter(|pick| pick.matches(Some(tab), token) && pick.current(app))
    else {
        return;
    };
    let collapsed = available < MIN_CANVAS_WIDTH;
    let first = pick.collapsed.is_none();
    if pick.collapsed == Some(collapsed) {
        return;
    }
    pick.collapsed = Some(collapsed);
    drop(owner);
    if let Some(panel) = app.get_webview(LABEL) {
        if collapsed {
            let _ = panel.hide();
        } else {
            let _ = panel.show();
        }
    }
    if let Some(editor) = crate::tabs::scriptable(app, tab) {
        let args = json!([token, collapsed]);
        let _ = editor.eval(&format!("window.__pigmaPiPickLayout?.(...{args})"));
        if first || collapsed {
            let _ = editor.set_focus();
        }
    }
}

fn end(
    app: &AppHandle,
    tab: Option<u32>,
    request_id: &str,
    restore: bool,
    samples: Option<Vec<Value>>,
    error: Option<&str>,
) {
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let mut owner = state.0.lock().unwrap();
    if !owner
        .pick
        .as_ref()
        .is_some_and(|pick| pick.matches(tab, request_id))
    {
        return;
    }
    let pick = owner.pick.take().unwrap();
    let owns_panel = owner.tab == Some(pick.tab);
    drop(owner);
    let refocus = restore && owns_panel && pick.current(app);
    let uncollapse = owns_panel && pick.collapsed() && crate::tabs::pi_panel_source(app, pick.tab);
    if let Some(editor) = crate::tabs::scriptable(app, pick.tab) {
        let token = json!(request_id);
        let _ = editor.eval(&format!("window.__pigmaPiPickStop?.({token})"));
    }
    result(
        app,
        request_id,
        refocus && samples.is_some(),
        samples.unwrap_or_default(),
        error,
    );
    if let Some(panel) = app.get_webview(LABEL) {
        if uncollapse {
            let _ = panel.show();
        }
        if refocus {
            let _ = panel.set_focus();
            let _ = panel.eval("document.querySelector('textarea')?.focus()");
        }
    }
}

pub(super) fn cancel_for_tab(app: &AppHandle, tab: Option<u32>) {
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let pick = state.0.lock().unwrap().pick.clone();
    if let Some(pick) =
        pick.filter(|pick| tab.map_or_else(|| !pick.current(app), |tab| pick.tab == tab))
    {
        end(app, Some(pick.tab), &pick.request_id, false, None, None);
    }
}

pub(super) fn signal(app: &AppHandle, tab: u32, url: &Url) -> bool {
    let Some(query) = url.query().filter(|query| query.len() <= 40) else {
        return false;
    };
    match url.path() {
        "/pick_layout" => {
            if let Some((token, available)) = query.split_once(',') {
                if let Ok(available) = available.parse() {
                    layout(app, tab, token, available);
                }
            }
        }
        "/pick_finish" => finish(app, Some(tab), query),
        "/pick_cancel" => end(app, Some(tab), query, true, None, None),
        _ => return false,
    }
    true
}
