use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const MAX_RECENT: usize = 16;
const FILE: &str = "workspaces.json";

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Workspaces {
    default: PathBuf,
    recent: Vec<PathBuf>,
}

impl Workspaces {
    pub(super) fn load(root: &Path, default: PathBuf) -> Self {
        if let Ok(bytes) = fs::read(root.join(FILE)) {
            if let Ok(mut saved) = serde_json::from_slice::<Self>(&bytes) {
                if saved.default.is_absolute() {
                    saved.recent.truncate(MAX_RECENT);
                    saved.recent.retain(|p| p.is_absolute());
                    return saved;
                }
            }
        }
        Self {
            default: folder(&default).unwrap_or(default),
            recent: Vec::new(),
        }
    }

    pub(super) fn startup(&self) -> PathBuf {
        self.recent
            .first()
            .filter(|p| folder(p).is_ok_and(|resolved| resolved == **p))
            .cloned()
            .unwrap_or_else(|| self.default.clone())
    }

    pub(super) fn session_dir(&self, root: &Path, path: &Path) -> PathBuf {
        // Keep the original JSONL files and last-session marker in place for MyFigma
        if path == self.default {
            root.to_path_buf()
        } else {
            root.join("workspaces").join(Self::key(path))
        }
    }

    fn key(path: &Path) -> String {
        format!("{:x}", Sha256::digest(path.as_os_str().as_encoded_bytes()))
    }

    pub(super) fn resolve(&self, key: &str) -> Result<PathBuf, String> {
        let saved = self
            .recent
            .iter()
            .chain(std::iter::once(&self.default))
            .find(|p| Self::key(p) == key)
            .ok_or_else(|| "未找到该工作区。".to_string())?;
        let current = folder(saved)?;
        if &current != saved {
            return Err("工作区目录已变化，请重新选择。".to_string());
        }
        Ok(current)
    }

    pub(super) fn activate(&mut self, root: &Path, path: &Path) -> Result<(), String> {
        self.recent.retain(|p| p != path);
        self.recent.insert(0, path.to_path_buf());
        self.recent.truncate(MAX_RECENT);
        let bytes = serde_json::to_vec(self).map_err(|e| e.to_string())?;
        fs::create_dir_all(root).map_err(|e| format!("无法创建工作区记录目录：{e}"))?;
        let pending = root.join("workspaces.json.tmp");
        fs::write(&pending, bytes)
            .and_then(|()| fs::rename(&pending, root.join(FILE)))
            .map_err(|e| format!("无法保存工作区记录：{e}"))
    }

    pub(super) fn entries(&self, active: &Path) -> Vec<Value> {
        std::iter::once(active)
            .chain(
                self.recent
                    .iter()
                    .map(PathBuf::as_path)
                    .filter(|p| *p != active),
            )
            .chain(
                std::iter::once(self.default.as_path())
                    .filter(|p| *p != active && !self.recent.iter().any(|r| r == p)),
            )
            .map(|p| {
                json!({
                    "key": Self::key(p),
                    "path": p,
                    "name": if p == self.default { "MyFigma".into() } else {
                        p.file_name().unwrap_or(p.as_os_str()).to_string_lossy().into_owned()
                    },
                    "current": p == active,
                })
            })
            .collect()
    }
}

pub(super) fn folder(path: &Path) -> Result<PathBuf, String> {
    let resolved = fs::canonicalize(path)
        .ok()
        .filter(|p| p.is_dir())
        .ok_or_else(|| format!("工作区目录不存在或无法访问：{}", path.display()))?;
    // Pi/Node tools expect ordinary drive and UNC paths, not Win32 verbatim syntax
    let raw = resolved
        .to_str()
        .ok_or_else(|| "工作区目录名称无法读取。".to_string())?;
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        return Ok(PathBuf::from(format!(r"\\{unc}")));
    }
    if let Some(disk) = raw
        .strip_prefix(r"\\?\")
        .filter(|s| s.as_bytes().get(1) == Some(&b':'))
    {
        return Ok(PathBuf::from(disk));
    }
    Ok(resolved)
}

pub(super) fn create_folder(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        });
    if name.is_empty()
        || name.encode_utf16().count() > 120
        || name.trim() != name
        || name.ends_with('.')
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        || reserved
    {
        return Err("请输入有效的项目文件夹名称。".to_string());
    }
    let path = folder(parent)?.join(name);
    fs::create_dir(&path).map_err(|e| format!("无法新建项目文件夹：{e}"))?;
    folder(&path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspaces_preserve_legacy_sessions_and_only_create_empty_projects() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp =
            std::env::temp_dir().join(format!("myfigma-workspaces-{}-{stamp}", std::process::id()));
        fs::create_dir(&temp).unwrap();
        let default = folder(&temp).unwrap();
        let root = default.join("sessions");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("old.jsonl"), b"legacy").unwrap();
        let mut book = Workspaces::load(&root, default.clone());
        assert_eq!(book.session_dir(&root, &book.startup()), root);
        for invalid in ["..", "a/b", "a\\b", "CON.txt", " x", "x."] {
            assert!(create_folder(&default, invalid).is_err(), "{invalid}");
        }
        let project = create_folder(&default, "新项目").unwrap();
        assert!(project.read_dir().unwrap().next().is_none());
        assert!(create_folder(&default, "新项目").is_err());
        book.activate(&root, &project).unwrap();
        book.activate(&root, &default).unwrap();
        book.activate(&root, &project).unwrap();
        let book = Workspaces::load(&root, project.clone());
        assert_eq!(book.startup(), project);
        assert_ne!(book.session_dir(&root, &project), root);
        assert_eq!(book.resolve(&Workspaces::key(&default)).unwrap(), default);
        fs::remove_dir(&project).unwrap();
        assert!(book.resolve(&Workspaces::key(&project)).is_err());
        assert_eq!(book.startup(), default);
        assert_eq!(fs::read(root.join("old.jsonl")).unwrap(), b"legacy");
        fs::remove_dir_all(temp).unwrap();
    }
}
