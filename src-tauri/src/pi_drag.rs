//! Native Windows Shell drag-and-drop for conversation PNG images onto Figma canvas.
//! Uses direct FFI to `shell32.dll` (and `ole32.dll` for COM init in tests) with zero new crates.

use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::SystemTime;

use tauri::{AppHandle, Manager};

pub(super) const MAX_DRAG_IMAGE_BYTES: usize = 16 * 1024 * 1024;
pub(super) const MAX_DRAG_FILES: usize = 16;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const DROPEFFECT_COPY: u32 = 1;
const S_OK: i32 = 0;

static DRAG_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
static NEXT_CLIPBOARD_SEQ: AtomicU64 = AtomicU64::new(1);

#[repr(C)]
#[derive(Clone, Copy)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

// {43826d1e-e718-42ee-bc55-a1e261c37bfe}
const IID_ISHELLITEM: Guid = Guid {
    data1: 0x43826d1e,
    data2: 0xe718,
    data3: 0x42ee,
    data4: [0xbc, 0x55, 0xa1, 0xe2, 0x61, 0xc3, 0x7b, 0xfe],
};

// {b8c0bd9f-ed24-455c-83e6-d5390c4fe8c4}
const BHID_DATAOBJECT: Guid = Guid {
    data1: 0xb8c0bd9f,
    data2: 0xed24,
    data3: 0x455c,
    data4: [0x83, 0xe6, 0xd5, 0x39, 0x0c, 0x4f, 0xe8, 0xc4],
};

// {0000010e-0000-0000-c000-000000000046}
const IID_IDATAOBJECT: Guid = Guid {
    data1: 0x0000010e,
    data2: 0x0000,
    data3: 0x0000,
    data4: [0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
};

#[repr(C)]
struct IUnknownVtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> i32,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
}

#[repr(C)]
struct IShellItemVtbl {
    base: IUnknownVtbl,
    bind_to_handler: unsafe extern "system" fn(
        *mut c_void,
        *mut c_void,
        *const Guid,
        *const Guid,
        *mut *mut c_void,
    ) -> i32,
}

#[link(name = "shell32")]
extern "system" {
    fn SHCreateItemFromParsingName(
        psz_path: *const u16,
        pbc: *mut c_void,
        riid: *const Guid,
        ppv: *mut *mut c_void,
    ) -> i32;

    fn SHDoDragDrop(
        hwnd: *mut c_void,
        pdtobj: *mut c_void,
        pdsrc: *mut c_void,
        dw_effect: u32,
        pdw_effect: *mut u32,
    ) -> i32;
}

/// RAII wrapper for a raw COM interface pointer that always calls `IUnknown::Release` on drop.
struct ComPtr(*mut c_void);

impl ComPtr {
    unsafe fn from_raw(ptr: *mut c_void) -> Option<Self> {
        if ptr.is_null() {
            None
        } else {
            Some(Self(ptr))
        }
    }

    fn as_ptr(&self) -> *mut c_void {
        self.0
    }
}

impl Drop for ComPtr {
    fn drop(&mut self) {
        unsafe {
            let vtbl = *(self.0 as *const *const IUnknownVtbl);
            ((*vtbl).release)(self.0);
        }
    }
}

struct DragGuard;

impl Drop for DragGuard {
    fn drop(&mut self) {
        DRAG_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

pub(super) fn validate_png_bytes(bytes: &[u8]) -> Result<(), &'static str> {
    if bytes.is_empty() || bytes.len() > MAX_DRAG_IMAGE_BYTES {
        return Err("图片大小超出限制（单张不超过 16 MiB）。");
    }
    if !bytes.starts_with(&PNG_SIGNATURE) {
        return Err("不是有效的 PNG 图片。");
    }
    Ok(())
}

fn sanitize_prefix(prefix: &str) -> String {
    let cleaned: String = prefix
        .chars()
        .filter(|ch| ch.is_alphanumeric() || *ch == '-' || *ch == '_')
        .take(32)
        .collect();
    if cleaned.is_empty() {
        "Pi-图片".to_string()
    } else {
        cleaned
    }
}

fn prune_drag_dir(dir: &Path, keep: &Path) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(SystemTime, PathBuf)> = read_dir
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_file() {
                return None;
            }
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            Some((modified, path))
        })
        .collect();
    if files.len() <= MAX_DRAG_FILES {
        return;
    }
    // Sort oldest first; tie-break by path for deterministic pruning.
    files.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut excess = files.len().saturating_sub(MAX_DRAG_FILES);
    for (_, path) in files {
        if excess == 0 {
            break;
        }
        if path == keep {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            excess -= 1;
        }
    }
}

pub(super) fn materialize_drag_png(
    dir: &Path,
    prefix: &str,
    id: u64,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    validate_png_bytes(bytes).map_err(str::to_string)?;
    std::fs::create_dir_all(dir).map_err(|e| format!("无法创建拖拽缓存目录：{e}"))?;
    let safe_prefix = sanitize_prefix(prefix);
    let file_path = dir.join(format!("{safe_prefix}-{id}.png"));
    std::fs::write(&file_path, bytes).map_err(|e| format!("无法写入拖拽图片：{e}"))?;
    prune_drag_dir(dir, &file_path);
    Ok(file_path)
}

pub(super) fn cleanup_drag_dir(dir: &Path) {
    if !dir.exists() {
        return;
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            if path.is_file() {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    let _ = std::fs::remove_dir(dir);
}

fn drag_dir_for(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|base| base.join("pi-drag"))
}

fn wide_shell_path(path: &Path) -> Vec<u16> {
    let raw = path.to_string_lossy();
    let unc_path;
    let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        unc_path = format!(r"\\{rest}");
        &unc_path
    } else {
        raw.strip_prefix(r"\\?\").unwrap_or(&raw)
    };
    Path::new(stripped)
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn create_shell_data_object(path: &Path) -> Result<ComPtr, i32> {
    let wide = wide_shell_path(path);
    let mut raw_item: *mut c_void = null_mut();
    let hr = unsafe {
        SHCreateItemFromParsingName(wide.as_ptr(), null_mut(), &IID_ISHELLITEM, &mut raw_item)
    };
    if hr < 0 {
        return Err(hr);
    }
    let item = unsafe { ComPtr::from_raw(raw_item) }.ok_or(-1)?;
    let mut raw_data: *mut c_void = null_mut();
    let hr_bind = unsafe {
        let vtbl = *(item.as_ptr() as *const *const IShellItemVtbl);
        ((*vtbl).bind_to_handler)(
            item.as_ptr(),
            null_mut(),
            &BHID_DATAOBJECT,
            &IID_IDATAOBJECT,
            &mut raw_data,
        )
    };
    if hr_bind < 0 {
        return Err(hr_bind);
    }
    unsafe { ComPtr::from_raw(raw_data) }.ok_or(-1)
}

fn perform_shell_drag(path: &Path) -> bool {
    let Ok(data_object) = create_shell_data_object(path) else {
        return false;
    };
    let mut effect: u32 = 0;
    let hr = unsafe {
        SHDoDragDrop(
            null_mut(),
            data_object.as_ptr(),
            null_mut(),
            DROPEFFECT_COPY,
            &mut effect,
        )
    };
    hr >= S_OK && effect != 0
}

pub(super) fn stage_clipboard_png(app: &AppHandle, png_bytes: &[u8]) -> Option<PathBuf> {
    let dir = drag_dir_for(app)?;
    let seq = NEXT_CLIPBOARD_SEQ.fetch_add(1, Ordering::Relaxed);
    materialize_drag_png(&dir, "Pigma-复制图", seq, png_bytes).ok()
}

pub(super) fn start_file_drag(
    app: &AppHandle,
    prefix: &str,
    id: u64,
    png_bytes: &[u8],
) -> bool {
    if validate_png_bytes(png_bytes).is_err() {
        return false;
    }
    if DRAG_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return false;
    }
    let Some(dir) = drag_dir_for(app) else {
        DRAG_IN_PROGRESS.store(false, Ordering::SeqCst);
        return false;
    };
    let Ok(file_path) = materialize_drag_png(&dir, prefix, id, png_bytes) else {
        DRAG_IN_PROGRESS.store(false, Ordering::SeqCst);
        return false;
    };
    enqueue_drag(app, file_path, None)
}

pub(super) fn start_original_drag(app: &AppHandle, path: PathBuf, file: std::fs::File) -> bool {
    if DRAG_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return false;
    }
    enqueue_drag(app, path, Some(file))
}

fn enqueue_drag(
    app: &AppHandle,
    file_path: PathBuf,
    locked_original: Option<std::fs::File>,
) -> bool {
    if app
        .run_on_main_thread(move || {
            let _guard = DragGuard;
            let _locked_original = locked_original;
            // Avoid hanging inside OLE DoDragDrop if the user already released the button.
            if !crate::webview2::left_button_down() {
                return;
            }
            let _ = perform_shell_drag(&file_path);
        })
        .is_err()
    {
        DRAG_IN_PROGRESS.store(false, Ordering::SeqCst);
        return false;
    }
    true
}

pub(super) fn shut_down(app: &AppHandle) {
    if let Some(dir) = drag_dir_for(app) {
        cleanup_drag_dir(&dir);
    }
}

#[cfg(test)]
#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(pv_reserved: *const c_void, dw_co_init: u32) -> i32;
    fn CoUninitialize();
}

#[cfg(test)]
pub(super) fn smoke_create_shell_data_object(path: &Path) -> Result<(), i32> {
    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    let hr_init = unsafe { CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED) };
    let should_uninit = hr_init >= 0;
    let res = create_shell_data_object(path).map(|_data_obj| ());
    if should_uninit {
        unsafe { CoUninitialize() };
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    const VALID_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC";

    fn valid_png() -> Vec<u8> {
        base64::engine::general_purpose::STANDARD
            .decode(VALID_PNG_B64)
            .unwrap()
    }

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "myfigma-pi-drag-{label}-{}-{nanos}",
            std::process::id()
        ))
    }

    #[test]
    fn validate_png_bytes_rejects_empty_non_png_and_oversized() {
        assert!(validate_png_bytes(&[]).is_err());
        assert!(validate_png_bytes(b"not a png file").is_err());
        let mut oversized = vec![0u8; MAX_DRAG_IMAGE_BYTES + 1];
        oversized[..8].copy_from_slice(&PNG_SIGNATURE);
        assert!(validate_png_bytes(&oversized).is_err());
        assert!(validate_png_bytes(&valid_png()).is_ok());
    }

    #[test]
    fn materialize_drag_png_creates_safe_filename_enforces_max_16_and_cleans_up() {
        let dir = unique_temp_dir("bounded");
        let png = valid_png();

        // Unsafe prefix characters must be sanitized and never escape dir
        let escaped = materialize_drag_png(&dir, "../evil\\name:1", 7, &png).unwrap();
        assert_eq!(escaped.parent(), Some(dir.as_path()));
        let name = escaped.file_name().unwrap().to_string_lossy();
        assert!(name.ends_with("-7.png"), "unexpected filename: {name}");
        assert!(!name.contains(".."));
        assert!(!name.contains('\\'));
        assert!(!name.contains('/'));
        assert!(!name.contains(':'));
        assert_eq!(std::fs::read(&escaped).unwrap(), png);

        // Write 20 files -> directory keeps at most MAX_DRAG_FILES (16)
        for id in 10..30u64 {
            let p = materialize_drag_png(&dir, "Pi-生成图", id, &png).unwrap();
            assert!(p.is_file());
        }
        let entries: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert!(
            entries.len() <= MAX_DRAG_FILES,
            "expected <= {MAX_DRAG_FILES} drag files, got {}",
            entries.len()
        );
        // Most recent file must still exist
        assert!(dir.join("Pi-生成图-29.png").is_file());

        // Cleanup removes files and directory
        cleanup_drag_dir(&dir);
        assert!(!dir.exists(), "drag dir should be removed after cleanup");
    }

    #[test]
    fn shell_item_binds_to_idataobject_on_real_windows() {
        let dir = unique_temp_dir("com-smoke");
        let png = valid_png();
        let file = materialize_drag_png(&dir, "Pi-生成图", 42, &png).unwrap();
        let res = smoke_create_shell_data_object(&file);
        cleanup_drag_dir(&dir);
        assert!(
            res.is_ok(),
            "SHCreateItemFromParsingName + BindToHandler(BHID_DataObject) failed: {res:?}"
        );
    }
}
