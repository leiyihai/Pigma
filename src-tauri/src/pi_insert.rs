//! Controlled editor insert bridge. No socket, Tauri command, editor message
//! handler, caller-provided script, or remote URL. The editor only answers
//! native evals gated by a WebView2 read-only SharedBuffer invalidated on native
//! transitions. The #95 acceptance test-PNG trigger remains strictly behind
//! `#[cfg(feature = "pi-insert-acceptance")]`.

use std::cell::RefCell;
use std::collections::HashMap;
use std::hash::{BuildHasher, RandomState};
use std::sync::atomic::{fence, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_clipboard_manager::ClipboardExt;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment12, ICoreWebView2SharedBuffer, ICoreWebView2_17, ICoreWebView2_2,
    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
};
use webview2_com::CoTaskMemPWSTR;
use windows_core::Interface;
#[cfg(feature = "pi-insert-acceptance")]
use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
#[cfg(feature = "pi-insert-acceptance")]
use windows_core::PWSTR;

use super::Owner;
#[cfg(feature = "pi-insert-acceptance")]
use super::{ASSET_URL, LABEL};

#[cfg(feature = "pi-insert-acceptance")]
pub(super) const PANEL_JS: &str = include_str!("pi_insert_panel.js");
pub(super) const EDITOR_INIT_JS: &str = include_str!("pi_insert_editor_init.js");
#[cfg(feature = "pi-insert-acceptance")]
const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC";
const EDITOR: &str = include_str!("pi_insert_editor.js");
const EXPIRES: Duration = Duration::from_secs(60);
const DISPATCH: Duration = Duration::from_secs(2);
pub(super) const UNAVAILABLE: &str = "无法确认可写的回贴目标，未执行写入。";
pub(super) const STALE: &str = "回贴目标已变化或确认已过期，未执行写入。请重新确认。";
pub(super) const UNKNOWN: &str = "写入结果未知。请检查目标页面；不会自动重试。";
pub(super) const BUSY: &str = "当前已有回贴操作正在进行，请稍候。";

thread_local! {
    // Owned exclusively on the WebView2 UI thread. Entries are closed and
    // removed only after their mapped pointer is removed from `GateState::tabs`.
    static BUFFERS: RefCell<HashMap<u64, ICoreWebView2SharedBuffer>> = RefCell::new(HashMap::new());
}

#[cfg(feature = "pi-insert-acceptance")]
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Ready,
    Preview,
    Propose,
    Confirm { ticket: u32 },
    Cancel { ticket: u32 },
    Copy,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Target {
    pub file_key: String,
    pub file_name: String,
    pub page_id: String,
    pub page_name: String,
    pub document_epoch: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct InsertProposal {
    pub ticket: u32,
    pub tab: u32,
    pub target: Target,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum InsertOutcome {
    Written,
    Stale,
    Unavailable,
    Unknown,
    Busy,
}

impl InsertOutcome {
    pub(super) fn status(self, written_message: &'static str) -> (bool, &'static str, &'static str) {
        match self {
            InsertOutcome::Written => (true, "written", written_message),
            InsertOutcome::Stale => (false, "stale", STALE),
            InsertOutcome::Unavailable => (false, "unavailable", UNAVAILABLE),
            InsertOutcome::Unknown => (false, "unknown", UNKNOWN),
            InsertOutcome::Busy => (false, "busy", BUSY),
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct GeneratedImagePayload<'a> {
    pub png_base64: &'a str,
    pub width: u32,
    pub height: u32,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum EditorReply {
    Target {
        target: Target,
    },
    NeedGate,
    Unavailable,
    Stale,
    Written {
        target: Target,
        #[serde(rename = "nodeId")]
        node_id: String,
    },
    Unknown,
}

#[cfg(feature = "pi-insert-acceptance")]
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum PanelReply<'a> {
    Enabled,
    Preview {
        png: &'static str,
    },
    Confirm {
        ticket: u32,
        tab: u32,
        target: &'a Target,
    },
    Status {
        text: &'a str,
    },
}

#[derive(Debug, Clone, PartialEq)]
struct Source {
    tab: u32,
    generation: u64,
    key: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ConfirmationKind {
    Generated { image_id: u64 },
    #[cfg(feature = "pi-insert-acceptance")]
    Acceptance,
}

struct Confirmation {
    ticket: u32,
    kind: ConfirmationKind,
    source: Source,
    target: Target,
    gate_id: u64,
    gate_epoch: u64,
    expires: Instant,
}

#[derive(Default)]
struct State {
    pending: Option<Confirmation>,
    next: u32,
    busy: bool,
}

struct TabGate {
    gate_id: u64,
    ptr: usize,
}

#[derive(Default)]
struct GateState {
    epoch: u64,
    seq: u64,
    tabs: HashMap<u32, TabGate>,
}

impl GateState {
    fn clear(&mut self) {
        self.epoch = self.epoch.wrapping_add(1);
        for tab in self.tabs.values() {
            unsafe { write_slot(tab.ptr, 0) };
        }
    }

    fn arm(&mut self, tab_id: u32, expected_gate_id: u64, expected_epoch: u64) -> Option<u64> {
        if self.epoch != expected_epoch {
            return None;
        }
        let ptr = self
            .tabs
            .get(&tab_id)
            .filter(|tab| tab.gate_id == expected_gate_id)?
            .ptr;
        let token = next_token(&mut self.seq);
        unsafe { write_slot(ptr, token) };
        Some(token)
    }
}

struct GateClearGuard<'a>(&'a AppHandle);

impl Drop for GateClearGuard<'_> {
    fn drop(&mut self) {
        clear_gates(self.0);
    }
}

struct BusyGuard<'a>(&'a AppHandle);

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        finish(self.0);
    }
}

struct WritePayload<'a> {
    image: GeneratedImagePayload<'a>,
    layer_name: &'a str,
}

unsafe fn write_slot(ptr: usize, value: u64) {
    std::ptr::write_volatile(ptr as *mut u64, value);
    fence(Ordering::SeqCst);
}

fn next_token(seq: &mut u64) -> u64 {
    loop {
        *seq = seq.wrapping_add(1);
        let lo = RandomState::new().hash_one((*seq, 1u8)) as u32;
        let hi = RandomState::new().hash_one((*seq, 2u8)) as u32;
        if lo != 0 && hi != 0 {
            return (u64::from(hi) << 32) | u64::from(lo);
        }
    }
}

fn close_buffer_later(app: &AppHandle, gate_id: u64) {
    let _ = app.run_on_main_thread(move || {
        BUFFERS.with(|buffers| {
            if let Some(buffer) = buffers.borrow_mut().remove(&gate_id) {
                unsafe {
                    let _ = buffer.Close();
                }
            }
        });
    });
}

fn clear_gates(app: &AppHandle) {
    if let Some(gate) = app.try_state::<Mutex<GateState>>() {
        gate.lock().unwrap().clear();
    }
}

pub(super) fn init_core(app: &AppHandle) {
    if app.try_state::<Mutex<State>>().is_none() {
        app.manage(Mutex::new(State::default()));
    }
    if app.try_state::<Mutex<GateState>>().is_none() {
        app.manage(Mutex::new(GateState::default()));
    }
}

pub(super) fn invalidate(app: &AppHandle) {
    clear_gates(app);
    if let Some(state) = app.try_state::<Mutex<State>>() {
        state.lock().unwrap().pending = None;
    }
}

pub(super) fn on_tab_closed(app: &AppHandle, id: u32) {
    let removed = app.try_state::<Mutex<GateState>>().and_then(|gate| {
        let mut gate = gate.lock().unwrap();
        gate.epoch = gate.epoch.wrapping_add(1);
        let removed = gate.tabs.remove(&id)?;
        unsafe { write_slot(removed.ptr, 0) };
        Some(removed.gate_id)
    });
    if let Some(gate_id) = removed {
        close_buffer_later(app, gate_id);
    }
}

#[cfg(windows)]
mod win_clipboard {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::{copy_nonoverlapping, null_mut};
    use std::thread;
    use std::time::Duration;

    const GMEM_MOVEABLE: u32 = 0x0002;
    const CF_HDROP: u32 = 15;
    const CF_DIBV5: u32 = 17;
    const DROPEFFECT_COPY: u32 = 1;
    const BI_BITFIELDS: u32 = 3;
    const LCS_SRGB: u32 = 0x7352_4742;
    const LCS_GM_IMAGES: u32 = 4;
    const MAX_DIB_PIXELS: u64 = 40_000_000;

    #[repr(C)]
    struct DropFiles {
        p_files: u32,
        pt_x: i32,
        pt_y: i32,
        f_nc: i32,
        f_wide: i32,
    }

    const _: () = assert!(std::mem::size_of::<DropFiles>() == 20);

    #[repr(C)]
    struct BitmapV5Header {
        size: u32,
        width: i32,
        height: i32,
        planes: u16,
        bit_count: u16,
        compression: u32,
        size_image: u32,
        x_pels_per_meter: i32,
        y_pels_per_meter: i32,
        clr_used: u32,
        clr_important: u32,
        red_mask: u32,
        green_mask: u32,
        blue_mask: u32,
        alpha_mask: u32,
        cs_type: u32,
        endpoints: [i32; 9],
        gamma_red: u32,
        gamma_green: u32,
        gamma_blue: u32,
        intent: u32,
        profile_data: u32,
        profile_size: u32,
        reserved: u32,
    }

    const _: () = assert!(std::mem::size_of::<BitmapV5Header>() == 124);

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn RegisterClipboardFormatW(format_name: *const u16) -> u32;
        fn SetClipboardData(format: u32, mem: *mut c_void) -> *mut c_void;
        fn GetClipboardData(format: u32) -> *mut c_void;
    }

    #[link(name = "shell32")]
    extern "system" {
        fn DragQueryFileW(hdrop: *mut c_void, file_index: u32, file_buf: *mut u16, buf_chars: u32) -> u32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalLock(mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(mem: *mut c_void) -> i32;
        fn GlobalFree(mem: *mut c_void) -> *mut c_void;
    }

    pub(super) fn build_dibv5_from_png(png_bytes: &[u8]) -> Option<Vec<u8>> {
        let reader = image::ImageReader::with_format(
            std::io::Cursor::new(png_bytes),
            image::ImageFormat::Png,
        );
        let (w, h) = reader.into_dimensions().ok()?;
        if w == 0 || h == 0 || u64::from(w) * u64::from(h) > MAX_DIB_PIXELS {
            return None;
        }
        let rgba = image::load_from_memory_with_format(png_bytes, image::ImageFormat::Png)
            .ok()?
            .to_rgba8();
        let width = rgba.width();
        let height = rgba.height();
        let pixel_bytes = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
        let header_size = std::mem::size_of::<BitmapV5Header>();
        let header = BitmapV5Header {
            size: header_size as u32,
            width: i32::try_from(width).ok()?,
            height: i32::try_from(height).ok()?,
            planes: 1,
            bit_count: 32,
            compression: BI_BITFIELDS,
            size_image: u32::try_from(pixel_bytes).ok()?,
            x_pels_per_meter: 0,
            y_pels_per_meter: 0,
            clr_used: 0,
            clr_important: 0,
            red_mask: 0x00FF_0000,
            green_mask: 0x0000_FF00,
            blue_mask: 0x0000_00FF,
            alpha_mask: 0xFF00_0000,
            cs_type: LCS_SRGB,
            endpoints: [0; 9],
            gamma_red: 0,
            gamma_green: 0,
            gamma_blue: 0,
            intent: LCS_GM_IMAGES,
            profile_data: 0,
            profile_size: 0,
            reserved: 0,
        };
        let mut out = Vec::with_capacity(header_size + pixel_bytes);
        let header_bytes = unsafe {
            std::slice::from_raw_parts(
                (&header as *const BitmapV5Header).cast::<u8>(),
                header_size,
            )
        };
        out.extend_from_slice(header_bytes);
        let raw = rgba.as_raw();
        let row_bytes = width as usize * 4;
        // Bottom-up BGRA scanlines for widest Win32 clipboard compatibility.
        for y in (0..height as usize).rev() {
            let row = &raw[y * row_bytes..(y + 1) * row_bytes];
            for px in row.chunks_exact(4) {
                out.push(px[2]);
                out.push(px[1]);
                out.push(px[0]);
                out.push(px[3]);
            }
        }
        Some(out)
    }

    unsafe fn set_format(format: u32, bytes: &[u8]) -> bool {
        if format == 0 || bytes.is_empty() {
            return false;
        }
        let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
        if hmem.is_null() {
            return false;
        }
        let dst = GlobalLock(hmem);
        if dst.is_null() {
            GlobalFree(hmem);
            return false;
        }
        copy_nonoverlapping(bytes.as_ptr(), dst.cast::<u8>(), bytes.len());
        GlobalUnlock(hmem);
        if SetClipboardData(format, hmem).is_null() {
            GlobalFree(hmem);
            return false;
        }
        true
    }

    pub(super) fn build_hdrop_payload(path: &Path) -> Option<Vec<u8>> {
        let raw = path.to_string_lossy();
        if raw.is_empty() {
            return None;
        }
        let unc_path;
        let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            unc_path = format!(r"\\{rest}");
            &unc_path
        } else {
            raw.strip_prefix(r"\\?\").unwrap_or(&raw)
        };
        let wide: Vec<u16> = Path::new(stripped)
            .as_os_str()
            .encode_wide()
            .chain([0u16, 0u16])
            .collect();
        let header = DropFiles {
            p_files: std::mem::size_of::<DropFiles>() as u32,
            pt_x: 0,
            pt_y: 0,
            f_nc: 0,
            f_wide: 1,
        };
        let mut out = Vec::with_capacity(std::mem::size_of::<DropFiles>() + wide.len() * 2);
        let header_bytes = unsafe {
            std::slice::from_raw_parts(
                (&header as *const DropFiles).cast::<u8>(),
                std::mem::size_of::<DropFiles>(),
            )
        };
        out.extend_from_slice(header_bytes);
        for unit in wide {
            out.extend_from_slice(&unit.to_le_bytes());
        }
        Some(out)
    }

    unsafe fn open_clipboard_with_retry() -> bool {
        for attempt in 0..6 {
            if OpenClipboard(null_mut()) != 0 {
                return true;
            }
            if attempt < 5 {
                thread::sleep(Duration::from_millis(10));
            }
        }
        false
    }

    /// Writes `CF_HDROP` + `Preferred DropEffect = DROPEFFECT_COPY` (identical to Explorer Ctrl+C).
    /// Deliberately omits `CF_DIBV5`/`PNG` so Chromium/WebView2 exposes the file directly as
    /// `DataTransfer.files` without decoding & software-reencoding 4K bitmaps on Ctrl+V.
    pub(super) fn write_file_drop(path: &Path) -> bool {
        let Some(hdrop) = build_hdrop_payload(path) else {
            return false;
        };
        let effect_name: Vec<u16> = "Preferred DropEffect\0".encode_utf16().collect();
        let effect_bytes = DROPEFFECT_COPY.to_le_bytes();
        unsafe {
            let cf_effect = RegisterClipboardFormatW(effect_name.as_ptr());
            if !open_clipboard_with_retry() {
                return false;
            }
            let ok = if EmptyClipboard() != 0 {
                let drop_ok = set_format(CF_HDROP, &hdrop);
                if drop_ok && cf_effect != 0 {
                    let _ = set_format(cf_effect, &effect_bytes);
                }
                drop_ok
            } else {
                false
            };
            CloseClipboard();
            ok
        }
    }

    /// Reads local file paths copied in Windows Explorer via CF_HDROP
    pub(super) fn read_file_drop() -> Vec<std::path::PathBuf> {
        use std::ffi::OsString;
        use std::os::windows::ffi::OsStringExt;

        let mut paths = Vec::new();
        unsafe {
            if !open_clipboard_with_retry() {
                return paths;
            }
            let hdrop = GetClipboardData(CF_HDROP);
            if !hdrop.is_null() {
                let count = DragQueryFileW(hdrop, 0xFFFF_FFFF, null_mut(), 0).min(16);
                for index in 0..count {
                    let len = DragQueryFileW(hdrop, index, null_mut(), 0);
                    if len == 0 || len > 32_768 {
                        continue;
                    }
                    let mut buf = vec![0u16; len as usize + 1];
                    let written = DragQueryFileW(hdrop, index, buf.as_mut_ptr(), buf.len() as u32);
                    if written > 0 && (written as usize) <= buf.len() {
                        let os = OsString::from_wide(&buf[..written as usize]);
                        paths.push(std::path::PathBuf::from(os));
                    }
                }
            }
            CloseClipboard();
        }
        paths
    }

    /// Fallback when no file path can be staged: writes PNG + CF_DIBV5.
    pub(super) fn write_png_and_dib(png_bytes: &[u8]) -> bool {
        if png_bytes.len() < 8 || &png_bytes[..8] != b"\x89PNG\r\n\x1a\n" {
            return false;
        }
        let dib = build_dibv5_from_png(png_bytes);
        let png_name: [u16; 4] = [b'P' as u16, b'N' as u16, b'G' as u16, 0];
        unsafe {
            let cf_png = RegisterClipboardFormatW(png_name.as_ptr());
            if !open_clipboard_with_retry() {
                return false;
            }
            let ok = if EmptyClipboard() != 0 {
                let png_ok = set_format(cf_png, png_bytes);
                let dib_ok = dib.as_deref().is_some_and(|b| set_format(CF_DIBV5, b));
                png_ok || dib_ok
            } else {
                false
            };
            CloseClipboard();
            ok
        }
    }
}

pub(super) fn read_clipboard_files() -> Vec<std::path::PathBuf> {
    #[cfg(windows)]
    {
        return win_clipboard::read_file_drop();
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

pub(super) fn copy_image_file(path: &std::path::Path) -> bool {
    #[cfg(windows)]
    {
        return win_clipboard::write_file_drop(path);
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

pub(super) fn copy_png_bytes(app: &AppHandle, png_bytes: &[u8]) -> bool {
    #[cfg(windows)]
    {
        if let Some(staged) = super::drag::stage_clipboard_png(app, png_bytes) {
            if win_clipboard::write_file_drop(&staged) {
                return true;
            }
        }
        if win_clipboard::write_png_and_dib(png_bytes) {
            return true;
        }
    }
    tauri::image::Image::from_bytes(png_bytes)
        .ok()
        .map(|image| image.to_owned())
        .is_some_and(|image| app.clipboard().write_image(&image).is_ok())
}

#[cfg(feature = "pi-insert-acceptance")]
pub(super) fn enabled(app: &AppHandle) -> bool {
    matches!(
        app.config().identifier.as_str(),
        "io.github.leiyihai.myfigma.ligma-pi-insert-fixture"
            | "io.github.leiyihai.myfigma.ligma-pi-insert-acceptance"
    )
}

#[cfg(feature = "pi-insert-acceptance")]
pub(super) fn attach_acceptance(panel: &Webview) {
    let app = panel.app_handle().clone();
    if !enabled(&app) || panel.label() != LABEL || panel.window().label() != crate::tabs::MAIN {
        return;
    }
    init_core(&app);
    let _ = panel.with_webview(move |platform| unsafe {
        let Some(platform) = platform.downcast_ref::<tauri_runtime_wry::Webview>() else {
            return;
        };
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut source = PWSTR::null();
            args.Source(&mut source)?;
            if take_pwstr(source) != ASSET_URL {
                return Ok(());
            }
            let mut message = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut message).is_ok() {
                let text = take_pwstr(message);
                if text.len() <= 128 {
                    if let Ok(action) = serde_json::from_str(&text) {
                        dispatch(&app, action);
                    }
                }
            }
            Ok(())
        }));
        let mut token = 0;
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    });
}

#[cfg(feature = "pi-insert-acceptance")]
fn reply(app: &AppHandle, reply: PanelReply<'_>) {
    let Some(panel) = app.get_webview(LABEL) else {
        return;
    };
    let Ok(json) = serde_json::to_string(&reply) else {
        return;
    };
    let _ = panel.with_webview(move |platform| unsafe {
        let Some(platform) = platform.downcast_ref::<tauri_runtime_wry::Webview>() else {
            return;
        };
        if let Ok(core) = platform.controller().CoreWebView2() {
            let message = CoTaskMemPWSTR::from(json.as_str());
            let _ = core.PostWebMessageAsJson(*message.as_ref().as_pcwstr());
        }
    });
}

#[cfg(feature = "pi-insert-acceptance")]
fn status(app: &AppHandle, text: &str) {
    reply(app, PanelReply::Status { text });
}

fn source(app: &AppHandle) -> Option<Source> {
    let (tab, generation) = {
        let state = app.try_state::<Owner>()?;
        let owner = state.0.lock().unwrap();
        (owner.tab?, owner.generation)
    };
    if !crate::tabs::pi_panel_source(app, tab) {
        return None;
    }
    let key = crate::tabs::file_key_of(app, tab)?;
    if key.is_empty() || key.len() > 128 || !key.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    Some(Source {
        tab,
        generation,
        key,
    })
}

#[cfg(feature = "pi-insert-acceptance")]
fn dispatch(app: &AppHandle, action: Action) {
    match action {
        Action::Ready => reply(app, PanelReply::Enabled),
        Action::Preview if source(app).is_some() => reply(app, PanelReply::Preview { png: PNG }),
        Action::Copy if source(app).is_some() => {
            use base64::Engine;
            let copied = base64::engine::general_purpose::STANDARD
                .decode(PNG)
                .ok()
                .is_some_and(|bytes| copy_png_bytes(app, &bytes));
            status(
                app,
                if copied {
                    "已复制图片，可手动粘贴。"
                } else {
                    "复制图片失败。"
                },
            );
        }
        Action::Cancel { ticket } => {
            let state = app.state::<Mutex<State>>();
            let mut state = state.lock().unwrap();
            if state
                .pending
                .as_ref()
                .is_some_and(|p| p.ticket == ticket && p.kind == ConfirmationKind::Acceptance)
            {
                clear_gates(app);
                state.pending = None;
            }
        }
        Action::Propose | Action::Confirm { .. } => {
            let pending = {
                let state = app.state::<Mutex<State>>();
                let mut state = state.lock().unwrap();
                if state.busy {
                    return;
                }
                let pending = if let Action::Confirm { ticket } = action {
                    let pending = state.pending.take();
                    let Some(pending) = pending.filter(|p| {
                        p.ticket == ticket
                            && p.kind == ConfirmationKind::Acceptance
                            && Instant::now() < p.expires
                    }) else {
                        drop(state);
                        return status(app, STALE);
                    };
                    Some(pending)
                } else {
                    clear_gates(app);
                    state.pending = None;
                    None
                };
                state.busy = true;
                pending
            };
            let origin = source(app);
            let app = app.clone();
            std::thread::spawn(move || {
                if let Some(pending) = pending {
                    let outcome = commit_with_payload(
                        &app,
                        pending,
                        WritePayload {
                            image: GeneratedImagePayload {
                                png_base64: PNG,
                                width: 16,
                                height: 16,
                            },
                            layer_name: "Pi 测试图",
                        },
                    );
                    let (_, _, message) = outcome.status("已插入测试图片。");
                    status(&app, message);
                } else {
                    match propose_with_kind(&app, origin, ConfirmationKind::Acceptance) {
                        Ok(proposal) => reply(
                            &app,
                            PanelReply::Confirm {
                                ticket: proposal.ticket,
                                tab: proposal.tab,
                                target: &proposal.target,
                            },
                        ),
                        Err(msg) => status(&app, msg),
                    }
                }
            });
        }
        _ => {}
    }
}

pub(super) fn propose_generated(
    app: &AppHandle,
    image_id: u64,
) -> Result<InsertProposal, &'static str> {
    let Some(state_lock) = app.try_state::<Mutex<State>>() else {
        return Err(UNAVAILABLE);
    };
    {
        let mut state = state_lock.lock().unwrap();
        if state.busy {
            return Err(BUSY);
        }
        clear_gates(app);
        state.pending = None;
        state.busy = true;
    }
    let origin = source(app);
    propose_with_kind(app, origin, ConfirmationKind::Generated { image_id })
}

pub(super) fn commit_generated(
    app: &AppHandle,
    image_id: u64,
    ticket: u32,
    image: GeneratedImagePayload<'_>,
) -> InsertOutcome {
    let Some(state_lock) = app.try_state::<Mutex<State>>() else {
        return InsertOutcome::Unavailable;
    };
    let pending = {
        let mut state = state_lock.lock().unwrap();
        if state.busy {
            return InsertOutcome::Busy;
        }
        let matches = state.pending.as_ref().is_some_and(|p| {
            p.ticket == ticket
                && p.kind == ConfirmationKind::Generated { image_id }
                && Instant::now() < p.expires
        });
        if !matches {
            return InsertOutcome::Stale;
        }
        let Some(pending) = state.pending.take() else {
            return InsertOutcome::Stale;
        };
        state.busy = true;
        pending
    };
    commit_with_payload(
        app,
        pending,
        WritePayload {
            image,
            layer_name: "Pi 生成图",
        },
    )
}

pub(super) fn cancel_generated(app: &AppHandle, ticket: u32) {
    let Some(state_lock) = app.try_state::<Mutex<State>>() else {
        return;
    };
    let mut state = state_lock.lock().unwrap();
    if state.pending.as_ref().is_some_and(|p| {
        p.ticket == ticket && matches!(p.kind, ConfirmationKind::Generated { .. })
    }) {
        clear_gates(app);
        state.pending = None;
    }
}

fn ensure_gate(app: &AppHandle, webview: &Webview, tab_id: u32, force_post: bool) -> Option<u64> {
    let existing = {
        let gate = app.try_state::<Mutex<GateState>>()?;
        let gate = gate.lock().unwrap();
        gate.tabs.get(&tab_id).map(|tab| tab.gate_id)
    };
    if let Some(gate_id) = existing {
        if !force_post {
            return Some(gate_id);
        }
        let (tx, rx) = mpsc::sync_channel(1);
        webview
            .with_webview(move |platform| unsafe {
                let posted = (|| -> Option<()> {
                    let platform = platform.downcast_ref::<tauri_runtime_wry::Webview>()?;
                    let core17 = platform
                        .controller()
                        .CoreWebView2()
                        .ok()?
                        .cast::<ICoreWebView2_17>()
                        .ok()?;
                    let buffer = BUFFERS.with(|b| b.borrow().get(&gate_id).cloned())?;
                    let meta = format!(r#"{{"kind":"myfigma-pi-insert-gate","id":"{gate_id}"}}"#);
                    let meta_w = CoTaskMemPWSTR::from(meta.as_str());
                    core17
                        .PostSharedBufferToScript(
                            &buffer,
                            COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                            *meta_w.as_ref().as_pcwstr(),
                        )
                        .ok()?;
                    Some(())
                })()
                .is_some();
                let _ = tx.send(posted);
            })
            .ok()?;
        return rx.recv_timeout(DISPATCH).ok().filter(|&ok| ok).map(|_| gate_id);
    }

    let gate_id = {
        let gate = app.try_state::<Mutex<GateState>>()?;
        let mut gate = gate.lock().unwrap();
        gate.seq = gate.seq.wrapping_add(1).max(1);
        gate.seq
    };
    let (tx, rx) = mpsc::sync_channel(1);
    webview
        .with_webview(move |platform| unsafe {
            let ptr = (|| -> Option<usize> {
                let platform = platform.downcast_ref::<tauri_runtime_wry::Webview>()?;
                let core = platform.controller().CoreWebView2().ok()?;
                let env12 = core
                    .cast::<ICoreWebView2_2>()
                    .ok()?
                    .Environment()
                    .ok()?
                    .cast::<ICoreWebView2Environment12>()
                    .ok()?;
                let buffer = env12.CreateSharedBuffer(8).ok()?;
                let mut ptr = std::ptr::null_mut();
                buffer.Buffer(&mut ptr).ok()?;
                if ptr.is_null() || !(ptr as usize).is_multiple_of(8) {
                    let _ = buffer.Close();
                    return None;
                }
                write_slot(ptr as usize, 0);
                let core17 = core.cast::<ICoreWebView2_17>().ok()?;
                let meta = format!(r#"{{"kind":"myfigma-pi-insert-gate","id":"{gate_id}"}}"#);
                let meta_w = CoTaskMemPWSTR::from(meta.as_str());
                if core17
                    .PostSharedBufferToScript(
                        &buffer,
                        COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                        *meta_w.as_ref().as_pcwstr(),
                    )
                    .is_err()
                {
                    let _ = buffer.Close();
                    return None;
                }
                BUFFERS.with(|buffers| {
                    buffers.borrow_mut().insert(gate_id, buffer);
                });
                Some(ptr as usize)
            })();
            let _ = tx.send(ptr);
        })
        .ok()?;
    let ptr = rx.recv_timeout(DISPATCH).ok()??;
    let replaced = {
        let gate = app.try_state::<Mutex<GateState>>()?;
        let mut gate = gate.lock().unwrap();
        let old = gate.tabs.insert(tab_id, TabGate { gate_id, ptr });
        if let Some(old) = old {
            unsafe { write_slot(old.ptr, 0) };
            Some(old.gate_id)
        } else {
            None
        }
    };
    if let Some(old_id) = replaced {
        close_buffer_later(app, old_id);
    }
    Some(gate_id)
}

fn arm_gate(app: &AppHandle, tab_id: u32, expected_gate_id: u64, expected_epoch: u64) -> Option<u64> {
    let gate = app.try_state::<Mutex<GateState>>()?;
    let mut gate = gate.lock().unwrap();
    gate.arm(tab_id, expected_gate_id, expected_epoch)
}

fn eval(
    app: &AppHandle,
    origin: &Source,
    gate_id: u64,
    expected: Option<&Target>,
    payload: Option<&WritePayload<'_>>,
    token: Option<u64>,
) -> Option<EditorReply> {
    let webview = crate::tabs::scriptable(app, origin.tab)?;
    let deadline = (SystemTime::now().duration_since(UNIX_EPOCH).ok()? + DISPATCH).as_millis();
    let args = serde_json::json!({
        "fileKey": origin.key,
        "deadline": deadline as u64,
        "expected": expected,
        "png": payload.map(|p| p.image.png_base64),
        "width": payload.map(|p| p.image.width),
        "height": payload.map(|p| p.image.height),
        "layerName": payload.map(|p| p.layer_name),
        "gateId": gate_id.to_string(),
        "tokenLo": token.map(|t| t as u32),
        "tokenHi": token.map(|t| (t >> 32) as u32),
    });
    let (tx, rx) = mpsc::sync_channel(1);
    webview
        .eval_with_callback(format!("({EDITOR})({args})"), move |json| {
            drop(tx.send(json))
        })
        .ok()?;
    let json = rx
        .recv_timeout(DISPATCH + Duration::from_millis(300))
        .ok()?;
    if json.len() > 8192 {
        return None;
    }
    serde_json::from_str(&json).ok()
}

fn finish(app: &AppHandle) {
    if let Some(state) = app.try_state::<Mutex<State>>() {
        state.lock().unwrap().busy = false;
    }
}

fn propose_with_kind(
    app: &AppHandle,
    origin: Option<Source>,
    kind: ConfirmationKind,
) -> Result<InsertProposal, &'static str> {
    let _busy = BusyGuard(app);
    let result = origin.and_then(|origin| {
        let webview = crate::tabs::scriptable(app, origin.tab)?;
        let mut gate_id = ensure_gate(app, &webview, origin.tab, false)?;
        for attempt in 0..4 {
            let gate_epoch = app.try_state::<Mutex<GateState>>()?.lock().unwrap().epoch;
            match eval(app, &origin, gate_id, None, None, None)? {
                EditorReply::Target { target }
                    if target.file_key == origin.key
                        && source(app).as_ref() == Some(&origin) =>
                {
                    let current_epoch = app.try_state::<Mutex<GateState>>()?.lock().unwrap().epoch;
                    if current_epoch != gate_epoch {
                        return None;
                    }
                    return Some((origin, target, gate_id, gate_epoch));
                }
                EditorReply::NeedGate if attempt < 3 => {
                    if attempt == 0 {
                        gate_id = ensure_gate(app, &webview, origin.tab, true)?;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                _ => return None,
            }
        }
        None
    });
    let Some((source, target, gate_id, gate_epoch)) = result else {
        return Err(UNAVAILABLE);
    };
    let state = app.state::<Mutex<State>>();
    let mut state = state.lock().unwrap();
    let Some(ticket) = state.next.checked_add(1) else {
        return Err(UNAVAILABLE);
    };
    state.next = ticket;
    let proposal = InsertProposal {
        ticket,
        tab: source.tab,
        target: target.clone(),
    };
    state.pending = Some(Confirmation {
        ticket,
        kind,
        source,
        target,
        gate_id,
        gate_epoch,
        expires: Instant::now() + EXPIRES,
    });
    Ok(proposal)
}

fn commit_with_payload(
    app: &AppHandle,
    pending: Confirmation,
    payload: WritePayload<'_>,
) -> InsertOutcome {
    let _busy = BusyGuard(app);
    if app.try_state::<Mutex<GateState>>().is_none() {
        return InsertOutcome::Unavailable;
    }
    if source(app).as_ref() != Some(&pending.source) || Instant::now() >= pending.expires {
        return InsertOutcome::Stale;
    }
    let Some(token) = arm_gate(app, pending.source.tab, pending.gate_id, pending.gate_epoch) else {
        return InsertOutcome::Stale;
    };
    // Always zero the SharedBuffer before returning (including on timeout).
    let _guard = GateClearGuard(app);
    if source(app).as_ref() != Some(&pending.source) || Instant::now() >= pending.expires {
        return InsertOutcome::Stale;
    }
    match eval(
        app,
        &pending.source,
        pending.gate_id,
        Some(&pending.target),
        Some(&payload),
        Some(token),
    ) {
        Some(EditorReply::Written { target, node_id })
            if target == pending.target
                && !node_id.trim().is_empty()
                && node_id.len() <= 128 =>
        {
            InsertOutcome::Written
        }
        Some(EditorReply::Stale) => InsertOutcome::Stale,
        Some(EditorReply::Unavailable) => InsertOutcome::Unavailable,
        _ => InsertOutcome::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_confirmation(gate_id: u64, gate_epoch: u64) -> Confirmation {
        Confirmation {
            ticket: 1,
            kind: ConfirmationKind::Generated { image_id: 10 },
            source: Source {
                tab: 3,
                generation: 2,
                key: "SameKey123".to_string(),
            },
            target: Target {
                file_key: "SameKey123".to_string(),
                file_name: "Same Name".to_string(),
                page_id: "1:1".to_string(),
                page_name: "Page One".to_string(),
                document_epoch: 12345.0,
            },
            gate_id,
            gate_epoch,
            expires: Instant::now() + EXPIRES,
        }
    }

    #[test]
    fn pi_insert_invalidate_between_propose_and_commit_rejects_even_with_identical_source() {
        let mut slot = Box::new(0u64);
        let ptr = (&mut *slot as *mut u64) as usize;
        let mut gate = GateState::default();
        gate.tabs.insert(3, TabGate { gate_id: 42, ptr });

        // Capture gate_epoch at propose time.
        let pending = sample_confirmation(42, gate.epoch);
        let unchanged_source = pending.source.clone();

        // Simulate invalidate() between propose and commit while source(app) & documentEpoch stay identical.
        gate.clear();
        assert_eq!(pending.source, unchanged_source);
        assert_eq!(*slot, 0);

        let armed = gate.arm(pending.source.tab, pending.gate_id, pending.gate_epoch);
        assert_eq!(
            armed, None,
            "invalidate() between propose and commit must make arm_gate return None / Stale"
        );
        assert_eq!(*slot, 0, "SharedBuffer slot must remain zeroed when stale");

        // Fresh propose capturing the new gate_epoch succeeds and writes a non-zero token.
        let fresh = sample_confirmation(42, gate.epoch);
        let token = gate
            .arm(fresh.source.tab, fresh.gate_id, fresh.gate_epoch)
            .expect("fresh confirmation with matching gate_epoch must arm");
        assert_ne!(token, 0);
        assert_eq!(*slot, token);

        // Subsequent clear() zeroes the SharedBuffer slot and increments epoch.
        gate.clear();
        assert_eq!(*slot, 0);
        assert_eq!(
            gate.arm(fresh.source.tab, fresh.gate_id, fresh.gate_epoch),
            None
        );
    }

    #[test]
    fn pi_insert_outcome_status_maps_all_variants_consistently() {
        assert_eq!(
            InsertOutcome::Written.status("已插入当前页面。"),
            (true, "written", "已插入当前页面。")
        );
        assert_eq!(
            InsertOutcome::Stale.status("unused"),
            (false, "stale", STALE)
        );
        assert_eq!(
            InsertOutcome::Unavailable.status("unused"),
            (false, "unavailable", UNAVAILABLE)
        );
        assert_eq!(
            InsertOutcome::Unknown.status("unused"),
            (false, "unknown", UNKNOWN)
        );
        assert_eq!(
            InsertOutcome::Busy.status("unused"),
            (false, "busy", BUSY)
        );
    }

    #[cfg(windows)]
    #[test]
    fn pi_insert_dibv5_builder_converts_png_to_bottom_up_bgra() {
        let mut rgba = image::RgbaImage::new(2, 2);
        // Top row (y=0): red, green; Bottom row (y=1): blue, semi-transparent white
        rgba.put_pixel(0, 0, image::Rgba([255, 0, 0, 255]));
        rgba.put_pixel(1, 0, image::Rgba([0, 255, 0, 255]));
        rgba.put_pixel(0, 1, image::Rgba([0, 0, 255, 255]));
        rgba.put_pixel(1, 1, image::Rgba([255, 255, 255, 128]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgba8(rgba)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let dib = win_clipboard::build_dibv5_from_png(&png).expect("valid PNG builds DIBV5");
        assert_eq!(dib.len(), 124 + 2 * 2 * 4);
        assert_eq!(u32::from_le_bytes(dib[0..4].try_into().unwrap()), 124);
        // Bottom row (y=1) comes first in bottom-up BGRA: (0,1)=blue -> [255,0,0,255], (1,1)=[255,255,255,128]
        assert_eq!(&dib[124..128], &[255, 0, 0, 255]);
        assert_eq!(&dib[128..132], &[255, 255, 255, 128]);
        // Top row (y=0) comes second: (0,0)=red -> [0,0,255,255], (1,0)=green -> [0,255,0,255]
        assert_eq!(&dib[132..136], &[0, 0, 255, 255]);
        assert_eq!(&dib[136..140], &[0, 255, 0, 255]);
    }

    #[cfg(windows)]
    #[test]
    fn pi_insert_hdrop_builder_strips_extended_prefix_and_double_terminates() {
        let payload = win_clipboard::build_hdrop_payload(std::path::Path::new(
            r"\\?\E:\GitRay\MyFigma\4k-artifact.png",
        ))
        .expect("valid path builds CF_HDROP payload");
        assert_eq!(u32::from_le_bytes(payload[0..4].try_into().unwrap()), 20);
        assert_eq!(i32::from_le_bytes(payload[16..20].try_into().unwrap()), 1);
        let units: Vec<u16> = payload[20..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        assert_eq!(units.last_chunk::<2>(), Some(&[0u16, 0u16]));
        let text = String::from_utf16(&units[..units.len() - 2]).unwrap();
        assert_eq!(text, r"E:\GitRay\MyFigma\4k-artifact.png");
    }
}
