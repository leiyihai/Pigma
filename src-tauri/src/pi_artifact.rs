//! Session history keeps only a preview and a checked reference to a project image
use std::fs::{self, File, OpenOptions};
use std::io::{Cursor, Read};
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};

use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub(super) const DIALOG: &str = "pigma:image:1";
pub(super) const TOOL: &str = "publish_generated_image";
const MAX_SOURCE: u64 = 16 * 1024 * 1024;
const MAX_RECORD: u64 = 6 * 1024 * 1024;
const UNAVAILABLE: &str = "原图已移动、删除、变更或不可访问，仅有预览。";

#[derive(Clone)]
pub(super) struct Scope {
    workspace: PathBuf,
    records: PathBuf,
}

#[derive(Serialize, Deserialize)]
struct Record {
    path: PathBuf,
    digest: String,
    width: u32,
    height: u32,
    preview_width: u32,
    preview_height: u32,
    preview: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    thread_turn: Option<u32>,
}

pub(super) struct Published {
    scope: Scope,
    record: Record,
}

pub(super) struct Opened {
    pub(super) path: PathBuf,
    pub(super) file: File,
    pub(super) bytes: Vec<u8>,
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn safe_relative(path: &Path) -> bool {
    !path.as_os_str().is_empty()
        && path.components().all(
            |part| matches!(part, Component::Normal(name) if !name.to_string_lossy().contains(':')),
        )
}

fn safe_input_relative(path: &Path) -> bool {
    let mut has_normal = false;
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::Normal(name) if !name.to_string_lossy().contains(':') => {
                has_normal = true;
            }
            _ => return false,
        }
    }
    has_normal
}

fn open(path: &Path, max: u64) -> Option<(File, Vec<u8>)> {
    // Share with readers only, keeping the verified file stable through native drag
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > max {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    (&mut file).take(max + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 == meta.len()).then_some((file, bytes))
}

fn format(bytes: &[u8]) -> Option<(&'static str, ImageFormat)> {
    match image::guess_format(bytes).ok()? {
        ImageFormat::Png => Some(("image/png", ImageFormat::Png)),
        ImageFormat::Jpeg => Some(("image/jpeg", ImageFormat::Jpeg)),
        ImageFormat::WebP => Some(("image/webp", ImageFormat::WebP)),
        ImageFormat::Gif => Some(("image/gif", ImageFormat::Gif)),
        _ => None,
    }
}

pub(crate) const MAX_THREAD_ID_LEN: usize = 256;

pub(crate) fn sanitize_thread_id(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| {
            !s.is_empty() && s.len() <= MAX_THREAD_ID_LEN && !s.chars().any(char::is_control)
        })
        .map(str::to_string)
}

impl Scope {
    pub(super) fn new(workspace: PathBuf, session_dir: PathBuf) -> Self {
        Self {
            workspace,
            records: session_dir.join("original-image-index"),
        }
    }

    fn resolve(&self, path: &Path) -> Option<(PathBuf, PathBuf)> {
        let root = fs::canonicalize(&self.workspace).ok()?;
        let input = if path.is_absolute() {
            path.to_path_buf()
        } else {
            if !safe_input_relative(path) {
                return None;
            }
            root.join(path)
        };
        let absolute = fs::canonicalize(input).ok()?;
        let relative = absolute.strip_prefix(&root).ok()?.to_path_buf();
        safe_relative(&relative).then_some((absolute, relative))
    }

    #[cfg(test)]
    pub(super) fn publish(&self, path: &str, started: SystemTime) -> Result<Value, &'static str> {
        self.publish_with_meta(path, started, None, None)
    }

    pub(super) fn publish_with_meta(
        &self,
        path: &str,
        started: SystemTime,
        thread_id: Option<&str>,
        thread_turn: Option<u32>,
    ) -> Result<Value, &'static str> {
        let (absolute, path) = self
            .resolve(Path::new(path))
            .ok_or("只能交付项目工作区内的图片文件。")?;
        let (file, bytes) =
            open(&absolute, MAX_SOURCE).ok_or("无法读取原图，或文件超过 16 MiB。")?;
        let modified = file
            .metadata()
            .and_then(|m| m.modified())
            .map_err(|_| "无法核对文件修改时间。")?;
        if modified + Duration::from_millis(500) < started {
            return Err("此文件早于本轮任务，未作为生成图交付。请交付本轮产生的图片。");
        }
        let (_, format) = format(&bytes).ok_or("仅支持 PNG、JPEG、WebP 或 GIF 原件。")?;
        let reader = ImageReader::with_format(Cursor::new(&bytes), format);
        let (width, height) = reader.into_dimensions().map_err(|_| "无法读取图片尺寸。")?;
        if width == 0
            || height == 0
            || width > 8192
            || height > 8192
            || u64::from(width) * u64::from(height) > 40_000_000
        {
            return Err("原图尺寸超出安全限制。");
        }
        let expected_extension = match format {
            ImageFormat::Png => &["png"][..],
            ImageFormat::Jpeg => &["jpeg", "jpg"],
            ImageFormat::WebP => &["webp"],
            ImageFormat::Gif => &["gif"],
            _ => unreachable!(),
        };
        if !path
            .extension()
            .and_then(|n| n.to_str())
            .is_some_and(|ext| {
                expected_extension
                    .iter()
                    .any(|v| v.eq_ignore_ascii_case(ext))
            })
        {
            return Err("图片格式与文件扩展名不符。");
        }
        let sha = digest(&bytes);
        let token = digest(format!("{}\n{sha}", path.to_string_lossy()).as_bytes());
        let destination = self.records.join(format!("{token}.json"));
        if !destination.is_file() {
            let preview = image::load_from_memory_with_format(&bytes, format)
                .map_err(|_| "原图解码失败。")?
                .thumbnail(1024, 896);
            let mut encoded = Vec::new();
            preview
                .write_to(&mut Cursor::new(&mut encoded), ImageFormat::Png)
                .map_err(|_| "无法生成聊天预览。")?;
            let record = Record {
                path,
                digest: sha,
                width,
                height,
                preview_width: preview.width(),
                preview_height: preview.height(),
                preview: STANDARD.encode(encoded),
                thread_id: sanitize_thread_id(thread_id),
                thread_turn,
            };
            let encoded = serde_json::to_vec(&record).map_err(|_| "无法登记原图。")?;
            if encoded.len() as u64 > MAX_RECORD {
                return Err("聊天预览超过大小限制。");
            }
            fs::create_dir_all(&self.records).map_err(|_| "无法保存聊天预览索引。")?;
            let temporary = destination.with_extension("tmp");
            fs::write(&temporary, encoded)
                .and_then(|()| fs::rename(temporary, destination))
                .map_err(|_| "无法保存聊天预览索引。")?;
        }
        Ok(json!({ "ok": true, "token": token, "width": width, "height": height }))
    }

    pub(super) fn load(&self, token: &str) -> Option<Published> {
        if token.len() != 64 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        let (_, bytes) = open(&self.records.join(format!("{token}.json")), MAX_RECORD)?;
        let record: Record = serde_json::from_slice(&bytes).ok()?;
        if !safe_relative(&record.path)
            || digest(format!("{}\n{}", record.path.to_string_lossy(), record.digest).as_bytes())
                != token
        {
            return None;
        }
        Some(Published {
            scope: self.clone(),
            record,
        })
    }
}

impl Published {
    pub(super) fn preview(&self) -> (&str, u32, u32) {
        (
            &self.record.preview,
            self.record.preview_width,
            self.record.preview_height,
        )
    }

    pub(super) fn info(&self, available: bool) -> Value {
        let mut info = json!({
            "available": available,
            "width": self.record.width,
            "height": self.record.height,
            "path": self.record.path.to_string_lossy().replace('\\', "/"),
        });
        if let Some(thread_id) = self.record.thread_id.as_deref() {
            info["threadId"] = json!(thread_id);
        }
        if let Some(thread_turn) = self.record.thread_turn {
            info["threadTurn"] = json!(thread_turn);
        }
        info
    }

    pub(super) fn open(&self) -> Result<Opened, &'static str> {
        let (path, relative) = self.scope.resolve(&self.record.path).ok_or(UNAVAILABLE)?;
        if relative != self.record.path {
            return Err(UNAVAILABLE);
        }
        let (file, bytes) = open(&path, MAX_SOURCE).ok_or(UNAVAILABLE)?;
        if digest(&bytes) != self.record.digest {
            return Err(UNAVAILABLE);
        }
        Ok(Opened { path, file, bytes })
    }
}

impl Opened {
    pub(super) fn mime(&self) -> &str {
        format(&self.bytes).map_or("image/png", |(mime, _)| mime)
    }

    pub(super) fn clipboard_png(&self) -> Option<std::borrow::Cow<'_, [u8]>> {
        let (_, kind) = format(&self.bytes)?;
        if kind == ImageFormat::Png {
            return Some(std::borrow::Cow::Borrowed(&self.bytes));
        }
        let image = image::load_from_memory_with_format(&self.bytes, kind).ok()?;
        let mut bytes = Vec::new();
        image
            .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
            .ok()?;
        Some(std::borrow::Cow::Owned(bytes))
    }
}

pub(super) fn token<'a>(tool_name: &str, message: &'a Value) -> Option<&'a str> {
    (tool_name == TOOL)
        .then(|| {
            message
                .pointer("/details/pigmaOriginal")
                .and_then(Value::as_str)
        })
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    #[test]
    fn project_original_survives_history_without_copying_and_rejects_replacement() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp =
            std::env::temp_dir().join(format!("pigma-original-{}-{stamp}", std::process::id()));
        let project = temp.join("project");
        let history = temp.join("history");
        fs::create_dir_all(&project).unwrap();
        let scope = Scope::new(project.clone(), history.clone());
        let rendered = image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
            3840,
            2160,
            image::Rgba([61, 73, 87, 255]),
        ));
        let mut bytes = Vec::new();
        rendered
            .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
            .unwrap();
        let started = SystemTime::now();
        fs::write(project.join("wallpaper.png"), &bytes).unwrap();
        fs::write(temp.join("outside.png"), &bytes).unwrap();
        assert!(scope.publish("../outside.png", started).is_err());
        assert!(scope
            .publish(temp.join("outside.png").to_str().unwrap(), started)
            .is_err());
        let result = scope.publish("wallpaper.png", started).unwrap();
        assert_eq!(result["width"], 3840);
        assert_eq!(result["height"], 2160);
        let token = result["token"].as_str().unwrap();
        assert!(Scope::new(temp.clone(), temp.join("other-history"))
            .load(token)
            .is_none());
        let image = Scope::new(project.clone(), history.clone())
            .load(token)
            .unwrap();
        let (_, small_w, small_h) = image.preview();
        assert_eq!((small_w, small_h), (1024, 576));
        {
            let original = image.open().unwrap();
            assert_eq!(original.bytes, bytes);
            assert_eq!(original.clipboard_png().unwrap().as_ref(), &bytes);
        }
        let entries: Vec<_> = fs::read_dir(history.join("original-image-index"))
            .unwrap()
            .collect();
        assert_eq!(entries.len(), 1);
        assert_eq!(
            entries[0].as_ref().unwrap().path().extension().unwrap(),
            "json"
        );
        fs::write(project.join("wallpaper.png"), vec![0_u8; bytes.len()]).unwrap();
        assert!(image.open().is_err());
        assert_eq!(image.preview().1, 1024);

        // CurDir relative input (`./sub/pic.jpg`) resolves cleanly and converts JPEG to PNG for clipboard.
        fs::create_dir_all(project.join("sub")).unwrap();
        let small = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
            32,
            24,
            image::Rgb([200, 120, 40]),
        ));
        let mut jpg = Vec::new();
        small
            .write_to(&mut Cursor::new(&mut jpg), ImageFormat::Jpeg)
            .unwrap();
        fs::write(project.join("sub/pic.jpg"), &jpg).unwrap();
        let jpg_res = scope.publish("./sub/pic.jpg", started).unwrap();
        let jpg_pub = scope.load(jpg_res["token"].as_str().unwrap()).unwrap();
        {
            let jpg_open = jpg_pub.open().unwrap();
            assert_eq!(jpg_open.mime(), "image/jpeg");
            let clip_png = jpg_open.clipboard_png().unwrap();
            assert_eq!(image::guess_format(clip_png.as_ref()).unwrap(), ImageFormat::Png);
        }
        // Pre-turn file (modified > 500ms before started) is rejected.
        assert!(scope
            .publish("sub/pic.jpg", SystemTime::now() + Duration::from_secs(5))
            .is_err());
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn publish_with_meta_persists_thread_info_and_loads_legacy_records() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp =
            std::env::temp_dir().join(format!("pigma-original-meta-{}-{stamp}", std::process::id()));
        let project = temp.join("project");
        let history = temp.join("history");
        fs::create_dir_all(project.join("artwork")).unwrap();
        let scope = Scope::new(project.clone(), history.clone());

        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
            64,
            48,
            image::Rgba([20, 120, 220, 255]),
        ))
        .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
        .unwrap();
        let started = SystemTime::now();
        fs::write(project.join("artwork/hero.png"), &bytes).unwrap();

        let published = scope
            .publish_with_meta("artwork/hero.png", started, Some("thread-xyz"), Some(3))
            .expect("publish with meta succeeds");
        let token = published["token"].as_str().unwrap();
        let loaded = scope.load(token).expect("loads record with thread meta");
        let info = loaded.info(true);
        assert_eq!(info["available"], true);
        assert_eq!(info["width"], 64);
        assert_eq!(info["height"], 48);
        assert_eq!(info["path"], "artwork/hero.png");
        assert_eq!(info["threadId"], "thread-xyz");
        assert_eq!(info["threadTurn"], 3);

        // Legacy index record without thread_id / thread_turn remains readable
        let record_path = history
            .join("original-image-index")
            .join(format!("{token}.json"));
        let mut legacy: Value =
            serde_json::from_slice(&fs::read(&record_path).unwrap()).unwrap();
        let obj = legacy.as_object_mut().unwrap();
        obj.remove("thread_id");
        obj.remove("thread_turn");
        fs::write(&record_path, serde_json::to_vec(&legacy).unwrap()).unwrap();

        let legacy_loaded = scope.load(token).expect("loads legacy record cleanly");
        let legacy_info = legacy_loaded.info(true);
        assert_eq!(legacy_info["path"], "artwork/hero.png");
        assert!(legacy_info.get("threadId").is_none());
        assert!(legacy_info.get("threadTurn").is_none());

        assert!(sanitize_thread_id(Some("bad\nid")).is_none());
        assert!(sanitize_thread_id(Some("bad\x07id")).is_none());
        assert_eq!(
            sanitize_thread_id(Some("  valid-thread  ")).as_deref(),
            Some("valid-thread")
        );

        fs::remove_dir_all(temp).unwrap();
    }
}
