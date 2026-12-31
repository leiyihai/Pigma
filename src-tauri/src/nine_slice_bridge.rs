//! Loopback HTTP/JSON bridge for external Headless Nine-Slice callers
//!
//! Listens on `127.0.0.1:0` with a per-launch random token written to Pigma's
//! app local data directory (`nine-slice-bridge.json`) and removed on clean
//! shutdown. Every request must originate from loopback and present the token
//! via `Authorization: Bearer <token>` or `X-Pigma-Token: <token>`. Tool calls
//! route through the exact same `pigma_image_tools::run_nine_slice` execution
//! path used by the embedded Pi Panel

use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};

pub const DISCOVERY_FILE_NAME: &str = "nine-slice-bridge.json";
const MAX_REQUEST_BODY_BYTES: usize = 256 * 1024;
const NINE_SLICE_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveryInfo {
    pub port: u16,
    pub token: String,
    pub pid: u32,
}

static STOP: AtomicBool = AtomicBool::new(false);
static DISCOVERY_PATH: OnceLock<PathBuf> = OnceLock::new();

/// Generates a 256-bit hex token using OS-entropy-seeded `RandomState`
pub fn generate_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let pid = std::process::id() as u128;
    (0..4)
        .map(|round| {
            let mut hasher = RandomState::new().build_hasher();
            hasher.write_u128(nanos ^ pid.rotate_left(32) ^ (round + 1));
            format!("{:016x}", hasher.finish())
        })
        .collect()
}

/// Writes the discovery JSON atomically-ish (temp file + rename)
pub fn write_discovery_file(path: &Path, info: &DiscoveryInfo) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let body = serde_json::to_string_pretty(info)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, body)?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path)
}

/// Removes the discovery file only when it still belongs to `expected_pid`
pub fn remove_discovery_file(path: &Path, expected_pid: u32) {
    let Ok(raw) = fs::read_to_string(path) else {
        return;
    };
    if let Ok(info) = serde_json::from_str::<DiscoveryInfo>(&raw) {
        if info.pid != expected_pid {
            return;
        }
    }
    let _ = fs::remove_file(path);
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn check_auth(headers: &HashMap<String, String>, expected_token: &str) -> bool {
    if expected_token.is_empty() {
        return false;
    }
    if let Some(auth) = headers.get("authorization") {
        let trimmed = auth.trim();
        if let Some(token) = trimmed.strip_prefix("Bearer ").or_else(|| trimmed.strip_prefix("bearer ")) {
            return constant_time_eq(token.trim().as_bytes(), expected_token.as_bytes());
        }
    }
    if let Some(token) = headers.get("x-pigma-token") {
        return constant_time_eq(token.trim().as_bytes(), expected_token.as_bytes());
    }
    false
}

/// Starts the loopback bridge listener on `127.0.0.1:0` and writes the discovery file
pub fn start(app: &AppHandle) {
    let Ok(listener) = TcpListener::bind(("127.0.0.1", 0)) else {
        log::warn!("Couldn't bind nine-slice loopback bridge");
        return;
    };
    let Ok(addr) = listener.local_addr() else {
        log::warn!("Couldn't inspect nine-slice loopback bridge address");
        return;
    };
    let token = generate_token();
    let pid = std::process::id();
    let info = DiscoveryInfo {
        port: addr.port(),
        token: token.clone(),
        pid,
    };

    if let Ok(dir) = app.path().app_local_data_dir() {
        let path = dir.join(DISCOVERY_FILE_NAME);
        if let Err(err) = write_discovery_file(&path, &info) {
            log::warn!("Couldn't write nine-slice discovery file: {err}");
        } else {
            let _ = DISCOVERY_PATH.set(path);
        }
    }

    let app = app.clone();
    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            if STOP.load(Ordering::Relaxed) {
                break;
            }
            let Ok(stream) = incoming else {
                continue;
            };
            let is_loopback = stream
                .peer_addr()
                .map(|peer| peer.ip().is_loopback())
                .unwrap_or(false);
            if !is_loopback {
                let _ = write_json_response(
                    stream,
                    403,
                    &json!({ "ok": false, "code": "FORBIDDEN", "error": "仅允许本机 loopback 请求" }),
                );
                continue;
            }
            let app = app.clone();
            let token = token.clone();
            std::thread::spawn(move || {
                handle_connection(stream, &token, |method, path, body| {
                    dispatch(&app, method, path, body)
                });
            });
        }
    });
}

/// Removes the discovery file on clean app shutdown
pub fn shut_down() {
    STOP.store(true, Ordering::Relaxed);
    if let Some(path) = DISCOVERY_PATH.get() {
        remove_discovery_file(path, std::process::id());
    }
}

fn dispatch(app: &AppHandle, method: &str, path: &str, body: &str) -> (u16, Value) {
    if method == "GET" && path == "/health" {
        return (200, json!({ "ok": true, "pid": std::process::id() }));
    }
    if method == "GET" && path == "/files" {
        return (200, list_files_response(app));
    }
    if method == "POST" && (path == "/tool" || path == "/nine_slice") {
        let parsed: Value = match serde_json::from_str(body) {
            Ok(v) => v,
            Err(_) => {
                return (
                    400,
                    json!({ "ok": false, "code": "INVALID_JSON", "error": "请求体不是有效 JSON" }),
                );
            }
        };
        if path == "/nine_slice" {
            return run_nine_slice_request(app, &parsed, None, None);
        }
        let tool = parsed.get("tool").and_then(Value::as_str).unwrap_or("");
        let session_id = parsed.get("sessionId").and_then(Value::as_str);
        let file_name = parsed.get("fileName").and_then(Value::as_str);
        let params = parsed
            .get("params")
            .cloned()
            .unwrap_or_else(|| Value::Object(Map::new()));
        return match tool {
            "list_files" => (200, list_files_response(app)),
            "nine_slice" => run_nine_slice_request(app, &params, session_id, file_name),
            other => (
                404,
                json!({
                    "ok": false,
                    "code": "UNKNOWN_TOOL",
                    "error": format!("不支持的工具：{other}")
                }),
            ),
        };
    }
    (
        404,
        json!({ "ok": false, "code": "NOT_FOUND", "error": "未找到请求的端点" }),
    )
}

fn list_files_response(app: &AppHandle) -> Value {
    let files = crate::tabs::editor_files(app);
    let has_shown = files.iter().any(|f| f.shown);
    let only_one = files.len() == 1;
    let items: Vec<Value> = files
        .into_iter()
        .map(|f| {
            let routed = f.shown || (!has_shown && only_one);
            json!({
                "sessionId": format!("pigma-{}", f.key),
                "fileKey": f.key,
                "fileName": f.name,
                "routed": routed,
            })
        })
        .collect();
    json!({ "ok": true, "result": { "files": items } })
}

fn resolve_target_tab(
    app: &AppHandle,
    session_id: Option<&str>,
    file_name: Option<&str>,
) -> Result<(u32, String), (u16, Value)> {
    let files = crate::tabs::editor_files(app);
    if files.is_empty() {
        return Err((
            409,
            json!({
                "ok": false,
                "code": "NO_FILE",
                "error": "当前没有已连接的 Figma 编辑文件，请先打开一个可编辑文件"
            }),
        ));
    }
    if let Some(sid) = session_id.map(str::trim).filter(|s| !s.is_empty()) {
        return files
            .into_iter()
            .find(|f| format!("pigma-{}", f.key) == sid || f.key == sid)
            .map(|f| (f.tab, f.key))
            .ok_or_else(|| {
                (
                    404,
                    json!({
                        "ok": false,
                        "code": "FILE_NOT_FOUND",
                        "error": format!("未找到已连接会话 {sid}")
                    }),
                )
            });
    }
    if let Some(name) = file_name.map(str::trim).filter(|s| !s.is_empty()) {
        let matches: Vec<_> = files.into_iter().filter(|f| f.name == name).collect();
        return match matches.len() {
            1 => Ok((matches[0].tab, matches[0].key.clone())),
            0 => Err((
                404,
                json!({
                    "ok": false,
                    "code": "FILE_NOT_FOUND",
                    "error": format!("未找到名为「{name}」的已连接文件")
                }),
            )),
            n => Err((
                409,
                json!({
                    "ok": false,
                    "code": "AMBIGUOUS_FILE",
                    "error": format!("「{name}」匹配到 {n} 个已打开文件，请使用 sessionId 显式指定")
                }),
            )),
        };
    }
    if let Some(shown) = files.iter().find(|f| f.shown) {
        return Ok((shown.tab, shown.key.clone()));
    }
    if files.len() == 1 {
        return Ok((files[0].tab, files[0].key.clone()));
    }
    Err((
        409,
        json!({
            "ok": false,
            "code": "AMBIGUOUS_FILE",
            "error": "当前存在多个已连接文件且无前台文件，请传入 sessionId 或 fileName"
        }),
    ))
}

fn run_nine_slice_request(
    app: &AppHandle,
    params: &Value,
    session_id: Option<&str>,
    file_name: Option<&str>,
) -> (u16, Value) {
    let (tab, file_key) = match resolve_target_tab(app, session_id, file_name) {
        Ok(pair) => pair,
        Err(err) => return err,
    };
    match crate::pigma_image_tools::run_nine_slice(app, tab, &file_key, params.clone(), NINE_SLICE_TIMEOUT) {
        Ok(Ok(result)) => (200, json!({ "ok": true, "result": result })),
        Ok(Err((code, error))) => (422, json!({ "ok": false, "code": code, "error": error })),
        Err(error) => (502, json!({ "ok": false, "code": "BRIDGE_ERROR", "error": error })),
    }
}

fn handle_connection<F>(stream: TcpStream, expected_token: &str, handler: F)
where
    F: FnOnce(&str, &str, &str) -> (u16, Value),
{
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let Ok(read_clone) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(read_clone);

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
        return;
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("/");
    let path = raw_target.split('?').next().unwrap_or("/");

    let mut headers = HashMap::new();
    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        let read = reader.read_line(&mut line).unwrap_or(0);
        if read == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            let key = name.trim().to_ascii_lowercase();
            let val = value.trim().to_string();
            if key == "content-length" {
                content_length = val.parse::<usize>().unwrap_or(0);
            }
            headers.insert(key, val);
        }
    }

    if !check_auth(&headers, expected_token) {
        let _ = write_json_response(
            stream,
            401,
            &json!({ "ok": false, "code": "UNAUTHORIZED", "error": "鉴权失败：缺少或无效的 token" }),
        );
        return;
    }

    if content_length > MAX_REQUEST_BODY_BYTES {
        let _ = write_json_response(
            stream,
            413,
            &json!({ "ok": false, "code": "PAYLOAD_TOO_LARGE", "error": "请求体超出限制" }),
        );
        return;
    }

    let mut body_buf = vec![0u8; content_length];
    if content_length > 0 && reader.read_exact(&mut body_buf).is_err() {
        let _ = write_json_response(
            stream,
            400,
            &json!({ "ok": false, "code": "BAD_REQUEST", "error": "无法读取请求体" }),
        );
        return;
    }
    let body = String::from_utf8_lossy(&body_buf);
    let (status, payload) = handler(method, path, &body);
    let _ = write_json_response(stream, status, &payload);
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        422 => "Unprocessable Entity",
        502 => "Bad Gateway",
        _ => "Internal Server Error",
    }
}

fn write_json_response(mut stream: TcpStream, status: u16, payload: &Value) -> std::io::Result<()> {
    let body = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
    let header = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        reason_phrase(status),
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(&body)?;
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn discovery_file_lifecycle_respects_pid() {
        let dir = std::env::temp_dir().join(format!("pigma-bridge-test-{}", generate_token()));
        let path = dir.join(DISCOVERY_FILE_NAME);
        let info = DiscoveryInfo {
            port: 41234,
            token: "secret-token-123".into(),
            pid: 9999,
        };
        write_discovery_file(&path, &info).unwrap();
        let read_back: DiscoveryInfo = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(read_back, info);

        // Wrong PID must not delete another instance's discovery file
        remove_discovery_file(&path, 1234);
        assert!(path.exists());

        // Matching PID removes it cleanly
        remove_discovery_file(&path, 9999);
        assert!(!path.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn auth_check_accepts_bearer_or_header_and_rejects_invalid() {
        let tok = "deadbeef01234567";
        let mut h = HashMap::new();
        assert!(!check_auth(&h, tok));

        h.insert("authorization".into(), format!("Bearer {tok}"));
        assert!(check_auth(&h, tok));

        h.insert("authorization".into(), "Bearer wrong".into());
        assert!(!check_auth(&h, tok));

        h.clear();
        h.insert("x-pigma-token".into(), tok.into());
        assert!(check_auth(&h, tok));

        h.insert("x-pigma-token".into(), "nope".into());
        assert!(!check_auth(&h, tok));
    }

    #[test]
    fn loopback_server_rejects_missing_and_invalid_token_and_allows_valid() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let token = "test-launch-token".to_string();
        let token_srv = token.clone();
        let handle = std::thread::spawn(move || {
            for _ in 0..3 {
                let (stream, _) = listener.accept().unwrap();
                handle_connection(stream, &token_srv, |method, path, _body| {
                    if method == "GET" && path == "/health" {
                        (200, json!({ "ok": true }))
                    } else {
                        (404, json!({ "ok": false }))
                    }
                });
            }
        });

        let send = |auth_header: Option<&str>| -> (String, String) {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            let auth = auth_header
                .map(|v| format!("Authorization: {v}\r\n"))
                .unwrap_or_default();
            let req = format!("GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth}Connection: close\r\n\r\n");
            s.write_all(req.as_bytes()).unwrap();
            let mut resp = String::new();
            s.read_to_string(&mut resp).unwrap();
            let (head, body) = resp.split_once("\r\n\r\n").unwrap_or((&resp, ""));
            let status = head.lines().next().unwrap_or("").to_string();
            (status, body.to_string())
        };

        let (st1, b1) = send(None);
        assert!(st1.contains("401"), "missing token should return 401: {st1}");
        assert!(b1.contains("UNAUTHORIZED"));

        let (st2, b2) = send(Some("Bearer bad-token"));
        assert!(st2.contains("401"), "invalid token should return 401: {st2}");
        assert!(b2.contains("UNAUTHORIZED"));

        let (st3, b3) = send(Some("Bearer test-launch-token"));
        assert!(st3.contains("200"), "valid token should return 200: {st3}");
        assert!(b3.contains("\"ok\":true"));

        handle.join().unwrap();
    }
}
