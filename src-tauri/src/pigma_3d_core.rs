//! Pure-Rust core for Pigma's independent 3D module
//! Owns model format detection, magic-byte validation, companion asset helpers,
//! deterministic cache digests, and safe camera/view math without a browser

use std::path::Path;

use serde::{Deserialize, Serialize};

/// Upstream Ligma sharedPluginData namespace for 3D Model Layers
pub const LEGACY_NAMESPACE: &str = "ligma";
/// Upstream Ligma sharedPluginData key for 3D layer settings
pub const LEGACY_STATE_KEY: &str = "3d";
/// Upstream Ligma sharedPluginData key prefix for gzipped model and companion blobs
pub const LEGACY_MODEL_KEY_PREFIX: &str = "3d-model-";

/// Maximum accepted raw model file size in bytes (512 MB)
pub const MAX_MODEL_FILE_BYTES: u64 = 512 << 20;
/// Maximum accepted single companion file size in bytes (32 MB)
pub const MAX_COMPANION_FILE_BYTES: u64 = 32 << 20;
/// Maximum combined companion files size in bytes (48 MB)
pub const MAX_COMPANIONS_TOTAL_BYTES: u64 = 48 << 20;
/// Maximum packed layer payload stored on a Figma node (24 MB)
pub const MAX_PACKED_LAYER_BYTES: u64 = 24 << 20;
/// Maximum GLB JSON chunk length in bytes (64 MB)
pub const MAX_GLB_JSON_BYTES: u32 = 64 << 20;

/// Minimum allowed vertical field of view in degrees
pub const MIN_FOV: f64 = 1.0;
/// Maximum allowed vertical field of view in degrees
pub const MAX_FOV: f64 = 179.0;
/// Maximum absolute coordinate allowed for camera position or target
pub const MAX_COORDINATE_ABS: f64 = 1.0e12;
/// Minimum allowed distance between camera position and target
pub const MIN_CAMERA_DISTANCE: f64 = 1.0e-5;
/// Minimum polar angle (radians) from +Y axis when orbiting
pub const MIN_PHI: f64 = 0.01;
/// Maximum polar angle (radians) from +Y axis when orbiting
pub const MAX_PHI: f64 = std::f64::consts::PI - 0.01;

/// Companion file extensions allowed to be read alongside a dropped model
pub const ALLOWED_COMPANION_EXTS: [&str; 9] = ["mtl", "bin", "png", "jpg", "jpeg", "webp", "gif", "bmp", "tga"];

/// Supported 3D model formats
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelFormat {
    Glb,
    Gltf,
    Obj,
    Fbx,
    Stl,
}

impl ModelFormat {
    /// Canonical lowercase file extension without a leading dot
    pub const fn as_ext(self) -> &'static str {
        match self {
            Self::Glb => "glb",
            Self::Gltf => "gltf",
            Self::Obj => "obj",
            Self::Fbx => "fbx",
            Self::Stl => "stl",
        }
    }

    /// Resolve a format from a file extension (case-insensitive)
    pub fn from_extension(ext: &str) -> Option<Self> {
        match ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
            "glb" => Some(Self::Glb),
            "gltf" => Some(Self::Gltf),
            "obj" => Some(Self::Obj),
            "fbx" => Some(Self::Fbx),
            "stl" => Some(Self::Stl),
            _ => None,
        }
    }
}

/// Structured summary produced by inspecting a model buffer
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInspection {
    pub format: ModelFormat,
    pub byte_size: u64,
    pub companion_count: usize,
    pub digest: String,
    pub is_packed_within_limit: bool,
}

/// Error returned when model bytes or companion metadata fail validation
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelValidationError {
    pub code: &'static str,
    pub message: String,
}

impl std::fmt::Display for ModelValidationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for ModelValidationError {}

fn validation_error(code: &'static str, message: impl Into<String>) -> ModelValidationError {
    ModelValidationError { code, message: message.into() }
}

/// Camera view parameters matching ui-studio's ModelView contract
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ModelView {
    pub position: [f64; 3],
    pub target: [f64; 3],
    pub fov: f64,
}

/// Axis-aligned bounding box used for auto-framing
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Bounds3 {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

/// Error returned when a camera view or bounding box fails validation
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelViewError {
    pub message: String,
}

impl std::fmt::Display for ModelViewError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for ModelViewError {}

/// Runtime configuration exported to the WebGL frontend as `window.__pigma3dCoreConfig`
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreConfig {
    pub legacy_namespace: &'static str,
    pub legacy_state_key: &'static str,
    pub legacy_model_key_prefix: &'static str,
    pub max_model_file_bytes: u64,
    pub max_companion_file_bytes: u64,
    pub max_companions_total_bytes: u64,
    pub max_packed_layer_bytes: u64,
    pub min_fov: f64,
    pub max_fov: f64,
    pub max_coordinate_abs: f64,
    pub min_camera_distance: f64,
    pub supported_formats: [&'static str; 5],
}

/// Build the serializable configuration snapshot for the frontend
pub fn core_config() -> CoreConfig {
    CoreConfig {
        legacy_namespace: LEGACY_NAMESPACE,
        legacy_state_key: LEGACY_STATE_KEY,
        legacy_model_key_prefix: LEGACY_MODEL_KEY_PREFIX,
        max_model_file_bytes: MAX_MODEL_FILE_BYTES,
        max_companion_file_bytes: MAX_COMPANION_FILE_BYTES,
        max_companions_total_bytes: MAX_COMPANIONS_TOTAL_BYTES,
        max_packed_layer_bytes: MAX_PACKED_LAYER_BYTES,
        min_fov: MIN_FOV,
        max_fov: MAX_FOV,
        max_coordinate_abs: MAX_COORDINATE_ABS,
        min_camera_distance: MIN_CAMERA_DISTANCE,
        supported_formats: ["glb", "gltf", "obj", "fbx", "stl"],
    }
}

/// Serialize `core_config()` to compact JSON
pub fn core_config_json() -> String {
    serde_json::to_string(&core_config()).unwrap_or_else(|_| "{}".to_owned())
}

/// Build the upstream-compatible sharedPluginData key for a model/companion slot
pub fn companion_asset_key(index: usize) -> String {
    format!("{LEGACY_MODEL_KEY_PREFIX}{index}")
}

/// Check whether a file extension is allowed as a companion asset
pub fn is_allowed_companion_ext(ext: &str) -> bool {
    let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    ALLOWED_COMPANION_EXTS.contains(&lower.as_str())
}

/// Compute a deterministic 64-bit FNV-1a digest formatted as 16 lowercase hex chars
pub fn fnv1a_64_hex(bytes: &[u8]) -> String {
    const OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0100_0000_01b3;
    let mut hash = OFFSET_BASIS;
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(PRIME);
    }
    format!("{hash:016x}")
}

/// Validate a batch of companion asset sizes against single-file and total limits
pub fn validate_companion_batch(entries: &[(String, u64)]) -> Result<u64, ModelValidationError> {
    let mut total: u64 = 0;
    for (name, size) in entries {
        let ext = Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or_default();
        if !is_allowed_companion_ext(ext) {
            return Err(validation_error("companion_ext", format!("Unsupported companion asset extension: {name}")));
        }
        if *size > MAX_COMPANION_FILE_BYTES {
            return Err(validation_error("companion_too_large", format!("Companion asset exceeds size limit: {name}")));
        }
        total = total.checked_add(*size).ok_or_else(|| validation_error("companion_overflow", "Companion asset sizes overflow"))?;
        if total > MAX_COMPANIONS_TOTAL_BYTES {
            return Err(validation_error("companions_total_too_large", "Combined companion assets exceed size limit"));
        }
    }
    Ok(total)
}

/// Detect and validate a 3D model format from its file name and raw magic bytes
pub fn detect_model_format(name: &str, bytes: &[u8]) -> Result<ModelFormat, ModelValidationError> {
    if bytes.is_empty() {
        return Err(validation_error("empty_model", "Model file is empty"));
    }
    if (bytes.len() as u64) > MAX_MODEL_FILE_BYTES {
        return Err(validation_error("model_too_large", "Model file exceeds maximum allowed size"));
    }
    let ext = Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or_default();
    let declared = ModelFormat::from_extension(ext);
    let format = match declared {
        Some(fmt) => fmt,
        None => infer_format_from_bytes(bytes).ok_or_else(|| validation_error("unsupported_format", "Unsupported 3D model format"))?,
    };
    validate_magic_bytes(format, bytes)?;
    Ok(format)
}

/// Inspect raw model bytes and return structured metadata and digest
pub fn inspect_model_bytes(name: &str, bytes: &[u8], companion_count: usize) -> Result<ModelInspection, ModelValidationError> {
    let format = detect_model_format(name, bytes)?;
    let byte_size = bytes.len() as u64;
    Ok(ModelInspection {
        format,
        byte_size,
        companion_count,
        digest: fnv1a_64_hex(bytes),
        is_packed_within_limit: byte_size <= MAX_PACKED_LAYER_BYTES,
    })
}

fn infer_format_from_bytes(bytes: &[u8]) -> Option<ModelFormat> {
    if bytes.len() >= 20 && &bytes[..4] == b"glTF" && &bytes[16..20] == b"JSON" {
        return Some(ModelFormat::Glb);
    }
    if bytes.starts_with(b"Kaydara FBX Binary") {
        return Some(ModelFormat::Fbx);
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        let trimmed = text.trim_start();
        if trimmed.starts_with('{') && is_valid_gltf_json(trimmed) {
            return Some(ModelFormat::Gltf);
        }
        if trimmed.starts_with("solid") && is_ascii_stl(trimmed) {
            return Some(ModelFormat::Stl);
        }
        if is_valid_fbx_ascii(trimmed) {
            return Some(ModelFormat::Fbx);
        }
        if is_valid_obj_text(trimmed) {
            return Some(ModelFormat::Obj);
        }
    }
    if is_binary_stl(bytes) {
        return Some(ModelFormat::Stl);
    }
    None
}

fn validate_magic_bytes(format: ModelFormat, bytes: &[u8]) -> Result<(), ModelValidationError> {
    match format {
        ModelFormat::Glb => {
            if !is_valid_glb(bytes) {
                return Err(validation_error("invalid_glb", "Invalid GLB header or JSON chunk"));
            }
        }
        ModelFormat::Gltf => {
            let text = std::str::from_utf8(bytes).map_err(|_| validation_error("invalid_gltf", "glTF file is not valid UTF-8"))?;
            if !is_valid_gltf_json(text) {
                return Err(validation_error("invalid_gltf", "glTF file must be a JSON object with an asset field"));
            }
        }
        ModelFormat::Obj => {
            let text = std::str::from_utf8(bytes).map_err(|_| validation_error("invalid_obj", "OBJ file is not valid UTF-8"))?;
            if !is_valid_obj_text(text) {
                return Err(validation_error("invalid_obj", "OBJ file contains no recognized geometry or material directives"));
            }
        }
        ModelFormat::Fbx => {
            let binary_ok = bytes.starts_with(b"Kaydara FBX Binary");
            let ascii_ok = !binary_ok && std::str::from_utf8(bytes).is_ok_and(is_valid_fbx_ascii);
            if !binary_ok && !ascii_ok {
                return Err(validation_error("invalid_fbx", "Invalid FBX binary header or ASCII structure"));
            }
        }
        ModelFormat::Stl => {
            let ascii_ok = std::str::from_utf8(bytes).is_ok_and(|text| is_ascii_stl(text.trim_start()));
            let binary_ok = is_binary_stl(bytes);
            if !ascii_ok && !binary_ok {
                return Err(validation_error("invalid_stl", "Invalid STL header or triangle byte length"));
            }
        }
    }
    Ok(())
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn is_valid_glb(bytes: &[u8]) -> bool {
    if bytes.len() < 20 {
        return false;
    }
    let magic = read_u32_le(bytes, 0);
    let version = read_u32_le(bytes, 4);
    let total_len = read_u32_le(bytes, 8);
    let chunk_len = read_u32_le(bytes, 12);
    let chunk_type = read_u32_le(bytes, 16);
    let (Some(magic), Some(version), Some(total_len), Some(chunk_len), Some(chunk_type)) = (magic, version, total_len, chunk_len, chunk_type) else {
        return false;
    };
    if magic != 0x4654_6c67 || version != 2 || chunk_type != 0x4e4f_534a {
        return false;
    }
    if chunk_len > MAX_GLB_JSON_BYTES || (total_len as usize) < 20 {
        return false;
    }
    let end = match 20usize.checked_add(chunk_len as usize) {
        Some(end) if end <= bytes.len() && (total_len as usize) <= bytes.len() => end,
        _ => return false,
    };
    serde_json::from_slice::<serde_json::Value>(&bytes[20..end]).is_ok_and(|val| val.is_object())
}

fn is_valid_gltf_json(text: &str) -> bool {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(text.trim_start()) else {
        return false;
    };
    val.as_object().is_some_and(|obj| obj.get("asset").is_some_and(|asset| asset.is_object()))
}

fn is_valid_obj_text(text: &str) -> bool {
    text.lines().any(|raw| {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            return false;
        }
        ["v", "vn", "vt", "f", "o", "g", "mtllib", "usemtl"].iter().any(|kw| {
            line.strip_prefix(kw).is_some_and(|rest| rest.starts_with(char::is_whitespace))
        })
    })
}

fn is_valid_fbx_ascii(text: &str) -> bool {
    text.contains("FBXHeaderExtension") || text.contains("; FBX") || (text.contains("Definitions:") && text.contains("Objects:"))
}

fn is_ascii_stl(trimmed: &str) -> bool {
    trimmed.starts_with("solid") && (trimmed.contains("facet") || trimmed.contains("endsolid"))
}

fn is_binary_stl(bytes: &[u8]) -> bool {
    if bytes.len() < 84 {
        return false;
    }
    let Some(tri_count) = read_u32_le(bytes, 80) else {
        return false;
    };
    let expected = 84u64.saturating_add(u64::from(tri_count).saturating_mul(50));
    expected == bytes.len() as u64
}

/// Read a GLB's JSON chunk from raw bytes without parsing binary buffers
pub fn glb_json_from_bytes(bytes: &[u8]) -> Option<serde_json::Value> {
    if !is_valid_glb(bytes) {
        return None;
    }
    let chunk_len = read_u32_le(bytes, 12)? as usize;
    serde_json::from_slice(&bytes[20..20 + chunk_len]).ok()
}

/// Read a GLB's JSON chunk directly from a file without reading the rest of the file
pub fn glb_json_from_path(path: &Path) -> Option<serde_json::Value> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut head = [0u8; 20];
    file.read_exact(&mut head).ok()?;
    if read_u32_le(&head, 0)? != 0x4654_6c67 || read_u32_le(&head, 16)? != 0x4e4f_534a {
        return None;
    }
    let chunk_len = read_u32_le(&head, 12)?;
    if chunk_len > MAX_GLB_JSON_BYTES {
        return None;
    }
    let mut chunk = Vec::new();
    file.take(u64::from(chunk_len)).read_to_end(&mut chunk).ok()?;
    serde_json::from_slice(&chunk).ok()
}

/// Whether an image is a color map rather than a normal, roughness or other utility map
pub fn is_color_map_name(path: &Path) -> bool {
    const NOT_COLOR: [&str; 13] = ["normal", "nrm", "rough", "metal", "gloss", "spec", "occlusion", "height", "displace", "bump", "opacity", "emissi", "mask"];
    const NOT_COLOR_END: [&str; 8] = ["ao", "n", "r", "m", "h", "orm", "arm", "mra"];
    let kind = path.extension().map(|ext| ext.to_string_lossy().to_lowercase()).unwrap_or_default();
    if kind == "mtl" || kind == "bin" {
        return false;
    }
    let stem = path.file_stem().map(|stem| stem.to_string_lossy().to_lowercase()).unwrap_or_default();
    let ends = stem.rsplit(['_', '-', '.', ' ']).next().filter(|_| stem.contains(['_', '-', '.', ' ']));
    !NOT_COLOR.iter().any(|word| stem.contains(word)) && !ends.is_some_and(|end| NOT_COLOR_END.contains(&end))
}

/// Extract image file paths referenced by a binary or ASCII FBX
pub fn extract_fbx_images(bytes: &[u8]) -> Vec<String> {
    const EXTENSIONS: [&[u8]; 7] = [b".png", b".jpg", b".jpeg", b".webp", b".gif", b".bmp", b".tga"];
    let mut names = Vec::new();
    for at in 0..bytes.len() {
        if bytes[at] != b'.' {
            continue;
        }
        let Some(extension) = EXTENSIONS.iter().find(|extension| bytes.len() >= at + extension.len() && bytes[at..at + extension.len()].eq_ignore_ascii_case(extension)) else {
            continue;
        };
        let end = at + extension.len();
        if bytes.get(end).is_some_and(|next| next.is_ascii_alphanumeric()) {
            continue;
        }
        let mut start = at;
        while start > 0 && at - start < 512 && !matches!(bytes[start - 1], b'"' | 0..=0x1f) {
            start -= 1;
        }
        let name = String::from_utf8_lossy(&bytes[start..end]).trim().to_owned();
        if name.len() > extension.len() && !names.contains(&name) {
            names.push(name);
            if names.len() >= 200 {
                break;
            }
        }
    }
    names
}

/// Extract material names from a binary (`Name\x00\x01Material`) or ASCII (`Material::Name`) FBX
pub fn extract_fbx_materials(bytes: &[u8]) -> Vec<String> {
    let mut names = Vec::new();
    let mut add = |name: &[u8]| {
        let name = String::from_utf8_lossy(name).trim().to_owned();
        if !name.is_empty() && name.len() <= 200 && !names.contains(&name) && names.len() < 200 {
            names.push(name);
        }
    };
    for marker in [&b"\x00\x01Material"[..], &b"Material::"[..]] {
        let mut at = 0;
        while let Some(found) = bytes[at..].windows(marker.len()).position(|window| window == marker) {
            let here = at + found;
            if marker[0] == 0 {
                let start = (here.saturating_sub(200)..=here).rev().find(|&start| {
                    start >= 4 && u32::from_le_bytes([bytes[start - 4], bytes[start - 3], bytes[start - 2], bytes[start - 1]]) as usize == here - start + marker.len()
                });
                if let Some(start) = start {
                    add(&bytes[start..here]);
                }
            } else {
                let start = here + marker.len();
                let end = bytes[start..].iter().take(200).position(|byte| matches!(byte, b'"' | 0..=0x1f)).map_or(start, |length| start + length);
                add(&bytes[start..end]);
            }
            at = here + marker.len();
        }
    }
    names
}

/// Similarity between two file stems from 0 to 1
pub fn name_similarity(a: &str, b: &str) -> f64 {
    let plain = |text: &str| text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect::<Vec<char>>();
    let (a, b) = (plain(a), plain(b));
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    if a == b {
        return 1.0;
    }
    let (sa, sb): (String, String) = (a.iter().collect(), b.iter().collect());
    if sa.contains(&sb) || sb.contains(&sa) {
        return 0.8;
    }
    let shared = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    0.7 * shared as f64 / a.len().max(b.len()) as f64
}

/// Decode percent-encoded bytes such as `%20` in glTF URIs
pub fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Some(value) = std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
                out.push(value);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn vec3_sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn vec3_add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn vec3_scale(a: [f64; 3], s: f64) -> [f64; 3] {
    [a[0] * s, a[1] * s, a[2] * s]
}

fn vec3_cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn vec3_len(a: [f64; 3]) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}

fn vec3_normalize(a: [f64; 3]) -> Option<[f64; 3]> {
    let len = vec3_len(a);
    if !len.is_finite() || len == 0.0 {
        return None;
    }
    Some([a[0] / len, a[1] / len, a[2] / len])
}

/// Compute right and up basis vectors for a right-handed camera looking at target
fn camera_basis(position: [f64; 3], target: [f64; 3]) -> Option<([f64; 3], [f64; 3])> {
    let forward = vec3_normalize(vec3_sub(target, position))?;
    let world_up = [0.0, 1.0, 0.0];
    let raw_right = vec3_cross(forward, world_up);
    let right = vec3_normalize(raw_right).or_else(|| vec3_normalize(vec3_cross(forward, [0.0, 0.0, 1.0])))?;
    let up = vec3_normalize(vec3_cross(right, forward))?;
    Some((right, up))
}

/// Validate a camera view against finite bounds, float32 precision, and projection clip planes
pub fn validate_model_view(view: &ModelView, aspect: f64) -> Result<(), ModelViewError> {
    let coord_ok = |v: f64| v.is_finite() && v.abs() <= MAX_COORDINATE_ABS;
    if !view.position.iter().copied().all(coord_ok) || !view.target.iter().copied().all(coord_ok) {
        return Err(ModelViewError { message: "Camera coordinates must be finite and within 1e12".to_owned() });
    }
    if !view.fov.is_finite() || !(MIN_FOV..=MAX_FOV).contains(&view.fov) {
        return Err(ModelViewError { message: "Field of view must be between 1 and 179 degrees".to_owned() });
    }
    if !aspect.is_finite() || aspect <= 0.0 {
        return Err(ModelViewError { message: "Viewport aspect ratio must be positive and finite".to_owned() });
    }
    let offset = vec3_sub(view.position, view.target);
    let distance = vec3_len(offset);
    if !distance.is_finite() || distance <= MIN_CAMERA_DISTANCE {
        return Err(ModelViewError { message: "Camera position and target must not coincide".to_owned() });
    }
    let f32_offset = [
        view.position[0] as f32 - view.target[0] as f32,
        view.position[1] as f32 - view.target[1] as f32,
        view.position[2] as f32 - view.target[2] as f32,
    ];
    let f32_dist = (f32_offset[0] * f32_offset[0] + f32_offset[1] * f32_offset[1] + f32_offset[2] * f32_offset[2]).sqrt();
    if !f32_dist.is_finite() || f32_dist == 0.0 {
        return Err(ModelViewError { message: "Camera position and target coincide at float32 precision".to_owned() });
    }
    let near = (distance / 10_000.0).max(MIN_CAMERA_DISTANCE) as f32;
    let far = (distance * 100.0).max(100.0) as f32;
    if !near.is_finite() || !far.is_finite() || near <= 0.0 || far <= near {
        return Err(ModelViewError { message: "Camera clip planes are invalid".to_owned() });
    }
    if camera_basis(view.position, view.target).is_none() {
        return Err(ModelViewError { message: "Camera basis cannot be constructed".to_owned() });
    }
    Ok(())
}

/// Return true when a camera view satisfies all rendering safety invariants
pub fn is_model_view_valid(view: &ModelView, aspect: f64) -> bool {
    validate_model_view(view, aspect).is_ok()
}

/// Pan the camera and target together in the target plane by screen pixel deltas
pub fn pan_model_view(view: &ModelView, delta_x: f64, delta_y: f64, viewport_height: f64, aspect: f64) -> ModelView {
    if !viewport_height.is_finite() || viewport_height <= 0.0 || !delta_x.is_finite() || !delta_y.is_finite() {
        return *view;
    }
    if validate_model_view(view, aspect).is_err() {
        return *view;
    }
    let Some((right, up)) = camera_basis(view.position, view.target) else {
        return *view;
    };
    let distance = vec3_len(vec3_sub(view.position, view.target));
    let units_per_pixel = 2.0 * distance * (view.fov.to_radians() / 2.0).tan() / viewport_height;
    let offset = vec3_add(vec3_scale(right, -delta_x * units_per_pixel), vec3_scale(up, delta_y * units_per_pixel));
    let candidate = ModelView {
        position: vec3_add(view.position, offset),
        target: vec3_add(view.target, offset),
        fov: view.fov,
    };
    if is_model_view_valid(&candidate, aspect) {
        candidate
    } else {
        *view
    }
}

/// Orbit the camera around its target in spherical coordinates
pub fn orbit_model_view(view: &ModelView, delta_x: f64, delta_y: f64, sensitivity: f64) -> ModelView {
    if !delta_x.is_finite() || !delta_y.is_finite() || !sensitivity.is_finite() {
        return *view;
    }
    let offset = vec3_sub(view.position, view.target);
    let radius = vec3_len(offset);
    if !radius.is_finite() || radius <= MIN_CAMERA_DISTANCE {
        return *view;
    }
    let theta = offset[0].atan2(offset[2]) - delta_x * sensitivity;
    let cos_phi = (offset[1] / radius).clamp(-1.0, 1.0);
    let phi = (cos_phi.acos() - delta_y * sensitivity).clamp(MIN_PHI, MAX_PHI);
    let sin_phi = phi.sin();
    let candidate = ModelView {
        position: [
            view.target[0] + radius * sin_phi * theta.sin(),
            view.target[1] + radius * phi.cos(),
            view.target[2] + radius * sin_phi * theta.cos(),
        ],
        target: view.target,
        fov: view.fov,
    };
    if is_model_view_valid(&candidate, 1.0) {
        candidate
    } else {
        *view
    }
}

/// Zoom the camera exponentially along its view ray toward or away from target
pub fn zoom_model_view(view: &ModelView, delta_y: f64, aspect: f64) -> ModelView {
    if !delta_y.is_finite() || validate_model_view(view, aspect).is_err() {
        return *view;
    }
    let factor = (delta_y * 0.001).clamp(-1.0, 1.0).exp();
    let offset = vec3_sub(view.position, view.target);
    let candidate = ModelView {
        position: vec3_add(view.target, vec3_scale(offset, factor)),
        target: view.target,
        fov: view.fov,
    };
    if is_model_view_valid(&candidate, aspect) {
        candidate
    } else {
        *view
    }
}

/// Compute a safe auto-framed camera view from an axis-aligned bounding box
pub fn auto_frame_bounds(bounds: &Bounds3, aspect: f64, fov: f64) -> Result<ModelView, ModelViewError> {
    if !bounds.min.iter().chain(bounds.max.iter()).all(|v| v.is_finite() && v.abs() <= MAX_COORDINATE_ABS) {
        return Err(ModelViewError { message: "Bounding box coordinates must be finite and within 1e12".to_owned() });
    }
    if (0..3).any(|i| bounds.min[i] > bounds.max[i]) {
        return Err(ModelViewError { message: "Bounding box min must not exceed max".to_owned() });
    }
    if !aspect.is_finite() || aspect <= 0.0 {
        return Err(ModelViewError { message: "Viewport aspect ratio must be positive and finite".to_owned() });
    }
    if !fov.is_finite() || !(MIN_FOV..=MAX_FOV).contains(&fov) {
        return Err(ModelViewError { message: "Field of view must be between 1 and 179 degrees".to_owned() });
    }
    let center = [
        (bounds.min[0] + bounds.max[0]) * 0.5,
        (bounds.min[1] + bounds.max[1]) * 0.5,
        (bounds.min[2] + bounds.max[2]) * 0.5,
    ];
    let size = vec3_sub(bounds.max, bounds.min);
    let radius = (vec3_len(size) * 0.5).max(0.5);
    let half_vfov = fov.to_radians() * 0.5;
    let half_hfov = (half_vfov.tan() * aspect).atan();
    let limiting_sin = half_vfov.sin().min(half_hfov.sin()).max(0.01);
    let distance = (radius / limiting_sin) * 1.2;
    let dir = vec3_normalize([0.55, 0.35, 0.85]).unwrap_or([0.0, 0.0, 1.0]);
    let view = ModelView {
        position: vec3_add(center, vec3_scale(dir, distance)),
        target: center,
        fov,
    };
    validate_model_view(&view, aspect)?;
    Ok(view)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_glb(json: &[u8]) -> Vec<u8> {
        let mut glb = Vec::new();
        glb.extend_from_slice(b"glTF");
        glb.extend_from_slice(&2u32.to_le_bytes());
        glb.extend_from_slice(&(20u32 + json.len() as u32).to_le_bytes());
        glb.extend_from_slice(&(json.len() as u32).to_le_bytes());
        glb.extend_from_slice(b"JSON");
        glb.extend_from_slice(json);
        glb
    }

    fn sample_binary_stl(tri_count: u32) -> Vec<u8> {
        let mut stl = vec![0u8; 84 + tri_count as usize * 50];
        stl[80..84].copy_from_slice(&tri_count.to_le_bytes());
        stl
    }

    #[test]
    fn validates_all_supported_model_formats() {
        let glb = sample_glb(br#"{"asset":{"version":"2.0"}}"#);
        assert_eq!(detect_model_format("chair.glb", &glb).unwrap(), ModelFormat::Glb);

        let gltf = br#"{"asset":{"version":"2.0"},"meshes":[]}"#;
        assert_eq!(detect_model_format("scene.gltf", gltf).unwrap(), ModelFormat::Gltf);

        let obj = b"# cube\nv 0 0 0\nv 1 0 0\nf 1 2 3\n";
        assert_eq!(detect_model_format("cube.obj", obj).unwrap(), ModelFormat::Obj);

        let fbx_bin = b"Kaydara FBX Binary  \0\x1a\0";
        assert_eq!(detect_model_format("hero.fbx", fbx_bin).unwrap(), ModelFormat::Fbx);

        let fbx_ascii = b"; FBX 7.4.0 project file\nFBXHeaderExtension:  {\n}";
        assert_eq!(detect_model_format("hero_ascii.fbx", fbx_ascii).unwrap(), ModelFormat::Fbx);

        let stl_bin = sample_binary_stl(2);
        assert_eq!(detect_model_format("bracket.stl", &stl_bin).unwrap(), ModelFormat::Stl);

        let stl_ascii = b"solid cube\n  facet normal 0 0 1\n  endfacet\nendsolid cube\n";
        assert_eq!(detect_model_format("cube.stl", stl_ascii).unwrap(), ModelFormat::Stl);
    }

    #[test]
    fn infers_format_without_extension_and_rejects_invalid_bytes() {
        let glb = sample_glb(br#"{"asset":{"version":"2.0"}}"#);
        assert_eq!(detect_model_format("blob", &glb).unwrap(), ModelFormat::Glb);

        assert!(detect_model_format("empty.glb", &[]).is_err());
        assert!(detect_model_format("bad.glb", b"not a glb at all").is_err());
        assert!(detect_model_format("bad.gltf", br#"{"meshes":[]}"#).is_err());
        assert!(detect_model_format("bad.obj", b"just some prose without directives").is_err());
        assert!(detect_model_format("bad.fbx", b"random binary").is_err());
        assert!(detect_model_format("bad.stl", &vec![0u8; 85]).is_err());
    }

    #[test]
    fn inspection_returns_digest_and_packed_limit_flag() {
        let glb = sample_glb(br#"{"asset":{"version":"2.0"}}"#);
        let info = inspect_model_bytes("chair.glb", &glb, 2).unwrap();
        assert_eq!(info.format, ModelFormat::Glb);
        assert_eq!(info.byte_size, glb.len() as u64);
        assert_eq!(info.companion_count, 2);
        assert_eq!(info.digest.len(), 16);
        assert_eq!(info.digest, fnv1a_64_hex(&glb));
        assert!(info.is_packed_within_limit);
        assert_eq!(companion_asset_key(0), "3d-model-0");
        assert_eq!(companion_asset_key(3), "3d-model-3");
    }

    #[test]
    fn validates_companion_batch_limits_and_extensions() {
        let ok = vec![("crate.mtl".to_owned(), 1024), ("wood.png".to_owned(), 2048)];
        assert_eq!(validate_companion_batch(&ok).unwrap(), 3072);

        let bad_ext = vec![("notes.txt".to_owned(), 10)];
        assert_eq!(validate_companion_batch(&bad_ext).unwrap_err().code, "companion_ext");

        let too_big_single = vec![("huge.png".to_owned(), MAX_COMPANION_FILE_BYTES + 1)];
        assert_eq!(validate_companion_batch(&too_big_single).unwrap_err().code, "companion_too_large");

        let too_big_total = vec![
            ("a.png".to_owned(), MAX_COMPANION_FILE_BYTES),
            ("b.png".to_owned(), MAX_COMPANION_FILE_BYTES),
        ];
        assert_eq!(validate_companion_batch(&too_big_total).unwrap_err().code, "companions_total_too_large");
    }

    #[test]
    fn camera_view_validation_enforces_bounds_and_precision() {
        let valid = ModelView { position: [0.0, 2.0, 5.0], target: [0.0, 0.0, 0.0], fov: 45.0 };
        assert!(is_model_view_valid(&valid, 16.0 / 9.0));

        let coinciding = ModelView { position: [1.0, 1.0, 1.0], target: [1.0, 1.0, 1.0], fov: 45.0 };
        assert!(!is_model_view_valid(&coinciding, 1.0));

        let f32_coinciding = ModelView { position: [1e9, 0.0, 0.0], target: [1e9 + 0.001, 0.0, 0.0], fov: 45.0 };
        assert!(!is_model_view_valid(&f32_coinciding, 1.0));

        let bad_fov = ModelView { fov: 0.5, ..valid };
        assert!(!is_model_view_valid(&bad_fov, 1.0));

        let high_fov = ModelView { fov: 180.0, ..valid };
        assert!(!is_model_view_valid(&high_fov, 1.0));

        let huge_coord = ModelView { position: [1.1e12, 0.0, 0.0], ..valid };
        assert!(!is_model_view_valid(&huge_coord, 1.0));

        let nan_view = ModelView { position: [f64::NAN, 0.0, 1.0], ..valid };
        assert!(!is_model_view_valid(&nan_view, 1.0));

        assert!(!is_model_view_valid(&valid, 0.0));
        assert!(!is_model_view_valid(&valid, -1.0));
    }

    #[test]
    fn pan_preserves_direction_distance_and_fov() {
        let view = ModelView { position: [0.0, 0.0, 10.0], target: [0.0, 0.0, 0.0], fov: 45.0 };
        let panned = pan_model_view(&view, 80.0, 40.0, 400.0, 1.5);
        assert!(is_model_view_valid(&panned, 1.5));
        assert_eq!(panned.fov, view.fov);
        let d_before = vec3_sub(view.position, view.target);
        let d_after = vec3_sub(panned.position, panned.target);
        for i in 0..3 {
            assert!((d_before[i] - d_after[i]).abs() < 1e-9);
        }
        // Moving right shifts target and camera left along -X
        assert!(panned.target[0] < 0.0);
        // Moving down shifts target and camera up along +Y
        assert!(panned.target[1] > 0.0);
    }

    #[test]
    fn orbit_preserves_radius_and_clamps_phi() {
        let view = ModelView { position: [0.0, 0.0, 5.0], target: [0.0, 0.0, 0.0], fov: 45.0 };
        let radius_before = vec3_len(vec3_sub(view.position, view.target));
        let orbited = orbit_model_view(&view, 100.0, 50.0, 0.01);
        let radius_after = vec3_len(vec3_sub(orbited.position, orbited.target));
        assert!((radius_before - radius_after).abs() < 1e-9);
        assert_eq!(orbited.target, view.target);

        let extreme = orbit_model_view(&view, 0.0, 10_000.0, 0.01);
        let cos_phi = ((extreme.position[1] - extreme.target[1]) / radius_before).clamp(-1.0, 1.0);
        let phi = cos_phi.acos();
        assert!(phi >= MIN_PHI - 1e-6 && phi <= MAX_PHI + 1e-6);
    }

    #[test]
    fn zoom_moves_along_ray_and_respects_bounds() {
        let view = ModelView { position: [0.0, 0.0, 10.0], target: [0.0, 0.0, 0.0], fov: 45.0 };
        let closer = zoom_model_view(&view, -500.0, 1.0);
        let farther = zoom_model_view(&view, 500.0, 1.0);
        assert!(vec3_len(vec3_sub(closer.position, closer.target)) < 10.0);
        assert!(vec3_len(vec3_sub(farther.position, farther.target)) > 10.0);

        let tiny = ModelView { position: [0.0, 0.0, MIN_CAMERA_DISTANCE * 1.1], target: [0.0, 0.0, 0.0], fov: 45.0 };
        let unchanged = zoom_model_view(&tiny, -1000.0, 1.0);
        assert_eq!(unchanged, tiny);
    }

    #[test]
    fn auto_frame_bounds_centers_and_fits_box() {
        let bounds = Bounds3 { min: [-2.0, 0.0, -1.0], max: [2.0, 4.0, 1.0] };
        let view = auto_frame_bounds(&bounds, 16.0 / 9.0, 45.0).unwrap();
        assert!(is_model_view_valid(&view, 16.0 / 9.0));
        assert_eq!(view.target, [0.0, 2.0, 0.0]);
        let radius = vec3_len(vec3_sub(bounds.max, bounds.min)) * 0.5;
        assert!(vec3_len(vec3_sub(view.position, view.target)) > radius);

        let bad = Bounds3 { min: [2.0, 0.0, 0.0], max: [1.0, 1.0, 1.0] };
        assert!(auto_frame_bounds(&bad, 1.0, 45.0).is_err());
    }

    #[test]
    fn core_config_exports_legacy_ligma_keys() {
        let parsed: serde_json::Value = serde_json::from_str(&core_config_json()).unwrap();
        assert_eq!(parsed["legacyNamespace"], "ligma");
        assert_eq!(parsed["legacyStateKey"], "3d");
        assert_eq!(parsed["legacyModelKeyPrefix"], "3d-model-");
    }
}
