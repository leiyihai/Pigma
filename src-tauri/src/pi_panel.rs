//! A bundled sibling WebView owns the entire draft. The editor can only place or hide it

use std::sync::Mutex;
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Rect, Url, WebviewUrl, Window};

pub const LABEL: &str = "myfigma-pi-draft";
const ASSET: &str = "pi-draft.html";
const ASSET_URL: &str = "http://tauri.localhost/pi-draft.html";

#[path = "pi_chat.rs"]
mod chat;
#[path = "pi_canvas.rs"]
mod canvas;
#[path = "pi_canvas_pick.rs"]
mod canvas_pick;
#[path = "pi_artifact.rs"]
mod artifact;
#[path = "pi_workspace.rs"]
mod workspace;
pub use chat::CloseDecision;
#[path = "pi_drag.rs"]
mod drag;
#[path = "pi_insert.rs"]
mod insert;
pub const SIGNAL_HOST: &str = "pi-panel.ligma.invalid";
pub const PAGE_JS: &str = include_str!("pi_panel.js");
pub const INSERT_EDITOR_INIT_JS: &str = insert::EDITOR_INIT_JS;

pub fn invalidate_insert(app: &AppHandle) {
    insert::invalidate(app);
}

pub fn on_tab_closed(app: &AppHandle, id: u32) {
    insert::on_tab_closed(app, id);
    hide(app, id);
}

#[derive(Default)]
struct Owner(Mutex<Placement>);

#[derive(Default)]
struct Placement {
    tab: Option<u32>,
    generation: u64,
    sticky_open: bool,
    coexist: bool,
    pick: Option<canvas_pick::CanvasPick>,
}

impl Placement {
    fn set(&mut self, tab: Option<u32>) {
        if self.tab != tab {
            self.generation += 1;
        }
        self.tab = tab;
    }

    fn open_on(&mut self, tab: u32) {
        self.sticky_open = true;
        self.set(Some(tab));
    }

    fn hide_temporarily(&mut self, tab: u32) -> bool {
        if self.tab == Some(tab) {
            self.set(None);
            return true;
        }
        false
    }

    fn close_explicitly(&mut self, tab: Option<u32>) -> bool {
        self.sticky_open = false;
        self.coexist = false;
        let should_hide = match tab {
            Some(id) => self.tab == Some(id),
            None => self.tab.is_some(),
        };
        if should_hide {
            self.set(None);
        }
        should_hide
    }
}

pub fn init(window: &Window) -> tauri::Result<()> {
    let app = window.app_handle();
    app.manage(Owner::default());
    insert::init_core(app);
    let profile = app.path().app_local_data_dir()?.join("PiDraftWebView");
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::App(ASSET.into()))
        .data_directory(profile)
        .devtools(false)
        .disable_drag_drop_handler()
        .on_navigation(|url| url.as_str() == ASSET_URL)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .bounds(Rect {
            position: LogicalPosition::new(-1, -1).into(),
            size: LogicalSize::new(1, 1).into(),
        });
    #[cfg(feature = "pi-insert-acceptance")]
    let builder = if insert::enabled(app) {
        builder.initialization_script(insert::PANEL_JS)
    } else {
        builder
    };
    let panel = window.add_child(builder)?;
    #[cfg(target_os = "windows")]
    crate::webview2::add_tab_shortcuts(&panel);
    chat::attach(&panel);
    #[cfg(feature = "pi-insert-acceptance")]
    if insert::enabled(app) {
        insert::attach_acceptance(&panel);
    }
    panel.hide()
}

#[allow(dead_code)]
pub fn is_busy(app: &AppHandle) -> bool {
    chat::is_busy(app)
}

pub fn on_main_close_requested(app: &AppHandle) -> CloseDecision {
    chat::on_close_requested(app)
}

pub fn on_exit_prompt_choice(app: &AppHandle, choice: Option<usize>) -> bool {
    chat::on_exit_prompt_choice(app, choice)
}

pub fn shut_down(app: &AppHandle) {
    chat::shut_down(app);
    drag::shut_down(app);
}

pub fn apply_theme(app: &AppHandle, theme: &serde_json::Value) {
    chat::apply_theme(app, theme);
}

fn hide_inner(app: &AppHandle, id: u32, clear_sticky: bool) {
    canvas_pick::cancel_for_tab(app, Some(id));
    insert::invalidate(app);
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let mut hid = false;
    {
        let mut owner = state.0.lock().unwrap();
        let should_hide = if clear_sticky {
            owner.close_explicitly(Some(id))
        } else {
            owner.hide_temporarily(id)
        };
        if should_hide {
            hid = true;
            if let Some(panel) = app.get_webview(LABEL) {
                let _ = panel.hide();
            }
        }
    }
    if hid {
        chat::set_panel_open(app, false);
    }
}

/// Hide without unloading, so returning to Pi does not recreate the draft
pub fn hide(app: &AppHandle, id: u32) {
    hide_inner(app, id, false);
}

pub(super) fn broadcast_indicator(app: &AppHandle, state: chat::PiIndicatorState) {
    let Ok(payload) = serde_json::to_string(&state) else {
        return;
    };
    let script = format!("window.__pigmaPiStatus?.({payload})");
    for webview in crate::tabs::scriptable_tabs(app) {
        let _ = webview.eval(&script);
    }
}

fn send_indicator_to_tab(app: &AppHandle, id: u32, state: chat::PiIndicatorState) {
    let Ok(payload) = serde_json::to_string(&state) else {
        return;
    };
    let script = format!("window.__pigmaPiStatus?.({payload})");
    if let Some(webview) = crate::tabs::scriptable(app, id) {
        let _ = webview.eval(&script);
    }
}

pub fn check_owner(app: &AppHandle) {
    canvas_pick::cancel_for_tab(app, None);
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let (id, sticky_open) = {
        let owner = state.0.lock().unwrap();
        (owner.tab, owner.sticky_open)
    };
    if let Some(id) = id.filter(|&id| !crate::tabs::pi_panel_source(app, id)) {
        chat::clear_selection_source(app);
        if !sticky_open || crate::tabs::active_pi_tab(app).is_none() {
            hide(app, id);
        }
    }
}

pub fn on_tab_activated(app: &AppHandle) {
    canvas_pick::cancel_for_tab(app, None);
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let (sticky_open, coexist, current_owner) = {
        let owner = state.0.lock().unwrap();
        (owner.sticky_open, owner.coexist, owner.tab)
    };
    if !sticky_open {
        if let Some(id) = current_owner.filter(|&id| !crate::tabs::pi_panel_source(app, id)) {
            hide(app, id);
        }
        return;
    }
    let Some((active_id, webview)) = crate::tabs::active_pi_tab(app) else {
        if let Some(id) = current_owner {
            hide(app, id);
        }
        return;
    };
    let script = format!("window.__pigmaPiRestore?.({{coexist:{coexist}}})");
    let _ = webview.eval(&script);
    if current_owner.is_some_and(|id| id != active_id) {
        state.0.lock().unwrap().set(None);
    }
    chat::request_selection_refresh(app, None);
}

fn maybe_restore_tab(app: &AppHandle, id: u32) {
    if !crate::tabs::pi_panel_source(app, id) {
        return;
    }
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let (sticky_open, coexist) = {
        let owner = state.0.lock().unwrap();
        (owner.sticky_open, owner.coexist)
    };
    if !sticky_open {
        return;
    }
    if let Some(webview) = crate::tabs::scriptable(app, id) {
        let script = format!("window.__pigmaPiRestore?.({{coexist:{coexist}}})");
        let _ = webview.eval(&script);
    }
}

pub fn toggle_active(app: &AppHandle) {
    let Some((_, webview)) = crate::tabs::active_pi_tab(app) else {
        return;
    };
    let _ = webview.eval("window.__pigmaPiToggle?.()");
}

pub(super) fn toggle_properties_panel(app: &AppHandle) {
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let Some(id) = state.0.lock().unwrap().tab else {
        return;
    };
    if let Some(tab) = crate::tabs::scriptable(app, id) {
        let _ = tab.eval("window.__pigmaPiToggleProperties?.()");
    }
}

pub(super) fn hide_active(app: &AppHandle) {
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let id = state.0.lock().unwrap().tab;
    let Some(id) = id else {
        state.0.lock().unwrap().close_explicitly(None);
        return;
    };
    if let Some(tab) = crate::tabs::scriptable(app, id) {
        if tab.eval("window.__pigmaPiHide?.()").is_ok() {
            return;
        }
    }
    hide_inner(app, id, true);
}

pub fn signal(app: &AppHandle, id: u32, url: &Url) {
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return;
    }
    if canvas_pick::signal(app, id, url) {
        return;
    }
    if url.path() == "/hide" && url.query().is_none() {
        hide_inner(app, id, true);
        if crate::tabs::pi_panel_source(app, id) {
            if let Some(tab) = crate::tabs::scriptable(app, id) {
                let _ = tab.set_focus();
            }
        }
        return;
    }
    if url.path() == "/status" && url.query().is_none() {
        send_indicator_to_tab(app, id, chat::indicator_state(app));
        maybe_restore_tab(app, id);
        return;
    }
    if url.path() == "/coexist" {
        if let Some(state) = app.try_state::<Owner>() {
            let mut owner = state.0.lock().unwrap();
            if owner.tab == Some(id) || owner.sticky_open {
                owner.coexist = url.query() == Some("1");
            }
        }
        return;
    }
    let path = url.path();
    let open_selection = path == "/open_selection";
    let open = path == "/open" || open_selection;
    let restore = path == "/restore";
    if !(open || restore || path == "/place") || !crate::tabs::pi_panel_source(app, id) {
        return;
    }
    let Some(query) = url.query().filter(|q| q.len() <= 24) else {
        return;
    };
    let Some(values) = query
        .split(',')
        .map(|value| value.parse::<u16>().ok())
        .collect::<Option<Vec<_>>>()
    else {
        return;
    };
    let [x, y, width, height] = values[..] else {
        return;
    };
    // Keep the child inside the editor viewport with bounded width
    if y > 160 || !(180..=640).contains(&width) || height < 140 {
        return;
    }
    let Some(panel) = app.get_webview(LABEL) else {
        return;
    };
    let Some(state) = app.try_state::<Owner>() else {
        return;
    };
    let scale = crate::tabs::scale(app);
    let Ok(size) = crate::tabs::content_size(app, &panel.window()) else {
        return;
    };
    let (left, top) = (f64::from(x) * scale, f64::from(y) * scale);
    let (w, h) = (f64::from(width) * scale, f64::from(height) * scale);
    if w > size.width * 0.65 || left + w > size.width + 3.0 || top + h > size.height + 3.0 {
        hide(app, id);
        return;
    }
    let mut owner = state.0.lock().unwrap();
    if restore && !owner.sticky_open {
        return;
    }
    if !(open || restore) && owner.tab != Some(id) {
        return;
    }
    let clamped_w = w.min(size.width);
    let mut clamped_left = left.min((size.width - clamped_w).max(0.0));
    // Snap flush to right and bottom edges when CSS floor rounding leaves a sub-2px sliver
    if (size.width - (clamped_left + clamped_w)).abs() <= scale + 2.0 {
        clamped_left = (size.width - clamped_w).max(0.0);
    }
    let mut clamped_h = h.min(size.height - top);
    if top == 0.0 && (size.height - clamped_h).abs() <= scale + 2.0 {
        clamped_h = size.height;
    }
    let bounds = Rect {
        position: LogicalPosition::new(clamped_left, crate::tabs::bar_height(app) + top).into(),
        size: LogicalSize::new(clamped_w, clamped_h).into(),
    };
    if panel
        .set_zoom(scale)
        .and_then(|()| panel.set_bounds(bounds))
        .is_err()
    {
        return;
    }
    if open || restore {
        // Tabs created after the panel may have a newer child HWND
        let _ = panel.with_webview(|platform| {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::UI::WindowsAndMessaging::{
                SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            };
            if let Some(webview) = platform.downcast_ref::<tauri_runtime_wry::Webview>() {
                let mut hwnd = HWND::default();
                unsafe {
                    if webview.controller().ParentWindow(&mut hwnd).is_ok() {
                        let _ = SetWindowPos(
                            hwnd,
                            Some(HWND_TOP),
                            0,
                            0,
                            0,
                            0,
                            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                        );
                    }
                }
            }
        });
        if owner.pick.as_ref().is_some_and(canvas_pick::CanvasPick::collapsed) {
            return;
        }
        if panel.show().is_ok() {
            if open {
                owner.open_on(id);
            } else {
                owner.set(Some(id));
            }
            drop(owner);
            chat::set_panel_open(app, true);
            if open {
                let _ = panel.set_focus();
                let _ = panel.eval("document.querySelector('textarea')?.focus()");
                let lock = if open_selection { crate::tabs::file_key_of(app, id).map(|key| (id, key)) } else { None };
                chat::request_selection_refresh(app, lock);
            } else if restore {
                chat::request_selection_refresh(app, None);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Placement;

    #[test]
    fn sticky_open_survives_temporary_hide_and_clears_on_explicit_close() {
        let mut p = Placement::default();
        p.open_on(1);
        assert_eq!(p.tab, Some(1));
        assert!(p.sticky_open);

        // Switching to a non-editor tab hides temporarily without clearing sticky intent
        assert!(p.hide_temporarily(1));
        assert_eq!(p.tab, None);
        assert!(p.sticky_open);

        // Restoring onto another design tab preserves sticky_open
        p.set(Some(2));
        assert_eq!(p.tab, Some(2));
        assert!(p.sticky_open);

        // Explicit close clears sticky_open and coexist
        p.coexist = true;
        assert!(p.close_explicitly(Some(2)));
        assert_eq!(p.tab, None);
        assert!(!p.sticky_open);
        assert!(!p.coexist);
    }

    #[test]
    fn temporary_hide_ignores_non_owner_tab() {
        let mut p = Placement::default();
        p.open_on(1);
        assert!(!p.hide_temporarily(2));
        assert_eq!(p.tab, Some(1));
        assert!(p.sticky_open);
    }
}
