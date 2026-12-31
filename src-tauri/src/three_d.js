(() => {
  if (location.hostname !== "www.figma.com" || window.top !== window) return;
  const KEY = "ligma-3d";
  let state = __LIGMA_3D__;
  try {
    const stored = JSON.parse(localStorage.getItem(KEY));
    if (stored?.session === state.session && stored.rev > state.rev) state = stored;
  } catch {}

  // The plugin API, if the file can be edited
  const api = () => {
    const figma = window.figma;
    try {
      return figma?.currentPage && figma.editorType === "figma" ? figma : null;
    } catch {
      return null;
    }
  };
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  // Safe inline fallbacks keep standalone loading (e.g. test-3d-playback.mjs) working
  const pigmaView = (() => {
    if (window.__pigma3dView) return window.__pigma3dView;
    const isModelViewValid = (view, aspect = 1) => {
      if (!view || !Array.isArray(view.position) || !Array.isArray(view.target) || view.position.length !== 3 || view.target.length !== 3) return false;
      if (!Number.isFinite(aspect) || aspect <= 0 || !Number.isFinite(view.fov) || view.fov < 1 || view.fov > 179) return false;
      if (![...view.position, ...view.target].every((v) => Number.isFinite(v) && Math.abs(v) <= 1e12)) return false;
      const dist = Math.hypot(view.position[0] - view.target[0], view.position[1] - view.target[1], view.position[2] - view.target[2]);
      return Number.isFinite(dist) && dist > 1e-5;
    };
    const anglesToCameraView = (rx = 12, ry = -28, _rz = 0, scale = 100, fov = 40, aspect = 1) => {
      const fovRad = (clamp(fov, 1, 179) * Math.PI) / 180;
      const narrow = aspect < 1 ? 2 * Math.atan(Math.tan(fovRad / 2) * aspect) : fovRad;
      const distance = (1.04 / Math.sin(narrow / 2)) * (100 / clamp(scale || 100, 10, 400));
      const rxRad = (rx * Math.PI) / 180;
      const ryRad = (ry * Math.PI) / 180;
      return {
        position: [-distance * Math.cos(rxRad) * Math.sin(ryRad), distance * Math.sin(rxRad), distance * Math.cos(rxRad) * Math.cos(ryRad)],
        target: [0, 0, 0],
        fov: clamp(fov, 1, 179),
      };
    };
    const cameraViewToAngles = (view, aspect = 1) => {
      if (!isModelViewValid(view, aspect)) return null;
      const [ox, oy, oz] = [view.position[0] - view.target[0], view.position[1] - view.target[1], view.position[2] - view.target[2]];
      const dist = Math.hypot(ox, oy, oz);
      const fovRad = (clamp(view.fov, 1, 179) * Math.PI) / 180;
      const narrow = aspect < 1 ? 2 * Math.atan(Math.tan(fovRad / 2) * aspect) : fovRad;
      const scale = clamp(Math.round(((1.04 / Math.sin(narrow / 2)) / dist) * 100), 10, 400);
      return {
        rx: Math.round(Math.asin(clamp(oy / dist, -1, 1)) * (180 / Math.PI) * 10) / 10,
        ry: Math.round(Math.atan2(-ox, oz) * (180 / Math.PI) * 10) / 10,
        fov: Math.round(clamp(view.fov, 1, 179) * 10) / 10,
        scale,
      };
    };
    const computeAutoFrame = (bounds, aspect = 1, fov = 40) => {
      const center = bounds?.center ?? [0, 0, 0];
      return { ...anglesToCameraView(12, -28, 0, 100, fov, aspect), target: [...center] };
    };
    return { isModelViewValid, anglesToCameraView, cameraViewToAngles, computeAutoFrame, panModelView: (v) => v, orbitModelView: (v) => v, zoomModelView: (v) => v, createDraftSession: null, bindViewportGestures: null, buildCameraSection: null };
  })();
  const notify = (figma, message, timeout = 3000) => {
    try {
      return figma.notify(message, { timeout });
    } catch {
      return null;
    }
  };
  const mainCanvas = () =>
    [...document.querySelectorAll('canvas:not([data-ligma-3d="live-picture"] canvas, [data-ligma-3d="live-raster"])')].reduce(
      (best, canvas) => (canvas.offsetWidth * canvas.offsetHeight > (best ? best.offsetWidth * best.offsetHeight : 0) ? canvas : best),
      null,
    );

  // ---------- Files ----------

  const MODEL = /\.(glb|gltf|obj|stl|fbx)$/i;
  // Files a model may name: glTF's buffers and images, OBJ's materials and
  // their textures, FBX's textures
  const COMPANION = /\.(bin|mtl|png|jpe?g|webp|gif|bmp|tga)$/i;
  const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp" };
  // The most a model and the files it names may take on a layer, packed
  const MAX_PACKED = 24 << 20;
  const baseName = (path) => {
    const name = String(path).split(/[\\/]/).pop() ?? "";
    try {
      return decodeURIComponent(name).toLowerCase();
    } catch {
      return name.toLowerCase();
    }
  };
  // A dropped file's own name as a key of `files`, as it is, where a name
  // one file gives for another is decoded as a URI
  const fileKey = (path) => (String(path).split(/[\\/]/).pop() ?? "").toLowerCase();
  const extension = (name) => name.split(".").pop().toLowerCase();
  const text = (bytes) => new TextDecoder().decode(bytes);

  class ModelError extends Error {}

  // Compression Streams, which read zips and FBX arrays and pack the model
  // on the layer, came to WebKit with Safari 16.4, so an older macOS that
  // hasn't updated Safari can't read or keep models
  const STREAMS = (() => {
    try {
      for (const format of ["gzip", "deflate", "deflate-raw"]) {
        new CompressionStream(format);
        new DecompressionStream(format);
      }
      return true;
    } catch {
      return false;
    }
  })();

  // Reads `name` from `files`, a Map of lowercase base names to bytes, and
  // notes it in `used` so it's kept with the model, or in `missing`
  // A name as a file names another, as a key of `files`: lowercase, with
  // forward slashes
  const pathOf = (name) => {
    let path = String(name).trim().replace(/^"|"$/g, "").replace(/\\/g, "/");
    try {
      path = decodeURIComponent(path);
    } catch {}
    return path.toLowerCase().replace(/^(\.\/)+/, "");
  };
  // The key in `files` for `name`: its own path, else the one ending in
  // most of the same folders, so two files of one name in different
  // folders aren't mixed up
  const keyFor = (files, name) => {
    const path = pathOf(name);
    if (files.has(path)) return path;
    const parts = path.split("/");
    let best = null;
    let most = 0;
    for (const key of files.keys()) {
      const each = key.split("/");
      if (each.at(-1) !== parts.at(-1)) continue;
      let shared = 1;
      while (shared < each.length && shared < parts.length && each.at(-1 - shared) === parts.at(-1 - shared)) shared++;
      // Ties go to the one nearest the model's folder
      if (shared > most || (shared === most && each.length < best.split("/").length)) [best, most] = [key, shared];
    }
    return best;
  };
  // `name` can be a list of names to try in turn
  const resolver = (files, used, missing) => (name) => {
    const names = [name].flat();
    const key = names.map((each) => keyFor(files, each)).find(Boolean);
    if (key) used.add(key);
    else missing?.add(baseName(names[0]));
    return key ? files.get(key) : null;
  };
  // A map statement's file, past options such as `-s 1 1 1`: the rest of
  // the line, as names can have spaces, then its last word, as three_d.rs
  // looks for it
  const mapNames = (rest) => {
    const words = rest.split(/\s+/);
    let at = 0;
    while (at < words.length - 1 && words[at].startsWith("-")) {
      at++;
      while (at < words.length - 1 && /^(-?[\d.]+|on|off)$/i.test(words[at])) at++;
    }
    return [...new Set([words.slice(at).join(" "), words.at(-1)])];
  };
  // How alike two file names are, from 0 to 1, as three_d.rs measures it
  const similarity = (a, b) => {
    const plain = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    [a, b] = [plain(a), plain(b)];
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.includes(b) || b.includes(a)) return 0.8;
    let shared = 0;
    while (shared < a.length && a[shared] === b[shared]) shared++;
    return (0.7 * shared) / Math.max(a.length, b.length);
  };

  const fromDataUri = (uri) => {
    const comma = uri.indexOf(",");
    const head = uri.slice(5, comma);
    const body = uri.slice(comma + 1);
    if (head.endsWith(";base64")) return Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
    return new TextEncoder().encode(decodeURIComponent(body));
  };

  const bitmap = async (bytes, mime) => {
    try {
      return await createImageBitmap(new Blob([bytes], { type: mime || "image/png" }), { imageOrientation: "none", premultiplyAlpha: "none", colorSpaceConversion: "none" });
    } catch {
      return null;
    }
  };

  // ---------- Geometry ----------

  // Area-weighted vertex normals
  // Normals for a model that has none, smooth across corners in the same
  // place, as STL files and some others come as separate triangles, but
  // kept sharp where faces meet at more than 60°, as Blender's auto smooth
  // keeps a box's edges
  // Smooth normals for a mesh whose corners mostly share their face's
  // normal, where most faces meet their neighbors at a slight angle, as a
  // curved surface saved with flat faces does, rather than at a box's hard
  // edges; else null
  const faceted = (positions, indices, normals) => {
    const faces = Math.floor(indices.length / 3);
    if (faces < 24) return null;
    const step = Math.max(1, Math.floor(faces / 2000));
    let [flat, seen] = [0, 0];
    for (let f = 0; f < faces; f += step) {
      const [a, b, c] = [indices[f * 3] * 3, indices[f * 3 + 1] * 3, indices[f * 3 + 2] * 3];
      const [ux, uy, uz] = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]];
      const [vx, vy, vz] = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]];
      const face = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const length = Math.hypot(...face);
      if (!length) continue;
      seen++;
      // Its corners share one normal, the face's or, for a quad cut in
      // two, the quad's
      const same = (p, q) => normals[p] * normals[q] + normals[p + 1] * normals[q + 1] + normals[p + 2] * normals[q + 2] > 0.99995;
      if (same(a, b) && same(a, c) && Math.abs(face[0] * normals[a] + face[1] * normals[a + 1] + face[2] * normals[a + 2]) / length > 0.95) flat++;
    }
    if (!seen || flat / seen < 0.6) return null;
    // Smoothing these would round a box, so only when the faces mostly
    // turn gently from one to the next
    const smooth = computeNormals(positions, indices);
    let gentle = 0;
    for (let i = 0; i < smooth.length; i += 3 * step) if (smooth[i] * normals[i] + smooth[i + 1] * normals[i + 1] + smooth[i + 2] * normals[i + 2] < 0.9999) gentle++;
    return gentle / Math.ceil(smooth.length / (3 * step)) > 0.3 ? smooth : null;
  };

  // A mesh cut finer for clay's lumps to move: each triangle into four,
  // `levels` times, the new corners bowed out along the normals, as Phong
  // tessellation bows them, so curves come out rounder rather than only
  // finer
  const subdivide = (source, normals, levels) => {
    const triangles = source.indices.length / 3;
    // Each level adds a corner on each edge, at most three a triangle
    let room = source.positions.length / 3;
    for (let level = 0, count = triangles; level < levels; level++, count *= 4) room += count * 3;
    const positions = new Float32Array(room * 3);
    const shading = new Float32Array(room * 3);
    const bowing = new Float32Array(room * 3);
    const uvs = source.uvs ? new Float32Array(room * 2) : null;
    const colors = source.colors ? new Float32Array(room * 4) : null;
    let count = source.positions.length / 3;
    positions.set(source.positions);
    shading.set(normals);
    if (uvs) uvs.set(source.uvs);
    if (colors) colors.set(source.colors);
    // Bowed along the normals of every corner in the same place averaged,
    // so the two sides of a seam or a hard edge bow alike and don't part
    const places = new Map();
    const placeOf = new Uint32Array(count);
    const sums = [];
    for (let i = 0; i < count; i++) {
      const key = `${Math.round(positions[i * 3] * 1e4)},${Math.round(positions[i * 3 + 1] * 1e4)},${Math.round(positions[i * 3 + 2] * 1e4)}`;
      let at = places.get(key);
      if (at === undefined) {
        at = sums.length / 3;
        places.set(key, at);
        sums.push(0, 0, 0);
      }
      placeOf[i] = at;
      sums[at * 3] += shading[i * 3];
      sums[at * 3 + 1] += shading[i * 3 + 1];
      sums[at * 3 + 2] += shading[i * 3 + 2];
    }
    for (let i = 0; i < count; i++) {
      const at = placeOf[i] * 3;
      const length = Math.hypot(sums[at], sums[at + 1], sums[at + 2]) || 1;
      bowing[i * 3] = sums[at] / length;
      bowing[i * 3 + 1] = sums[at + 1] / length;
      bowing[i * 3 + 2] = sums[at + 2] / length;
    }
    const unit = (list, at) => {
      const length = Math.hypot(list[at], list[at + 1], list[at + 2]) || 1;
      list[at] /= length;
      list[at + 1] /= length;
      list[at + 2] /= length;
    };
    let indices = source.indices;
    for (let level = 0; level < levels; level++) {
      const middles = new Map();
      const before = count;
      const middle = (a, b) => {
        const key = a < b ? a * before + b : b * before + a;
        const made = middles.get(key);
        if (made !== undefined) return made;
        const at = count++;
        middles.set(key, at);
        const [i, j, k] = [a * 3, b * 3, at * 3];
        // Halfway, then three quarters of the way to the middle of where
        // each end's tangent plane puts it, as Phong tessellation does
        let offA = 0;
        let offB = 0;
        for (let c = 0; c < 3; c++) {
          const half = (positions[i + c] + positions[j + c]) / 2;
          positions[k + c] = half;
          offA += (half - positions[i + c]) * bowing[i + c];
          offB += (half - positions[j + c]) * bowing[j + c];
        }
        for (let c = 0; c < 3; c++) {
          positions[k + c] -= 0.75 * (offA * bowing[i + c] + offB * bowing[j + c]) / 2;
          shading[k + c] = shading[i + c] + shading[j + c];
          bowing[k + c] = bowing[i + c] + bowing[j + c];
        }
        unit(shading, k);
        unit(bowing, k);
        if (uvs) for (let c = 0; c < 2; c++) uvs[at * 2 + c] = (uvs[a * 2 + c] + uvs[b * 2 + c]) / 2;
        if (colors) for (let c = 0; c < 4; c++) colors[at * 4 + c] = (colors[a * 4 + c] + colors[b * 4 + c]) / 2;
        return at;
      };
      const next = new Uint32Array(indices.length * 4);
      for (let t = 0, o = 0; t < indices.length; t += 3, o += 12) {
        const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
        const [ab, bc, ca] = [middle(a, b), middle(b, c), middle(c, a)];
        next.set([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], o);
      }
      indices = next;
    }
    return {
      positions: positions.slice(0, count * 3),
      normals: shading.slice(0, count * 3),
      uvs: uvs ? uvs.slice(0, count * 2) : null,
      colors: colors ? colors.slice(0, count * 4) : null,
      indices: Uint32Array.from(indices),
    };
  };
  // Clay's moving surface wants about this many triangles in all, at most
  const DENSE_TRIANGLES = 600000;

  const computeNormals = (positions, indices) => {
    const limit = Math.cos(Math.PI / 3);
    const faces = Math.floor(indices.length / 3);
    const faceNormals = new Float32Array(faces * 3);
    const units = new Float32Array(faces * 3);
    for (let f = 0; f < faces; f++) {
      const [a, b, c] = [indices[f * 3] * 3, indices[f * 3 + 1] * 3, indices[f * 3 + 2] * 3];
      const [ux, uy, uz] = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]];
      const [vx, vy, vz] = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]];
      const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const length = Math.hypot(x, y, z) || 1;
      faceNormals.set([x, y, z], f * 3);
      units.set([x / length, y / length, z / length], f * 3);
    }
    // The faces at each place, by position rounded to merge near misses
    let size = 0;
    for (let i = 0; i < positions.length; i++) size = Math.max(size, Math.abs(positions[i]));
    const grid = 1e5 / (size || 1);
    const placeOf = (vertex) => `${Math.round(positions[vertex * 3] * grid)},${Math.round(positions[vertex * 3 + 1] * grid)},${Math.round(positions[vertex * 3 + 2] * grid)}`;
    const places = new Map();
    const lists = [];
    const cornerPlace = new Uint32Array(faces * 3);
    for (let k = 0; k < faces * 3; k++) {
      const place = placeOf(indices[k]);
      let at = places.get(place);
      if (at === undefined) {
        at = lists.length;
        places.set(place, at);
        lists.push([]);
      }
      lists[at].push(Math.floor(k / 3));
      cornerPlace[k] = at;
    }
    // Where many faces meet, as at a fan's middle, they're taken in bins
    // of nearly the same direction, each corner's answer kept for its bin,
    // so thousands of faces at one point don't take millions of steps
    const direction = (f) => `${Math.round(units[f * 3] * 16)},${Math.round(units[f * 3 + 1] * 16)},${Math.round(units[f * 3 + 2] * 16)}`;
    const dense = new Map();
    const denseOf = (at) => {
      let entry = dense.get(at);
      if (entry) return entry;
      const bins = new Map();
      for (const f of lists[at]) {
        const key = direction(f);
        let bin = bins.get(key);
        if (!bin) bins.set(key, (bin = [0, 0, 0, 0, 0, 0]));
        for (let c = 0; c < 3; c++) {
          bin[c] += units[f * 3 + c];
          bin[c + 3] += faceNormals[f * 3 + c];
        }
      }
      for (const bin of bins.values()) {
        const length = Math.hypot(bin[0], bin[1], bin[2]) || 1;
        for (let c = 0; c < 3; c++) bin[c] /= length;
      }
      entry = { bins, results: new Map() };
      dense.set(at, entry);
      return entry;
    };
    // Each corner takes the faces there turned less than the limit from its
    // own, weighted by their size; a vertex shared by corners averages them
    const normals = new Float32Array(positions.length);
    for (let k = 0; k < faces * 3; k++) {
      const own = Math.floor(k / 3);
      const list = lists[cornerPlace[k]];
      let [x, y, z] = [0, 0, 0];
      if (list.length > 32) {
        const { bins, results } = denseOf(cornerPlace[k]);
        const key = direction(own);
        let result = results.get(key);
        if (!result) {
          const mine = bins.get(key);
          for (const bin of bins.values()) {
            if (bin[0] * mine[0] + bin[1] * mine[1] + bin[2] * mine[2] < limit) continue;
            x += bin[3];
            y += bin[4];
            z += bin[5];
          }
          const length = Math.hypot(x, y, z) || 1;
          result = [x / length, y / length, z / length];
          results.set(key, result);
        }
        [x, y, z] = result;
      } else {
        for (const f of list) {
          if (units[f * 3] * units[own * 3] + units[f * 3 + 1] * units[own * 3 + 1] + units[f * 3 + 2] * units[own * 3 + 2] < limit) continue;
          x += faceNormals[f * 3];
          y += faceNormals[f * 3 + 1];
          z += faceNormals[f * 3 + 2];
        }
        const length = Math.hypot(x, y, z) || 1;
        [x, y, z] = [x / length, y / length, z / length];
      }
      const at = indices[k] * 3;
      normals[at] += x;
      normals[at + 1] += y;
      normals[at + 2] += z;
    }
    for (let i = 0; i < normals.length; i += 3) {
      const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
      normals[i] /= length;
      normals[i + 1] /= length;
      normals[i + 2] /= length;
    }
    return normals;
  };

  const linear = (value) => Math.pow(clamp(value, 0, 1), 2.2);
  const hexToLinear = (hex) => [1, 3, 5].map((at) => linear(parseInt(hex.slice(at, at + 2), 16) / 255));

  const material = (fields = {}) => ({ name: "", color: [0.6, 0.6, 0.6, 1], texture: null, metal: 0, rough: 0.6, emissive: [0, 0, 0], doubleSided: true, blend: false, cutoff: -1, ...fields });

  // A mesh as the renderer takes it. Every list is per vertex
  // Without normals, each corner gets its own vertex first, so an edge
  // kept sharp can have a normal on either side of it
  const mesh = (positions, indices, { normals, uvs, colors, material: look } = {}) => {
    const given = !!normals;
    if (!normals) {
      const corner = (list, size) => {
        if (!list) return null;
        const out = new Float32Array(indices.length * size);
        for (let k = 0; k < indices.length; k++) for (let c = 0; c < size; c++) out[k * size + c] = list[indices[k] * size + c];
        return out;
      };
      [positions, uvs, colors] = [corner(positions, 3), corner(uvs, 2), corner(colors, 4)];
      indices = Uint32Array.from({ length: indices.length }, (_, i) => i);
      normals = computeNormals(positions, indices);
    }
    // A mesh saved with flat faces, each corner given its face's normal,
    // as some exports are, gets smooth normals as well, kept sharp past
    // 60° as Blender's auto smooth keeps them, for Smooth shading to use
    const smoothed = given ? faceted(positions, indices, normals) : null;
    return { positions, indices, normals, smoothed, uvs: uvs ?? null, colors: colors ?? null, material: look ?? material() };
  };

  // The middle of the model and the radius of a sphere around it, so it
  // fits the image at any angle
  const finish = (meshes) => {
    meshes = meshes.filter((each) => each.indices.length >= 3);
    if (!meshes.length) throw new ModelError("empty");
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (const { positions } of meshes) {
      for (let i = 0; i < positions.length; i += 3) {
        for (let axis = 0; axis < 3; axis++) {
          const value = positions[i + axis];
          if (value < low[axis]) low[axis] = value;
          if (value > high[axis]) high[axis] = value;
        }
      }
    }
    const center = low.map((value, axis) => (value + high[axis]) / 2);
    let radius = 0;
    for (const { positions } of meshes) {
      for (let i = 0; i < positions.length; i += 3) {
        const distance = (positions[i] - center[0]) ** 2 + (positions[i + 1] - center[1]) ** 2 + (positions[i + 2] - center[2]) ** 2;
        if (distance > radius) radius = distance;
      }
    }
    radius = Math.sqrt(radius) || 1;
    // Meshes without UVs get them projected from the side each face
    // looks to most, so a texture picked for the model still lies on them
    for (const each of meshes) {
      if (each.uvs) continue;
      const { positions, normals } = each;
      const uvs = new Float32Array((positions.length / 3) * 2);
      for (let i = 0, j = 0; i < positions.length; i += 3, j += 2) {
        const [nx, ny, nz] = [Math.abs(normals[i]), Math.abs(normals[i + 1]), Math.abs(normals[i + 2])];
        const [u, v] = nx >= ny && nx >= nz ? [2, 1] : ny >= nz ? [0, 2] : [0, 1];
        uvs[j] = (positions[i + u] - center[u]) / (2 * radius) + 0.5;
        uvs[j + 1] = 0.5 - (positions[i + v] - center[v]) / (2 * radius);
      }
      each.uvs = uvs;
      each.projected = true;
    }
    return { meshes, center, radius };
  };

  // ---------- Matrices, column-major as WebGL takes them ----------

  const identity = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const multiply = (a, b) => {
    const out = new Float32Array(16);
    for (let column = 0; column < 4; column++) {
      for (let row = 0; row < 4; row++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[column * 4 + k];
        out[column * 4 + row] = sum;
      }
    }
    return out;
  };
  // `multiply` into `out`, which must be neither `a` nor `b`, for poses
  // drawn every frame without making new arrays
  const multiplyInto = (a, b, out) => {
    for (let column = 0; column < 4; column++) {
      const c4 = column * 4;
      const [b0, b1, b2, b3] = [b[c4], b[c4 + 1], b[c4 + 2], b[c4 + 3]];
      out[c4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      out[c4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      out[c4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[c4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  };
  const fromTRSInto = (t, q, s, out) => {
    const [x, y, z, w] = [q[0], q[1], q[2], q[3]];
    out[0] = (1 - 2 * (y * y + z * z)) * s[0];
    out[1] = 2 * (x * y + z * w) * s[0];
    out[2] = 2 * (x * z - y * w) * s[0];
    out[3] = 0;
    out[4] = 2 * (x * y - z * w) * s[1];
    out[5] = (1 - 2 * (x * x + z * z)) * s[1];
    out[6] = 2 * (y * z + x * w) * s[1];
    out[7] = 0;
    out[8] = 2 * (x * z + y * w) * s[2];
    out[9] = 2 * (y * z - x * w) * s[2];
    out[10] = (1 - 2 * (x * x + y * y)) * s[2];
    out[11] = 0;
    out[12] = t[0];
    out[13] = t[1];
    out[14] = t[2];
    out[15] = 1;
    return out;
  };
  const rotation = (axis, degrees) => {
    const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    const m = identity();
    if (axis === "x") [m[5], m[6], m[9], m[10]] = [c, s, -s, c];
    else if (axis === "y") [m[0], m[2], m[8], m[10]] = [c, -s, s, c];
    else [m[0], m[1], m[4], m[5]] = [c, s, -s, c];
    return m;
  };
  const scaling = (x, y = x, z = x) => {
    const m = identity();
    [m[0], m[5], m[10]] = [x, y, z];
    return m;
  };
  const translation = (x, y, z) => {
    const m = identity();
    [m[12], m[13], m[14]] = [x, y, z];
    return m;
  };
  const fromTRS = (t = [0, 0, 0], [x, y, z, w] = [0, 0, 0, 1], s = [1, 1, 1]) => {
    const m = new Float32Array([
      (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
      2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
      2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
      t[0], t[1], t[2], 1,
    ]);
    return m;
  };
  // The inverse transpose of `m`'s upper 3×3, for normals, and whether it
  // mirrors, which turns triangles inside out. The cofactors are the
  // inverse transpose times the determinant, so a mirror's are turned back
  // to keep normals facing out
  const normalMatrix = (m) => {
    const [a, b, c, d, e, f, g, h, i] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
    const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
    const n = new Float32Array([e * i - f * h, g * f - d * i, d * h - g * e, h * c - b * i, a * i - g * c, g * b - a * h, b * f - e * c, d * c - a * f, a * e - d * b]);
    if (det < 0) for (let k = 0; k < 9; k++) n[k] = -n[k];
    return { n, mirrored: det < 0 };
  };
  const decomposeTRS = (m) => {
    const t = new Float32Array([m[12], m[13], m[14]]);
    let sx = Math.hypot(m[0], m[1], m[2]) || 1;
    let sy = Math.hypot(m[4], m[5], m[6]) || 1;
    let sz = Math.hypot(m[8], m[9], m[10]) || 1;
    const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
    if (det < 0) sx = -sx;
    const [m00, m10, m20] = [m[0] / sx, m[1] / sx, m[2] / sx];
    const [m01, m11, m21] = [m[4] / sy, m[5] / sy, m[6] / sy];
    const [m02, m12, m22] = [m[8] / sz, m[9] / sz, m[10] / sz];
    const trace = m00 + m11 + m22;
    let qx, qy, qz, qw;
    if (trace > 0) {
      const k = 0.5 / Math.sqrt(trace + 1);
      qw = 0.25 / k;
      qx = (m21 - m12) * k;
      qy = (m02 - m20) * k;
      qz = (m10 - m01) * k;
    } else if (m00 > m11 && m00 > m22) {
      const k = 2 * Math.sqrt(1 + m00 - m11 - m22);
      qw = (m21 - m12) / k;
      qx = 0.25 * k;
      qy = (m01 + m10) / k;
      qz = (m02 + m20) / k;
    } else if (m11 > m22) {
      const k = 2 * Math.sqrt(1 + m11 - m00 - m22);
      qw = (m02 - m20) / k;
      qx = (m01 + m10) / k;
      qy = 0.25 * k;
      qz = (m12 + m21) / k;
    } else {
      const k = 2 * Math.sqrt(1 + m22 - m00 - m11);
      qw = (m10 - m01) / k;
      qx = (m02 + m20) / k;
      qy = (m12 + m21) / k;
      qz = 0.25 * k;
    }
    const len = Math.hypot(qx, qy, qz, qw) || 1;
    return { t, r: new Float32Array([qx / len, qy / len, qz / len, qw / len]), s: new Float32Array([sx, sy, sz]) };
  };
  const slerpInto = (a0, a1, a2, a3, b0, b1, b2, b3, u, out) => {
    let dot = a0 * b0 + a1 * b1 + a2 * b2 + a3 * b3;
    if (dot < 0) {
      dot = -dot;
      b0 = -b0;
      b1 = -b1;
      b2 = -b2;
      b3 = -b3;
    }
    let s0, s1;
    if (dot > 0.9995) {
      s0 = 1 - u;
      s1 = u;
    } else {
      const theta = Math.acos(clamp(dot, -1, 1));
      const sinT = Math.sin(theta);
      s0 = Math.sin((1 - u) * theta) / sinT;
      s1 = Math.sin(u * theta) / sinT;
    }
    const [x, y, z, w] = [s0 * a0 + s1 * b0, s0 * a1 + s1 * b1, s0 * a2 + s1 * b2, s0 * a3 + s1 * b3];
    const len = Math.hypot(x, y, z, w) || 1;
    [out[0], out[1], out[2], out[3]] = [x / len, y / len, z / len, w / len];
  };
  const sampleChannel = (ch, t, out) => {
    const { times, values, stride, interpolation, path } = ch;
    const count = times.length;
    if (!count) return;
    const isCubic = interpolation === "CUBICSPLINE";
    const block = isCubic ? stride * 3 : stride;
    const valOff = isCubic ? stride : 0;
    if (count === 1 || t <= times[0]) {
      for (let c = 0; c < stride; c++) out[c] = values[valOff + c];
    } else if (t >= times[count - 1]) {
      const base = (count - 1) * block + valOff;
      for (let c = 0; c < stride; c++) out[c] = values[base + c];
    } else {
      let lo = 0;
      let hi = count - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (times[mid] <= t) lo = mid;
        else hi = mid;
      }
      const t0 = times[lo];
      const t1 = times[hi];
      const dt = t1 - t0;
      const u = dt > 1e-9 ? (t - t0) / dt : 0;
      if (interpolation === "STEP") {
        const base = lo * block + valOff;
        for (let c = 0; c < stride; c++) out[c] = values[base + c];
      } else if (isCubic) {
        const u2 = u * u;
        const u3 = u2 * u;
        const h00 = 2 * u3 - 3 * u2 + 1;
        const h10 = (u3 - 2 * u2 + u) * dt;
        const h01 = -2 * u3 + 3 * u2;
        const h11 = (u3 - u2) * dt;
        const v0 = lo * block + stride;
        const b0 = lo * block + stride * 2;
        const a1 = hi * block;
        const v1 = hi * block + stride;
        for (let c = 0; c < stride; c++) {
          out[c] = h00 * values[v0 + c] + h10 * values[b0 + c] + h01 * values[v1 + c] + h11 * values[a1 + c];
        }
      } else if (path === "rotation") {
        const a = lo * stride;
        const b = hi * stride;
        slerpInto(values[a], values[a + 1], values[a + 2], values[a + 3], values[b], values[b + 1], values[b + 2], values[b + 3], u, out);
        return;
      } else {
        const a = lo * stride;
        const b = hi * stride;
        const w0 = 1 - u;
        for (let c = 0; c < stride; c++) out[c] = w0 * values[a + c] + u * values[b + c];
      }
    }
    if (path === "rotation") {
      const len = Math.hypot(out[0], out[1], out[2], out[3]) || 1;
      for (let c = 0; c < 4; c++) out[c] /= len;
    }
  };
  const poseScene = (scene, animIndex, time) => {
    const rig = scene?.rig;
    if (!rig?.animations?.length) return false;
    const idx = Number.isInteger(animIndex) && animIndex >= 0 && animIndex < rig.animations.length ? animIndex : -1;
    const anim = idx >= 0 ? rig.animations[idx] : null;
    const dur = anim?.duration ?? 0;
    let wrapped = 0;
    if (anim && dur > 0) {
      wrapped = time >= dur && time <= dur + 1e-4 ? dur : ((time % dur) + dur) % dur;
    }
    const key = idx < 0 ? "rest" : `${idx}|${wrapped.toFixed(4)}`;
    if (scene.poseKey === key) return false;

    const { nodes, roots, skins } = rig;
    const nCount = nodes.length;
    rig.scratch ??= {
      t: nodes.map(() => new Float32Array(3)),
      r: nodes.map(() => new Float32Array(4)),
      s: nodes.map(() => new Float32Array(3)),
      animated: new Uint8Array(nCount),
      visited: new Uint8Array(nCount),
      world: nodes.map(() => identity()),
      local: nodes.map(() => identity()),
      joints: skins.map((skin) => skin.joints.map(() => identity())),
    };
    const { t: lt, r: lr, s: ls, animated, visited, world, local: locals, joints: skinJoints } = rig.scratch;
    const IDENTITY = (rig.identity ??= identity());
    animated.fill(0);
    visited.fill(0);
    for (let i = 0; i < nCount; i++) {
      lt[i].set(nodes[i].t);
      lr[i].set(nodes[i].r);
      ls[i].set(nodes[i].s);
    }
    if (anim) {
      for (const ch of anim.channels) {
        const target = ch.node;
        if (target < 0 || target >= nCount) continue;
        animated[target] = 1;
        if (ch.path === "translation") sampleChannel(ch, wrapped, lt[target]);
        else if (ch.path === "rotation") sampleChannel(ch, wrapped, lr[target]);
        else if (ch.path === "scale") sampleChannel(ch, wrapped, ls[target]);
      }
    }
    const computeWorld = (index, parentMat) => {
      if (visited[index]) return;
      visited[index] = 1;
      const node = nodes[index];
      const local = !animated[index] && node.matrix ? node.matrix : fromTRSInto(lt[index], lr[index], ls[index], locals[index]);
      if (parentMat) multiplyInto(parentMat, local, world[index]);
      else world[index].set(local);
      for (const child of node.children) computeWorld(child, world[index]);
    };
    for (const root of roots) computeWorld(root, null);
    for (let i = 0; i < nCount; i++) if (!visited[i]) computeWorld(i, null);

    for (let s = 0; s < skins.length; s++) {
      const skin = skins[s];
      const out = skinJoints[s];
      for (let j = 0; j < skin.joints.length; j++) {
        const jNode = skin.joints[j];
        multiplyInto(world[jNode] ?? IDENTITY, skin.ibms[j], out[j]);
      }
    }

    for (const each of scene.meshes) {
      const src = each.anim;
      if (!src) continue;
      const bp = src.basePositions;
      const bn = src.baseNormals;
      const op = each.positions;
      const on = each.normals;
      if (src.skinIndex >= 0 && src.joints && src.weights && skinJoints[src.skinIndex]) {
        const jMats = skinJoints[src.skinIndex];
        const jLen = jMats.length;
        const jArr = src.joints;
        const wArr = src.weights;
        const vCount = bp.length / 3;
        for (let v = 0; v < vCount; v++) {
          const i3 = v * 3;
          const i4 = v * 4;
          const [px, py, pz] = [bp[i3], bp[i3 + 1], bp[i3 + 2]];
          const [nx, ny, nz] = [bn[i3], bn[i3 + 1], bn[i3 + 2]];
          let m0 = 0, m1 = 0, m2 = 0, m4 = 0, m5 = 0, m6 = 0, m8 = 0, m9 = 0, m10 = 0, m12 = 0, m13 = 0, m14 = 0;
          for (let k = 0; k < 4; k++) {
            const w = wArr[i4 + k];
            if (!w) continue;
            const ji = jArr[i4 + k];
            if (ji >= jLen) continue;
            const m = jMats[ji];
            m0 += m[0] * w; m1 += m[1] * w; m2 += m[2] * w;
            m4 += m[4] * w; m5 += m[5] * w; m6 += m[6] * w;
            m8 += m[8] * w; m9 += m[9] * w; m10 += m[10] * w;
            m12 += m[12] * w; m13 += m[13] * w; m14 += m[14] * w;
          }
          op[i3] = m0 * px + m4 * py + m8 * pz + m12;
          op[i3 + 1] = m1 * px + m5 * py + m9 * pz + m13;
          op[i3 + 2] = m2 * px + m6 * py + m10 * pz + m14;
          const rnx = m0 * nx + m4 * ny + m8 * nz;
          const rny = m1 * nx + m5 * ny + m9 * nz;
          const rnz = m2 * nx + m6 * ny + m10 * nz;
          const len = Math.hypot(rnx, rny, rnz) || 1;
          on[i3] = rnx / len;
          on[i3 + 1] = rny / len;
          on[i3 + 2] = rnz / len;
        }
      } else {
        const m = world[src.nodeIndex] ?? IDENTITY;
        const { n } = normalMatrix(m);
        for (let i = 0; i < bp.length; i += 3) {
          const [px, py, pz] = [bp[i], bp[i + 1], bp[i + 2]];
          op[i] = m[0] * px + m[4] * py + m[8] * pz + m[12];
          op[i + 1] = m[1] * px + m[5] * py + m[9] * pz + m[13];
          op[i + 2] = m[2] * px + m[6] * py + m[10] * pz + m[14];
          const [nx, ny, nz] = [bn[i], bn[i + 1], bn[i + 2]];
          const [rnx, rny, rnz] = [n[0] * nx + n[3] * ny + n[6] * nz, n[1] * nx + n[4] * ny + n[7] * nz, n[2] * nx + n[5] * ny + n[8] * nz];
          const len = Math.hypot(rnx, rny, rnz) || 1;
          on[i] = rnx / len;
          on[i + 1] = rny / len;
          on[i + 2] = rnz / len;
        }
      }
    }
    scene.poseKey = key;
    scene.poseRevision = (scene.poseRevision ?? 0) + 1;
    return true;
  };
  const perspective = (fov, aspect, near, far) => {
    const f = 1 / Math.tan(fov / 2);
    const m = new Float32Array(16);
    m[0] = f / aspect;
    m[5] = f;
    m[10] = (far + near) / (near - far);
    m[11] = -1;
    m[14] = (2 * far * near) / (near - far);
    return m;
  };

  // ---------- glTF and GLB ----------

  const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
  const SIZES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  const READERS = {
    5120: (view, at) => view.getInt8(at),
    5121: (view, at) => view.getUint8(at),
    5122: (view, at) => view.getInt16(at, true),
    5123: (view, at) => view.getUint16(at, true),
    5125: (view, at) => view.getUint32(at, true),
    5126: (view, at) => view.getFloat32(at, true),
  };
  const NORMALIZERS = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

  const parseGlb = (bytes, resolve) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== 0x46546c67) throw new ModelError("failed");
    if (view.getUint32(4, true) !== 2) throw new ModelError("version");
    let json = null;
    let bin = null;
    for (let at = 12; at + 8 <= bytes.byteLength; ) {
      const length = view.getUint32(at, true);
      const type = view.getUint32(at + 4, true);
      const chunk = bytes.subarray(at + 8, at + 8 + length);
      if (type === 0x4e4f534a) json = JSON.parse(text(chunk));
      else if (type === 0x004e4942) bin = chunk;
      at += 8 + length;
    }
    if (!json) throw new ModelError("failed");
    return parseGltf(json, bin, resolve);
  };

  const parseGltf = async (json, bin, resolve) => {
    const required = json.extensionsRequired ?? [];
    if (required.some((name) => /draco|meshopt/i.test(name))) throw new ModelError("compressed");
    const buffers = (json.buffers ?? []).map((buffer) => {
      if (buffer.uri === undefined) return bin;
      if (buffer.uri.startsWith("data:")) return fromDataUri(buffer.uri);
      return resolve(buffer.uri);
    });
    const viewOf = (index) => {
      const bufferView = json.bufferViews[index];
      const buffer = buffers[bufferView.buffer];
      if (!buffer) throw new ModelError("buffer");
      return { bytes: buffer.subarray(bufferView.byteOffset ?? 0, (bufferView.byteOffset ?? 0) + bufferView.byteLength), stride: bufferView.byteStride ?? 0 };
    };
    // An accessor's values as floats, or as uints for indices
    const read = (index, Type = Float32Array) => {
      const accessor = json.accessors[index];
      const components = COMPONENTS[accessor.type];
      const out = new Type(accessor.count * components);
      const size = SIZES[accessor.componentType];
      const get = READERS[accessor.componentType];
      const scale = accessor.normalized ? NORMALIZERS[accessor.componentType] : 0;
      // `count` values from a buffer view, each `components` wide, into
      // `out` at the places `slot` gives
      const fill = (bufferView, byteOffset, count, slot) => {
        const { bytes, stride } = viewOf(bufferView);
        const step = stride || size * components;
        const view = new DataView(bytes.buffer, bytes.byteOffset + (byteOffset ?? 0));
        for (let i = 0; i < count; i++) {
          const at = slot(i) * components;
          for (let c = 0; c < components; c++) {
            const value = get(view, i * step + c * size);
            out[at + c] = scale ? Math.max(value / scale, -1) : value;
          }
        }
      };
      if (accessor.bufferView !== undefined) fill(accessor.bufferView, accessor.byteOffset, accessor.count, (i) => i);
      // Sparse values over the base, or over zeros where there's none
      const sparse = accessor.sparse;
      if (sparse?.count > 0) {
        const { bytes } = viewOf(sparse.indices.bufferView);
        const view = new DataView(bytes.buffer, bytes.byteOffset + (sparse.indices.byteOffset ?? 0));
        const getIndex = READERS[sparse.indices.componentType];
        const width = SIZES[sparse.indices.componentType];
        fill(sparse.values.bufferView, sparse.values.byteOffset, sparse.count, (i) => {
          const target = getIndex(view, i * width);
          if (!(target < accessor.count)) throw new ModelError("failed");
          return target;
        });
      }
      return { values: out, components };
    };

    const images = new Map();
    const imageOf = (index) => {
      if (!images.has(index)) {
        const image = json.images?.[index];
        let bytes = null;
        let mime = image?.mimeType;
        try {
          if (image?.bufferView !== undefined) bytes = viewOf(image.bufferView).bytes.slice();
          else if (image?.uri?.startsWith("data:")) bytes = fromDataUri(image.uri);
          else if (image?.uri) {
            bytes = resolve(image.uri);
            mime ??= MIME[extension(baseName(image.uri))];
          }
        } catch {}
        images.set(index, bytes ? bitmap(bytes, mime) : Promise.resolve(null));
      }
      return images.get(index);
    };
    const textureOf = (info) => {
      const texture = info && json.textures?.[info.index];
      const source = texture?.source ?? texture?.extensions?.EXT_texture_webp?.source;
      return source === undefined ? Promise.resolve(null) : imageOf(source);
    };
    const materials = new Map();
    const materialOf = async (index) => {
      if (index === undefined) return { look: material({ color: [0.8, 0.8, 0.8, 1], doubleSided: false, opaque: true }), coord: 0 };
      if (!materials.has(index)) {
        const source = json.materials[index] ?? {};
        const pbr = source.pbrMetallicRoughness ?? {};
        const gloss = source.extensions?.KHR_materials_pbrSpecularGlossiness;
        const info = gloss ? gloss.diffuseTexture : pbr.baseColorTexture;
        materials.set(
          index,
          textureOf(info).then((texture) => ({
            look: material({
              name: source.name || `Material ${index + 1}`,
              color: (gloss ? gloss.diffuseFactor : pbr.baseColorFactor) ?? [1, 1, 1, 1],
              texture,
              metal: gloss ? 0 : (pbr.metallicFactor ?? 1),
              rough: gloss ? 1 - (gloss.glossinessFactor ?? 1) : (pbr.roughnessFactor ?? 1),
              emissive: (source.emissiveFactor ?? [0, 0, 0]).map((value) => value * (source.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1)),
              doubleSided: !!source.doubleSided,
              blend: source.alphaMode === "BLEND",
              cutoff: source.alphaMode === "MASK" ? (source.alphaCutoff ?? 0.5) : -1,
              // An opaque one's texture alpha means nothing, as glTF says,
              // unless Transparency is set to Blend
              opaque: !["MASK", "BLEND"].includes(source.alphaMode),
            }),
            coord: info?.texCoord ?? 0,
          })),
        );
      }
      return materials.get(index);
    };

    // Parse glTF animations and skins when present so animated models can play and switch clips
    const animations = [];
    for (let a = 0; a < (json.animations?.length ?? 0); a++) {
      const anim = json.animations[a];
      const channels = [];
      let duration = 0;
      for (const ch of anim.channels ?? []) {
        const target = ch.target;
        if (target?.node === undefined || !["translation", "rotation", "scale"].includes(target.path)) continue;
        const sampler = anim.samplers?.[ch.sampler];
        if (!sampler || sampler.input === undefined || sampler.output === undefined) continue;
        try {
          const times = read(sampler.input).values;
          const { values, components } = read(sampler.output);
          const stride = target.path === "rotation" ? 4 : 3;
          if (!times.length || components !== stride) continue;
          const end = times[times.length - 1];
          if (Number.isFinite(end) && end > duration) duration = end;
          channels.push({
            node: target.node,
            path: target.path,
            interpolation: sampler.interpolation || "LINEAR",
            times,
            values,
            stride,
          });
        } catch {}
      }
      if (channels.length) {
        animations.push({
          name: (typeof anim.name === "string" && anim.name.trim()) || `动画 ${animations.length + 1}`,
          duration,
          channels,
        });
      }
    }
    const hasAnimations = animations.length > 0;
    const rigNodes = hasAnimations
      ? (json.nodes ?? []).map((node) => {
          if (node.matrix) {
            const mat = new Float32Array(node.matrix);
            const { t, r, s } = decomposeTRS(mat);
            return { t, r, s, matrix: mat, children: node.children ? [...node.children] : [] };
          }
          return {
            t: new Float32Array(node.translation ?? [0, 0, 0]),
            r: new Float32Array(node.rotation ?? [0, 0, 0, 1]),
            s: new Float32Array(node.scale ?? [1, 1, 1]),
            matrix: null,
            children: node.children ? [...node.children] : [],
          };
        })
      : [];
    const rigSkins = hasAnimations
      ? (json.skins ?? []).map((skin) => {
          const joints = [...(skin.joints ?? [])];
          let ibms;
          if (skin.inverseBindMatrices !== undefined) {
            const raw = read(skin.inverseBindMatrices).values;
            ibms = joints.map((_, j) => new Float32Array(raw.subarray(j * 16, j * 16 + 16)));
          } else {
            ibms = joints.map(() => identity());
          }
          return { joints, ibms };
        })
      : [];

    const meshes = [];
    const pending = [];
    const visit = (index, parent, seen) => {
      if (seen.has(index)) return;
      seen.add(index);
      const node = json.nodes[index];
      const local = node.matrix ? new Float32Array(node.matrix) : fromTRS(node.translation, node.rotation, node.scale);
      const world = multiply(parent, local);
      if (node.mesh !== undefined) {
        const skinIndex = hasAnimations && node.skin !== undefined ? node.skin : -1;
        for (const primitive of json.meshes[node.mesh].primitives) pending.push(addPrimitive(primitive, world, index, skinIndex));
      }
      for (const child of node.children ?? []) visit(child, world, seen);
    };
    const addPrimitive = async (primitive, world, nodeIndex = -1, skinIndex = -1) => {
      const mode = primitive.mode ?? 4;
      if (![4, 5, 6].includes(mode) || primitive.attributes.POSITION === undefined) return;
      const { look, coord } = await materialOf(primitive.material);
      const positions = read(primitive.attributes.POSITION).values;
      const count = positions.length / 3;
      let indices = primitive.indices !== undefined ? read(primitive.indices, Uint32Array).values : Uint32Array.from({ length: count }, (_, i) => i);
      if (mode !== 4) {
        const triangles = [];
        for (let i = 2; i < indices.length; i++) {
          if (mode === 5) triangles.push(...(i % 2 ? [indices[i - 1], indices[i - 2], indices[i]] : [indices[i - 2], indices[i - 1], indices[i]]));
          else triangles.push(indices[0], indices[i - 1], indices[i]);
        }
        indices = Uint32Array.from(triangles);
      }
      const { n, mirrored } = normalMatrix(world);
      if (mirrored && skinIndex < 0) {
        for (let i = 0; i + 2 < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
      }
      let basePositions = null;
      let baseNormals = null;
      let joints = null;
      let weights = null;
      if (hasAnimations) {
        basePositions = positions.slice();
        if (skinIndex >= 0 && primitive.attributes.JOINTS_0 !== undefined && primitive.attributes.WEIGHTS_0 !== undefined) {
          joints = read(primitive.attributes.JOINTS_0, Uint16Array).values;
          weights = read(primitive.attributes.WEIGHTS_0).values;
          for (let i = 0; i < weights.length; i += 4) {
            const sum = weights[i] + weights[i + 1] + weights[i + 2] + weights[i + 3];
            if (sum > 1e-6) {
              weights[i] /= sum;
              weights[i + 1] /= sum;
              weights[i + 2] /= sum;
              weights[i + 3] /= sum;
            }
          }
        }
      }
      for (let i = 0; i < positions.length; i += 3) {
        const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
        positions[i] = world[0] * x + world[4] * y + world[8] * z + world[12];
        positions[i + 1] = world[1] * x + world[5] * y + world[9] * z + world[13];
        positions[i + 2] = world[2] * x + world[6] * y + world[10] * z + world[14];
      }
      let normals;
      if (primitive.attributes.NORMAL !== undefined) {
        normals = read(primitive.attributes.NORMAL).values;
        if (hasAnimations) baseNormals = normals.slice();
        for (let i = 0; i < normals.length; i += 3) {
          const [x, y, z] = [normals[i], normals[i + 1], normals[i + 2]];
          const [nx, ny, nz] = [n[0] * x + n[3] * y + n[6] * z, n[1] * x + n[4] * y + n[7] * z, n[2] * x + n[5] * y + n[8] * z];
          const length = Math.hypot(nx, ny, nz) || 1;
          [normals[i], normals[i + 1], normals[i + 2]] = [nx / length, ny / length, nz / length];
        }
      } else if (hasAnimations) {
        const expand = (list, size, Type) => {
          if (!list) return null;
          const out = new Type(indices.length * size);
          for (let k = 0; k < indices.length; k++) for (let c = 0; c < size; c++) out[k * size + c] = list[indices[k] * size + c];
          return out;
        };
        basePositions = expand(basePositions, 3, Float32Array);
        joints = expand(joints, 4, Uint16Array);
        weights = expand(weights, 4, Float32Array);
        const flatIndices = Uint32Array.from({ length: indices.length }, (_, i) => i);
        baseNormals = computeNormals(basePositions, flatIndices);
      }
      const uvAccessor = primitive.attributes[`TEXCOORD_${coord}`];
      const uvs = uvAccessor !== undefined ? read(uvAccessor).values : null;
      let colors = null;
      if (primitive.attributes.COLOR_0 !== undefined) {
        const { values, components } = read(primitive.attributes.COLOR_0);
        colors = components === 4 ? values : new Float32Array(count * 4).map((_, i) => (i % 4 === 3 ? 1 : values[Math.floor(i / 4) * 3 + (i % 4)]));
      }
      const built = mesh(positions, indices, { normals, uvs, colors, material: look });
      if (hasAnimations && basePositions && baseNormals) {
        built.anim = { nodeIndex, skinIndex, basePositions, baseNormals, joints, weights };
      }
      meshes.push(built);
    };
    const scene = json.scenes?.[json.scene ?? 0];
    const roots = scene?.nodes ?? (json.nodes ?? []).map((_, i) => i).filter((i) => !(json.nodes ?? []).some((node) => node.children?.includes(i)));
    const seen = new Set();
    for (const root of roots) visit(root, identity(), seen);
    // A file with meshes but no nodes
    if (!json.nodes?.length) for (const each of json.meshes ?? []) for (const primitive of each.primitives) pending.push(addPrimitive(primitive, identity()));
    await Promise.all(pending);
    // A texture's picked for a material by its name, so two materials of
    // one name are numbered apart, in the file's order
    const names = new Set();
    const next = new Map();
    for (const index of [...materials.keys()].sort((a, b) => a - b)) {
      const { look } = await materials.get(index);
      let name = look.name;
      let n = next.get(look.name) ?? 2;
      while (names.has(name)) name = `${look.name} ${n++}`;
      next.set(look.name, n);
      names.add(name);
      look.name = name;
    }
    const result = finish(meshes);
    if (hasAnimations) {
      result.rig = { nodes: rigNodes, roots, skins: rigSkins, animations };
      result.poseKey = "";
      result.poseRevision = 0;
      poseScene(result, -1, 0);
      // Re-fit bounding sphere to rest-pose skinned geometry when skinned meshes are present
      if (result.meshes.some((m) => m.anim?.skinIndex >= 0)) {
        const fitted = finish(result.meshes);
        result.center = fitted.center;
        result.radius = fitted.radius;
      }
    }
    return result;
  };

  // ---------- OBJ and MTL ----------

  const parseMtl = async (source, resolve) => {
    const looks = new Map();
    let current = null;
    for (const raw of source.split(/\r?\n/)) {
      const line = raw.trim();
      const [keyword, ...rest] = line.split(/\s+/);
      const numbers = rest.map(Number);
      if (keyword === "newmtl") {
        current = { name: rest.join(" "), color: [0.8, 0.8, 0.8], alpha: 1, shininess: 100, map: null, emissive: [0, 0, 0] };
        looks.set(current.name, current);
      } else if (!current) continue;
      else if (keyword === "Kd") current.color = numbers.slice(0, 3);
      else if (keyword === "Ke") current.emissive = numbers.slice(0, 3);
      else if (keyword === "d") current.alpha = numbers[0];
      else if (keyword === "Tr") current.alpha = 1 - numbers[0];
      else if (keyword === "Ns") current.shininess = numbers[0];
      else if (keyword.toLowerCase() === "map_kd") current.map = mapNames(rest.join(" "));
    }
    const out = new Map();
    for (const [name, look] of looks) {
      const bytes = look.map ? resolve(look.map) : null;
      out.set(
        name,
        material({
          name,
          color: [...look.color.map(linear), look.alpha],
          texture: bytes ? await bitmap(bytes, MIME[extension(baseName(look.map.at(-1)))]) : null,
          rough: 1 - Math.sqrt(clamp(look.shininess / 1000, 0, 1)),
          emissive: look.emissive.map(linear),
          blend: look.alpha < 1,
        }),
      );
    }
    return out;
  };

  // A face of more than three corners in triangles. Cut off one corner at
  // a time, only where the triangle it makes is inside the face, so a
  // concave one, as a logo's outline exported as one face, isn't spread
  // over its own gaps
  const triangulate = (points) => {
    const count = points.length;
    const fan = () => Array.from({ length: count - 2 }, (_, i) => [0, i + 1, i + 2]);
    const normal = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      const [a, b] = [points[i], points[(i + 1) % count]];
      normal[0] += (a[1] - b[1]) * (a[2] + b[2]);
      normal[1] += (a[2] - b[2]) * (a[0] + b[0]);
      normal[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const axis = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
    if (!normal[axis]) return fan();
    // Flat, in the plane facing most along the normal, turning the way
    // the face does
    const [x, y] = axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1];
    const sign = Math.sign(normal[axis]);
    const flat = points.map((point) => [point[x], point[y] * sign]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    // A convex face, as most are, turns one way all round, once, and is
    // a fan
    let [turning, convex] = [0, true];
    for (let i = 0; i < count && convex; i++) {
      const [a, b, c] = [flat[(i + count - 1) % count], flat[i], flat[(i + 1) % count]];
      const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
      const turn = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
      if (turn < -1e-9) convex = false;
      turning += turn;
    }
    if (convex && Math.abs(turning - 2 * Math.PI) < 1e-3) return fan();
    const left = [...Array(count).keys()];
    const out = [];
    // Only a corner turned the other way, or not at all, can be inside an
    // ear, so only those are checked, found by a grid over the face
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of flat) [minX, minY, maxX, maxY] = [Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y)];
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return fan();
    const cells = clamp(Math.ceil(Math.sqrt(count / 4)), 1, 256);
    const [cellW, cellH] = [(maxX - minX) / cells || 1, (maxY - minY) / cells || 1];
    const cellX = (x) => clamp(Math.floor((x - minX) / cellW), 0, cells - 1);
    const cellY = (y) => clamp(Math.floor((y - minY) / cellH), 0, cells - 1);
    const grid = Array.from({ length: cells * cells }, () => new Set());
    const cellOf = (vertex) => grid[cellY(flat[vertex][1]) * cells + cellX(flat[vertex][0])];
    const turnsIn = (i) => {
      const length = left.length;
      return cross(flat[left[(i + length - 1) % length]], flat[left[i]], flat[left[(i + 1) % length]]) <= 1e-12;
    };
    for (let i = 0; i < count; i++) if (turnsIn(i)) cellOf(i).add(i);
    // A face of thousands of notches stops at this many checks and fans
    // what's left, rather than freezing the page
    let budget = 3e7;
    let i = 0;
    while (left.length > 3 && budget > 0) {
      let cut = false;
      for (let tried = 0; tried < left.length; tried++, i = (i + 1) % left.length) {
        const [p, c, n] = [left[(i + left.length - 1) % left.length], left[i], left[(i + 1) % left.length]];
        const [a, b, d] = [flat[p], flat[c], flat[n]];
        budget--;
        if (cross(a, b, d) <= 1e-12) continue;
        let blocked = false;
        const [x0, x1] = [cellX(Math.min(a[0], b[0], d[0])), cellX(Math.max(a[0], b[0], d[0]))];
        const [y0, y1] = [cellY(Math.min(a[1], b[1], d[1])), cellY(Math.max(a[1], b[1], d[1]))];
        search: for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            budget--;
            for (const other of grid[y * cells + x]) {
              budget--;
              if (other === p || other === c || other === n) continue;
              const q = flat[other];
              if (cross(a, b, q) >= 0 && cross(b, d, q) >= 0 && cross(d, a, q) >= 0) {
                blocked = true;
                break search;
              }
            }
          }
        }
        if (blocked) continue;
        out.push([p, c, n]);
        left.splice(i, 1);
        budget -= left.length / 16;
        cellOf(c).delete(c);
        // Its neighbors may turn differently now
        i = (i + left.length - 1) % left.length;
        for (const j of [i, (i + 1) % left.length]) cellOf(left[j])[turnsIn(j) ? "add" : "delete"](left[j]);
        cut = true;
        break;
      }
      if (!cut) return fan();
    }
    for (let j = 1; j + 1 < left.length; j++) out.push([left[0], left[j], left[j + 1]]);
    return out;
  };

  // Image names of maps that aren't colors, as normal, roughness or
  // ambient occlusion maps
  const NOT_COLOR = /normal|nrm|rough|metal|gloss|spec|occlusion|height|displace|bump|opacity|emissi|mask/i;
  const NOT_COLOR_END = /[_\-. ](ao|n|r|m|h|orm|arm|mra)$/i;
  // Ones that end saying they're colors are, whatever the material's name
  // in front, as `MetalDoor_Diffuse`, but not a specular or emissive color
  const COLOR_END = /(?:^|[_\-. ])(?:[a-z\d]*?(diffuse|albedo|basecolou?r)|(spec\w*|emissi\w*|sheen)?[_\-. ]?(base[_\-. ]colou?r|colou?r|col|diff|bc))\d*$/i;
  const isColorMap = (stem) => {
    const match = stem.match(COLOR_END);
    return match ? !match[2] : !NOT_COLOR.test(stem) && !NOT_COLOR_END.test(stem);
  };

  // Materials with no texture of their own, as an OBJ's without its .mtl
  // or an FBX's that names none, take the first color image named for
  // them, as Sketchfab's downloads come. An OBJ's with no .mtl then take
  // the color images left, in turn, by the materials' names: a download
  // can name `x_Diffuse`, `x_Diffuse1` and `x_Diffuse2` for materials 2, 1
  // and 3. Outlines, and maps of other kinds, are left alone
  const dress = async (meshes, images, resolve) => {
    const byName = new Map();
    for (const each of meshes) {
      const look = each.material;
      if (look.texture || !each.uvs || !each.indices.length) continue;
      if (!byName.has(look.name)) byName.set(look.name, { look, meshes: [] });
      byName.get(look.name).meshes.push(each);
    }
    const bare = [...byName.keys()];
    if (bare.length && images.length) {
      const plain = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      const stemOf = (key) => baseName(key).replace(/\.[^.]+$/, "");
      const order = (a, b) => stemOf(a).localeCompare(stemOf(b), undefined, { numeric: true });
      const colors = images.filter((key) => isColorMap(stemOf(key))).sort(order);
      const pairs = new Map();
      // One starting with its name first, so Coat takes `Coat_Diffuse`
      // over `Body_Coat_Color`
      for (const name of bare) {
        const free = colors.filter((each) => ![...pairs.values()].includes(each));
        const key = plain(name).length >= 3 && !/outline/i.test(name) && (free.find((each) => plain(stemOf(each)).startsWith(plain(name))) || free.find((each) => plain(stemOf(each)).includes(plain(name))));
        if (key) pairs.set(name, key);
      }
      const left = colors.filter((each) => ![...pairs.values()].includes(each));
      const guessed = bare.filter((name) => byName.get(name).look.guessed && !/outline/i.test(name));
      for (const name of guessed.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) if (!pairs.has(name) && left.length) pairs.set(name, left.shift());
      const decoded = new Map();
      for (const [name, key] of pairs) {
        if (!decoded.has(key)) decoded.set(key, await bitmap(resolve(key), MIME[extension(key)]));
        const texture = decoded.get(key);
        if (!texture) continue;
        const { look } = byName.get(name);
        Object.assign(look, { texture, plain: false });
        look.color = [1, 1, 1, look.color[3] ?? 1];
      }
      // Small cards left over, as sparkles drawn white on black in a corner
      // of another image, take that corner of the image darkest there with
      // something bright on it, black cut away
      for (const name of bare.filter((each) => !byName.get(each).look.texture)) {
        const { look, meshes: cards } = byName.get(name);
        let [u0, v0, u1, v1] = [Infinity, Infinity, -Infinity, -Infinity];
        for (const { uvs } of cards) for (let i = 0; i < uvs.length; i += 2) [u0, v0, u1, v1] = [Math.min(u0, uvs[i]), Math.min(v0, uvs[i + 1]), Math.max(u1, uvs[i]), Math.max(v1, uvs[i + 1])];
        if (u0 < 0 || v0 < 0 || u1 > 1 || v1 > 1 || (u1 - u0) * (v1 - v0) > 0.05) continue;
        let best = null;
        for (const image of new Set(decoded.values())) {
          if (!image) continue;
          const [x, y, w, h] = [Math.floor(u0 * image.width), Math.floor(v0 * image.height), Math.max(1, Math.ceil((u1 - u0) * image.width)), Math.max(1, Math.ceil((v1 - v0) * image.height))];
          if (w * h > 4096 * 4096) continue;
          const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
          const context = canvas.getContext("2d");
          context.drawImage(image, x, y, w, h, 0, 0, w, h);
          const pixels = context.getImageData(0, 0, w, h);
          let [sum, bright] = [0, 0];
          for (let i = 0; i < pixels.data.length; i += 4) {
            const light = Math.max(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]) / 255;
            sum += light;
            if (light > 0.6) bright++;
          }
          const mean = sum / (w * h);
          if (mean < 0.4 && bright > w * h * 0.01 && (!best || mean < best.mean)) best = { mean, canvas, context, pixels };
        }
        if (!best) continue;
        const { canvas, context, pixels } = best;
        for (let i = 0; i < pixels.data.length; i += 4) pixels.data[i + 3] = Math.max(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]);
        context.putImageData(pixels, 0, 0);
        for (const { uvs } of cards) for (let i = 0; i < uvs.length; i += 2) [uvs[i], uvs[i + 1]] = [(uvs[i] - u0) / (u1 - u0 || 1), (uvs[i + 1] - v0) / (v1 - v0 || 1)];
        Object.assign(look, { color: [1, 1, 1, 1], texture: await createImageBitmap(canvas, { premultiplyAlpha: "none" }), cutoff: 0.5, emissive: [0.6, 0.6, 0.6], plain: false });
      }
    }
    // An outline drawn as a shell turned inside out round the model, which
    // shows only where the model's edge is, wants back faces hidden, and
    // the rest of the model was made to be seen that way too. The shell
    // casts no shadow
    // Each test is a few hundred rays against the mesh, so a model of many
    // large meshes stops testing rather than freezing the page
    let budget = 4e7;
    for (const each of meshes) {
      const count = each.indices.length / 3;
      const cost = count * Math.ceil(count / shellStep(count));
      each.shell = each.indices.length >= 36 && cost <= budget && insideOut(each.positions, each.indices);
      budget -= Math.min(cost, budget);
    }
    if (meshes.some((each) => each.shell)) for (const each of meshes) each.material.doubleSided = false;
    // One with no texture of its own is an ink line, whatever plain color
    // the file leaves it, as a toon shader draws it
    for (const each of meshes) if (each.shell && !each.material.texture) Object.assign(each.material, { color: [0.02, 0.02, 0.025, 1], rough: 1, plain: false });
  };

  // Every how many faces `insideOut` casts a ray
  const shellStep = (count) => Math.max(1, Math.floor(count / 200));
  // Whether a mesh faces in, as a shell turned inside out does: rays out
  // from its faces, along their normals, mostly hit the mesh again. Tests
  // about 200 faces against all of them
  const insideOut = (positions, indices) => {
    const count = indices.length / 3;
    if (count > 100000) return false;
    const corner = (t, k) => {
      const at = indices[t * 3 + k] * 3;
      return [positions[at], positions[at + 1], positions[at + 2]];
    };
    const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const triangles = Array.from({ length: count }, (_, t) => [corner(t, 0), corner(t, 1), corner(t, 2)]);
    const step = shellStep(count);
    let [hits, rays] = [0, 0];
    for (let t = 0; t < count; t += step) {
      const [a, b, c] = triangles[t];
      const normal = cross(minus(b, a), minus(c, a));
      const length = Math.hypot(...normal);
      if (!length) continue;
      const direction = normal.map((each) => each / length);
      const origin = [0, 1, 2].map((i) => (a[i] + b[i] + c[i]) / 3);
      rays++;
      for (let o = 0; o < count; o++) {
        if (o === t) continue;
        const [p, q, r] = triangles[o];
        const [e1, e2] = [minus(q, p), minus(r, p)];
        const h = cross(direction, e2);
        const det = dot(e1, h);
        if (Math.abs(det) < 1e-12) continue;
        const s = minus(origin, p);
        const u = dot(s, h) / det;
        if (u < 0 || u > 1) continue;
        const qv = cross(s, e1);
        const v = dot(direction, qv) / det;
        if (v < 0 || u + v > 1) continue;
        if (dot(e2, qv) / det > 1e-6) {
          hits++;
          break;
        }
      }
    }
    return rays > 0 && hits / rays > 0.7;
  };

  const parseObj = async (source, resolve, stem, libraries, images = []) => {
    const named = [];
    const positions = [];
    const vertexColors = [];
    const uvs = [];
    const normals = [];
    let looks = new Map();
    const groups = new Map();
    let group = null;
    const use = (name) => {
      if (!groups.has(name)) groups.set(name, { name, keys: new Map(), positions: [], uvs: [], normals: [], colors: [], indices: [], missing: false, textured: false });
      group = groups.get(name);
    };
    const corner = (token) => {
      const [v, t, n] = token.split("/").map((part) => (part ? parseInt(part, 10) : 0));
      const vi = v < 0 ? positions.length / 3 + v : v - 1;
      const ti = t ? (t < 0 ? uvs.length / 2 + t : t - 1) : -1;
      const ni = n ? (n < 0 ? normals.length / 3 + n : n - 1) : -1;
      const key = `${vi}/${ti}/${ni}`;
      let index = group.keys.get(key);
      if (index === undefined) {
        index = group.positions.length / 3;
        group.keys.set(key, index);
        group.positions.push(positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]);
        if (vertexColors.length) group.colors.push(vertexColors[vi * 3] ?? 1, vertexColors[vi * 3 + 1] ?? 1, vertexColors[vi * 3 + 2] ?? 1, 1);
        if (ti >= 0) {
          group.uvs.push(uvs[ti * 2], 1 - uvs[ti * 2 + 1]);
          group.textured = true;
        } else group.uvs.push(0, 0);
        if (ni >= 0) group.normals.push(normals[ni * 3], normals[ni * 3 + 1], normals[ni * 3 + 2]);
        else {
          group.normals.push(0, 0, 0);
          group.missing = true;
        }
      }
      return index;
    };
    use("");
    for (const raw of source.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line[0] === "#") continue;
      const [keyword, ...rest] = line.split(/\s+/);
      if (keyword === "v") {
        positions.push(+rest[0], +rest[1], +rest[2]);
        if (rest.length >= 6) vertexColors.push(linear(+rest[3]), linear(+rest[4]), linear(+rest[5]));
      } else if (keyword === "vt") uvs.push(+rest[0], +(rest[1] ?? 0));
      else if (keyword === "vn") normals.push(+rest[0], +rest[1], +rest[2]);
      else if (keyword === "f" && rest.length >= 3) {
        const corners = rest.map(corner);
        if (corners.length === 3) group.indices.push(...corners);
        else {
          const points = rest.map((token) => {
            const v = parseInt(token, 10);
            const vi = v < 0 ? positions.length / 3 + v : v - 1;
            return [positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]];
          });
          for (const [a, b, c] of triangulate(points)) group.indices.push(corners[a], corners[b], corners[c]);
        }
      } else if (keyword === "usemtl") use(rest.join(" "));
      else if (keyword === "mtllib") named.push(rest.join(" "));
    }
    // Each material from the .mtl that best matches: the one that defines
    // most of the OBJ's materials, then one it names, then the one named
    // most like it, as the app ranks those it sends. Files exported side
    // by side often share a name like untitled.mtl, or define the same
    // materials
    const wanted = new Set([...groups.values()].filter((each) => each.indices.length && each.name).map((each) => each.name));
    const namedKeys = new Set(named.flatMap((name) => [name, ...name.split(/\s+/)]).map((name) => pathOf(name).split("/").pop()));
    const ranked = [];
    for (const [key, bytes] of libraries) {
      const defined = new Set([...text(bytes).matchAll(/^[ \t]*newmtl[ \t]+([^\r\n]+?)[ \t\r]*$/gim)].map((match) => match[1]));
      const covered = [...wanted].filter((name) => defined.has(name)).length;
      const file = key.split("/").pop();
      const like = similarity(stem, file.replace(/\.mtl$/, ""));
      const isNamed = namedKeys.has(file);
      if (!covered && !(!wanted.size && (isNamed || like === 1))) continue;
      ranked.push({ key, score: covered * 1000 + (isNamed ? 200 : 0) + Math.floor(like * 100) });
    }
    ranked.sort((a, b) => b.score - a.score);
    for (const { key } of ranked.slice(0, 6)) {
      if (wanted.size && [...wanted].every((name) => looks.has(name))) break;
      const parsed = await parseMtl(text(resolve(key)), resolve);
      for (const [name, look] of parsed) if (!looks.has(name) && (!wanted.size || wanted.has(name))) looks.set(name, look);
      if (!wanted.size) break;
    }
    // Named but found nowhere, nor any other that fits
    if (!ranked.length) for (const name of named) resolve(name);
    const meshes = [];
    for (const each of groups.values()) {
      if (!each.indices.length) continue;
      const vertices = new Float32Array(each.positions);
      const indices = Uint32Array.from(each.indices);
      if (!looks.has(each.name)) looks.set(each.name, material({ name: each.name, color: [0.7, 0.7, 0.7, 1], plain: true, guessed: true }));
      const look = looks.get(each.name);
      meshes.push(
        mesh(vertices, indices, {
          normals: each.missing ? null : new Float32Array(each.normals),
          uvs: each.textured ? new Float32Array(each.uvs) : null,
          colors: each.colors.length ? new Float32Array(each.colors) : null,
          material: look,
        }),
      );
    }
    await dress(meshes, images, resolve);
    return finish(meshes);
  };

  // ---------- FBX ----------

  // An FBX file is a tree of nodes, each a name, a list of values and its
  // children, saved as binary or as text. Both are read into the same
  // { name, props, children }. A binary file's arrays are left as they are,
  // often zlib-compressed, until a mesh needs them, as animation can fill
  // a file with thousands
  // Deflated bytes inflated, or null past `limit` bytes
  const inflateAtMost = async (raw, limit, format = "deflate-raw") => {
    const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream(format)).getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > limit) {
          reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } catch {
      return null;
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  };

  // The files in a .zip, and in any .zip inside it, as Files named by
  // their own names, with their lowercase paths in it as `path`. Stored
  // and deflated entries only, as zips almost always are, up to 2000
  // files and 512 MB in all
  const unzip = async (bytes, depth = 0, budget = { files: 2000, size: 512 << 20 }) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = bytes.length - 22;
    while (end >= Math.max(0, bytes.length - 65557) && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw new Error("not a zip");
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    const out = [];
    for (let i = 0; i < count && at + 46 <= bytes.length; i++) {
      if (view.getUint32(at, true) !== 0x02014b50) break;
      const method = view.getUint16(at + 10, true);
      const packed = view.getUint32(at + 20, true);
      const size = view.getUint32(at + 24, true);
      const [nameLength, extraLength, commentLength] = [view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true)];
      const local = view.getUint32(at + 42, true);
      const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
      at += 46 + nameLength + extraLength + commentLength;
      const name = path.split(/[\\/]/).pop();
      if (!name || path.startsWith("__MACOSX/") || name.startsWith("._") || ![0, 8].includes(method)) continue;
      const nested = /\.zip$/i.test(name);
      if (!nested && !MODEL.test(name) && !COMPANION.test(name)) continue;
      if (--budget.files < 0 || (budget.size -= size) < 0) break;
      if (local + 30 > bytes.length) continue;
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const raw = bytes.subarray(start, start + packed);
      // No more than the size it says, whatever it inflates to, so a zip
      // made to swell to gigabytes stops where it said it would
      const data = method === 0 ? raw.subarray(0, size) : await inflateAtMost(raw, size);
      if (!data) continue;
      if (nested) {
        if (depth < 2) out.push(...(await unzip(data, depth + 1, budget).catch(() => [])));
      } else out.push(Object.assign(new File([data], name), { zipped: true, path: path.replace(/\\/g, "/").toLowerCase() }));
    }
    return out;
  };
  const FBX_ARRAYS = { f: [Float32Array, 4], d: [Float64Array, 8], l: [BigInt64Array, 8], i: [Int32Array, 4], b: [Uint8Array, 1], c: [Uint8Array, 1] };
  const FBX_VALUES = {
    Y: [2, (view, at) => view.getInt16(at, true)],
    B: [1, (view, at) => !!view.getUint8(at)],
    C: [1, (view, at) => !!view.getUint8(at)],
    I: [4, (view, at) => view.getInt32(at, true)],
    F: [4, (view, at) => view.getFloat32(at, true)],
    D: [8, (view, at) => view.getFloat64(at, true)],
    L: [8, (view, at) => view.getBigInt64(at, true)],
  };

  const fbxBinary = (bytes) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // 7.5 and later give offsets and counts in 64 bits
    const wide = view.getUint32(23, true) >= 7500;
    const decoder = new TextDecoder();
    let at = 27;
    const size = () => {
      const value = wide ? Number(view.getBigUint64(at, true)) : view.getUint32(at, true);
      at += wide ? 8 : 4;
      return value;
    };
    const node = (limit) => {
      const end = size();
      const count = size();
      size();
      const nameLength = bytes[at++];
      // A record of zeros ends a list of children
      if (!end) return null;
      const name = decoder.decode(bytes.subarray(at, at + nameLength));
      at += nameLength;
      const props = [];
      for (let i = 0; i < count; i++) {
        const type = String.fromCharCode(bytes[at++]);
        if (FBX_VALUES[type]) {
          const [width, read] = FBX_VALUES[type];
          props.push(read(view, at));
          at += width;
        } else if (type === "S" || type === "R") {
          const length = view.getUint32(at, true);
          const data = bytes.subarray(at + 4, at + 4 + length);
          props.push(type === "S" ? decoder.decode(data) : data);
          at += 4 + length;
        } else if (FBX_ARRAYS[type]) {
          const [length, encoding, stored] = [view.getUint32(at, true), view.getUint32(at + 4, true), view.getUint32(at + 8, true)];
          props.push({ array: type, length, encoding, data: bytes.subarray(at + 12, at + 12 + stored) });
          at += 12 + stored;
        } else throw new ModelError("fbx");
      }
      // A node ends past what it's read and within its parent, else a
      // damaged file could send the reader back over the same nodes
      if (end < at || end > limit) throw new ModelError("fbx");
      const children = [];
      while (at < end) {
        const child = node(end);
        if (!child) break;
        children.push(child);
      }
      at = end;
      return { name, props, children };
    };
    const top = [];
    while (at < bytes.length) {
      const each = node(bytes.length);
      if (!each) break;
      top.push(each);
    }
    return top;
  };

  // `Name: value, value {` with children inside the braces. An array is
  // `Name: *count { a: value, value }`, and FBX 6 lists its values bare
  const fbxText = (source) => {
    const pattern = /\s+|;[^\n]*|"([^"]*)"|([A-Za-z_][\w|]*)\s*:|\*(\d+)|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)|([{},])|([A-Za-z_]\w*)/y;
    const tokens = [];
    pattern.lastIndex = 0;
    while (pattern.lastIndex < source.length) {
      const at = pattern.lastIndex;
      const match = pattern.exec(source);
      if (!match) throw new ModelError("fbx");
      if (match[1] !== undefined) tokens.push({ value: match[1] });
      else if (match[2] !== undefined) tokens.push({ key: match[2] });
      else if (match[3] !== undefined) tokens.push({ count: +match[3] });
      // Ids can be past what a double keeps exactly
      else if (match[4] !== undefined) tokens.push({ value: /^[-+]?\d{16,}$/.test(match[4]) ? match[4] : +match[4] });
      else if (match[5] !== undefined) tokens.push({ mark: match[5] });
      else if (match[6] !== undefined) tokens.push({ value: match[6] });
      if (pattern.lastIndex === at) break;
    }
    let at = 0;
    const list = () => {
      const nodes = [];
      while (at < tokens.length && tokens[at].mark !== "}") {
        const head = tokens[at++];
        if (!head.key) continue;
        const props = [];
        let counted = false;
        while (at < tokens.length) {
          const token = tokens[at];
          if (token.mark === ",") at++;
          else if (token.count !== undefined) {
            counted = true;
            at++;
          } else if ("value" in token) props.push(tokens[at++].value);
          else break;
        }
        let children = [];
        if (tokens[at]?.mark === "{") {
          at++;
          children = list();
          at++;
        }
        const values = counted && children.find((each) => each.name === "a");
        nodes.push(values ? { name: head.key, props: [values.props], children: [] } : { name: head.key, props, children });
      }
      return nodes;
    };
    return list();
  };

  const fbxChild = (node, name) => node?.children.find((each) => each.name === name);
  // A node's array: a binary one inflated, else its values. No more than
  // 256 MB, and only as long as it says, so a damaged or hostile file
  // can't swell past what the page can hold
  const FBX_ARRAY_BYTES = 256 << 20;
  const fbxValues = async (node) => {
    if (!node) return null;
    const [first] = node.props;
    if (first?.array) {
      const [Type, size] = FBX_ARRAYS[first.array];
      const length = first.length * size;
      if (length > FBX_ARRAY_BYTES) throw new ModelError("large");
      const bytes = first.encoding === 1 ? await inflateAtMost(first.data, length, "deflate") : first.data;
      if (!bytes || bytes.length < length) throw new ModelError("fbx");
      const values = new Type(bytes.slice(0, length).buffer);
      return Type === BigInt64Array ? Array.from(values, Number) : values;
    }
    return Array.isArray(first) ? first : node.props;
  };
  // Properties by name, their values after the name and its type names
  const fbxProps = (node) => {
    const out = new Map();
    for (const list of node?.children ?? []) {
      if (list.name === "Properties70") for (const each of list.children) each.name === "P" && out.set(each.props[0], each.props.slice(4));
      else if (list.name === "Properties60") for (const each of list.children) each.name === "Property" && out.set(each.props[0], each.props.slice(3));
    }
    return out;
  };
  const fbxId = (value) => (typeof value === "bigint" ? value.toString() : String(value));

  // FBX's Euler orders, by RotationOrder: XYZ turns about X first
  const eulerMatrix = ([x, y, z], order = 0) => {
    const [rx, ry, rz] = [rotation("x", x), rotation("y", y), rotation("z", z)];
    const orders = [[rz, ry, rx], [ry, rz, rx], [rx, rz, ry], [rz, rx, ry], [ry, rx, rz], [rx, ry, rz]];
    return (orders[order] ?? orders[0]).reduce(multiply);
  };
  const transposed = (m) => {
    const out = identity();
    for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) out[column * 4 + row] = m[row * 4 + column];
    return out;
  };

  const parseFbx = async (bytes, resolve, named = []) => {
    const binary = bytes.length > 27 && text(bytes.subarray(0, 20)) === "Kaydara FBX Binary  ";
    const top = binary ? fbxBinary(bytes) : fbxText(text(bytes));
    const section = (name) => top.find((each) => each.name === name);
    const version = binary ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(23, true) : Number(fbxChild(section("FBXHeaderExtension"), "FBXVersion")?.props[0] ?? 7000);
    if (version < 6100) throw new ModelError("fbxold");

    // Objects by id. FBX 6 names them, as `Model::Name`, where 7 numbers
    // them and names them after, as `Name\0\1Model` or `Model::Name`
    const objects = new Map();
    for (const node of section("Objects")?.children ?? []) {
      const [first, second] = node.props;
      const old = typeof first === "string" && first.includes("::");
      const field = String(old ? first : (second ?? ""));
      const name = field.includes("\0\x01") ? field.split("\0\x01")[0] : field.includes("::") ? field.slice(field.indexOf("::") + 2) : field;
      objects.set(old ? first : fbxId(first), { node, name, kind: String(node.props.at(-1) ?? "") });
    }
    const links = [];
    for (const each of section("Connections")?.children ?? []) {
      if (each.name === "C" || each.name === "Connect") links.push({ child: fbxId(each.props[1]), parent: fbxId(each.props[2]), property: String(each.props[3] ?? "") });
    }
    const childrenOf = (id, type) => links.filter((link) => link.parent === id && objects.get(link.child)?.node.name === type);
    const parentsOf = (id, type) => links.filter((link) => link.child === id && objects.get(link.parent)?.node.name === type);

    // The file's axes turned to Y up, X right and Z toward the viewer
    const globals = fbxProps(section("GlobalSettings"));
    const setting = (key, fallback) => (Number.isFinite(Number(globals.get(key)?.[0])) ? Number(globals.get(key)[0]) : fallback);
    const [up, front, side] = [setting("UpAxis", 1), setting("FrontAxis", 2), setting("CoordAxis", 0)];
    const axes = identity();
    if (new Set([up, front, side]).size === 3 && [up, front, side].every((axis) => axis >= 0 && axis <= 2)) {
      axes.fill(0);
      axes[15] = 1;
      axes[side * 4] = setting("CoordAxisSign", 1) < 0 ? -1 : 1;
      axes[up * 4 + 1] = setting("UpAxisSign", 1) < 0 ? -1 : 1;
      axes[front * 4 + 2] = setting("FrontAxisSign", 1) < 0 ? -1 : 1;
    }

    // Each model's place: T · Roff · Rp · Rpre · R · Rpost⁻¹ · Rp⁻¹ · Soff · Sp · S · Sp⁻¹
    // within its parent's
    const vector = (props, key, fallback) => {
      const value = props.get(key);
      return value?.length >= 3 && value.slice(0, 3).every((each) => Number.isFinite(Number(each))) ? value.slice(0, 3).map(Number) : fallback;
    };
    const number = (props, key, fallback) => (Number.isFinite(Number(props.get(key)?.[0])) ? Number(props.get(key)[0]) : fallback);
    const worlds = new Map();
    const worldOf = (id, depth = 0) => {
      if (worlds.has(id)) return worlds.get(id);
      const props = fbxProps(objects.get(id).node);
      const at = (key) => translation(...vector(props, key, [0, 0, 0]));
      const back = (key) => translation(...vector(props, key, [0, 0, 0]).map((value) => -value));
      const local = [
        at("Lcl Translation"),
        at("RotationOffset"),
        at("RotationPivot"),
        eulerMatrix(vector(props, "PreRotation", [0, 0, 0])),
        eulerMatrix(vector(props, "Lcl Rotation", [0, 0, 0]), number(props, "RotationOrder", 0)),
        transposed(eulerMatrix(vector(props, "PostRotation", [0, 0, 0]))),
        back("RotationPivot"),
        at("ScalingOffset"),
        at("ScalingPivot"),
        scaling(...vector(props, "Lcl Scaling", [1, 1, 1])),
        back("ScalingPivot"),
      ].reduce(multiply);
      const parent = parentsOf(id, "Model")[0];
      const world = multiply(parent && depth < 100 ? worldOf(parent.parent, depth + 1) : axes, local);
      worlds.set(id, world);
      return world;
    };
    const hidden = (id, depth = 0) => {
      const props = fbxProps(objects.get(id).node);
      if (number(props, "Visibility", 1) === 0 || Number(props.get("Show")?.[0]) === 0) return true;
      const parent = parentsOf(id, "Model")[0];
      return !!parent && depth < 100 && hidden(parent.parent, depth + 1);
    };

    // A texture's image: in the file, as its video's content, else the file
    // it names, found among those dropped or in the model's folder
    const images = new Map();
    const imageOf = (id) => {
      if (!images.has(id)) {
        const texture = objects.get(id).node;
        const video = childrenOf(id, "Video").map((link) => objects.get(link.child).node)[0];
        const names = [texture, video].flatMap((node) => ["RelativeFilename", "FileName", "Filename"].map((key) => fbxChild(node, key)?.props[0])).filter((name) => typeof name === "string" && name.trim());
        let content = fbxChild(video, "Content")?.props ?? [];
        content = content[0] instanceof Uint8Array ? content[0] : content.filter((each) => typeof each === "string").join("");
        let data = null;
        try {
          data = content instanceof Uint8Array ? (content.length ? content : null) : content ? Uint8Array.from(atob(content), (char) => char.charCodeAt(0)) : null;
        } catch {}
        data ??= names.length ? resolve(names) : null;
        images.set(id, data ? bitmap(data, MIME[extension(baseName(names[0] ?? ""))]) : Promise.resolve(null));
      }
      return images.get(id);
    };
    // A material's base color texture, by the property it's linked to
    const textureFor = (id) => {
      const textures = childrenOf(id, "Texture");
      const link = textures.find((each) => /^(DiffuseColor|Diffuse|Maya\|baseColor|Maya\|base_color|base_color|BaseColor)$/i.test(each.property)) ?? textures.find((each) => !/normal|bump|specular|shin|reflect|emissive|ambient|transparen|opacity|rough|metal|displace/i.test(each.property));
      return link ? imageOf(link.child) : Promise.resolve(null);
    };
    const looks = new Map();
    const withFallback = new Map();
    const lookOf = async (id, fallbackTexture) => {
      if (!looks.has(id)) {
        const { node, name } = objects.get(id);
        const props = fbxProps(node);
        const diffuse = vector(props, "DiffuseColor", vector(props, "Diffuse", [0.8, 0.8, 0.8]));
        const factor = number(props, "DiffuseFactor", 1);
        const opacity = clamp(number(props, "Opacity", 1), 0, 1);
        const emissive = vector(props, "EmissiveColor", vector(props, "Emissive", [0, 0, 0])).map((value) => value * number(props, "EmissiveFactor", 1));
        const shininess = number(props, "ShininessExponent", number(props, "Shininess", 20));
        looks.set(
          id,
          textureFor(id).then((texture) =>
            material({
              name: name || "Material",
              color: [...(texture ? [1, 1, 1] : diffuse.map((value) => linear(value * factor))), opacity],
              texture,
              rough: 1 - Math.sqrt(clamp(shininess / 100, 0, 1)),
              emissive: emissive.map(linear),
              blend: opacity < 1,
            }),
          ),
        );
      }
      const look = await looks.get(id);
      if (look.texture || !fallbackTexture) return look;
      // A texture linked to the model rather than the material, as FBX 6
      // links them, is the model's own, so a material shared by models of
      // different textures is a copy for each
      if (!withFallback.has(look)) withFallback.set(look, new Map());
      const copies = withFallback.get(look);
      if (!copies.has(fallbackTexture)) copies.set(fallbackTexture, { ...look, texture: fallbackTexture, color: [1, 1, 1, look.color[3]] });
      return copies.get(fallbackTexture);
    };
    const plain = material({ name: "", color: [0.7, 0.7, 0.7, 1], plain: true });

    // A layer element's value for a corner: by polygon vertex, polygon,
    // control point or the same for all, through its index if it has one
    const element = async (geometry, name, valuesName, indexName) => {
      const node = fbxChild(geometry, name);
      const values = await fbxValues(fbxChild(node, valuesName));
      if (!values?.length) return null;
      const mapping = String(fbxChild(node, "MappingInformationType")?.props[0] ?? "");
      const indexed = /index/i.test(String(fbxChild(node, "ReferenceInformationType")?.props[0] ?? "")) && indexName;
      return { values, mapping, index: indexed ? await fbxValues(fbxChild(node, indexName)) : null };
    };
    const slot = (layer, vertex, corner, polygon) => {
      const i = layer.mapping === "ByPolygonVertex" ? corner : layer.mapping === "ByPolygon" ? polygon : layer.mapping === "AllSame" ? 0 : vertex;
      return layer.index ? layer.index[i] : i;
    };

    const meshes = [];
    const addGeometry = async (geometry, model) => {
      const points = await fbxValues(fbxChild(geometry, "Vertices"));
      const polygons = await fbxValues(fbxChild(geometry, "PolygonVertexIndex"));
      if (!points?.length || !polygons?.length) return;
      const [normals, uvs, colors, slots] = await Promise.all([
        element(geometry, "LayerElementNormal", "Normals", "NormalsIndex"),
        element(geometry, "LayerElementUV", "UV", "UVIndex"),
        element(geometry, "LayerElementColor", "Colors", "ColorIndex"),
        element(geometry, "LayerElementMaterial", "Materials", null),
      ]);
      // FBX 6 links textures to the model rather than its materials
      const modelTexture = childrenOf(model, "Texture")[0];
      const fallbackTexture = modelTexture ? await imageOf(modelTexture.child) : null;
      const materials = await Promise.all(childrenOf(model, "Material").map((link) => lookOf(link.child, fallbackTexture)));
      const groups = new Map();
      let start = 0;
      let polygon = 0;
      for (let k = 0; k < polygons.length; k++) {
        if (polygons[k] >= 0) continue;
        const count = k - start + 1;
        if (count >= 3) {
          const which = slots ? (slots.values[slots.mapping === "AllSame" ? 0 : polygon] ?? 0) : 0;
          let group = groups.get(which);
          if (!group) groups.set(which, (group = { positions: [], normals: [], uvs: [], colors: [], indices: [] }));
          const base = group.positions.length / 3;
          const corners = [];
          for (let corner = start; corner <= k; corner++) {
            const vertex = polygons[corner] < 0 ? ~polygons[corner] : polygons[corner];
            const point = [points[vertex * 3], points[vertex * 3 + 1], points[vertex * 3 + 2]];
            corners.push(point);
            group.positions.push(...point);
            if (normals) {
              const i = slot(normals, vertex, corner, polygon) * 3;
              group.normals.push(normals.values[i] ?? 0, normals.values[i + 1] ?? 0, normals.values[i + 2] ?? 1);
            }
            if (uvs) {
              const i = slot(uvs, vertex, corner, polygon) * 2;
              group.uvs.push(uvs.values[i] ?? 0, 1 - (uvs.values[i + 1] ?? 0));
            }
            if (colors) {
              const i = slot(colors, vertex, corner, polygon) * 4;
              group.colors.push(linear(colors.values[i] ?? 1), linear(colors.values[i + 1] ?? 1), linear(colors.values[i + 2] ?? 1), colors.values[i + 3] ?? 1);
            }
          }
          const triangles = count === 3 ? [[0, 1, 2]] : triangulate(corners);
          for (const [a, b, c] of triangles) group.indices.push(base + a, base + b, base + c);
        }
        start = k + 1;
        polygon++;
      }
      // The mesh's own offset, which its children don't take
      const props = fbxProps(objects.get(model).node);
      const geometric = [
        translation(...vector(props, "GeometricTranslation", [0, 0, 0])),
        eulerMatrix(vector(props, "GeometricRotation", [0, 0, 0])),
        scaling(...vector(props, "GeometricScaling", [1, 1, 1])),
      ].reduce(multiply);
      const world = multiply(worldOf(model), geometric);
      const { n, mirrored } = normalMatrix(world);
      for (const [which, group] of groups) {
        const positions = new Float32Array(group.positions);
        const indices = Uint32Array.from(group.indices);
        if (mirrored) for (let i = 0; i + 2 < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
        for (let i = 0; i < positions.length; i += 3) {
          const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
          positions[i] = world[0] * x + world[4] * y + world[8] * z + world[12];
          positions[i + 1] = world[1] * x + world[5] * y + world[9] * z + world[13];
          positions[i + 2] = world[2] * x + world[6] * y + world[10] * z + world[14];
        }
        let vertexNormals = null;
        if (normals) {
          vertexNormals = new Float32Array(group.normals);
          for (let i = 0; i < vertexNormals.length; i += 3) {
            const [x, y, z] = [vertexNormals[i], vertexNormals[i + 1], vertexNormals[i + 2]];
            const [nx, ny, nz] = [n[0] * x + n[3] * y + n[6] * z, n[1] * x + n[4] * y + n[7] * z, n[2] * x + n[5] * y + n[8] * z];
            const length = Math.hypot(nx, ny, nz) || 1;
            [vertexNormals[i], vertexNormals[i + 1], vertexNormals[i + 2]] = [nx / length, ny / length, nz / length];
          }
        }
        meshes.push(
          mesh(positions, indices, {
            normals: vertexNormals,
            uvs: uvs ? new Float32Array(group.uvs) : null,
            colors: colors ? new Float32Array(group.colors) : null,
            material: materials[which] ?? (fallbackTexture ? await lookOf(model, fallbackTexture) : plain),
          }),
        );
      }
    };
    const pending = [];
    for (const [id, { node }] of objects) {
      if (node.name !== "Model" || hidden(id)) continue;
      // FBX 6 keeps a mesh's geometry in its model
      if (fbxChild(node, "Vertices")) pending.push(addGeometry(node, id));
      for (const link of childrenOf(id, "Geometry")) {
        const geometry = objects.get(link.child);
        if (geometry.kind === "Mesh" || !geometry.kind) pending.push(addGeometry(geometry.node, id));
      }
    }
    await Promise.all(pending);
    await dress(meshes, named, resolve);
    return finish(meshes);
  };

  // ---------- STL ----------

  // CAD tools save Z up, so it's turned to Y up as the others are
  const parseStl = (bytes) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const binary = bytes.byteLength >= 84 && 84 + view.getUint32(80, true) * 50 === bytes.byteLength;
    let positions;
    if (binary) {
      const count = view.getUint32(80, true);
      positions = new Float32Array(count * 9);
      for (let i = 0; i < count; i++) {
        for (let corner = 0; corner < 3; corner++) {
          const at = 84 + i * 50 + 12 + corner * 12;
          const out = i * 9 + corner * 3;
          positions[out] = view.getFloat32(at, true);
          positions[out + 1] = view.getFloat32(at + 8, true);
          positions[out + 2] = -view.getFloat32(at + 4, true);
        }
      }
    } else {
      const values = [];
      for (const match of text(bytes).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) values.push(+match[1], +match[3], -match[2]);
      positions = new Float32Array(values);
    }
    const indices = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
    return finish([mesh(positions, indices, { material: material({ color: [0.62, 0.64, 0.68, 1], rough: 0.45, plain: true }) })]);
  };

  // A model from its file's bytes and the files it may name. Returns the
  // scene and the names it used
  const parse = async (name, files) => {
    const used = new Set([fileKey(name)]);
    const missing = new Set();
    const resolve = resolver(files, used, missing);
    const bytes = files.get(fileKey(name));
    const kind = extension(name);
    let scene;
    const images = [...files.keys()].filter((key) => MIME[extension(key)]);
    if (kind === "glb") scene = await parseGlb(bytes, resolve);
    else if (kind === "gltf") scene = await parseGltf(JSON.parse(text(bytes)), null, resolve);
    else if (kind === "fbx") scene = await parseFbx(bytes, resolve, images);
    else if (kind === "obj") {
      const libraries = [...files].filter(([key]) => key.endsWith(".mtl"));
      scene = await parseObj(text(bytes), resolve, baseName(name).replace(/\.obj$/, ""), libraries, images);
    }
    else scene = parseStl(bytes);
    scene.kind = kind;
    scene.missing = [...missing];
    // Its materials, in the order the meshes use them, with the texture
    // and color each has of its own
    const looks = new Map();
    for (const { material: look } of scene.meshes) if (!looks.has(look.name)) looks.set(look.name, look);
    scene.materials = [...looks.values()];
    scene.picked = new Map();
    return { scene, used };
  };

  // ---------- Kept on the layer ----------

  // The model and the files it named, packed as a header's length, the
  // header (names and sizes) and their bytes, gzipped, in base64 split
  // across shared plugin data
  const PLUGIN = "ligma";
  const SETTINGS = "3d";
  const CHUNKS = "3d-model";
  const CHUNK = 60000;
  // Figma keeps up to 100 kB in each entry, its plugin and key with it
  const ENTRY_MAX = 100000;

  const gzip = async (bytes, format) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(format === "gzip" ? new CompressionStream("gzip") : new DecompressionStream("gzip"))).arrayBuffer());
  const toBase64 = (bytes) => {
    let out = "";
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(out);
  };
  const fromBase64 = (value) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

  // As many files and bytes as `unpack` reads back, so nothing's kept that
  // would be lost once the model's read from the layer again
  const MAX_FILES = 2000;
  const MAX_UNPACKED = 512 << 20;
  const pack = async (main, files) => {
    const entries = [...files];
    const header = new TextEncoder().encode(JSON.stringify({ main, files: entries.map(([name, bytes]) => [name, bytes.length]) }));
    const size = 4 + header.length + entries.reduce((sum, [, bytes]) => sum + bytes.length, 0);
    if (entries.length > MAX_FILES || size > MAX_UNPACKED) throw new ModelError("large");
    const out = new Uint8Array(size);
    new DataView(out.buffer).setUint32(0, header.length, true);
    out.set(header, 4);
    let at = 4 + header.length;
    for (const [, bytes] of entries) {
      out.set(bytes, at);
      at += bytes.length;
    }
    return gzip(out, "gzip");
  };
  // Read from the layer, which anyone with the file could have written,
  // so no more than 512 MB however small it's packed, and only the shape
  // `pack` makes
  const unpack = async (packed) => {
    const bytes = await inflateAtMost(packed, MAX_UNPACKED, "gzip");
    if (!bytes || bytes.length < 4) throw new ModelError("missing");
    const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
    const header = JSON.parse(text(bytes.subarray(4, 4 + length)));
    if (typeof header?.main !== "string" || !Array.isArray(header.files)) throw new ModelError("missing");
    const files = new Map();
    let at = 4 + length;
    for (const entry of header.files.slice(0, MAX_FILES)) {
      const [name, size] = Array.isArray(entry) ? entry : [];
      if (typeof name !== "string" || !Number.isSafeInteger(size) || size < 0) continue;
      files.set(name, bytes.subarray(at, at + size));
      at += size;
    }
    return { main: header.main, files };
  };

  const storeModel = (node, packed) => {
    const value = toBase64(packed);
    const count = Math.ceil(value.length / CHUNK);
    const before = parseInt(node.getSharedPluginData(PLUGIN, CHUNKS), 10) || 0;
    for (let i = 0; i < count; i++) node.setSharedPluginData(PLUGIN, `${CHUNKS}-${i}`, value.slice(i * CHUNK, (i + 1) * CHUNK));
    for (let i = count; i < before; i++) node.setSharedPluginData(PLUGIN, `${CHUNKS}-${i}`, "");
    node.setSharedPluginData(PLUGIN, CHUNKS, String(count));
  };
  const storedModel = (node) => {
    const count = parseInt(node.getSharedPluginData(PLUGIN, CHUNKS), 10) || 0;
    if (!count) return null;
    let value = "";
    for (let i = 0; i < count; i++) value += node.getSharedPluginData(PLUGIN, `${CHUNKS}-${i}`);
    return fromBase64(value);
  };

  // What the image was made with. `model` names the model, for the cache;
  // `hash` and `size` are the image last made and the layer's size then.
  // With `fit`, scaling grows or shrinks the layer rather than cropping the
  // model; `fitScale` is the scale the layer's size was last set for.
  // `texture` names an image picked for the model, kept with it
  // What a material's texture is picked for: the whole model when it has
  // one material, else that material
  const textureKey = (scene, look) => (scene.materials.length > 1 ? look.name : "*");
  // A light: a sun, parallel from its angle and elevation, or a point, at
  // `position` from the model's middle in model sizes (x right, y up, z
  // toward the camera). `size` is how large it is, from 0 to 100
  const KEY_LIGHT = { type: "sun", on: true, color: "#ffffff", intensity: 100, size: 25, azimuth: -40, elevation: 35, position: [-1.2, 1.0, 0.6] };
  const lightOf = (value = {}) => ({
    type: value.type === "point" ? "point" : "sun",
    on: value.on !== false,
    color: /^#[\da-f]{6}$/i.test(value.color ?? "") ? value.color : "#ffffff",
    intensity: Number.isFinite(value.intensity) ? clamp(value.intensity, 0, 1000) : 100,
    size: Number.isFinite(value.size) ? clamp(value.size, 0, 100) : 0,
    azimuth: Number.isFinite(value.azimuth) ? clamp(value.azimuth, -180, 180) : -40,
    elevation: Number.isFinite(value.elevation) ? clamp(value.elevation, -90, 90) : 35,
    position: Array.isArray(value.position) && value.position.length === 3 && value.position.every(Number.isFinite) ? value.position.map((each) => clamp(each, -20, 20)) : [...KEY_LIGHT.position],
  });
  // Shading types, in the order the shader numbers them
  const SHADINGS = ["smooth", "cel", "unlit", "halftone", "clay", "gooch", "sketch"];
  const DEFAULTS = { rx: 12, ry: -28, rz: 0, scale: 100, fit: true, fitScale: 100, fov: 40, alpha: "cutout", lights: [KEY_LIGHT], ambient: 35, ambientColor: "#ffffff", rim: 0, rimWidth: 50, rimColor: "#ffffff", env: 20, envColor: "#ffffff", envAzimuth: -30, envElevation: 55, envSize: 50, envSoftness: 70, edge: 0, edgeWidth: 30, edgeColor: "#ffffff", glow: 0, glowSize: 40, quality: "standard", softness: 35, specular: 40, shininess: 50, highlights: "realistic", smooth: true, shading: "smooth", bands: 3, shadowTint: 0, shadowColor: "#5b4b9e", pattern: 25, clayGloss: 35, clayLumps: 60, clayDetail: 60, warm: 100, warmColor: "#ffc861", cool: 100, coolColor: "#3a5bd0", ink: 0, inkWidth: 30, inkColor: "#1e1e1e", plain: 0, plainColor: "#d9d9d9", bare: [], metalness: 0, glass: 0, frost: 60, glassDensity: 60, refraction: 40, textures: {}, resolution: 2, animation: -1, animTime: 0, animSpeed: 1, animPlay: false };
  const settingsOf = (node) => {
    try {
      const saved = JSON.parse(node.getSharedPluginData(PLUGIN, SETTINGS) || "null");
      if (!saved?.model) return null;
      const out = { ...saved };
      for (const [key, value] of Object.entries(DEFAULTS)) {
        if (key === "animation") out[key] = Number.isInteger(saved[key]) && saved[key] >= -1 ? saved[key] : value;
        else if (key === "animTime") out[key] = Number.isFinite(saved[key]) && saved[key] >= 0 ? saved[key] : value;
        else if (key === "animSpeed") out[key] = Number.isFinite(saved[key]) ? clamp(saved[key], 0.1, 4) : value;
        else if (typeof value === "number") out[key] = Number.isFinite(saved[key]) ? saved[key] : value;
        else if (typeof value === "boolean") out[key] = typeof saved[key] === "boolean" ? saved[key] : value;
        else if (key === "alpha") out[key] = ["off", "cutout", "blend"].includes(saved[key]) ? saved[key] : value;
        // A layer from before there was a choice keeps the highlights it had
        else if (key === "highlights") out[key] = saved[key] === "realistic" ? "realistic" : "stylized";
        else if (key === "shading") out[key] = SHADINGS.includes(saved[key]) ? saved[key] : value;
        // Ray traced, from before there was only Enhanced past Standard
        else if (key === "quality") out[key] = ["enhanced", "raytraced"].includes(saved[key]) ? "enhanced" : "standard";
        else if (key === "lights") {
          // A layer from before there were several kept its one light flat
          const list = Array.isArray(saved.lights) && saved.lights.length ? saved.lights : [{ ...KEY_LIGHT, intensity: saved.light ?? 100, color: saved.lightColor, size: saved.radius ?? 0, azimuth: saved.azimuth ?? -40, elevation: saved.elevation ?? 35 }];
          out[key] = list.slice(0, MAX_LIGHTS).map(lightOf);
          for (const old of ["light", "lightColor", "radius", "azimuth", "elevation"]) delete out[old];
        }
        // Materials whose own texture is turned off, by the same keys
        else if (key === "bare") out[key] = Array.isArray(saved.bare) ? saved.bare.filter((each) => typeof each === "string") : [];
        else if (key === "textures") {
          // By material name, "*" for the whole model. A layer from before
          // there were several kept its one texture as `texture`
          const textures = saved.textures && typeof saved.textures === "object" ? saved.textures : saved.texture ? { "*": saved.texture } : {};
          out[key] = Object.fromEntries(Object.entries(textures).filter(([, file]) => typeof file === "string" && file));
          delete out.texture;
        }
        else out[key] = /^#[\da-f]{6}$/i.test(saved[key] ?? "") ? saved[key] : value;
      }
      if (saved.cameraView && pigmaView.isModelViewValid(saved.cameraView, 1)) {
        out.cameraView = {
          position: [...saved.cameraView.position],
          target: [...saved.cameraView.target],
          fov: Number(saved.cameraView.fov),
        };
      }
      return out;
    } catch {
      return null;
    }
  };
  const isModel = (node) => {
    try {
      return !!node && "fills" in node && !!node.getSharedPluginData(PLUGIN, SETTINGS);
    } catch {
      return false;
    }
  };

  // Parsed models by layer and `model`, the last few used. A copy of the
  // layer shares its `model`, but may have other files since, so each
  // layer has its own
  const scenes = new Map();
  const livePlayers = new Map();
  const MAX_LIVE = 6;
  const sceneKey = (node, settings) => `${node.id} ${settings.model}`;
  // What the GPU holds for a scene is let go once neither the cache, the
  // editor nor any live canvas animation has it. A render draws all at once
  const release = (scene) => {
    if (scene && edit?.scene !== scene && ![...scenes.values()].includes(scene) && ![...livePlayers.values()].some((p) => p.scene === scene)) renderer.forget(scene);
  };
  const remember = (key, scene) => {
    const before = scenes.get(key);
    scenes.delete(key);
    scenes.set(key, scene);
    while (scenes.size > 8) {
      const [oldest, dropped] = scenes.entries().next().value;
      scenes.delete(oldest);
      release(dropped);
    }
    if (before !== scene) release(before);
  };
  const sceneOf = async (node, settings) => {
    // Undone to other textures since, it's read again
    const key = sceneKey(node, settings);
    const cached = scenes.get(key);
    if (cached) {
      const keys = new Set([...cached.picked.keys(), ...Object.keys(settings.textures)]);
      const same = [...keys].every((key) => {
        const file = settings.textures[key];
        return cached.picked.has(key) ? cached.picked.get(key).name === file : !!cached.unread?.has(file);
      });
      if (same) return cached;
      scenes.delete(key);
      release(cached);
    }
    const packed = storedModel(node);
    if (!packed) throw new ModelError("missing");
    const { main, files } = await unpack(packed);
    const { scene } = await parse(main, files);
    // Those that couldn't be read, so it isn't read again for them
    scene.unread = new Set();
    for (const [key, file] of Object.entries(settings.textures)) {
      const bytes = files.get(file);
      const image = bytes && (await bitmap(bytes, MIME[extension(file)]));
      if (image) scene.picked.set(key, { name: file, bitmap: image });
      else scene.unread.add(file);
    }
    remember(key, scene);
    return scene;
  };

  // ---------- The renderer ----------

  // Noise for clay, the same in the vertex shader, which moves its surface,
  // as in the fragment shader, which shades it. Its broad lumps go from 0
  // to 1
  const NOISE = `
    float hash3(vec3 p) {
      p = fract(p * 0.3183099 + 0.1);
      p *= 17.0;
      return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
    }
    float valueNoise(vec3 p) {
      vec3 i = floor(p);
      vec3 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
        mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y),
        f.z);
    }
    float lumpsAt(vec3 p) {
      return valueNoise(p * 2.6) * 0.55 + valueNoise(p * 5.3) * 0.3 + valueNoise(p * 11.0) * 0.15;
    }
    // How far clay's lumps move each place, a smooth bend of space itself
    // rather than a push along the surface, so parts that overlap, as an
    // outline's shell, clothes over a body or glass round what's in it,
    // move together and never pass through each other
    vec3 warpAt(vec3 p) {
      return vec3(lumpsAt(p), lumpsAt(p + vec3(17.3, 3.1, 9.7)), lumpsAt(p + vec3(5.9, 23.4, 13.1))) - 0.5;
    }`;
  const VERTEX = `#version 300 es
    in vec3 position;
    in vec3 normal;
    in vec2 uv;
    in vec4 color;
    uniform mat4 model;
    uniform mat4 projection;
    uniform mat3 turn;
    uniform float distance;
    // How far clay's lumps move the surface, as large as the model is
    uniform float displace;
    uniform vec4 bounds;
    out vec3 vPosition;
    out vec3 vNormal;
    out vec2 vUv;
    out vec4 vColor;
    out vec3 vLocal;
    ${NOISE}
    void main() {
      vLocal = position;
      vec3 moved = position;
      if (displace > 0.0) moved += warpAt((position - bounds.xyz) / bounds.w) * displace * bounds.w;
      vec4 at = model * vec4(moved, 1.0);
      at.z -= distance;
      vPosition = at.xyz;
      vNormal = turn * normal;
      vUv = uv;
      vColor = color;
      gl_Position = projection * at;
    }`;
  // Lit in view space, so lights stay put as the model turns: up to eight
  // lights, each parallel (a sun) or from a point, each as large as its
  // size says, which reaches further round the model and softens its
  // highlight and, with the enhanced renderer, its shadow. Then an ambient
  // light a little brighter from above, a rim light round the edges, and
  // with the enhanced renderer, ambient occlusion in the creases
  const MAX_LIGHTS = 8;
  // Points spread evenly over a disc, turned a different way at each pixel,
  // for soft shadows without bands
  const DISK = [[-0.613, 0.617], [0.17, -0.04], [-0.299, -0.792], [0.646, 0.494], [-0.651, -0.212], [0.421, 0.028], [0.193, 0.966], [-0.193, 0.317], [0.791, -0.597], [-0.947, 0.14], [0.304, -0.428], [-0.033, -0.33], [0.94, 0.18], [-0.48, 0.21], [0.08, 0.56], [-0.11, -0.97]];
  const FRAGMENT = `#version 300 es
    precision highp float;
    precision highp int;
    precision highp sampler2D;
    precision highp sampler2DShadow;
    in vec3 vPosition;
    in vec3 vNormal;
    in vec2 vUv;
    in vec4 vColor;
    in vec3 vLocal;
    uniform mat3 turn;
    // The model's middle and radius, so clay's surface is the same at any
    // scale
    uniform vec4 bounds;
    uniform float clayLumps;
    uniform float clayDetail;
    uniform vec4 base;
    uniform sampler2D map;
    uniform bool textured;
    // How far the model's own colors and textures give way to one color
    uniform float plain;
    uniform vec3 plainColor;
    uniform float metal;
    uniform float rough;
    uniform vec3 emissive;
    uniform float cutoff;
    uniform int alphaMode;
    uniform int lightCount;
    uniform vec4 lightVec[${MAX_LIGHTS}];
    uniform vec3 lightCol[${MAX_LIGHTS}];
    uniform float lightSize[${MAX_LIGHTS}];
    uniform mat4 lightMatrix[${MAX_LIGHTS}];
    uniform float lightShadow[${MAX_LIGHTS}];
    uniform vec4 lightTile[${MAX_LIGHTS}];
    uniform vec4 lightClip[${MAX_LIGHTS}];
    uniform float lightBias[${MAX_LIGHTS}];
    uniform sampler2DShadow shadowAtlas;
    uniform sampler2D shadowDepth;
    uniform float shadowTexel;
    uniform vec3 ambientColor;
    uniform vec3 rimColor;
    uniform float rimWidth;
    uniform float specular;
    uniform float shininess;
    // Highlights as an artist sets them, rather than as light really does
    uniform bool stylized;
    // 0 smooth, 1 cel, 2 unlit, 3 halftone, 4 clay, 5 warm and cool,
    // 6 sketch
    uniform int shading;
    uniform float bands;
    uniform vec3 shadowColor;
    uniform float shadowTint;
    uniform float pattern;
    uniform float clayGloss;
    ${NOISE}
    // Clay's surface: broad lumps where it was pressed and rolled, here
    // and there a fingerprint, its ridges in rings round its own middle,
    // and a fine grain. The finest fade out where they'd be smaller than
    // a pixel
    float clayHeight(vec3 p, vec3 facing, float fine) {
      float lumps = dot(facing, warpAt(p));
      vec3 cell = floor(p * 3.0);
      vec3 middle = (cell + 0.25 + 0.5 * vec3(hash3(cell), hash3(cell + 13.1), hash3(cell + 27.7))) / 3.0;
      float away = length((p - middle) * vec3(1.0, 1.35, 1.0));
      float print = step(0.45, hash3(cell + 5.3)) * (1.0 - smoothstep(0.05, 0.11, away));
      float ridges = sin(away * 420.0 + valueNoise(p * 40.0) * 2.5) * 0.5 + 0.5;
      float grain = valueNoise(p * 130.0);
      return lumps * clayLumps * 0.05 + (ridges * print * 0.0011 * fine + grain * 0.0008) * clayDetail;
    }
    uniform vec3 warmColor;
    uniform vec3 coolColor;
    uniform bool enhanced;
    uniform sampler2D depthMap;
    uniform vec2 screenSize;
    uniform vec2 clip;
    uniform mat4 projection;
    uniform float aoRadius;
    // Fewer samples while something's moving
    uniform bool quick;
    uniform vec3 envDir;
    uniform vec3 envColor;
    uniform float envEdge;
    uniform float envSoft;
    uniform float glass;
    uniform float glassDensity;
    uniform float refraction;
    uniform float frost;
    uniform bool insidePass;
    // Depth only, so the lighting after runs once a pixel, not for every
    // part drawn over another
    uniform bool depthOnly;
    uniform sampler2D insideMap;
    uniform sampler2D backDepth;
    out vec4 outColor;
    const vec2 DISK[16] = vec2[16](${DISK.map(([x, y]) => `vec2(${x}, ${y})`).join(", ")});
    // Light i's shadow map is a tile of one atlas. lightClip is its near
    // and far, whether it's a point's, and how much its shadow spreads
    float lightDepth(int i, float d) {
      vec4 k = lightClip[i];
      if (k.z < 0.5) return k.x + d * (k.y - k.x);
      float z = d * 2.0 - 1.0;
      return 2.0 * k.x * k.y / (k.y + k.x - z * (k.y - k.x));
    }
    vec2 inTile(int i, vec2 uv) {
      return lightTile[i].xy + clamp(uv, vec2(shadowTexel), vec2(1.0 - shadowTexel)) * lightTile[i].zw;
    }
    // How much of light i reaches here. Sharp where the shadow meets what
    // casts it and softer further off, more so the larger the light, as
    // real shadows are: what's in the way is found first, then the shadow
    // map's read over as wide as that makes the shadow's edge
    float shadowOf(int i, vec3 n, vec3 l) {
      float facing = clamp(dot(n, l), 0.0, 1.0);
      vec4 at = lightMatrix[i] * vec4(vPosition + n * lightBias[i] * (1.0 + 2.5 * (1.0 - facing)), 1.0);
      vec3 c = at.xyz / at.w * 0.5 + 0.5;
      if (c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0) return 1.0;
      c.z -= 0.0004;
      bool point = lightClip[i].z > 0.5;
      float near = lightClip[i].x;
      float spread = lightClip[i].w;
      float here = lightDepth(i, c.z);
      float turn = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      mat2 spin = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
      float widest = point ? (here - near) / (near * here) * spread : (here - near) * spread;
      float search = clamp(widest, 2.0 * shadowTexel, 0.2);
      float blockers = 0.0;
      float count = 0.0;
      int taps = quick ? 8 : 16;
      for (int k = 0; k < taps; k++) {
        float d = texture(shadowDepth, inTile(i, c.xy + spin * DISK[k * 16 / taps] * search)).r;
        if (d < c.z) {
          blockers += lightDepth(i, d);
          count += 1.0;
        }
      }
      if (count < 0.5) return 1.0;
      float blocker = blockers / count;
      float edge = point ? (here - blocker) / (blocker * here) * spread : (here - blocker) * spread;
      float radius = clamp(edge, 1.5 * shadowTexel, 0.2);
      // Twice over, the second set turned an eighth and drawn in, so wide
      // edges come out smooth rather than grainy
      float lit = 0.0;
      mat2 twist = spin * mat2(0.7071, 0.7071, -0.7071, 0.7071) * 0.62;
      for (int k = 0; k < taps; k++) {
        lit += texture(shadowAtlas, vec3(inTile(i, c.xy + spin * DISK[k * 16 / taps] * radius), c.z));
        lit += texture(shadowAtlas, vec3(inTile(i, c.xy + twist * DISK[k * 16 / taps] * radius), c.z));
      }
      return lit / float(taps * 2);
    }
    float viewDepth(vec2 uv) {
      float z = texture(depthMap, uv).r * 2.0 - 1.0;
      return 2.0 * clip.x * clip.y / (clip.y + clip.x - z * (clip.y - clip.x));
    }
    // Where the depth drawn before puts the surface at uv, in view space
    vec3 viewAt(vec2 uv) {
      float z = viewDepth(uv);
      vec2 ndc = uv * 2.0 - 1.0;
      return vec3(ndc.x * z / projection[0][0], ndc.y * z / projection[1][1], -z);
    }
    float noise() {
      return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    }
    // Ambient occlusion as Eevee finds it (GTAO): across a few slices
    // through here, how high the model rises on either side within reach,
    // and so how much of the sky above the surface it hides
    float occlusion(vec3 n) {
      vec3 v = normalize(-vPosition);
      vec2 here = gl_FragCoord.xy / screenSize;
      float reach = aoRadius * projection[0][0] * 0.5 * screenSize.x / max(-vPosition.z, 1e-3);
      if (reach < 1.0) return 1.0;
      int slices = quick ? 2 : 4;
      int steps = quick ? 4 : 8;
      float jitter = noise();
      float seen = 0.0;
      for (int k = 0; k < 4; k++) {
        if (k >= slices) break;
        float angle = (float(k) + jitter) * 3.14159265 / float(slices);
        vec2 dir = vec2(cos(angle), sin(angle));
        vec3 axis = normalize(cross(vec3(dir, 0.0), v));
        vec3 inSlice = n - axis * dot(n, axis);
        float sliceLength = max(length(inSlice), 1e-4);
        vec3 across = cross(v, axis);
        float gamma = sign(dot(inSlice, across)) * acos(clamp(dot(inSlice, v) / sliceLength, -1.0, 1.0));
        float horizons[2];
        for (int side = 0; side < 2; side++) {
          float best = -1.0;
          float way = side == 0 ? -1.0 : 1.0;
          for (int j = 0; j < 8; j++) {
            if (j >= steps) break;
            float t = (float(j) + fract(jitter + float(j) * 0.618)) / float(steps);
            vec2 uv = here + way * dir * (t * t * reach + 1.5) / screenSize;
            if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) continue;
            vec3 delta = viewAt(uv) - vPosition;
            float far = length(delta);
            float fade = clamp(1.0 - far * far / (aoRadius * aoRadius), 0.0, 1.0);
            best = max(best, mix(-1.0, dot(delta / max(far, 1e-5), v), fade));
          }
          horizons[side] = way * acos(clamp(best, -1.0, 1.0));
        }
        float h0 = gamma + max(horizons[0] - gamma, -1.5707963);
        float h1 = gamma + min(horizons[1] - gamma, 1.5707963);
        float cosG = cos(gamma);
        float sinG = sin(gamma);
        seen += sliceLength * 0.25 * ((-cos(2.0 * h0 - gamma) + cosG + 2.0 * h0 * sinG) + (-cos(2.0 * h1 - gamma) + cosG + 2.0 * h1 * sinG));
      }
      return clamp(seen / float(slices), 0.0, 1.0);
    }
    // Light bouncing between the model's own parts brightens what's
    // occluded, more on light surfaces (Jimenez's multi-bounce fit)
    vec3 bounced(float ao, vec3 albedo) {
      vec3 a = 2.0404 * albedo - 0.3324;
      vec3 b = -4.7951 * albedo + 0.6417;
      vec3 c = 2.7552 * albedo + 0.6903;
      return max(vec3(ao), ((ao * a + b) * ao + c) * ao);
    }
    // Contact shadows, as Eevee's: a short march toward the light through
    // the depth drawn before, catching what's too close and fine for the
    // shadow map, where parts touch or fold
    float contact(vec3 n, vec3 l, float far) {
      float reach = min(aoRadius * 0.5, far);
      int steps = quick ? 4 : 8;
      float jitter = noise();
      vec3 start = vPosition + n * aoRadius * 0.02;
      for (int j = 0; j < 8; j++) {
        if (j >= steps) break;
        vec3 at = start + l * reach * (float(j) + jitter) / float(steps);
        vec4 q = projection * vec4(at, 1.0);
        vec2 uv = q.xy / q.w * 0.5 + 0.5;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
        float behind = -at.z - viewDepth(uv);
        // In front of what's there, by less than a part is thick
        if (behind > aoRadius * 0.01 && behind < aoRadius * 0.25) return float(j) / float(steps) * 0.5;
      }
      return 1.0;
    }
    // Realistic highlights, as Eevee's: GGX, with Smith's shadowing
    float ggx(float nh, float a) {
      float a2 = a * a;
      float d = nh * nh * (a2 - 1.0) + 1.0;
      return a2 / (3.14159265 * d * d);
    }
    float smith(float nl, float nv, float r) {
      float k = (r + 1.0) * (r + 1.0) / 8.0;
      return nl / (nl * (1.0 - k) + k) * nv / (nv * (1.0 - k) + k);
    }
    // How much of the surroundings a surface reflects, by its roughness
    // and the angle it's seen at (Karis's fit of the split sum, as Eevee's)
    vec2 envBrdf(float r, float nv) {
      vec4 q = r * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
      float a = min(q.x * q.x, exp2(-9.28 * nv)) * q.x + q.y;
      return vec2(-1.04, 1.04) * a + q.zw;
    }
    // The light all round: the ambient color from above, darker from the
    // ground, so form reads even out of the lights
    vec3 sky(vec3 d) {
      return ambientColor * mix(0.45, 1.0, d.y * 0.5 + 0.5);
    }
    // Bright light rolls off into white rather than clipping flat, each
    // channel on its own, so a strongly lit red stays red and highlights
    // over it stay white; below 0.8 nothing changes
    vec3 tonemap(vec3 color) {
      vec3 over = max(color - 0.8, 0.0);
      return min(color, 0.8) + 0.2 * (1.0 - exp(-over / 0.2));
    }
    // The sky's light is darker from below than the flat light it
    // replaced, so the whole is lifted a little to match
    const float EXPOSURE = 1.1;
    void main() {
      vec4 albedo = base * vColor;
      float clear = 1.0;
      if (textured) {
        vec4 texel = texture(map, vUv);
        albedo.rgb *= texel.rgb;
        clear = texel.a;
      }
      albedo.rgb = mix(albedo.rgb, plainColor, plain);
      // Transparency: off, solid throughout; cut out, clear only where the
      // texture mostly is, so the soft alpha at its islands' seams doesn't
      // show through; blend, partly see-through as the texture says
      float limit = cutoff >= 0.0 ? cutoff : 0.5;
      if (alphaMode == 0) albedo.a = 1.0;
      else if (alphaMode == 1) {
        if ((textured || cutoff >= 0.0) && clear * albedo.a < limit) discard;
        if (cutoff >= 0.0) albedo.a = 1.0;
      } else {
        albedo.a *= clear;
        if (cutoff >= 0.0 && albedo.a < cutoff) discard;
        if (cutoff >= 0.0) albedo.a = 1.0;
      }
      if (depthOnly) {
        outColor = vec4(0.0);
        return;
      }
      vec3 n = normalize(vNormal);
      vec3 v = normalize(-vPosition);
      // A back face is lit from its other side, unless its normal already
      // faces the camera: exports often wind thin bevels the wrong way
      // round while their normals are right
      if (!gl_FrontFacing && dot(n, v) < 0.0) n = -n;
      // Clay's lumps and fingerprints, on the model rather than the
      // screen, so they stay put as it turns
      if (shading == 4 && clayLumps + clayDetail > 0.0) {
        vec3 p = (vLocal - bounds.xyz) / bounds.w;
        float fine = 1.0 - smoothstep(0.1, 0.25, length(fwidth(p)) * 420.0 / 6.2832);
        const float e = 0.0015;
        vec3 local = transpose(turn) * n;
        vec3 slope = vec3(
          clayHeight(p + vec3(e, 0, 0), local, fine) - clayHeight(p - vec3(e, 0, 0), local, fine),
          clayHeight(p + vec3(0, e, 0), local, fine) - clayHeight(p - vec3(0, e, 0), local, fine),
          clayHeight(p + vec3(0, 0, e), local, fine) - clayHeight(p - vec3(0, 0, e), local, fine)) / (2.0 * e);
        local = normalize(local - (slope - dot(slope, local) * local));
        n = normalize(turn * local);
      }
      // The flat face's own normal. Low-poly models are smoothed by their
      // normals, but their shadows fall from the flat faces, so they're
      // looked up off the face and eased off where it turns from a light
      // the smoothing still faces, as Blender's terminator offset does
      vec3 ng = normalize(cross(dFdx(vPosition), dFdy(vPosition)));
      if (dot(ng, n) < 0.0) ng = -ng;
      // Glass is smooth, so its highlights and reflections stay sharp
      float roughness = clamp(mix(mix(rough, 1.0 - shininess, 0.6), 0.03, glass), 0.045, 1.0);
      if (shading == 4) roughness = mix(0.85, 0.3, clayGloss);
      float nv = max(dot(n, v), 1e-4);
      // How much a surface reflects head on: 4% for most, more with
      // Specular, and its own color for metal
      vec3 f0 = mix(vec3(clamp(0.1 * specular, 0.0, 0.16)), albedo.rgb, metal);
      vec3 lit = vec3(0.0);
      vec3 shine = vec3(0.0);
      vec3 behind = vec3(0.0);
      // Each light's color at full strength, for the patterns
      vec3 peak = vec3(0.0);
      vec3 wall = sqrt(albedo.rgb) * 0.92 * glass;
      vec3 passing = wall * wall;
      for (int i = 0; i < ${MAX_LIGHTS}; i++) {
        if (i >= lightCount) break;
        vec3 l;
        float falloff = 1.0;
        if (lightVec[i].w < 0.5) l = normalize(lightVec[i].xyz);
        else {
          vec3 to = lightVec[i].xyz - vPosition;
          float far = max(length(to), 1e-4);
          l = to / far;
          falloff = 4.0 / (1.0 + far * far);
        }
        float facing = dot(n, l);
        // A large light wraps a little way past the edge of its shadow
        float wrap = lightSize[i] * 0.25 + (shading == 4 ? 0.3 : 0.0);
        float diffuse = max((facing + wrap) / (1.0 + wrap), 0.0);
        float nl = max(facing, 0.0);
        vec3 h = normalize(l + v);
        // The highlight's width as it's always been: Shininess narrows it
        // on glossy materials more than on rough ones, and a larger light
        // makes it larger and softer
        float gm = 1.0 - mix(rough, 0.03, glass);
        float power = mix(4.0, 512.0, shininess * gm * gm) / (1.0 + lightSize[i] * 24.0);
        vec3 fresnel = f0 + (1.0 - f0) * pow(1.0 - max(dot(v, h), 0.0), 5.0);
        vec3 highlight;
        if (stylized) {
          // As bright at its peak as Specular says however wide Shininess
          // makes it, with no long faint tail washing strong colors out,
          // brightening a little at grazing angles rather than turning
          // the edges white. A large light spreads it wider and dimmer
          float peak = pow(max(dot(n, h), 0.0), power) / (1.0 + lightSize[i] * lightSize[i] * 12.0);
          highlight = vec3(peak * smoothstep(0.0, 0.2, nl) * (0.15 + 0.85 * gm) * (1.0 + 1.5 * pow(1.0 - max(dot(v, h), 0.0), 5.0))) * specular;
          highlight = mix(highlight, highlight * albedo.rgb, metal);
        } else {
          // As light really reflects: the same energy spread wider and
          // dimmer the rougher the surface or larger the light, and
          // stronger at grazing angles
          float a = clamp(roughness * roughness + lightSize[i] * 0.3, 0.002, 1.0);
          highlight = nl > 0.0 ? ggx(max(dot(n, h), 0.0), a) * smith(nl, nv, roughness) * fresnel / (4.0 * nv) * 3.14159265 : vec3(0.0);
        }
        float shade = 1.0;
        if (enhanced && facing + wrap > 0.0) {
          if (lightShadow[i] > 0.5) shade = shadowOf(i, ng, l);
          if (shade > 0.0 && !insidePass) shade *= contact(ng, l, lightVec[i].w < 0.5 ? 1e3 : length(lightVec[i].xyz - vPosition));
          shade = mix(1.0, shade, smoothstep(0.0, 0.35, dot(n, l)));
        }
        // Glass lets some light through, in its own color, rather than
        // casting a solid shadow
        vec3 c = lightCol[i] * falloff * (glass > 0.0 ? mix(passing, vec3(1.0), shade) : vec3(shade));
        lit += c * diffuse * (1.0 - fresnel * 0.5);
        // Clay lets light a little way in, so the edge of its shade glows
        // in its own color, deeper than the surface
        if (shading == 4) lit += lightCol[i] * falloff * albedo.rgb * 0.3 * smoothstep(-0.5, 0.1, facing) * (1.0 - smoothstep(0.1, 0.6, facing));
        shine += c * highlight;
        behind += lightCol[i] * falloff * max(-facing, 0.0);
        peak += lightCol[i] * falloff;
      }
      float ao = enhanced && !insidePass ? occlusion(n) : 1.0;
      vec3 aoColor = enhanced ? bounced(ao, albedo.rgb) : vec3(1.0);
      vec3 ambient = sky(n) * aoColor;
      float rim = pow(1.0 - nv, mix(8.0, 1.5, rimWidth));
      // Cel, halftone and sketch: the direct light drawn as a cartoon or a
      // print draws it, one even ambient light under it, taking the shadow
      // color, with hard highlights and rims. Cel steps the light in a few
      // flat bands; halftone draws the shade in dots and sketch in hatched
      // lines, finer than the image, so they're the same at any size
      bool cel = shading == 1 || shading == 3 || shading == 6;
      float level = dot(lit, vec3(0.2126, 0.7152, 0.0722));
      if (cel) {
        float top = dot(shine, vec3(0.3333));
        float edge = fwidth(top) + 1e-3;
        shine = shine / max(top, 1e-4) * smoothstep(0.35 - edge, 0.35 + edge, top) * min(top, 1.0);
        ambient = mix(ambientColor, sky(vec3(0.0, 1.0, 0.0)), 0.5) * mix(1.0, ao, 0.5);
        ambient *= mix(vec3(1.0), shadowColor * 1.6, shadowTint);
        float rimEdge = fwidth(rim) + 1e-3;
        rim = smoothstep(0.5 - rimEdge, 0.5 + rimEdge, rim);
      }
      if (shading == 1) {
        float scaled = level * bands;
        float soft = fwidth(scaled) * 0.75 + 1e-3;
        float banded = (floor(scaled) + smoothstep(0.5 - soft, 0.5 + soft, fract(scaled))) / bands;
        lit *= banded / max(level, 1e-4);
      } else if (shading == 3 || shading == 6) {
        float dark = 1.0 - clamp(level / max(dot(peak, vec3(0.2126, 0.7152, 0.0722)), 1e-4), 0.0, 1.0);
        float cell = max(pattern * screenSize.y, 3.0);
        vec2 at = gl_FragCoord.xy / cell;
        float ink = 0.0;
        if (shading == 3) {
          // Dots on a grid at 45°, larger the darker
          vec2 turned = vec2(at.x + at.y, at.y - at.x) * 0.70710678;
          float d = length(fract(turned) - 0.5) * 2.0;
          float r = sqrt(dark) * 1.45;
          float aa = fwidth(d) + 1e-3;
          ink = 1.0 - smoothstep(r - aa, r + aa, d);
        } else {
          // A layer of lines for each step darker, each at its own angle
          vec3 angles = vec3(0.785398, -0.785398, 0.0);
          vec3 from = vec3(0.2, 0.5, 0.78);
          for (int k = 0; k < 3; k++) {
            vec2 direction = vec2(cos(angles[k]), sin(angles[k]));
            float d = abs(fract(dot(at, direction) + float(k) * 0.33) - 0.5) * 2.0;
            float aa = fwidth(d) + 1e-3;
            float width = 0.28 * smoothstep(from[k], from[k] + 0.15, dark);
            ink = max(ink, 1.0 - smoothstep(width - aa, width + aa, d));
          }
        }
        lit = peak * (1.0 - ink);
      }
      // What the surface reflects of the surroundings, the sky and ground
      // the ambient light comes from, and less in its creases
      vec2 brdf = envBrdf(roughness, nv);
      vec3 reflectance = f0 * brdf.x + brdf.y;
      vec3 r = reflect(-v, n);
      float occluded = enhanced ? clamp(pow(nv + ao, exp2(-16.0 * roughness - 1.0)) - 1.0 + ao, 0.0, 1.0) : 1.0;
      vec3 reflected = cel ? vec3(0.0) : sky(r) * reflectance * occluded;
      // Stylized, mostly on glossy surfaces and toward their edges: spread
      // over a whole face it washes strong colors out
      if (stylized) reflected *= (1.0 - roughness) * (1.0 - roughness) * pow(1.0 - nv, 2.0) * 0.5 * min(specular * 2.5, 1.0);
      // The environment light: a bright stretch of the surroundings, as a
      // white backdrop behind the model or a softbox above it, seen in its
      // surface. Glossy surfaces reflect it most at grazing angles, so faces
      // turned to the camera stay dark and only the rims, bevels and curves
      // that turn toward it light up, blurrier the rougher they are
      vec3 bathed = vec3(0.0);
      if (dot(envColor, envColor) > 0.0) {
        float blur = envSoft + 0.03 + roughness * 0.4 * (1.0 - glass);
        float seen = smoothstep(envEdge - blur, envEdge + blur, dot(r, envDir));
        reflected += envColor * (cel ? step(0.5, seen) : seen) * reflectance * (0.4 + 0.6 * occluded);
        bathed = envColor * smoothstep(envEdge, envEdge + 0.6 + envSoft, dot(n, envDir)) * 0.35 * aoColor;
      }
      // Enhanced lets creases take a little of the direct light too, so
      // parts sit together rather than float, and keeps highlights out of
      // them
      if (enhanced) {
        lit *= mix(vec3(1.0), aoColor, 0.4);
        shine *= mix(1.0, ao, 0.6);
      }
      vec3 color = albedo.rgb * (1.0 - metal) * (ambient * (1.0 - reflectance) + lit + bathed)
        + shine
        + reflected
        + rimColor * rim * (0.35 + 0.65 * ao)
        + emissive;
      if (shading == 5) {
        // Warm and cool: the lit side toward the warm color and the side
        // turned away toward the cool one, as technical illustrations
        // shade, so the shape reads without dark shadows
        float k = clamp(level / max(dot(peak, vec3(0.2126, 0.7152, 0.0722)), 1e-4), 0.0, 1.0);
        vec3 cold = albedo.rgb * 0.45 + coolColor * 0.3;
        vec3 warm = albedo.rgb + warmColor * 0.18;
        color = mix(cold, warm, k) * mix(1.0, ao, 0.5) + shine + rimColor * rim + emissive;
      }
      float alpha = albedo.a;
      if (glass > 0.0) {
        // Glass: clear and smooth. Its surface reflects the lights and a
        // soft studio round it sharply, most at grazing angles; through it
        // shows what's behind, tinted deeper the thicker it is, the far
        // side's own walls and highlights bent a little as glass bends
        // them, and light from behind it glowing through
        float facingCamera = max(dot(n, v), 0.0);
        float fresnel = 0.04 + 0.96 * pow(1.0 - facingCamera, 5.0);
        vec3 r = reflect(-v, n);
        float studio = smoothstep(0.55, 0.62, dot(r, normalize(vec3(-0.35, 0.8, 0.45)))) * 1.3
          + smoothstep(0.82, 0.86, dot(r, normalize(vec3(0.85, 0.25, -0.45)))) * 0.9
          + smoothstep(-0.2, 0.9, r.y) * 0.12;
        vec3 surface = shine + reflected + (ambientColor + 0.4) * studio * fresnel + rimColor * rim * 0.5;
        if (insidePass) {
          // The far side, seen from within: its walls catch the light
          // only where it glances off them
          color = mix(color, albedo.rgb * (surface + behind * 0.25) + emissive, glass);
        } else {
          vec2 screen = gl_FragCoord.xy / screenSize;
          float far = texture(backDepth, screen).r;
          float thickness = 0.0;
          if (far < 1.0) {
            float z = far * 2.0 - 1.0;
            thickness = max(2.0 * clip.x * clip.y / (clip.y + clip.x - z * (clip.y - clip.x)) + vPosition.z, 0.0);
          }
          vec2 bend = n.xy * refraction * min(thickness, 0.6) * 0.12;
          vec4 inside = texture(insideMap, screen - bend);
          inside.rgb = inside.a > 0.0 ? pow(inside.rgb / inside.a, vec3(2.2)) * inside.a : vec3(0.0);
          vec3 through = exp(-thickness * glassDensity * 7.0 * (1.0 - albedo.rgb * 0.85));
          float clear = dot(through, vec3(0.3333));
          // What the glass takes from the light passing through it shows as
          // its color, deeper than the surface's, on any background
          vec3 light = ambient + lit * 0.6 + behind * 0.6;
          vec3 body = pow(albedo.rgb, vec3(1.6)) * (0.35 + 0.65 * light) * (1.0 - clear);
          float clearCovered = 1.0 - clear * (1.0 - 0.35 * inside.a);
          // Frost turns the body milky: lit as a surface is, so its shape
          // reads, brighter where it's thin and light gets through, and the
          // far side's walls fade behind it rather than showing as blurred
          // streaks. The coat over it stays clear, its reflections sharp
          float rounding = pow(1.0 - facingCamera, 2.0);
          vec3 milky = albedo.rgb * (ambient * 0.9 + lit + behind * 0.6) * (0.45 + 0.85 * clear) + albedo.rgb * rounding * 0.5 * (ambient + lit + behind);
          float milkyCovered = 0.82 + 0.18 * (1.0 - clear);
          vec3 inner = mix(body + inside.rgb * through, milky * milkyCovered + inside.rgb * through * 0.15, frost);
          vec3 premultiplied = surface + (1.0 - fresnel) * inner;
          float covered = clamp(fresnel + (1.0 - fresnel) * mix(clearCovered, milkyCovered, frost), 0.0, 1.0);
          color = mix(color, premultiplied / max(covered, 1e-3), glass);
          alpha = mix(alpha, covered * albedo.a, glass);
        }
      }
      color = pow(clamp(tonemap(max(color, 0.0) * EXPOSURE), 0.0, 1.0), vec3(1.0 / 2.2));
      // Unlit: the colors and textures as they were painted, lights aside
      if (shading == 2) color = pow(clamp(albedo.rgb + emissive, 0.0, 1.0), vec3(1.0 / 2.2));
      outColor = vec4(color * alpha, alpha);
    }`;
  // Depth only, for shadows and ambient occlusion, cut out where the part
  // is clear when `limit` is 0 or more
  const DEPTH_FRAGMENT = `#version 300 es
    precision mediump float;
    in vec2 vUv;
    in vec4 vColor;
    uniform sampler2D map;
    uniform bool textured;
    uniform float alpha;
    uniform float limit;
    void main() {
      if (limit < 0.0) return;
      float a = alpha * vColor.a;
      if (textured) a *= texture(map, vUv).a;
      if (a < limit) discard;
    }`;
  // The model's normals, facing the camera, and how near it is, for the
  // edge light
  const NORMAL_FRAGMENT = `#version 300 es
    precision highp float;
    in vec3 vPosition;
    in vec3 vNormal;
    uniform float far;
    out vec4 outColor;
    void main() {
      vec3 n = normalize(vNormal);
      if (!gl_FrontFacing && dot(n, normalize(-vPosition)) < 0.0) n = -n;
      outColor = vec4(n * 0.5 + 0.5, 1.0 - 0.95 * clamp(-vPosition.z / far, 0.0, 1.0));
    }`;
  // The edge light: bright only along the model's ridges, creases and
  // outline, where its normals turn sharply or it ends, not across its
  // faces, as a thin bright line round every edge
  const EDGE_FRAGMENT = `#version 300 es
    precision highp float;
    uniform sampler2D scene;
    uniform sampler2D normals;
    uniform float radius;
    uniform vec3 edgeColor;
    // Ink: a dark line round the outline and along the creases, drawn over
    // the model and a little past its edge, its color and strength
    uniform float inkRadius;
    uniform vec4 ink;
    out vec4 outColor;
    float edgeAt(ivec2 p, vec4 g, float radius, float crease) {
      ivec2 last = textureSize(normals, 0) - 1;
      vec3 n = g.rgb * 2.0 - 1.0;
      float edge = 0.0;
      for (int k = 0; k < 12; k++) {
        float angle = float(k) * 0.5235988;
        vec2 direction = vec2(cos(angle), sin(angle));
        for (int ring = 0; ring < 2; ring++) {
          float reach = ring == 0 ? radius : radius * 0.5;
          vec4 h = texelFetch(normals, clamp(p + ivec2(round(direction * reach)), ivec2(0), last), 0);
          float e = 1.0;
          if (h.a > 0.0) {
            vec3 m = h.rgb * 2.0 - 1.0;
            e = max(smoothstep(crease, crease * 6.0, 1.0 - dot(n, m)), smoothstep(0.004, 0.02, g.a - h.a));
          }
          edge = max(edge, e * (ring == 0 ? 0.7 : 1.0));
        }
      }
      return edge;
    }
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      vec4 c = texelFetch(scene, p, 0);
      vec4 g = texelFetch(normals, p, 0);
      if (g.a <= 0.0) {
        if (ink.a > 0.0) {
          ivec2 last = textureSize(normals, 0) - 1;
          float near = 0.0;
          for (int k = 0; k < 12; k++) {
            vec2 direction = vec2(cos(float(k) * 0.5235988), sin(float(k) * 0.5235988));
            for (int ring = 1; ring <= 2; ring++) {
              if (texelFetch(normals, clamp(p + ivec2(round(direction * inkRadius * float(ring) * 0.5)), ivec2(0), last), 0).a > 0.0) near = 1.0;
            }
          }
          float a = near * min(ink.a, 1.0);
          c = vec4(ink.rgb * a, a) + c * (1.0 - a);
        }
        outColor = c;
        return;
      }
      if (dot(edgeColor, edgeColor) > 0.0) c.rgb = min(c.rgb + edgeColor * edgeAt(p, g, radius, 0.05) * c.a, vec3(c.a));
      if (ink.a > 0.0) {
        float a = clamp(edgeAt(p, g, inkRadius, 0.12) * ink.a, 0.0, 1.0);
        c.rgb = mix(c.rgb, ink.rgb * c.a, a);
      }
      outColor = c;
    }`;
  // After the model's drawn: a triangle over the whole frame, for the glow
  // and for the image read back
  const POST_VERTEX = `#version 300 es
    out vec2 uv;
    void main() {
      vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
      uv = p;
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`;
  // Half the size, a 4 × 4 box each, keeping only what's bright the first
  // time
  const DOWN_FRAGMENT = `#version 300 es
    precision highp float;
    in vec2 uv;
    uniform sampler2D source;
    uniform vec2 texel;
    uniform float threshold;
    out vec4 outColor;
    void main() {
      vec4 c = 0.25 * (texture(source, uv - texel) + texture(source, uv + texel) + texture(source, uv + vec2(texel.x, -texel.y)) + texture(source, uv + vec2(-texel.x, texel.y)));
      if (threshold >= 0.0) {
        vec3 straight = c.rgb / max(c.a, 1e-4);
        c *= smoothstep(threshold, threshold + 0.25, max(straight.r, max(straight.g, straight.b)));
      }
      outColor = c;
    }`;
  // Twice the size, spread by a tent, added to the level above
  const UP_FRAGMENT = `#version 300 es
    precision highp float;
    in vec2 uv;
    uniform sampler2D source;
    uniform vec2 texel;
    out vec4 outColor;
    void main() {
      vec4 c = texture(source, uv) * 4.0;
      c += (texture(source, uv + vec2(texel.x, 0.0)) + texture(source, uv - vec2(texel.x, 0.0)) + texture(source, uv + vec2(0.0, texel.y)) + texture(source, uv - vec2(0.0, texel.y))) * 2.0;
      c += texture(source, uv + texel) + texture(source, uv - texel) + texture(source, uv + vec2(texel.x, -texel.y)) + texture(source, uv + vec2(-texel.x, texel.y));
      outColor = c / 16.0;
    }`;
  // The image as it's read back: each pixel the mean of the factor ×
  // factor drawn for it, with the glow, top row first and straight, as
  // ImageData takes them, so nothing's left to do to it after
  const COMPOSITE_FRAGMENT = `#version 300 es
    precision highp float;
    uniform sampler2D scene;
    uniform sampler2D bloom;
    uniform int factor;
    uniform float glow;
    uniform vec2 outSize;
    uniform int direct;
    out vec4 outColor;
    void main() {
      ivec2 o = ivec2(gl_FragCoord.xy);
      // Drawn to the page's canvas, bottom row first and premultiplied, as
      // it's shown without being read back
      int top = direct == 1 ? int(outSize.y) - 1 - o.y : o.y;
      int tall = textureSize(scene, 0).y;
      vec4 sum = vec4(0.0);
      for (int dy = 0; dy < 4; dy++) {
        if (dy >= factor) break;
        for (int dx = 0; dx < 4; dx++) {
          if (dx >= factor) break;
          sum += texelFetch(scene, ivec2(o.x * factor + dx, tall - 1 - (top * factor + dy)), 0);
        }
      }
      sum /= float(factor * factor);
      if (glow > 0.0) {
        vec2 at = vec2((float(o.x) + 0.5) / outSize.x, 1.0 - (float(top) + 0.5) / outSize.y);
        sum = min(sum + texture(bloom, at) * glow, vec4(1.0));
        sum.rgb = min(sum.rgb, vec3(sum.a));
      }
      outColor = direct == 1 ? sum : sum.a > 0.0 ? vec4(sum.rgb / sum.a, sum.a) : vec4(0.0);
    }`;

  // How large the model is drawn in its layer, 1 filling it. With `fit`,
  // the layer's resized to the scale instead, once the image's made
  const fitGrowth = (settings) => (settings.fit ? settings.scale / (settings.fitScale || 100) : 1);
  const renderScale = (settings) => settings.scale / (settings.fit ? settings.scale : settings.fitScale || 100);

  // Where a sun's light comes from, from its angle and elevation
  const sunDirection = ({ azimuth, elevation }) => {
    const [a, e] = [(azimuth * Math.PI) / 180, (elevation * Math.PI) / 180];
    return [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
  };
  const lookAt = (eye, target, up) => {
    const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const norm = (a) => {
      const length = Math.hypot(...a) || 1;
      return a.map((value) => value / length);
    };
    const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const z = norm(sub3(eye, target));
    let x = cross3(up, z);
    if (Math.hypot(...x) < 1e-6) x = cross3([1, 0, 0], z);
    x = norm(x);
    const y = cross3(z, x);
    const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot3(x, eye), -dot3(y, eye), -dot3(z, eye), 1]);
  };
  const orthographic = (half, near, far) => {
    const m = identity();
    m[0] = 1 / half;
    m[5] = 1 / half;
    m[10] = -2 / (far - near);
    m[14] = -(far + near) / (far - near);
    return m;
  };
  const ALPHA_MODES = ["off", "cutout", "blend"];

  const renderer = (() => {
    let canvas = null;
    let gl = null;
    let program = null;
    let depthProgram = null;
    let depthAt = null;
    let at = null;
    // The lights' shadow maps, tiles of one atlas read through two samplers,
    // one comparing for the shadow and one as it is to find what casts it;
    // the depth drawn for ambient occlusion; the textures bound in their
    // place when they're not used; and the glow's and the read back image's
    // programs
    let atlas = null;
    let samplers = null;
    let blank = null;
    let post = null;
    let empty = null;
    let gpu = new WeakMap();
    const uploaded = new Set();

    const start = () => {
      if (gl && !gl.isContextLost()) return true;
      gpu = new WeakMap();
      uploaded.clear();
      // Older WebKit can have OffscreenCanvas without WebGL on it
      const options = { antialias: false, depth: false };
      canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1) : null;
      gl = canvas?.getContext("webgl2", options) ?? null;
      if (!gl) {
        canvas = document.createElement("canvas");
        gl = canvas.getContext("webgl2", options);
      }
      if (!gl) return false;
      directOk = null;
      const shader = (type, source) => {
        const each = gl.createShader(type);
        gl.shaderSource(each, source);
        gl.compileShader(each);
        return each;
      };
      const link = (fragment, vertex = VERTEX) => {
        const made = gl.createProgram();
        gl.attachShader(made, shader(gl.VERTEX_SHADER, vertex));
        gl.attachShader(made, shader(gl.FRAGMENT_SHADER, fragment));
        gl.bindAttribLocation(made, 0, "position");
        gl.bindAttribLocation(made, 1, "normal");
        gl.bindAttribLocation(made, 2, "uv");
        gl.bindAttribLocation(made, 3, "color");
        gl.linkProgram(made);
        if (!gl.getProgramParameter(made, gl.LINK_STATUS)) {
          console.warn("Ligma 3D:", gl.getProgramInfoLog(made));
          return null;
        }
        const locations = {};
        for (let i = 0; i < gl.getProgramParameter(made, gl.ACTIVE_UNIFORMS); i++) {
          const { name } = gl.getActiveUniform(made, i);
          locations[name.replace(/\[0\]$/, "")] = gl.getUniformLocation(made, name);
        }
        return [made, locations];
      };
      const main = link(FRAGMENT);
      const depth = link(DEPTH_FRAGMENT);
      const down = link(DOWN_FRAGMENT, POST_VERTEX);
      const up = link(UP_FRAGMENT, POST_VERTEX);
      const composite = link(COMPOSITE_FRAGMENT, POST_VERTEX);
      const normal = link(NORMAL_FRAGMENT);
      const edge = link(EDGE_FRAGMENT, POST_VERTEX);
      if (!main || !depth || !down || !up || !composite || !normal || !edge) {
        gl = null;
        return false;
      }
      [program, at] = main;
      [depthProgram, depthAt] = depth;
      post = { down, up, composite, normal, edge };
      atlas = null;
      frames.clear();
      gl.activeTexture(gl.TEXTURE0);
      // Samplers of different kinds can't share a unit, so each has its own:
      // 0 the model's texture, 1 and 2 the shadow atlas, 3 the camera's depth
      gl.useProgram(program);
      gl.uniform1i(at.map, 0);
      gl.uniform1i(at.shadowAtlas, 1);
      gl.uniform1i(at.shadowDepth, 2);
      gl.uniform1i(at.depthMap, 3);
      gl.uniform1i(at.insideMap, 5);
      gl.uniform1i(at.backDepth, 6);
      const sampler = (filter, compare) => {
        const made = gl.createSampler();
        gl.samplerParameteri(made, gl.TEXTURE_MIN_FILTER, filter);
        gl.samplerParameteri(made, gl.TEXTURE_MAG_FILTER, filter);
        gl.samplerParameteri(made, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.samplerParameteri(made, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (compare) {
          gl.samplerParameteri(made, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
          gl.samplerParameteri(made, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
        }
        return made;
      };
      samplers = { compare: sampler(gl.LINEAR, true), raw: sampler(gl.NEAREST, false) };
      gl.bindSampler(1, samplers.compare);
      gl.bindSampler(2, samplers.raw);
      for (const [made] of [down, up]) {
        gl.useProgram(made);
        gl.uniform1i(gl.getUniformLocation(made, "source"), 0);
      }
      gl.useProgram(composite[0]);
      gl.uniform1i(composite[1].scene, 0);
      gl.uniform1i(composite[1].bloom, 4);
      gl.useProgram(edge[0]);
      gl.uniform1i(edge[1].scene, 0);
      gl.uniform1i(edge[1].normals, 4);
      empty = gl.createVertexArray();
      blank = { shadow: depthTexture(1, false), depth: depthTexture(1, false), color: colorTarget(1, 1).texture };
      return true;
    };

    // A depth texture `size` pixels square, compared for shadows or read as
    // it is
    const depthTexture = (size, compare) => {
      gl.activeTexture(gl.TEXTURE0);
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, Array.isArray(size) ? size[1] : size);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, compare ? gl.LINEAR : gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, compare ? gl.LINEAR : gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (compare) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
      }
      return texture;
    };
    // A framebuffer drawing depth into a new texture
    const depthTarget = (width, height, compare) => {
      gl.activeTexture(gl.TEXTURE0);
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, compare ? gl.LINEAR : gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, compare ? gl.LINEAR : gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (compare) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
      }
      const framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { texture, framebuffer, width, height };
    };
    const freeDepthTarget = (target) => {
      if (!target) return;
      gl.deleteTexture(target.texture);
      gl.deleteFramebuffer(target.framebuffer);
    };
    // Draws the model's depth with `projection`, from view space
    // `cut` gives a part's texture, alpha and cutoff when it's cut out
    // `rect`, the part of it drawn in, all of it without
    const drawDepth = (parts, target, projection, model, distance, turn, cut, rect = [0, 0, target.width, target.height]) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.viewport(...rect);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(...rect);
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.disable(gl.SCISSOR_TEST);
      gl.useProgram(depthProgram);
      gl.uniformMatrix4fv(depthAt.model, false, model);
      gl.uniformMatrix4fv(depthAt.projection, false, projection);
      if (depthAt.turn) gl.uniformMatrix3fv(depthAt.turn, false, turn);
      gl.uniform1f(depthAt.distance, distance);
      setShape(depthAt);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      // Every part binds its own texture or none, as the target's own
      // texture may still be bound here from when it was made
      gl.activeTexture(gl.TEXTURE0);
      // A shell turned inside out shows only at the model's edge, so it
      // casts no shadow, where it would shade everything inside it
      for (const part of parts) {
        const each = cut(part);
        if (each === false || part.shell) continue;
        const [texture, alpha, limit] = each ?? [null, 1, -1];
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(depthAt.textured, texture ? 1 : 0);
        gl.uniform1f(depthAt.alpha, alpha);
        gl.uniform1f(depthAt.limit, limit);
        gl.bindVertexArray(part.vao);
        if (!part.uvs) gl.vertexAttrib2f(2, 0, 0);
        if (!part.colors) gl.vertexAttrib4f(3, 1, 1, 1, 1);
        gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
      }
      gl.bindVertexArray(null);
    };

    // The texture's clear texels take the color of the nearest opaque one,
    // a few texels out, so filtering at an island's edge doesn't pull in the
    // black most tools leave there. Its alpha stays as it was
    const bleed = (source) => {
      const { width, height } = source;
      if (!width || !height || width * height > 4096 * 4096) return source;
      const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(source, 0, 0);
      const image = context.getImageData(0, 0, width, height);
      const data = image.data;
      let edge = [];
      for (let i = 0; i < width * height; i++) if (data[i * 4 + 3] === 0) edge.push(i);
      if (!edge.length) return source;
      const filled = new Uint8Array(width * height);
      for (let i = 0; i < width * height; i++) filled[i] = data[i * 4 + 3] > 0 ? 1 : 0;
      for (let pass = 0; pass < 8 && edge.length; pass++) {
        const next = [];
        const done = [];
        for (const i of edge) {
          const x = i % width;
          let [r, g, b, n] = [0, 0, 0, 0];
          for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
            if (j < 0 || j >= width * height || !filled[j]) continue;
            r += data[j * 4];
            g += data[j * 4 + 1];
            b += data[j * 4 + 2];
            n++;
          }
          if (!n) {
            next.push(i);
            continue;
          }
          data[i * 4] = r / n;
          data[i * 4 + 1] = g / n;
          data[i * 4 + 2] = b / n;
          done.push(i);
        }
        for (const i of done) filled[i] = 1;
        edge = next;
      }
      return image;
    };
    const makeTexture = (source) => {
      source = bleed(source);
      gl.activeTexture(gl.TEXTURE0);
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return texture;
    };
    // The texture picked for the model, for meshes without their own
    // The textures picked for the model, by the image, made once
    const pickedTextures = (scene, entry) => {
      entry.picked ??= new Map();
      const sources = new Set([...scene.picked.values()].map(({ bitmap: image }) => image));
      for (const [source, texture] of entry.picked) {
        if (sources.has(source)) continue;
        gl.deleteTexture(texture);
        entry.picked.delete(source);
      }
      for (const source of sources) if (!entry.picked.has(source)) entry.picked.set(source, makeTexture(source));
      return entry.picked;
    };

    const upload = (scene, smooth, dense) => {
      const kind = `${smooth}/${dense}`;
      if (gpu.has(scene) && gpu.get(scene).kind === kind) return gpu.get(scene);
      forget(scene);
      const textures = new Map();
      // Cut finer, for clay's lumps, as many times as keeps the whole
      // within DENSE_TRIANGLES, kept on the scene once made
      const triangles = scene.meshes.reduce((sum, each) => sum + each.indices.length / 3, 0);
      const levels = dense ? clamp(Math.floor(Math.log(DENSE_TRIANGLES / Math.max(triangles, 1)) / Math.log(4)), 0, 3) : 0;
      const parts = scene.meshes.map((each) => {
        let { positions, normals, uvs, colors, indices } = each;
        const { smoothed, projected, material: look, shell } = each;
        const dynamic = !!each.anim && !dense;
        if (smooth && smoothed && !dynamic) normals = smoothed;
        if (dense) {
          each.dense ??= new Map();
          const key = `${smooth}/${levels}`;
          if (!each.dense.has(key)) each.dense.set(key, subdivide(each, normals, levels));
          ({ positions, normals, uvs, colors, indices } = each.dense.get(key));
        }
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        const buffers = [];
        const attribute = (slot, data, size, usage = gl.STATIC_DRAW) => {
          const buffer = gl.createBuffer();
          buffers.push(buffer);
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          gl.bufferData(gl.ARRAY_BUFFER, data, usage);
          gl.enableVertexAttribArray(slot);
          gl.vertexAttribPointer(slot, size, gl.FLOAT, false, 0, 0);
          return buffer;
        };
        const posBuf = attribute(0, positions, 3, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
        const normBuf = attribute(1, normals, 3, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
        if (uvs) attribute(2, uvs, 2);
        if (colors) attribute(3, colors, 4);
        const index = gl.createBuffer();
        buffers.push(index);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        let texture = null;
        if (look.texture) {
          texture = textures.get(look.texture);
          if (!texture) {
            texture = makeTexture(look.texture);
            textures.set(look.texture, texture);
          }
        }
        const low = [Infinity, Infinity, Infinity];
        const high = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < positions.length; i++) {
          low[i % 3] = Math.min(low[i % 3], positions[i]);
          high[i % 3] = Math.max(high[i % 3], positions[i]);
        }
        const middle = positions.length ? low.map((value, axis) => (value + high[axis]) / 2) : [0, 0, 0];
        return { vao, buffers, posBuf: dynamic ? posBuf : null, normBuf: dynamic ? normBuf : null, mesh: each, count: indices.length, uvs: !!uvs, colors: !!colors, texture: uvs && !projected ? texture : null, look, shell: !!shell, middle };
      });
      const entry = { parts, textures: [...textures.values()], kind, poseRevision: scene.poseRevision ?? 0 };
      gpu.set(scene, entry);
      uploaded.add(scene);
      return entry;
    };

    const forget = (scene) => {
      const entry = gl && gpu.get(scene);
      if (!entry) return;
      for (const part of entry.parts) {
        gl.deleteVertexArray(part.vao);
        for (const buffer of part.buffers) gl.deleteBuffer(buffer);
      }
      for (const texture of entry.textures) gl.deleteTexture(texture);
      for (const texture of entry.picked?.values() ?? []) gl.deleteTexture(texture);
      gpu.delete(scene);
      uploaded.delete(scene);
    };

    // Drawn into framebuffers of Ligma's own, multisampled, resolved into a
    // texture, glowed and averaged down on the GPU, and read back, as some
    // GPUs give the page's canvas no alpha and its empty pixels come out
    // black
    // What a size of image is drawn in, the last few sizes kept: the
    // preview and the canvas are drawn turn about while something moves,
    // and making them again each time is slow and can leave a frame blank
    const frames = new Map();
    // Clay's lumps, set for each program that draws the model
    const shape = { displace: 0, bounds: [0, 0, 0, 1] };
    const setShape = (locations) => {
      if (locations.displace) gl.uniform1f(locations.displace, shape.displace);
      if (locations.bounds) gl.uniform4f(locations.bounds, ...shape.bounds);
    };
    const colorTarget = (width, height, format = gl.RGBA8) => {
      gl.activeTexture(gl.TEXTURE0);
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { gl, texture, framebuffer, width, height };
    };
    const freeColorTarget = (each) => {
      if (each?.gl !== gl) return;
      gl.deleteTexture(each.texture);
      gl.deleteFramebuffer(each.framebuffer);
    };
    const freeFrame = (frame) => {
      if (frame.gl !== gl) return;
      for (const buffer of [frame.color, frame.depth]) gl.deleteRenderbuffer(buffer);
      gl.deleteFramebuffer(frame.drawn);
      for (const each of [frame.scene, frame.lit, frame.output, frame.inside?.color, ...frame.levels]) freeColorTarget(each);
      if (frame.normals) {
        freeColorTarget(frame.normals);
        gl.deleteRenderbuffer(frame.normals.depth);
      }
      if (frame.inside) gl.deleteTexture(frame.inside.depth);
      freeDepthTarget(frame.prepass);
    };
    const dropTarget = (frame) => {
      frames.delete(`${frame.width}x${frame.height}`);
      freeFrame(frame);
    };
    // Whether the GPU ran out of memory or lost the context since last asked
    const outOfMemory = () => {
      let out = gl.isContextLost();
      for (let i = 0; i < 16; i++) {
        const error = gl.getError();
        if (error === gl.NO_ERROR) break;
        if (error === gl.OUT_OF_MEMORY || error === gl.CONTEXT_LOST_WEBGL) out = true;
      }
      return out;
    };
    // Whether a frame's buffers were made, as a large one can run the GPU
    // out of memory. Checked once, when it's new
    const usable = (frame) => {
      if (frame.usable) return true;
      const complete = [frame.drawn, frame.scene.framebuffer].every((framebuffer) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      });
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      frame.usable = !outOfMemory() && complete;
      return frame.usable;
    };
    const targetFor = (width, height) => {
      const key = `${width}x${height}`;
      const kept = frames.get(key);
      if (kept?.gl === gl) {
        frames.delete(key);
        frames.set(key, kept);
        return kept;
      }
      // Earlier errors aren't taken for this frame's
      outOfMemory();
      const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
      const storage = (format) => {
        const buffer = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
        return buffer;
      };
      const [color, depth] = [storage(gl.RGBA8), storage(gl.DEPTH_COMPONENT24)];
      const drawn = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, drawn);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const frame = { gl, width, height, color, depth, drawn, scene: colorTarget(width, height), levels: [] };
      frames.set(key, frame);
      // Large and small sizes kept apart, so the preview, the canvas while
      // moving and the presets don't push out the full-size image made on
      // each change, which takes most of a second to make again
      const large = (each) => each.width * each.height > 1 << 20;
      for (const [limit, kind] of [[2, true], [6, false]]) {
        const same = [...frames].filter(([, each]) => large(each) === kind);
        for (const [oldest, dropped] of same.slice(0, Math.max(0, same.length - limit))) {
          frames.delete(oldest);
          freeFrame(dropped);
        }
      }
      return frame;
    };
    // Glass's far side: its color, and its depth as a texture to read
    const insideOf = (frame) => {
      if (frame.inside) return frame.inside;
      const { width, height } = frame;
      const color = colorTarget(width, height);
      const depth = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, depth);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, width, height);
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
      gl.bindFramebuffer(gl.FRAMEBUFFER, color.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      frame.inside = { color, depth };
      return frame.inside;
    };
    // The image read back, at its own size when it's drawn larger
    const outputOf = (frame, width, height) => {
      if (frame.output?.width === width && frame.output.height === height) return frame.output;
      freeColorTarget(frame.output);
      frame.output = colorTarget(width, height);
      return frame.output;
    };

    // The glow: what's bright, halved again and again, then each level
    // spread and added back up into the largest, so it reaches as far as
    // the smallest. Returns the texture, or null without
    const drawGlow = (frame, scene, count) => {
      let levels = frame.levels;
      const sizes = [];
      let [w, h] = [scene.width, scene.height];
      while (sizes.length < count && w > 2 && h > 2) {
        [w, h] = [Math.max(1, w >> 1), Math.max(1, h >> 1)];
        sizes.push([w, h]);
      }
      if (!sizes.length) return null;
      if (levels.length !== sizes.length || levels.some((level, i) => level.width !== sizes[i][0] || level.height !== sizes[i][1])) {
        for (const level of levels) freeColorTarget(level);
        levels = frame.levels = sizes.map(([width, height]) => colorTarget(width, height));
      }
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(empty);
      gl.activeTexture(gl.TEXTURE0);
      const [down, downAt] = post.down;
      gl.useProgram(down);
      let source = scene;
      levels.forEach((level, i) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, level.framebuffer);
        gl.viewport(0, 0, level.width, level.height);
        gl.bindTexture(gl.TEXTURE_2D, source.texture);
        gl.uniform2f(downAt.texel, 1 / source.width, 1 / source.height);
        gl.uniform1f(downAt.threshold, i === 0 ? 0.72 : -1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        source = level;
      });
      const [up, upAt] = post.up;
      gl.useProgram(up);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      for (let i = levels.length - 1; i > 0; i--) {
        const [into, from] = [levels[i - 1], levels[i]];
        gl.bindFramebuffer(gl.FRAMEBUFFER, into.framebuffer);
        gl.viewport(0, 0, into.width, into.height);
        gl.bindTexture(gl.TEXTURE_2D, from.texture);
        gl.uniform2f(upAt.texel, 1 / from.width, 1 / from.height);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
      return levels[0];
    };

    // The shadow atlas, a tile a light, `tile` pixels square. Kept as long
    // as the model and lights cast the same shadows, so a color or a
    // strength changing doesn't draw them again
    const atlasFor = (count, tile) => {
      const columns = Math.min(count, 4);
      const rows = Math.ceil(count / 4);
      const largest = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      tile = Math.min(tile, Math.floor(largest / columns), Math.floor(largest / rows));
      if (atlas?.gl === gl && atlas.columns === columns && atlas.rows === rows && atlas.tile === tile) return atlas;
      if (atlas?.gl === gl) freeDepthTarget(atlas);
      atlas = { ...depthTarget(columns * tile, rows * tile, false), gl, columns, rows, tile, key: "" };
      return atlas;
    };


    // Draws `scene` as `settings` say, `width` by `height` pixels, and
    // returns the pixels as ImageData, or null without WebGL 2
    // `supersample` draws it that many times larger and scales it down,
    // for the image the layer keeps: bevels thinner than a pixel come out
    // as faint lines rather than broken dashes
    // `options.quick`, drawn quicker while something's moving
    const draw = (scene, settings, width, height, supersample = 1, options = {}) => {
      if (!start()) return null;
      width = Math.max(1, Math.round(width));
      height = Math.max(1, Math.round(height));
      const limit = Math.min(8192, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE));
      let factor = Math.max(1, Math.min(supersample, 4, Math.floor(limit / Math.max(width, height))));
      let frame = targetFor(width * factor, height * factor);
      if (!usable(frame) && factor > 1) {
        dropTarget(frame);
        factor = 1;
        frame = targetFor(width, height);
      }
      if (!usable(frame)) {
        dropTarget(frame);
        return null;
      }
      const { drawn } = frame;
      const [inner, innerHeight] = [width * factor, height * factor];
      gl.activeTexture(gl.TEXTURE0);

      const aspect = width / height;
      const fov = (clamp(settings.fov, 5, 120) * Math.PI) / 180;
      // Far enough back for the model's sphere to fit across the narrower
      // side at any angle
      const narrow = aspect < 1 ? 2 * Math.atan(Math.tan(fov / 2) * aspect) : fov;
      const distance = 1.04 / Math.sin(narrow / 2);
      const size = clamp(renderScale(settings), 0.01, 10);
      const turn = multiply(rotation("z", settings.rz), multiply(rotation("x", settings.rx), rotation("y", settings.ry)));
      const pan = settings.cameraView?.target;
      const panOffset = Array.isArray(pan) && pan.length === 3 && pan.every(Number.isFinite) && (pan[0] || pan[1] || pan[2])
        ? translation(-pan[0], -pan[1], -pan[2])
        : null;
      const fit = multiply(scaling(1 / scene.radius), translation(-scene.center[0], -scene.center[1], -scene.center[2]));
      const centered = panOffset ? multiply(panOffset, fit) : fit;
      const model = multiply(scaling(size), multiply(turn, centered));
      const near = Math.max(0.01, distance - size * 1.2);
      const clipNear = Math.min(near, distance * 0.5);
      const clipFar = distance + size * 1.2 + 1;
      const projection = perspective(fov, aspect, clipNear, clipFar);
      const turn3 = new Float32Array([turn[0], turn[1], turn[2], turn[4], turn[5], turn[6], turn[8], turn[9], turn[10]]);
      if (scene.rig) poseScene(scene, settings.animation ?? -1, settings.animTime ?? 0);
      // Clay with lumps moves its surface, on a finer mesh
      const animated = !!scene.rig && (settings.animation ?? -1) >= 0;
      const lumpy = !animated && settings.shading === "clay" && (settings.clayLumps ?? DEFAULTS.clayLumps) > 0;
      const entry = upload(scene, settings.smooth !== false, lumpy);
      if (scene.rig && entry.poseRevision !== (scene.poseRevision ?? 0)) {
        for (const part of entry.parts) {
          if (!part.posBuf || !part.normBuf) continue;
          gl.bindBuffer(gl.ARRAY_BUFFER, part.posBuf);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.mesh.positions);
          gl.bindBuffer(gl.ARRAY_BUFFER, part.normBuf);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.mesh.normals);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        entry.poseRevision = scene.poseRevision ?? 0;
      }
      shape.displace = lumpy ? (clamp(settings.clayLumps ?? DEFAULTS.clayLumps, 0, 200) / 100) * 0.05 : 0;
      shape.bounds = [...scene.center, scene.radius || 1];
      const { parts } = entry;
      const enhanced = settings.quality === "enhanced";
      const alphaMode = ALPHA_MODES.indexOf(settings.alpha) < 0 ? 1 : ALPHA_MODES.indexOf(settings.alpha);
      const bare = new Set(settings.bare ?? []);
      const picked = pickedTextures(scene, entry);
      // A part's texture and color. A texture picked for its material takes
      // the place of its own, and shows as it is rather than tinted by the
      // material's color
      const surfaceOf = (part) => {
        const { look } = part;
        const chosen = part.uvs ? (scene.picked.get(look.name) ?? scene.picked.get("*")) : null;
        const texture = chosen ? picked.get(chosen.bitmap) : bare.has(textureKey(scene, look)) ? null : part.texture;
        // A glTF's opaque material ignores its textures' alpha, unless a
        // texture's been picked for it
        const mode = look.opaque && !chosen && alphaMode === 1 ? 0 : alphaMode;
        return { texture, base: chosen ? [1, 1, 1, look.color[3]] : look.color, mode };
      };
      // Drawn over the solid parts, see-through: a blended material, or
      // with Blend, any part that may have a texture
      const blendedOf = (part) => alphaMode !== 0 && (part.look.blend || (alphaMode === 2 && (part.texture || scene.picked.size > 0) && part.uvs));
      // Where a part's cut out as the shader cuts it, for the depth drawn
      // for shadows and ambient occlusion: its texture, alpha and the alpha
      // it's clear below, null when it's drawn whole, or false when it's
      // blended and casts none. Transparency Off draws blended parts solid.
      // A part blended for its texture casts where the texture mostly is,
      // as Cut out draws it, rather than its whole shape
      const cuts = new Map(
        parts.map((part) => {
          const blended = blendedOf(part);
          if (blended && part.look.blend) return [part, false];
          const { texture, base, mode } = surfaceOf(part);
          const { cutoff } = part.look;
          const limit = mode === 0 ? -1 : cutoff >= 0 ? cutoff : (mode === 1 || blended) && texture ? 0.5 : -1;
          return [part, limit < 0 ? null : [texture, base[3], limit]];
        }),
      );
      const cutOf = (part) => cuts.get(part);
      const sameCuts = (kept) =>
        kept?.size === cuts.size && [...cuts].every(([part, each]) => {
          const other = kept.get(part);
          return each === other || (!!each && !!other && each.every((value, i) => value === other[i]));
        });

      // The lights, in view space. The model's middle is `distance` in
      // front of the camera; points are placed from it, in model sizes
      const middle = [0, 0, -distance];
      const lights = (settings.lights ?? []).filter((light) => light.on !== false).slice(0, MAX_LIGHTS);
      const vectors = new Float32Array(MAX_LIGHTS * 4);
      const colors = new Float32Array(MAX_LIGHTS * 3);
      const sizes = new Float32Array(MAX_LIGHTS);
      const matrices = new Float32Array(MAX_LIGHTS * 16);
      const shadowed = new Float32Array(MAX_LIGHTS);
      const tiles = new Float32Array(MAX_LIGHTS * 4);
      const clips = new Float32Array(MAX_LIGHTS * 4);
      const biases = new Float32Array(MAX_LIGHTS);
      const reach = size * 1.05;
      const soft = clamp(settings.softness ?? DEFAULTS.softness, 0, 100) / 100;
      // Each light's view for its shadow map, set out before drawing any
      const casts = [];
      lights.forEach((light, i) => {
        const color = hexToLinear(light.color).map((value) => (value * light.intensity) / 100);
        colors.set(color, i * 3);
        const lightSize = clamp(light.size, 0, 100) / 100;
        sizes[i] = lightSize;
        if (light.type === "point") {
          const at3 = [middle[0] + light.position[0], middle[1] + light.position[1], middle[2] + light.position[2]];
          vectors.set([...at3, 1], i * 4);
          const far = Math.hypot(...light.position);
          if (enhanced && far > reach * 1.02) {
            const spread = Math.min(2.9, 2 * Math.asin(Math.min(1, reach / far)) * 1.15);
            const [lightNear, lightFar] = [Math.max(0.01, far - reach * 1.1), far + reach * 1.1];
            // How wide the bulb is, in model sizes
            const radius = (0.02 + lightSize * 0.6 + soft * 0.3) * size;
            const half = Math.tan(spread / 2);
            casts.push({ i, eye: at3, projection: perspective(spread, 1, lightNear, lightFar), clip: [lightNear, lightFar, 1, radius / (2 * half)], texel: (2 * far * half) });
          }
        } else {
          const direction = sunDirection(light);
          vectors.set([...direction, 0], i * 4);
          // How wide the sun looks, as the tangent of half its angle
          if (enhanced) {
            // How wide the sun looks, as the tangent of its angle
            const angle = 0.01 + lightSize * 0.35 + soft * 0.22;
            casts.push({ i, eye: middle.map((value, axis) => value + direction[axis] * reach * 3), projection: orthographic(reach, reach * 1.8, reach * 4.2), clip: [reach * 1.8, reach * 4.2, 0, angle / (2 * reach)], texel: 2 * reach });
          }
        }
      });
      if (casts.length) {
        const sheet = atlasFor(casts.length, supersample > 1 ? 2048 : 1024);
        const key = JSON.stringify([scene.poseRevision ?? 0, Array.from(model, (value) => +value.toFixed(5)), +distance.toFixed(5), +shape.displace.toFixed(5), casts.map(({ eye, projection: p }) => [eye.map((value) => +value.toFixed(5)), Array.from(p, (value) => +value.toFixed(5))])]);
        // The parts change with the scene and with clay's finer mesh
        const fresh = sheet.key !== key || sheet.parts !== parts || !sameCuts(sheet.cuts);
        casts.forEach(({ i, eye, projection: lightProjection, clip, texel }, k) => {
          const [column, row] = [k % sheet.columns, Math.floor(k / sheet.columns)];
          const matrix = multiply(lightProjection, lookAt(eye, middle, [0, 1, 0]));
          if (fresh) drawDepth(parts, sheet, matrix, model, distance, turn3, cutOf, [column * sheet.tile, row * sheet.tile, sheet.tile, sheet.tile]);
          matrices.set(matrix, i * 16);
          tiles.set([(column * sheet.tile) / sheet.width, (row * sheet.tile) / sheet.height, sheet.tile / sheet.width, sheet.tile / sheet.height], i * 4);
          clips.set(clip, i * 4);
          biases[i] = (texel / sheet.tile) * 1.2;
          shadowed[i] = 1;
        });
        sheet.key = key;
        sheet.parts = parts;
        sheet.cuts = cuts;
      }
      // The depth the camera sees, for ambient occlusion
      if (enhanced) {
        frame.prepass ??= depthTarget(inner, innerHeight, false);
        drawDepth(parts, frame.prepass, projection, model, distance, turn3, cutOf);
      }
      gl.useProgram(program);
      gl.uniformMatrix4fv(at.model, false, model);
      gl.uniformMatrix4fv(at.projection, false, projection);
      gl.uniformMatrix3fv(at.turn, false, turn3);
      gl.uniform1f(at.distance, distance);
      setShape(at);
      gl.uniform1i(at.lightCount, lights.length);
      gl.uniform4fv(at.lightVec, vectors);
      gl.uniform3fv(at.lightCol, colors);
      gl.uniform1fv(at.lightSize, sizes);
      gl.uniformMatrix4fv(at.lightMatrix, false, matrices);
      gl.uniform1fv(at.lightShadow, shadowed);
      gl.uniform4fv(at.lightTile, tiles);
      gl.uniform4fv(at.lightClip, clips);
      gl.uniform1fv(at.lightBias, biases);
      gl.uniform1f(at.shadowTexel, casts.length ? 1 / atlas.tile : 1);
      for (const unit of [1, 2]) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, casts.length ? atlas.texture : blank.shadow);
      }
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, enhanced ? frame.prepass.texture : blank.depth);
      gl.uniform1i(at.enhanced, enhanced ? 1 : 0);
      gl.uniform1i(at.quick, options.quick ? 1 : 0);
      gl.uniform2f(at.screenSize, inner, innerHeight);
      gl.uniform2f(at.clip, clipNear, clipFar);
      gl.uniform1f(at.aoRadius, size * 0.14);
      gl.uniform3fv(at.ambientColor, hexToLinear(settings.ambientColor).map((value) => (value * settings.ambient) / 100));
      gl.uniform3fv(at.rimColor, hexToLinear(settings.rimColor).map((value) => (value * settings.rim) / 100));
      gl.uniform1f(at.rimWidth, clamp(settings.rimWidth, 0, 100) / 100);
      gl.uniform1f(at.specular, settings.specular / 100);
      gl.uniform1f(at.shininess, settings.shininess / 100);
      gl.uniform1f(at.plain, clamp(settings.plain ?? 0, 0, 100) / 100);
      gl.uniform3fv(at.plainColor, hexToLinear(settings.plainColor ?? DEFAULTS.plainColor));
      gl.uniform1i(at.stylized, settings.highlights === "stylized" ? 1 : 0);
      gl.uniform1i(at.shading, SHADINGS.indexOf(settings.shading) > 0 ? SHADINGS.indexOf(settings.shading) : 0);
      const rgb = (hex, by = 1) => [1, 3, 5].map((at) => (parseInt(hex.slice(at, at + 2), 16) / 255) ** 2.2 * by);
      gl.uniform3fv(at.shadowColor, rgb(settings.shadowColor ?? DEFAULTS.shadowColor));
      gl.uniform1f(at.shadowTint, clamp(settings.shadowTint ?? 0, 0, 100) / 100);
      gl.uniform1f(at.pattern, 0.002 + (clamp(settings.pattern ?? DEFAULTS.pattern, 0, 100) / 100) * 0.03);
      gl.uniform1f(at.clayGloss, clamp(settings.clayGloss ?? DEFAULTS.clayGloss, 0, 100) / 100);
      gl.uniform1f(at.clayLumps, clamp(settings.clayLumps ?? DEFAULTS.clayLumps, 0, 200) / 100);
      gl.uniform1f(at.clayDetail, clamp(settings.clayDetail ?? DEFAULTS.clayDetail, 0, 200) / 100);
      gl.uniform3fv(at.warmColor, rgb(settings.warmColor ?? DEFAULTS.warmColor, clamp(settings.warm ?? DEFAULTS.warm, 0, 200) / 100));
      gl.uniform3fv(at.coolColor, rgb(settings.coolColor ?? DEFAULTS.coolColor, clamp(settings.cool ?? DEFAULTS.cool, 0, 200) / 100));
      gl.uniform1f(at.bands, clamp(Math.round(settings.bands ?? DEFAULTS.bands), 1, 6));
      // Where the environment light is, as a sun's, how far round it
      // reaches and how softly it fades
      gl.uniform3fv(at.envDir, sunDirection({ azimuth: settings.envAzimuth ?? 160, elevation: settings.envElevation ?? 20 }));
      gl.uniform3fv(at.envColor, hexToLinear(settings.envColor ?? "#ffffff").map((value) => (value * clamp(settings.env ?? 0, 0, 400)) / 100));
      gl.uniform1f(at.envEdge, Math.cos(((10 + (clamp(settings.envSize ?? 50, 0, 100) / 100) * 160) * Math.PI) / 180));
      gl.uniform1f(at.envSoft, 0.02 + (clamp(settings.envSoftness ?? 40, 0, 100) / 100) * 0.5);
      const metalness = clamp(settings.metalness ?? 0, 0, 100) / 100;
      gl.activeTexture(gl.TEXTURE0);
      // Opaque first, then see-through ones over them without hiding what's
      // behind, farthest first so nearer ones blend over them at any turn
      const depthOf = ({ middle }) => model[2] * middle[0] + model[6] * middle[1] + model[10] * middle[2];
      const backToFront = alphaMode === 0 ? parts : [...parts].sort((a, b) => depthOf(a) - depthOf(b));
      // Glass is drawn twice: its far side first, from within, keeping its
      // depth for how thick the glass is at each point, then its near side
      // over what that shows through it
      const glass = clamp(settings.glass ?? 0, 0, 100) / 100;
      gl.uniform1f(at.glass, glass);
      gl.uniform1f(at.glassDensity, clamp(settings.glassDensity ?? DEFAULTS.glassDensity, 0, 100) / 100);
      gl.uniform1f(at.refraction, clamp(settings.refraction ?? DEFAULTS.refraction, 0, 100) / 100);
      gl.uniform1f(at.frost, clamp(settings.frost ?? DEFAULTS.frost, 0, 100) / 100);
      const bindInside = (inside) => {
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, inside ? inside.color.texture : blank.color);
        gl.activeTexture(gl.TEXTURE6);
        gl.bindTexture(gl.TEXTURE_2D, inside ? inside.depth : blank.depth);
        gl.activeTexture(gl.TEXTURE0);
      };
      const drawParts = (side) => {
        gl.enable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        // Enhanced lights each pixel at a cost, so the solid parts' depth
        // goes first and only what's in front is lit
        if (enhanced) {
          gl.colorMask(false, false, false, false);
          gl.uniform1i(at.depthOnly, 1);
          gl.depthMask(true);
          for (const part of parts) drawPart(part, false, side);
          gl.colorMask(true, true, true, true);
          gl.uniform1i(at.depthOnly, 0);
          gl.depthFunc(gl.LEQUAL);
        }
        for (const pass of [false, true]) {
          gl.depthMask(!pass && !enhanced);
          for (const part of pass ? backToFront : parts) {
            drawPart(part, pass, side);
          }
        }
        gl.depthFunc(gl.LESS);
        // Left writing depth, so the next clear clears it: the targets are
        // kept between frames, and stale depth would hide parts of the model
        gl.depthMask(true);
      };
      const drawPart = (part, pass, side) => {
        const { look } = part;
        if (blendedOf(part) !== pass) return;
        if (side) {
          gl.enable(gl.CULL_FACE);
          gl.cullFace(side);
        } else if (look.doubleSided) gl.disable(gl.CULL_FACE);
        else {
          gl.enable(gl.CULL_FACE);
          gl.cullFace(gl.BACK);
        }
        gl.bindVertexArray(part.vao);
        if (!part.uvs) gl.vertexAttrib2f(2, 0, 0);
        if (!part.colors) gl.vertexAttrib4f(3, 1, 1, 1, 1);
        const { texture, base, mode } = surfaceOf(part);
        gl.uniform4fv(at.base, base);
        gl.uniform1i(at.textured, texture ? 1 : 0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1f(at.metal, Math.max(look.metal, metalness));
        gl.uniform1f(at.rough, look.rough);
        gl.uniform3fv(at.emissive, look.emissive);
        gl.uniform1f(at.cutoff, look.cutoff);
        gl.uniform1i(at.alphaMode, mode);
        gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
      };
      bindInside(null);
      let inside = null;
      if (glass > 0) {
        inside = insideOf(frame);
        gl.bindFramebuffer(gl.FRAMEBUFFER, inside.color.framebuffer);
        gl.viewport(0, 0, inner, innerHeight);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform1i(at.insidePass, 1);
        drawParts(gl.FRONT);
        gl.uniform1i(at.insidePass, 0);
        bindInside(inside);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, drawn);
      gl.viewport(0, 0, inner, innerHeight);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      drawParts(glass > 0 ? gl.BACK : 0);
      gl.cullFace(gl.BACK);
      gl.depthMask(true);
      gl.bindVertexArray(null);
      gl.disable(gl.CULL_FACE);
      // Resolved into a texture, to glow and read back from
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, drawn);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, frame.scene.framebuffer);
      gl.blitFramebuffer(0, 0, inner, innerHeight, 0, 0, inner, innerHeight, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      // The edge light, from the model's normals drawn again plainly, its
      // lines as wide at any size the image's made
      let lit = frame.scene;
      const edgeStrength = clamp(settings.edge ?? 0, 0, 400) / 100;
      const inkStrength = clamp(settings.ink ?? 0, 0, 100) / 100;
      if (edgeStrength > 0 || inkStrength > 0) {
        if (!frame.normals) {
          // Half floats where they can be drawn into, so depth doesn't band
          frame.normals = colorTarget(inner, innerHeight, gl.getExtension("EXT_color_buffer_float") ? gl.RGBA16F : gl.RGBA8);
          const depth = gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, inner, innerHeight);
          gl.bindFramebuffer(gl.FRAMEBUFFER, frame.normals.framebuffer);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
          frame.normals.depth = depth;
          frame.lit = colorTarget(inner, innerHeight);
        }
        const [normalProgram, normalAt] = post.normal;
        gl.bindFramebuffer(gl.FRAMEBUFFER, frame.normals.framebuffer);
        gl.viewport(0, 0, inner, innerHeight);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(normalProgram);
        gl.uniformMatrix4fv(normalAt.model, false, model);
        gl.uniformMatrix4fv(normalAt.projection, false, projection);
        gl.uniformMatrix3fv(normalAt.turn, false, turn3);
        gl.uniform1f(normalAt.distance, distance);
        gl.uniform1f(normalAt.far, clipFar);
        setShape(normalAt);
        gl.enable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        // Cut-out parts, as sparkles or leaves on cards, would show as their
        // whole card here, so they're left without lines
        for (const part of parts) {
          if (part.look.blend || part.look.cutoff >= 0) continue;
          if (part.look.doubleSided) gl.disable(gl.CULL_FACE);
          else gl.enable(gl.CULL_FACE);
          gl.bindVertexArray(part.vao);
          gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
        }
        gl.disable(gl.CULL_FACE);
        gl.disable(gl.DEPTH_TEST);
        const [edgeProgram, edgeAt] = post.edge;
        gl.bindFramebuffer(gl.FRAMEBUFFER, frame.lit.framebuffer);
        gl.useProgram(edgeProgram);
        gl.uniform1f(edgeAt.radius, Math.max(1, (0.001 + (clamp(settings.edgeWidth ?? DEFAULTS.edgeWidth, 0, 100) / 100) * 0.008) * Math.min(inner, innerHeight)));
        gl.uniform3fv(edgeAt.edgeColor, [1, 3, 5].map((at) => (parseInt(settings.edgeColor.slice(at, at + 2), 16) / 255) * edgeStrength));
        gl.uniform1f(edgeAt.inkRadius, Math.max(1, (0.0005 + (clamp(settings.inkWidth ?? DEFAULTS.inkWidth, 0, 100) / 100) * 0.006) * Math.min(inner, innerHeight)));
        gl.uniform4fv(edgeAt.ink, [...[1, 3, 5].map((at) => (parseInt((settings.inkColor ?? DEFAULTS.inkColor).slice(at, at + 2), 16) / 255)), inkStrength]);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, frame.normals.texture);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, frame.scene.texture);
        gl.bindVertexArray(empty);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindVertexArray(null);
        lit = frame.lit;
      }
      // The glow reaches as far at any size the image's made
      const strength = clamp(settings.glow ?? 0, 0, 200) / 100;
      let bloom = null;
      let steps = 0;
      if (strength > 0) {
        const radius = (0.01 + (clamp(settings.glowSize ?? DEFAULTS.glowSize, 0, 100) / 100) * 0.12) * Math.min(inner, innerHeight);
        steps = clamp(Math.round(Math.log2(Math.max(2, radius))), 1, 9);
        bloom = drawGlow(frame, lit, steps);
        steps = frame.levels.length;
      }
      const direct = !!options.direct && factor === 1 && directWorks();
      if (direct) {
        // Grown in steps and never shrunk, so frames of other sizes, as the
        // preview's and the canvas's, don't make its buffer again each time
        const [grownWidth, grownHeight] = [Math.max(canvas.width, Math.ceil(width / 256) * 256), Math.max(canvas.height, Math.ceil(height / 256) * 256)];
        if (canvas.width !== grownWidth || canvas.height !== grownHeight) Object.assign(canvas, { width: grownWidth, height: grownHeight });
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      } else {
        const out = outputOf(frame, width, height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, out.framebuffer);
      }
      gl.viewport(0, 0, width, height);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      const [composite, compositeAt] = post.composite;
      gl.useProgram(composite);
      gl.uniform1i(compositeAt.factor, factor);
      gl.uniform1i(compositeAt.direct, direct ? 1 : 0);
      gl.uniform1f(compositeAt.glow, bloom ? (strength * 2.2) / Math.sqrt(steps) : 0);
      gl.uniform2f(compositeAt.outSize, width, height);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, bloom ? bloom.texture : lit.texture);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, lit.texture);
      gl.bindVertexArray(empty);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
      // Shown from the canvas as it is, without waiting on the GPU to read
      // it back. Only good until the next frame's drawn, so it's used at once
      if (direct) return { surface: canvas, sx: 0, sy: canvas.height - height, width, height };
      const pixels = new Uint8ClampedArray(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      // The image the layer keeps isn't saved blank when something drawn
      // for it ran the GPU out of memory. What was made is let go, to be
      // made again
      if (supersample > 1 && outOfMemory()) {
        dropTarget(frame);
        if (atlas?.gl === gl) freeDepthTarget(atlas);
        atlas = null;
        return null;
      }
      // A supersampled one isn't kept: it's large
      if (factor > 1) dropTarget(frame);
      return new ImageData(pixels, width, height);
    };

    // Whether the page shows this canvas's alpha as it's drawn, so frames can
    // go from it to the screen without being read back. Some GPUs give it
    // none, and its empty pixels would come out black
    let directOk = null;
    const directWorks = () => {
      if (directOk !== null) return directOk;
      directOk = false;
      try {
        if (canvas.width < 2 || canvas.height < 2) Object.assign(canvas, { width: 2, height: 2 });
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0.25, 0, 0, 0.5);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const probe = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1) : Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
        const context = probe.getContext("2d", { willReadFrequently: true });
        context.drawImage(canvas, 0, 0, 1, 1, 0, 0, 1, 1);
        const [red, , , alpha] = context.getImageData(0, 0, 1, 1).data;
        directOk = Math.abs(alpha - 128) < 8 && Math.abs(red - 128) < 12;
      } catch {}
      return directOk;
    };

    const png = async (scene, settings, width, height) => {
      const image = draw(scene, settings, width, height, 2);
      if (!image) return null;
      const surface = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(image.width, image.height) : Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
      surface.getContext("2d").putImageData(image, 0, 0);
      const blob = surface.convertToBlob ? await surface.convertToBlob({ type: "image/png" }) : await new Promise((done) => surface.toBlob(done, "image/png"));
      return new Uint8Array(await blob.arrayBuffer());
    };

    return { draw, png, forget };
  })();

  // The image's size for a layer: `resolution` times the layer's, as
  // Figma keeps images no more than 4096 pixels across
  const RESOLUTIONS = [1, 2, 3, 4];
  const imageSize = (width, height, resolution = DEFAULTS.resolution) => {
    const scale = Math.min(clamp(Math.round(resolution) || DEFAULTS.resolution, 1, 4), 4096 / Math.max(width, height, 1));
    return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
  };

  const REASONS = {
    compressed: "暂不支持 Draco 或 meshopt 压缩的 glTF 文件",
    fbx: "无法读取此 FBX 文件",
    fbxold: "仅支持 2006 年及之后的 FBX 文件",
    buffer: "请将 glTF 与对应的 .bin 文件一起拖入",
    version: "仅支持 glTF 2.0 文件",
    empty: "此文件中没有可显示的网格模型",
    missing: "此图层上的模型已丢失，请重新拖入文件",
    large: "模型过大，无法保存在图层中",
    webgl: "3D 模型需要 WebGL 2，当前环境不可用",
    streams: "3D 模型需要 Safari 16.4 或更高版本，请先更新系统",
  };

  // ---------- Dropping ----------

  addEventListener(
    "drop",
    (event) => {
      if (!state.on) return;
      const dropped = [...(event.dataTransfer?.files ?? [])];
      const models = dropped.filter((file) => MODEL.test(file.name));
      const zips = dropped.filter((file) => /\.zip$/i.test(file.name));
      if (!models.length && !zips.length) return;
      const figma = api();
      const target = figma && dropTarget(figma, event.clientX, event.clientY);
      if (!target) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!STREAMS) return notify(figma, REASONS.streams);
      if (!zips.length) return place(figma, models, dropped.filter((file) => COMPANION.test(file.name)), target);
      // A model downloaded as a .zip, as Sketchfab gives them, is read from
      // it with its textures, and from any .zip inside it
      (async () => {
        const inside = [];
        // One limit for all of them, as they're all held until placed
        const budget = { files: 2000, size: 512 << 20 };
        for (const zip of zips) {
          if (zip.size > 512 << 20) {
            notify(figma, `${zip.name} 体积过大，请解压后拖入模型文件`);
            continue;
          }
          if (budget.files <= 0 || budget.size <= 0) break;
          try {
            inside.push(...(await unzip(new Uint8Array(await zip.arrayBuffer()), 0, budget)).map((file) => Object.assign(file, { archive: zip })));
          } catch (error) {
            console.warn("Ligma 3D:", zip.name, error);
          }
        }
        const all = [...dropped.filter((file) => !/\.zip$/i.test(file.name)), ...inside];
        const found = all.filter((file) => MODEL.test(file.name));
        if (!found.length) notify(figma, zips.length > 1 ? "这些压缩包中没有 3D 模型" : `${zips[0].name} 中没有 3D 模型`);
        // Images dropped beside the .zip are still placed
        if (found.length || all.some((file) => !file.archive && COMPANION.test(file.name))) place(figma, found, all.filter((file) => COMPANION.test(file.name)), target);
      })();
    },
    true,
  );

  // The files a dropped OBJ, glTF, GLB or FBX names, read by Ligma from its folder
  // (see three_d.rs), as [name, bytes] pairs. On Windows the file goes to
  // WebView2, which tells Ligma where it is. On macOS Ligma knows what was
  // dropped, and the page names the file by its name and size, through a
  // load of `3d.ligma.invalid`, which WKWebView reports to `on_navigation`
  const MAC = navigator.userAgent.includes("Mac");
  const waiting = new Map();
  const siblings = (file) =>
    new Promise((resolve) => {
      const view = window.chrome?.webview;
      if (file.zipped || !/\.(obj|gltf|glb|fbx)$/i.test(file.name) || (!MAC && typeof view?.postMessageWithAdditionalObjects !== "function")) return resolve([]);
      const job = crypto.randomUUID();
      const done = (files) => {
        clearTimeout(timer);
        waiting.delete(job);
        resolve(files);
      };
      const timer = setTimeout(() => done([]), 10000);
      waiting.set(job, done);
      try {
        if (MAC) {
          const frame = document.createElement("iframe");
          frame.style.display = "none";
          frame.src = `https://3d.ligma.invalid/siblings?${new URLSearchParams({ job, name: file.name, size: file.size })}`;
          document.documentElement.appendChild(frame);
          setTimeout(() => frame.remove(), 1000);
        } else {
          view.postMessageWithAdditionalObjects(JSON.stringify({ ligma3d: job }), [file]);
        }
      } catch {
        done([]);
      }
    });

  // Where a drop lands on the canvas, and on which page, taken as it's
  // dropped, as the canvas can move and the page change while it's read
  const dropTarget = (figma, clientX, clientY) => {
    try {
      const zoom = figma.viewport.zoom;
      const { bounds } = figma.viewport;
      const box = mainCanvas()?.getBoundingClientRect();
      const origin = box ? [bounds.x + (clientX - box.left) / zoom, bounds.y + (clientY - box.top) / zoom] : [figma.viewport.center.x, figma.viewport.center.y];
      return { page: figma.currentPage, origin, zoom };
    } catch {
      return null;
    }
  };

  // An image dropped with models that none of them used, as a layer its own
  // shape and no longer than `side`, centered on `y`
  const placeImage = async (figma, file, bytes, page, side, x, y) => {
    const image = await bitmap(bytes, MIME[extension(file.name)]);
    if (!image) throw new Error("Not an image");
    const [width, height] = [image.width, image.height];
    // Figma takes PNG, JPEG and GIF up to 4096 pixels
    const fit = Math.min(1, 4096 / Math.max(width, height));
    let data = bytes;
    if (fit < 1 || !/^(png|jpe?g|gif)$/.test(extension(file.name))) {
      const [w, h] = [Math.max(1, Math.round(width * fit)), Math.max(1, Math.round(height * fit))];
      const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
      canvas.getContext("2d").drawImage(image, 0, 0, w, h);
      const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: "image/png" }) : await new Promise((done) => canvas.toBlob(done, "image/png"));
      data = new Uint8Array(await blob.arrayBuffer());
    }
    image.close?.();
    if (page.removed) return null;
    const hash = figma.createImage(data).hash;
    const scale = Math.min(1, side / Math.max(width, height));
    const node = figma.createRectangle();
    try {
      if (figma.currentPage.id !== page.id) page.appendChild(node);
      node.name = file.name.replace(/\.[^.]+$/, "");
      node.resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
      node.x = Math.round(x);
      node.y = Math.round(y - node.height / 2);
      node.fills = [{ type: "IMAGE", imageHash: hash, scaleMode: "FILL" }];
    } catch (error) {
      node.remove();
      throw error;
    }
    return node;
  };

  const place = async (figma, models, companions, { page, origin, zoom }) => {
    const toast = models.length ? notify(figma, models.length > 1 ? `正在放置 ${models.length} 个模型` : `正在放置 ${models[0].name}`, 60000) : null;
    const made = [];
    const images = [];
    try {
      const read = async (file) => [file.name.toLowerCase(), new Uint8Array(await file.arrayBuffer())];
      // One that can't be read is left out, for the models that don't need it
      const loaded = [];
      for (const [i, result] of (await Promise.allSettled(companions.map(read))).entries()) {
        if (result.status === "fulfilled") loaded.push([companions[i], result.value[1]]);
        else console.warn("Ligma 3D:", companions[i].name, result.reason);
      }
      const droppedNames = new Set(companions.map((file) => file.name.toLowerCase()));
      // The dropped files a placed model keeps
      const usedFiles = new Set();
      // About 400 pixels across on screen, as the canvas was
      const side = clamp(Math.round(400 / zoom), 64, 4000);
      let x = origin[0] - side / 2;
      for (const file of models) {
        if (page.removed) break;
        let scene = null;
        let kept = false;
        try {
          const [name, bytes] = await read(file);
          // Files from a .zip keep their paths in it, from the model's folder,
          // so two textures of one name in different folders aren't mixed up.
          // A model from a .zip takes only its own .zip's
          const folder = file.path?.slice(0, file.path.lastIndexOf("/") + 1) ?? "";
          const keyed = loaded
            .filter(([each]) => !file.archive || !each.archive || each.archive === file.archive)
            .map(([each, data]) => {
              const path = each.path ?? each.name.toLowerCase();
              return [folder && path.startsWith(folder) ? path.slice(folder.length) : path, data, each];
            });
          const shared = new Map(keyed.map(([key, data]) => [key, data]));
          // Of two dropped at the same path, the last is the one the model reads
          const sources = new Map(keyed.map(([key, , each]) => [key, each]));
          // What was dropped wins over what's found next to it
          const found = (await siblings(file)).filter(([each]) => !droppedNames.has(each.split("/").pop()) && each.split("/").pop() !== name);
          const files = new Map([...found, ...shared]).set(name, bytes);
          const parsed = await parse(file.name, files);
          scene = parsed.scene;
          const hasAnim = !!scene.rig?.animations?.length;
          const settings = {
            v: 1,
            model: crypto.randomUUID(),
            file: file.name,
            ...DEFAULTS,
            ...(hasAnim ? { animation: 0, animTime: 0, animSpeed: 1, animPlay: true } : {}),
          };
          const png = await renderer.png(scene, settings, ...imageSize(side, side));
          if (!png) throw new ModelError("webgl");
          const packed = await pack(
            fileKey(file.name),
            [...files].filter(([key]) => parsed.used.has(key)),
          );
          if (packed.length > MAX_PACKED) throw new ModelError("large");
          if (page.removed) break;
          const hash = figma.createImage(png).hash;
          const node = figma.createRectangle();
          try {
            // On the page it was dropped on, if another's been opened since
            if (figma.currentPage.id !== page.id) page.appendChild(node);
          } catch (error) {
            node.remove();
            throw error;
          }
          node.name = file.name.replace(/\.[^.]+$/, "");
          node.resize(side, side);
          node.x = Math.round(x);
          node.y = Math.round(origin[1] - side / 2);
          node.fills = [{ type: "IMAGE", imageHash: hash, scaleMode: "FILL" }];
          try {
            storeModel(node, packed);
            node.setSharedPluginData(PLUGIN, SETTINGS, JSON.stringify({ ...settings, hash, size: [side, side] }));
          } catch {
            node.remove();
            throw new ModelError("large");
          }
          remember(sceneKey(node, settings), scene);
          kept = true;
          made.push(node);
          for (const [key, each] of sources) if (parsed.used.has(key)) usedFiles.add(each);
          x += side + 40;
        } catch (error) {
          console.warn("Ligma 3D:", file.name, error);
          notify(figma, REASONS[error instanceof ModelError ? error.message : ""] ?? `无法读取 ${file.name}`);
        } finally {
          // Drawn but not kept, so nothing else will let go of it
          if (scene && !kept) renderer.forget(scene);
        }
      }
      // Images dropped with them that no model used, after them in the row,
      // as Figma would have placed them. Not those read from a .zip
      for (const [file, bytes] of loaded) {
        if (page.removed) break;
        if (file.archive || /\.(mtl|bin)$/i.test(file.name) || usedFiles.has(file)) continue;
        try {
          const node = await placeImage(figma, file, bytes, page, side, x, origin[1]);
          if (!node) continue;
          images.push(node);
          x += node.width + 40;
        } catch (error) {
          console.warn("Ligma 3D:", file.name, error);
          notify(figma, `无法放置 ${file.name}`);
        }
      }
    } finally {
      try {
        toast?.cancel();
      } catch {}
    }
    if (!made.length && !images.length) return;
    // Its selection left alone if another page has been opened since. The
    // images are selected only without a model, whose panel needs it alone
    try {
      if (figma.currentPage.id === page.id) figma.currentPage.selection = made.length ? made : images;
      figma.commitUndo();
    } catch {}
    if (made.length === 1) open(made[0]);
  };

  // ---------- Editing ----------

  // Controls, as After Effects names them
  // The light picked in Lights mode, and controls for it
  const pickedLight = (settings) => settings.lights[clamp(edit?.light ?? 0, 0, settings.lights.length - 1)] ?? lightOf(KEY_LIGHT);
  const patchLight = (settings, fields) => {
    const index = clamp(edit?.light ?? 0, 0, settings.lights.length - 1);
    return { lights: settings.lights.map((light, i) => (i === index ? { ...light, ...fields } : light)) };
  };
  const lightControl = (field, control) => ({
    key: `light.${field}`,
    mode: "lights",
    get: (settings) => pickedLight(settings)[field],
    patch: (value, settings) => patchLight(settings, { [field]: value }),
    ...control,
  });
  const axisControl = (axis, label) => ({
    key: `light.position.${axis}`,
    mode: "lights",
    label,
    min: -6,
    max: 6,
    step: 0.05,
    unit: "",
    visible: (settings) => pickedLight(settings).type === "point",
    get: (settings) => pickedLight(settings).position[axis],
    patch: (value, settings) => patchLight(settings, { position: pickedLight(settings).position.map((each, i) => (i === axis ? value : each)) }),
  });
  const LIGHT_CONTROLS = [
    lightControl("type", {
      label: "类型",
      choices: [
        { value: "sun", label: "平行光", title: "类似太阳光的单向平行光线" },
        { value: "point", label: "点光源", title: "从一点向四周发散并随距离衰减的光源" },
      ],
    }),
    lightControl("intensity", { label: "强度", min: 0, max: 1000, unit: "%", colorLabel: "光源颜色", color: { get: (settings) => pickedLight(settings).color, patch: (value, settings) => patchLight(settings, { color: value }) } }),
    lightControl("size", { label: "大小", min: 0, max: 100, unit: "%", hint: "光源越大，照射范围越广，高光与阴影越柔和" }),
    lightControl("azimuth", { label: "角度", min: -180, max: 180, unit: "°", wrap: true, visible: (settings) => pickedLight(settings).type === "sun" }),
    lightControl("elevation", { label: "仰角", min: -90, max: 90, unit: "°", visible: (settings) => pickedLight(settings).type === "sun" }),
    axisControl(0, "X"),
    axisControl(1, "Y"),
    axisControl(2, "Z"),
    { section: "环境光", mode: "lights" },
    { key: "ambient", label: "强度", min: 0, max: 200, unit: "%", color: "ambientColor", colorLabel: "环境光颜色", mode: "lights" },
    { section: "轮廓光", mode: "lights" },
    { key: "rim", label: "强度", min: 0, max: 400, unit: "%", color: "rimColor", colorLabel: "轮廓光颜色", mode: "lights", hint: "沿模型边缘勾勒的背光效果" },
    { key: "rimWidth", label: "宽度", min: 0, max: 100, unit: "%", mode: "lights" },
    { section: "环境反射", mode: "lights" },
    { key: "env", label: "强度", min: 0, max: 400, unit: "%", color: "envColor", colorLabel: "环境反射颜色", mode: "lights", hint: "环绕模型的亮色环境反射，可提亮边缘与曲面反光" },
    { key: "envAzimuth", label: "角度", min: -180, max: 180, unit: "°", wrap: true, mode: "lights", hint: "环境反射方位，180° 位于模型正后方" },
    { key: "envElevation", label: "仰角", min: -90, max: 90, unit: "°", mode: "lights" },
    { key: "envSize", label: "范围", min: 0, max: 100, unit: "%", mode: "lights", hint: "环境反射包裹模型的范围" },
    { key: "envSoftness", label: "柔和度", min: 0, max: 100, unit: "%", mode: "lights", hint: "环境反射边缘过渡的柔和程度" },
    { section: "描边", mode: "lights" },
    { key: "edge", label: "强度", min: 0, max: 400, unit: "%", color: "edgeColor", colorLabel: "描边颜色", mode: "lights", hint: "沿轮廓与折线绘制细亮线，不影响原有表面着色" },
    { key: "edgeWidth", label: "宽度", min: 0, max: 100, unit: "%", mode: "lights" },
    { section: "辉光", mode: "lights" },
    { key: "glow", label: "强度", min: 0, max: 200, unit: "%", mode: "lights", hint: "让模型高亮区域向外溢出辉光" },
    { key: "glowSize", label: "范围", min: 0, max: 100, unit: "%", mode: "lights" },
  ];
  const CONTROLS = [
    { section: "变换" },
    { key: "rx", label: "X 旋转", min: -180, max: 180, unit: "°", wrap: true },
    { key: "ry", label: "Y 旋转", min: -180, max: 180, unit: "°", wrap: true },
    { key: "rz", label: "Z 旋转", min: -180, max: 180, unit: "°", wrap: true },
    { key: "scale", label: "缩放", min: 10, max: 400, unit: "%" },
    { key: "fit", label: "保持完整显示", toggle: true, hint: "缩放时自动调整图层尺寸，避免裁切模型" },
    { section: "相机", visible: () => !pigmaView.buildCameraSection },
    { key: "fov", label: "视场角", min: 5, max: 120, unit: "°", visible: () => !pigmaView.buildCameraSection },
    { section: "材质" },
    { key: "specular", label: "高光", min: 0, max: 100, unit: "%" },
    { key: "shininess", label: "光泽度", min: 0, max: 100, unit: "%" },
    { key: "plain", label: "素模", min: 0, max: 100, unit: "%", color: "plainColor", colorLabel: "素模颜色", hint: "将模型原有颜色与贴图统一为纯色，呈现白模质感" },
    {
      key: "highlights",
      label: "高光模式",
      choices: [
        { value: "realistic", label: "真实", title: "物理反射效果：高光越散越柔和，掠射角反光更强" },
        { value: "stylized", label: "风格化", title: "保持固定亮度的高光表现，适合插画或卡通质感" },
      ],
    },
    { key: "smooth", label: "平滑面", toggle: true, visible: (settings, current) => !!current?.scene?.meshes.some((each) => each.smoothed), hint: "平滑硬面着色，保留大于 60° 的锐利边缘" },
    {
      key: "shading",
      label: "着色模式",
      menu: true,
      choices: [
        { value: "smooth", label: "平滑", title: "自然平滑的光影过渡" },
        { value: "cel", label: "赛璐璐", title: "分层硬边卡通着色" },
        { value: "halftone", label: "半调网点", title: "漫画印刷风格的网点阴影" },
        { value: "sketch", label: "素描", title: "铅笔排线风格的阴影" },
        { value: "clay", label: "黏土", title: "定格动画黏土质感，带柔和光影与表面肌理" },
        { value: "gooch", label: "冷暖着色", title: "受光面偏暖、背光面偏冷的技术插画风格" },
        { value: "unlit", label: "无光照", title: "忽略光照，直接展示原始贴图与颜色" },
      ],
    },
    { key: "bands", label: "色阶数", min: 1, max: 6, unit: "", visible: (settings) => settings.shading === "cel", hint: "明暗过渡的分层数量" },
    { key: "pattern", label: "纹理大小", min: 0, max: 100, unit: "%", visible: (settings) => ["halftone", "sketch"].includes(settings.shading), hint: "网点大小或排线间距" },
    { key: "shadowTint", label: "阴影着色", min: 0, max: 100, unit: "%", color: "shadowColor", colorLabel: "阴影颜色", visible: (settings) => ["cel", "halftone", "sketch"].includes(settings.shading), hint: "为暗部赋予指定色调，而非单纯变暗" },
    { key: "clayGloss", label: "微光", min: 0, max: 100, unit: "%", visible: (settings) => settings.shading === "clay", hint: "从哑光干黏土过渡到柔润塑形泥" },
    { key: "clayLumps", label: "起伏", min: 0, max: 200, unit: "%", visible: (settings) => settings.shading === "clay", hint: "表面手工捏制的不平整程度" },
    { key: "clayDetail", label: "细节", min: 0, max: 200, unit: "%", visible: (settings) => settings.shading === "clay", hint: "表面指纹与细微颗粒质感" },
    { key: "warm", label: "暖色", min: 0, max: 200, unit: "%", color: "warmColor", colorLabel: "暖色", visible: (settings) => settings.shading === "gooch", hint: "受光面偏向的颜色" },
    { key: "cool", label: "冷色", min: 0, max: 200, unit: "%", color: "coolColor", colorLabel: "冷色", visible: (settings) => settings.shading === "gooch", hint: "背光面偏向的颜色" },
    { key: "ink", label: "墨线", min: 0, max: 100, unit: "%", color: "inkColor", colorLabel: "墨线颜色", hint: "沿轮廓与结构折线勾勒深色线条" },
    { key: "inkWidth", label: "线宽", min: 0, max: 100, unit: "%", visible: (settings) => settings.ink > 0 },
    { key: "glass", label: "玻璃", min: 0, max: 100, unit: "%", hint: "通透玻璃质感，厚度越大颜色越深，适合封闭模型" },
    { key: "frost", label: "磨砂", min: 0, max: 100, unit: "%", visible: (settings) => settings.glass > 0, hint: "从通透玻璃过渡到磨砂玻璃" },
    { key: "glassDensity", label: "厚度", min: 0, max: 100, unit: "%", visible: (settings) => settings.glass > 0, hint: "颜色随玻璃厚度加深的速度" },
    { key: "refraction", label: "折射", min: 0, max: 100, unit: "%", visible: (settings) => settings.glass > 0, hint: "透过玻璃时的光线折射程度" },
    { key: "metalness", label: "金属度", min: 0, max: 100, unit: "%", hint: "金属反射强度，模型本身的金属部分会自动保留" },
    {
      key: "alpha",
      label: "透明模式",
      choices: [
        { value: "off", label: "关闭", title: "忽略贴图透明通道，完全不透明" },
        { value: "cutout", label: "镂空", title: "仅在贴图接近完全透明处裁切，边缘保持实心" },
        { value: "blend", label: "混合", title: "按贴图透明度半透明混合，可能出现叠面缝隙" },
      ],
    },
    { section: "渲染" },
    {
      key: "quality",
      label: "渲染器",
      choices: [
        { value: "standard", label: "标准", title: "快速渲染，不含投影" },
        { value: "enhanced", label: "增强", title: "开启柔和投影、接触阴影与环境光遮蔽" },
      ],
    },
    { key: "softness", label: "阴影柔和", min: 0, max: 100, unit: "%", visible: (settings) => settings.quality === "enhanced", hint: "阴影边缘的柔和程度，接触处保持清晰" },
    {
      key: "resolution",
      label: "分辨率",
      choices: RESOLUTIONS.map((value) => ({ value, label: `${value}×`, title: `图层尺寸的 ${value} 倍` })),
      readout: (settings, node) => {
        const grow = fitGrowth(settings);
        const [width, height] = imageSize(node.width * grow, node.height * grow, settings.resolution);
        return `${width} × ${height} px`;
      },
    },
  ];
  const wrapAngle = (value) => ((((value + 180) % 360) + 360) % 360) - 180;
  // X, Y and Z Rotation for a rotation matrix, as the renderer turns the
  // model: Z of X of Y. Rounded to tenths so they read cleanly
  const eulerOf = (m) => {
    const degrees = (radians) => Math.round(((radians * 180) / Math.PI) * 10) / 10;
    const sinX = clamp(m[6], -1, 1);
    if (Math.abs(sinX) > 0.9999) return { rx: degrees(Math.asin(sinX)), ry: degrees(Math.atan2(m[8], m[0])), rz: 0 };
    return { rx: wrapAngle(degrees(Math.asin(sinX))), ry: wrapAngle(degrees(Math.atan2(-m[2], m[10]))), rz: wrapAngle(degrees(Math.atan2(-m[4], m[5]))) };
  };

  // Lighting set up whole, from Lights mode, for everyday use. Each sets
  // every light, so a preset's the same whatever came before, and leaves
  // the material as it is
  const sun = (azimuth, elevation, intensity, size = 0, color = "#ffffff") => lightOf({ type: "sun", azimuth, elevation, intensity, size, color });
  const lighting = (settings) => ({ lights: [], ambient: 0, ambientColor: "#ffffff", rim: 0, rimWidth: 50, rimColor: "#ffffff", env: 0, envColor: "#ffffff", envAzimuth: 160, envElevation: 20, envSize: 50, envSoftness: 40, edge: 0, edgeWidth: 30, edgeColor: "#ffffff", glow: 0, glowSize: 40, softness: 35, ...settings });
  // As a photographer sets them up: a key light, fills and lights from
  // behind that pick out the edges, the sky's light all round, and a
  // softbox or bright sky seen in glossy surfaces. None uses the rim glow,
  // which reads as a cartoon
  const softbox = (azimuth, elevation, strength, size = 50, color = "#ffffff") => ({ env: strength, envColor: color, envAzimuth: azimuth, envElevation: elevation, envSize: size, envSoftness: 70 });
  const PRESETS = [
    { name: "默认", title: "左前方柔和主光，与新拖入模型的默认光照一致", settings: lighting({ lights: [KEY_LIGHT], ambient: 35, ...softbox(-30, 55, 20) }) },
    { name: "影棚", title: "主光配合侧方柔光补光与背光勾边", settings: lighting({ lights: [sun(-40, 30, 110, 35, "#fff6ec"), sun(50, 15, 35, 80, "#eef3ff"), sun(160, 35, 120, 15)], ambient: 18, softness: 45, ...softbox(-20, 45, 35, 45) }) },
    { name: "柔和", title: "上方大面积均匀柔光，适合图标与产品展示", settings: lighting({ lights: [sun(-20, 60, 60, 100)], ambient: 60, softness: 90, ...softbox(0, 80, 40, 80) }) },
    { name: "明亮", title: "高调均匀照明，还原模型本色", settings: lighting({ lights: [sun(-25, 35, 70, 60), sun(40, 20, 40, 80)], ambient: 70, softness: 70, ...softbox(0, 40, 30, 70) }) },
    { name: "顶光", title: "正上方垂直打光，类似灯箱效果", settings: lighting({ lights: [sun(0, 82, 120, 35)], ambient: 32, softness: 40, ...softbox(0, 85, 45, 35) }) },
    { name: "冷暖", title: "暖色主光、冷色补光与暖色背光，呈现电影感", settings: lighting({ lights: [sun(-45, 30, 110, 30, "#ffd2a6"), sun(60, 15, 45, 60, "#a8c2ff"), sun(170, 30, 70, 15, "#ffe2bf")], ambient: 20, ambientColor: "#cfd9ff", softness: 40, ...softbox(-40, 40, 20, 45, "#ffe9d6") }) },
    { name: "日落", title: "侧面低角度橙色夕阳与冷蓝色阴影", settings: lighting({ lights: [sun(-75, 8, 160, 8, "#ff9a52")], ambient: 35, ambientColor: "#7f8fc4", softness: 20, ...softbox(-75, 10, 30, 40, "#ffb07a") }) },
    { name: "夜景", title: "柔和冷蓝月光与背光勾勒", settings: lighting({ lights: [sun(-30, 45, 60, 10, "#9db8ff"), sun(160, 25, 90, 10, "#7fa6ff")], ambient: 10, ambientColor: "#24345e", softness: 25 }) },
    { name: "戏剧", title: "单侧近距强光与深邃阴影", settings: lighting({ lights: [lightOf({ type: "point", position: [-1.5, 0.9, 0.6], intensity: 170, size: 10 }), sun(150, 20, 40, 5)], ambient: 4, softness: 20 }) },
  ];
  // What Copy lighting takes: every setting a preset sets, and shadow
  // softness. Kept for every tab and file
  const LIGHTING = Object.keys(lighting({}));
  const COPIED = "ligma-3d-lighting";
  const copiedLighting = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(COPIED));
      return saved && typeof saved === "object" && Array.isArray(saved.lights) ? saved : null;
    } catch {
      return null;
    }
  };
  const presetOf = (settings) => PRESETS.find(({ settings: preset }) => Object.entries(preset).every(([key, value]) => JSON.stringify(settings[key]) === JSON.stringify(value)));

  // The open editor: `{ node, settings, scene, panel, preview, overlay,
  // dirty, committing, hash, stored }`. `stored` is the settings as last
  // read or written, so an undo that changes only them is still seen
  let edit = null;
  const storedSettings = (node) => {
    try {
      return node.getSharedPluginData(PLUGIN, SETTINGS);
    } catch {
      return "";
    }
  };

  // The hash of the image an editor hid while the model was drawn over
  // it, kept on the layer, so a copy made meanwhile, or the layer after an
  // undo, shows it again once its editor opens
  const HIDDEN = "3d-hidden";
  const hiddenMark = (node) => {
    try {
      return node.getSharedPluginData(PLUGIN, HIDDEN);
    } catch {
      return "";
    }
  };
  // The layers whose image was hidden, the last few, for an undo that
  // hides it again once its editor's closed (see `tick`)
  const hiddenOnce = new Set();
  const markHidden = (node, hash) => {
    try {
      if (!node.removed && node.getSharedPluginData(PLUGIN, HIDDEN) !== hash) node.setSharedPluginData(PLUGIN, HIDDEN, hash);
    } catch {}
    if (!hash) return;
    hiddenOnce.delete(node);
    hiddenOnce.add(node);
    if (hiddenOnce.size > 20) hiddenOnce.delete(hiddenOnce.values().next().value);
  };
  // Shows the image the editor hid, on a layer it isn't open on
  const unhide = (node) => {
    try {
      const hash = node.getSharedPluginData(PLUGIN, HIDDEN);
      if (!hash || !Array.isArray(node.fills)) return;
      if (node.fills.some((paint) => paint.type === "IMAGE" && paint.imageHash === hash && paint.visible === false)) {
        node.fills = node.fills.map((paint) => (paint.type === "IMAGE" && paint.imageHash === hash ? { ...paint, visible: true } : paint));
      }
      node.setSharedPluginData(PLUGIN, HIDDEN, "");
    } catch {}
  };

  const commitUndo = (figma) => {
    try {
      figma.commitUndo();
    } catch {}
  };

  const ROOT = "data-ligma-3d";
  // The layer whose editor is loading its model, so it's opened once
  let opening = null;
  // The editor last closed while its image was being made
  let closing = null;
  const layerAspectOf = (current) => {
    if (!current?.node || current.node.removed || !current.node.height) return 1;
    return Math.max(0.01, current.node.width / current.node.height);
  };
  const viewFromSettings = (s, aspect = 1) =>
    s.cameraView && pigmaView.isModelViewValid(s.cameraView, aspect)
      ? s.cameraView
      : pigmaView.anglesToCameraView(s.rx, s.ry, s.rz, s.scale, s.fov, aspect);
  const previewSettingsOf = (current) => {
    if (!current?.draftCamera?.isOpen()) return current.settings;
    const st = current.draftCamera.getState();
    if (!st.valid) return current.settings;
    const derived = pigmaView.cameraViewToAngles(st.view, layerAspectOf(current));
    if (!derived) return current.settings;
    return {
      ...current.settings,
      rx: derived.rx,
      ry: derived.ry,
      scale: derived.scale,
      fov: clamp(derived.fov, 5, 120),
      cameraView: st.view,
    };
  };
  // `from` is the editor open before, on another layer, whose panel this one
  // takes the place of
  const open = async (node, from = null) => {
    const figma = api();
    if (!figma || !state.on || opening) return;
    let settings = settingsOf(node);
    if (!settings) return;
    // A copy of `from`'s layer made while it was being changed has the
    // image from before, hidden, and takes the changes it was made with
    const copied = !!from && !from.staged && settings.model === from.settings.model && hiddenMark(node) === settings.hash;
    if (copied) settings = { ...structuredClone(from.settings), hash: settings.hash, size: settings.size };
    // Read with them, so an undo while it loads is taken in once it's open
    let stored = storedSettings(node);
    if (!STREAMS) return notify(figma, REASONS.streams);
    close();
    opening = node;
    let scene;
    try {
      // Closed on it with an image still being made, it's read once that's
      // kept or failed, so it opens with the model and settings kept
      const before = closing;
      if (before?.node === node && before.committing) {
        while (before.committing) await before.committing;
        settings = settingsOf(node);
        stored = storedSettings(node);
        if (!settings || node.removed) return;
      }
      scene = await sceneOf(node, settings);
    } catch (error) {
      console.warn("Ligma 3D:", error);
      notify(figma, REASONS[error instanceof ModelError ? error.message : ""] ?? "无法读取该模型");
      return;
    } finally {
      opening = null;
    }
    // Turned off, or another layer picked, while it loaded. Another 3D layer
    // picked has the editor in its place, as it would once open
    if (!state.on || node.removed || selectedModel(figma) !== node) {
      const next = state.on && selectedModel(figma);
      if (next && next !== node) open(next, from);
      return;
    }
    close();
    stopLive(node.id);
    const hidden = hiddenMark(node) === settings.hash;
    const hasClips = !!scene.rig?.animations?.length;
    if (hasClips && settings.animation >= scene.rig.animations.length) settings.animation = 0;
    const initialAspect = node.removed || !node.height ? 1 : Math.max(0.01, node.width / node.height);
    edit = {
      node,
      settings,
      scene,
      hash: settings.hash,
      stored,
      dirty: false,
      committing: null,
      dragging: false,
      timer: 0,
      hidden,
      mode: from?.mode,
      previewPlaying: hasClips && settings.animation >= 0 && !!settings.animPlay,
      lastAnimTick: 0,
      draftCamera: pigmaView.createDraftSession
        ? pigmaView.createDraftSession(viewFromSettings(settings, initialAspect), {
            getAspect: () => layerAspectOf(edit),
            onApply: (committedView) => {
              const current = edit;
              if (!current || current.node !== node) return;
              const derived = pigmaView.cameraViewToAngles(committedView, layerAspectOf(current));
              if (!derived) return;
              change({
                rx: derived.rx,
                ry: derived.ry,
                scale: derived.scale,
                fov: clamp(derived.fov, 5, 120),
                cameraView: committedView,
              });
              commit(current);
            },
            onCancel: () => {
              if (!edit || edit.node !== node) return;
              edit.syncCamera?.();
              drawPreview();
            },
            onChange: () => {
              if (!edit || edit.node !== node) return;
              edit.syncCamera?.();
              drawPreview();
            },
          })
        : null,
    };
    try {
      build(edit);
    } catch (error) {
      console.warn("Ligma 3D:", error);
      close();
      notify(figma, "无法打开 3D 编辑面板");
      return;
    }
    if (from?.panel && edit.panel) for (const side of ["left", "top", "right"]) edit.panel.style[side] = from.panel.style[side];
    if (copied) {
      // Shown too, for the same reason as in `close`
      showImage(edit);
      commitUndo(figma);
      edit.dirty = true;
      showOverlay();
      schedule();
    } else {
      showImage(edit);
      if (edit.previewPlaying) showOverlay();
    }
    drawPreview();
  };

  const close = () => {
    const current = edit;
    if (!current) {
      cleanupOrphanedOverlays();
      return;
    }
    edit = null;
    current.previewPlaying = false;
    clearTimeout(current.timer);
    clearTimeout(current.refineTimer);
    clearTimeout(current.presetTimer);
    cancelAnimationFrame(current.previewFrame);
    // An image hidden under the model drawn over it is shown first, as its
    // own undo step: Figma may have ended a step of its own with it hidden,
    // as picking another layer or duplicating this one does, so undoing
    // the new image lands on the old one rather than an empty layer
    if (current.hidden) {
      showImage(current);
      const figma = api();
      if (figma) commitUndo(figma);
    }
    if (current.dirty) commit(current);
    // Else once its image is made
    if (current.committing) closing = current;
    else release(current.scene);
    try { closePicker(current); } catch {}
    try { current.unbindGestures?.(); } catch {}
    try { current.panel?.remove(); } catch {}
    current.panel = null;
    hideOverlay(current, 0);
    cleanupOrphanedOverlays();
    if (!current.committing) syncLiveNow(api());
  };

  const change = (patch) => {
    if (!edit) return;
    const current = edit;
    Object.assign(current.settings, patch);
    current.dirty = true;
    current.failed = false;
    // While it's moving, Enhanced casts fewer rays, as Eevee draws fewer
    // samples while the view moves, and in full once it's still
    current.moved = performance.now();
    clearTimeout(current.refineTimer);
    current.refineTimer = setTimeout(() => {
      if (edit !== current) return;
      drawPreview();
      if (current.overlay) showOverlay();
    }, QUICK_FOR + 30);
    syncControls();
    drawPreview();
    showOverlay();
    schedule();
  };
  const QUICK_FOR = 150;
  const quick = (current) => !!current.previewPlaying || performance.now() - (current.moved ?? 0) < QUICK_FOR;
  const schedule = () => {
    const current = edit;
    clearTimeout(current.timer);
    if (current.dragging) return;
    current.timer = setTimeout(() => commit(current), 450);
  };

  // The paint showing the model's image: the one last made, else the top
  // image
  const paintIndex = (fills, hash) => {
    const index = fills.findIndex((paint) => paint.type === "IMAGE" && paint.imageHash === hash);
    return index < 0 ? fills.findLastIndex((paint) => paint.type === "IMAGE") : index;
  };
  // While the model's drawn over its layer, the image it was is hidden, so
  // it doesn't show through around the model as it turns. It's shown again
  // with the new image, in the same undo step
  const setImageVisible = (current, visible) => {
    const { node } = current;
    try {
      if (node.removed || !Array.isArray(node.fills)) return false;
      const index = paintIndex(node.fills, current.hash);
      if (index < 0 || (node.fills[index].visible !== false) !== visible) return false;
      node.fills = node.fills.map((paint, i) => (i === index ? { ...paint, visible: !visible } : paint));
      return true;
    } catch {
      return false;
    }
  };
  // `hidden` only once the overlay hid it, so an image hidden in Figma
  // stays hidden
  const hideImage = (current) => {
    if (current.hidden) return;
    current.hidden = setImageVisible(current, true);
    if (current.hidden) markHidden(current.node, current.hash);
  };
  const showImage = (current) => {
    if (!current.hidden) return;
    current.hidden = false;
    setImageVisible(current, false);
    markHidden(current.node, "");
  };

  // Makes the image again and puts it in the layer's fill in place of the
  // last one, with what it was made with, as one undo step. Says whether
  // the image was made
  const commit = async (current) => {
    if (current.committing) {
      current.again = true;
      return true;
    }
    const figma = api();
    const { node } = current;
    if (!figma || node.removed) return false;
    current.dirty = false;
    let finished;
    let made = false;
    current.committing = new Promise((done) => (finished = done));
    try {
      const settings = { ...current.settings };
      const { staged, scene } = current;
      // With `fit`, the layer takes the scale, around its middle
      const grow = fitGrowth(settings);
      const [before, beforeHeight] = [node.width, node.height];
      const [width, height] = [clamp(before * grow, 1, 100000), clamp(beforeHeight * grow, 1, 100000)];
      if (settings.fit) settings.fitScale = settings.scale;
      const png = await renderer.png(scene, settings, ...imageSize(width, height, settings.resolution));
      if (node.removed) return false;
      if (!png) throw new Error("No image");
      // Resized while it was drawn: made again for the new size, rather
      // than putting the layer back to the old one
      if (node.width !== before || node.height !== beforeHeight) {
        current.again = true;
        return true;
      }
      const hash = figma.createImage(png).hash;
      delete settings.hash;
      delete settings.size;
      const written = JSON.stringify({ ...settings, hash, size: [width, height] });
      // Turned down before the model's files are written, so they're never
      // kept with settings that couldn't be
      if (new TextEncoder().encode(PLUGIN + SETTINGS + written).length > ENTRY_MAX) throw new ModelError("large");
      if (staged) {
        try {
          storeModel(node, staged);
        } catch {
          throw new ModelError("large");
        }
      }
      if (width !== node.width || height !== node.height) {
        const [[a, c, x], [b, d, y]] = node.relativeTransform;
        const [dw, dh] = [width - node.width, height - node.height];
        node.resize(width, height);
        node.relativeTransform = [
          [a, c, x - (a * dw + c * dh) / 2],
          [b, d, y - (b * dw + d * dh) / 2],
        ];
      }
      current.settings.fitScale = settings.fitScale;
      const fills = Array.isArray(node.fills) ? node.fills.map((paint) => ({ ...paint })) : [];
      const index = paintIndex(fills, current.hash);
      // Still hidden while it's being changed again, so the image doesn't
      // flash up under the model drawn over it
      const busy = current.dirty || current.dragging;
      // Hidden in Figma, not by the overlay, it stays hidden. An image other
      // than the one last made, hidden, is one the overlay hid whose new
      // image never reached the file, so it's shown again
      const leftover = index >= 0 && fills[index].imageHash !== current.hash;
      const shown = index >= 0 && (current.hidden || leftover || fills[index].visible !== false);
      if (index < 0) fills.push({ type: "IMAGE", imageHash: hash, scaleMode: "FILL" });
      else fills[index] = { ...fills[index], imageHash: hash, visible: shown && !busy };
      node.fills = fills;
      current.hidden = busy && shown;
      markHidden(node, current.hidden ? hash : "");
      node.setSharedPluginData(PLUGIN, SETTINGS, written);
      current.stored = written;
      if (current.staged === staged) current.staged = null;
      current.hash = hash;
      current.settings.hash = hash;
      current.settings.size = [width, height];
      figma.commitUndo();
      // Its files kept, the scene read with them is the layer's from now on
      if (staged) remember(sceneKey(node, current.settings), scene);
      made = true;
      current.failed = false;
    } catch (error) {
      console.warn("Ligma 3D:", error);
      notify(figma, error instanceof ModelError ? REASONS[error.message] : "无法更新模型图像");
      // Still to be made while its editor's open, so the panel doesn't
      // claim it was and closing tries again. Not made again on its own
      // until something changes
      if (current === edit) current.dirty = true;
      current.failed = true;
    } finally {
      current.committing = null;
      finished();
      if (!current.dirty && !current.again) showImage(current);
      hideOverlay(current, current === edit ? 2500 : 0);
      if (current === edit) syncControls();
      if (current.again) {
        current.again = false;
        commit(current);
      } else if (current !== edit) {
        // Closed with files it couldn't save, the model's read again from
        // what was
        const key = sceneKey(node, current.settings);
        if (current.staged && scenes.get(key) === current.scene) scenes.delete(key);
        release(current.scene);
      }
      if (closing === current && !current.committing) {
        closing = null;
        syncLiveNow(api());
      }
    }
    return made;
  };

  // While a control moves, the model is drawn over its layer on the canvas,
  // until its image is made
  const showOverlay = () => {
    const current = edit;
    const canvas = mainCanvas();
    if (!current || !canvas) return;
    clearTimeout(current.overlayTimer);
    if (!current.overlay) {
      const layer = document.createElement("div");
      layer.setAttribute(ROOT, "overlay");
      const picture = layer.appendChild(document.createElement("canvas"));
      picture.style.setProperty("background", "none", "important");
      canvas.after(layer);
      current.overlay = { layer, picture, canvas, frame: 0 };
    }
    const overlay = current.overlay;
    cancelAnimationFrame(overlay.frame);
    overlay.frame = requestAnimationFrame(() => placeOverlay(current));
  };
  // Shared offscreen scratch canvas so `putImageData` output can be composited
  // with `source-atop` against cached upper-layer occluders
  let overlayScratch = null;
  const getOverlayScratch = (width, height) => {
    if (!overlayScratch) {
      overlayScratch = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
    } else if (overlayScratch.width !== width || overlayScratch.height !== height) {
      overlayScratch.width = width;
      overlayScratch.height = height;
    }
    return overlayScratch;
  };
  // Paints a frame from `renderer.draw` at `dx`, `dy`: pixels read back, or
  // a part of the renderer's own canvas, copied on the GPU
  const paintDrawn = (context, drawn, dx = 0, dy = 0) => {
    if (drawn instanceof ImageData) {
      const scratch = getOverlayScratch(drawn.width, drawn.height);
      scratch.getContext("2d").putImageData(drawn, 0, 0);
      context.drawImage(scratch, dx, dy);
    } else context.drawImage(drawn.surface, drawn.sx, drawn.sy, drawn.width, drawn.height, dx, dy, drawn.width, drawn.height);
  };
  // The size a frame's drawn at for a layer `box.pixels` across on screen:
  // no more than `cap`, in steps of `step`, so zooming a little doesn't
  // make the renderer's buffers again at every step
  const frameSize = (box, cap, step) => {
    const long = Math.max(step, Math.min(cap, Math.ceil(box.pixels / step) * step));
    const scale = long / Math.max(box.boxWidth, box.boxHeight, 1e-6);
    return [Math.max(1, Math.round(box.boxWidth * scale)), Math.max(1, Math.round(box.boxHeight * scale))];
  };
  const rectsOverlap = (a, b) => a && b && a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  const intersectRect = (a, b) => {
    if (!a) return b;
    if (!b) return a;
    const x0 = Math.max(a.x, b.x);
    const y0 = Math.max(a.y, b.y);
    const x1 = Math.min(a.x + a.width, b.x + b.width);
    const y1 = Math.min(a.y + a.height, b.y + b.height);
    return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
  };
  // World-space intersection of all `clipsContent` ancestor frames of `node`
  const ancestorClipRect = (node) => {
    let clip = null;
    try {
      for (let p = node?.parent; p && p.type !== "PAGE" && p.type !== "DOCUMENT"; p = p.parent) {
        if (p.clipsContent && p.absoluteBoundingBox) {
          clip = intersectRect(clip, p.absoluteBoundingBox);
        }
      }
    } catch {}
    return clip;
  };
  // Expanded world-space AABB covering `node` at `grow`
  const nodeWorldBounds = (node, grow = 1) => {
    try {
      const ab = node.absoluteBoundingBox;
      if (!ab) return null;
      if (Math.abs(grow - 1) < 1e-4) return ab;
      const dw = (ab.width * (grow - 1)) / 2;
      const dh = (ab.height * (grow - 1)) / 2;
      return { x: ab.x - dw, y: ab.y - dh, width: ab.width + dw * 2, height: ab.height + dh * 2 };
    } catch {
      return null;
    }
  };
  // Collects visible Figma layers overlapping `node` both BELOW (`below`) and
  // ABOVE (`above`) it in Figma's exact bottom-to-top paint order, plus
  // ancestor frames whose own fills paint behind `node`
  const collectLayers = (node, grow = 1) => {
    const below = [];
    const above = [];
    const ancestors = [];
    const targetBox = nodeWorldBounds(node, grow);
    if (!targetBox) return { below, above, ancestors };
    try {
      const chain = [];
      for (let cur = node; cur && cur.parent && cur.parent.type !== "DOCUMENT"; cur = cur.parent) {
        chain.push({ cur, parent: cur.parent });
        if (cur.parent.type === "PAGE") break;
      }
      // Top-down for ancestor fills and below siblings so paint order is bottom-to-top
      for (let step = chain.length - 1; step >= 0; step--) {
        const { cur, parent } = chain[step];
        const parentClip = parent.clipsContent && parent.absoluteBoundingBox ? intersectRect(ancestorClipRect(parent), parent.absoluteBoundingBox) : ancestorClipRect(parent);
        if (parent.type !== "PAGE" && parent.absoluteBoundingBox && Array.isArray(parent.fills) && parent.fills.some((f) => f.visible !== false)) {
          ancestors.push({ node: parent, box: parent.absoluteBoundingBox, clip: ancestorClipRect(parent) });
        }
        const children = parent.children;
        if (!Array.isArray(children)) continue;
        const idx = children.indexOf(cur);
        if (idx < 0) continue;
        for (let i = 0; i < idx; i++) {
          const sib = children[i];
          if (!sib || sib.removed || sib.visible === false || sib.opacity === 0) continue;
          const rBox = sib.absoluteRenderBounds ?? sib.absoluteBoundingBox;
          if (!rBox || rBox.width <= 0 || rBox.height <= 0) continue;
          if (!rectsOverlap(rBox, targetBox)) continue;
          below.push({ node: sib, rBox, clip: parentClip });
        }
      }
      // Bottom-up for above siblings so paint order is bottom-to-top
      for (let step = 0; step < chain.length; step++) {
        const { cur, parent } = chain[step];
        const children = parent.children;
        if (!Array.isArray(children)) continue;
        const idx = children.indexOf(cur);
        if (idx < 0) continue;
        const parentClip = parent.clipsContent && parent.absoluteBoundingBox ? intersectRect(ancestorClipRect(parent), parent.absoluteBoundingBox) : ancestorClipRect(parent);
        for (let i = idx + 1; i < children.length; i++) {
          const sib = children[i];
          if (!sib || sib.removed || sib.visible === false || sib.opacity === 0) continue;
          if (livePlayers.has(sib.id)) continue;
          const rBox = sib.absoluteRenderBounds ?? sib.absoluteBoundingBox;
          if (!rBox || rBox.width <= 0 || rBox.height <= 0) continue;
          if (!rectsOverlap(rBox, targetBox)) continue;
          above.push({ node: sib, rBox, clip: parentClip });
        }
      }
    } catch {}
    return { below, above, ancestors };
  };
  const collectOccluders = (node, grow = 1) => collectLayers(node, grow).above;
  const pageBackgroundCss = (figma) => {
    try {
      const bgs = figma?.currentPage?.backgrounds;
      if (Array.isArray(bgs)) {
        const solid = bgs.find((p) => p.visible !== false && p.type === "SOLID" && p.color);
        if (solid) {
          const { r, g, b } = solid.color;
          const a = solid.opacity ?? 1;
          return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
        }
      }
    } catch {}
    return "#f5f5f5";
  };
  const paintAncestorFills = async (ctx, figma, ancestors) => {
    for (const { node, box, clip } of ancestors) {
      const fills = node.fills;
      if (!Array.isArray(fills)) continue;
      ctx.save();
      if (clip) {
        ctx.beginPath();
        ctx.rect(clip.x, clip.y, clip.width, clip.height);
        ctx.clip();
      }
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.width, box.height);
      ctx.clip();
      const baseAlpha = node.opacity ?? 1;
      for (const paint of fills) {
        if (paint.visible === false) continue;
        const alpha = baseAlpha * (paint.opacity ?? 1);
        if (alpha <= 0) continue;
        if (paint.type === "SOLID" && paint.color) {
          const { r, g, b } = paint.color;
          ctx.fillStyle = `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
          ctx.fillRect(box.x, box.y, box.width, box.height);
        } else if (paint.type === "IMAGE" && paint.imageHash && figma?.getImageByHash) {
          try {
            const bytes = await figma.getImageByHash(paint.imageHash)?.getBytesAsync();
            const img = bytes?.length ? await bitmap(bytes, "image/png") : null;
            if (img) {
              ctx.globalAlpha = alpha;
              ctx.drawImage(img, box.x, box.y, box.width, box.height);
              ctx.globalAlpha = 1;
              try { img.close?.(); } catch {}
            }
          } catch {}
        }
      }
      ctx.restore();
    }
  };
  let selectionChangeRev = 0;
  let lastSelectionKey = "";
  const layerSignature = (node, settings, layers, width, height, needBg) => {
    const [[a, c, e], [b, d, f]] = node.absoluteTransform;
    const grow = fitGrowth(settings);
    const parts = [
      selectionChangeRev,
      needBg ? "bg" : "fg",
      a.toFixed(3), b.toFixed(3), c.toFixed(3), d.toFixed(3), e.toFixed(1), f.toFixed(1),
      node.width.toFixed(1), node.height.toFixed(1), grow.toFixed(3),
      Math.max(1, Math.round(width / 64)), Math.max(1, Math.round(height / 64)),
    ];
    if (needBg) {
      for (const { node: anc, box } of layers.ancestors) {
        parts.push(`A:${anc.id}:${(anc.opacity ?? 1).toFixed(2)}:${box.x.toFixed(1)},${box.y.toFixed(1)},${box.width.toFixed(1)},${box.height.toFixed(1)}`);
      }
      for (const { node: bNode, rBox } of layers.below) {
        parts.push(`B:${bNode.id}:${(bNode.opacity ?? 1).toFixed(2)}:${rBox.x.toFixed(1)},${rBox.y.toFixed(1)},${rBox.width.toFixed(1)},${rBox.height.toFixed(1)}`);
      }
    }
    for (const { node: occ, rBox } of layers.above) {
      parts.push(`F:${occ.id}:${(occ.opacity ?? 1).toFixed(2)}:${rBox.x.toFixed(1)},${rBox.y.toFixed(1)},${rBox.width.toFixed(1)},${rBox.height.toFixed(1)}`);
    }
    return parts.join("|");
  };
  // World-space -> overlay picture pixel-space 2x3 affine matrix for `fgCtx.setTransform`
  const worldToOverlayMatrix = (node, grow, picW, picH) => {
    const [[a, c, e], [b, d, f]] = node.absoluteTransform;
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-8) return null;
    const boxW = node.width * grow;
    const boxH = node.height * grow;
    if (boxW <= 0 || boxH <= 0) return null;
    const ox = (node.width - boxW) / 2;
    const oy = (node.height - boxH) / 2;
    const sx = picW / (boxW * det);
    const sy = picH / (boxH * det);
    return [
      d * sx,
      -b * sy,
      -c * sx,
      a * sy,
      ((-d * e + c * f) / det - ox) * (picW / boxW),
      ((b * e - a * f) / det - oy) * (picH / boxH),
    ];
  };
  const refreshOverlayLayers = (target, width, height, needBg = false) => {
    const overlay = target?.overlay;
    if (!overlay || !target.node || target.node.removed) return;
    let layers;
    let sig;
    try {
      const grow = fitGrowth(target.settings);
      layers = collectLayers(target.node, grow);
      if (!needBg && !layers.above.length) {
        overlay.bgCanvas = null;
        overlay.fgCanvas = null;
        overlay.fgSig = "";
        overlay.layersReady = true;
        return;
      }
      sig = layerSignature(target.node, target.settings, layers, width, height, needBg);
    } catch {
      return;
    }
    if (overlay.fgSig === sig || overlay.fgPending === sig) return;
    overlay.fgPending = sig;
    const grow = fitGrowth(target.settings);
    const boxW = target.node.width * grow;
    const boxH = target.node.height * grow;
    const pxPerWorld = Math.max(width / Math.max(1, boxW), height / Math.max(1, boxH));
    const gen = (overlay.fgGen = (overlay.fgGen ?? 0) + 1);
    const exportList = async (list) => {
      const rendered = [];
      for (const item of list) {
        if (overlay.fgGen !== gen || target.node.removed || !overlay.layer.isConnected) return null;
        const maxSide = Math.max(item.rBox.width, item.rBox.height, 1);
        const exportScale = clamp(Math.min(pxPerWorld, 2048 / maxSide), 0.25, 2);
        try {
          const bytes = await item.node.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: exportScale } });
          if (overlay.fgGen !== gen || target.node.removed || !overlay.layer.isConnected) return null;
          const img = bytes?.length ? await bitmap(bytes, "image/png") : null;
          if (img) rendered.push({ img, rBox: item.rBox, clip: item.clip });
        } catch {}
      }
      return rendered;
    };
    (async () => {
      const figma = api();
      const [belowImgs, aboveImgs] = await Promise.all([
        needBg ? exportList(layers.below) : Promise.resolve([]),
        layers.above.length ? exportList(layers.above) : Promise.resolve([]),
      ]);
      if (!belowImgs || !aboveImgs || overlay.fgGen !== gen || target.node.removed || !overlay.layer.isConnected) return;
      const mat = worldToOverlayMatrix(target.node, grow, width, height);
      if (!mat) return;
      let bg = null;
      if (needBg) {
        bg = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
        const bctx = bg.getContext("2d");
        bctx.fillStyle = pageBackgroundCss(figma);
        bctx.fillRect(0, 0, width, height);
        bctx.setTransform(...mat);
        await paintAncestorFills(bctx, figma, layers.ancestors);
        for (const { img, rBox, clip } of belowImgs) {
          bctx.save();
          if (clip) {
            bctx.beginPath();
            bctx.rect(clip.x, clip.y, clip.width, clip.height);
            bctx.clip();
          }
          bctx.drawImage(img, rBox.x, rBox.y, rBox.width, rBox.height);
          bctx.restore();
          try { img.close?.(); } catch {}
        }
        bctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      let fg = null;
      if (aboveImgs.length) {
        fg = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
        const fctx = fg.getContext("2d");
        fctx.setTransform(...mat);
        for (const { img, rBox, clip } of aboveImgs) {
          fctx.save();
          if (clip) {
            fctx.beginPath();
            fctx.rect(clip.x, clip.y, clip.width, clip.height);
            fctx.clip();
          }
          fctx.drawImage(img, rBox.x, rBox.y, rBox.width, rBox.height);
          fctx.restore();
          try { img.close?.(); } catch {}
        }
        fctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      overlay.bgCanvas = bg;
      overlay.fgCanvas = fg;
      overlay.fgSig = sig;
      overlay.fgPending = "";
      overlay.layersReady = true;
      // Repaint once immediately when the layer isn't already repainting at 30fps
      if (target === edit && !target.previewPlaying && target.overlay === overlay) placeOverlay(target);
    })().catch(() => {
      if (overlay.fgPending === sig) overlay.fgPending = "";
    });
  };
  const paintOverlayFrame = (target, drawn, width, height, needBg = false) => {
    const overlay = target.overlay;
    // While it plays, the layers around it are read again only now and
    // then, as reading them through Figma's API every frame is slow
    const size = `${width}x${height}`;
    const now = performance.now();
    const playing = needBg || !!target.previewPlaying;
    if (!playing || overlay.layersSize !== size || now - (overlay.layersAt ?? 0) > 600) {
      overlay.layersSize = size;
      overlay.layersAt = now;
      refreshOverlayLayers(target, width, height, needBg);
    }
    // In non-mutating live canvas mode, wait for bgCanvas so the underlying static frame never ghosts
    if (needBg && !overlay.layersReady) return false;
    const { picture } = overlay;
    if (picture.width !== width || picture.height !== height) Object.assign(picture, { width, height });
    const ctx = (overlay.context ??= picture.getContext("2d"));
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, width, height);
    if (needBg && overlay.bgCanvas) {
      ctx.drawImage(overlay.bgCanvas, 0, 0, width, height);
      paintDrawn(ctx, drawn);
      if (overlay.fgCanvas) ctx.drawImage(overlay.fgCanvas, 0, 0, width, height);
    } else {
      paintDrawn(ctx, drawn);
      if (overlay.fgCanvas) {
        ctx.globalCompositeOperation = "source-atop";
        ctx.drawImage(overlay.fgCanvas, 0, 0, width, height);
        ctx.globalCompositeOperation = "source-over";
      }
    }
    return true;
  };

  // Where the layer is on screen, and so where the picture goes. Done
  // every frame the view moves, without drawing the model again, so the
  // picture stays on the layer as the canvas pans and zooms
  const positionOverlay = (current) => {
    const overlay = current.overlay;
    const figma = api();
    if (!overlay || !figma || current.node.removed) return null;
    const { layer, picture, canvas } = overlay;
    try {
      const { node } = current;
      const { bounds } = figma.viewport;
      const zoom = figma.viewport.zoom;
      const [[a, c, e], [b, d, f]] = node.absoluteTransform;
      // With `fit`, the layer as it'll be once resized to the scale
      const grow = fitGrowth(current.settings);
      const [boxWidth, boxHeight] = [node.width * grow, node.height * grow];
      const [ox, oy] = [(node.width - boxWidth) / 2, (node.height - boxHeight) / 2];
      // The canvas's place and the frames clipping the layer, read again
      // only now and then rather than every frame, as reading them makes
      // the page lay itself out and walks the layer's parents
      const now = performance.now();
      if (!overlay.canvasBox || now - overlay.canvasBoxAt > 500) {
        overlay.canvasBox = [canvas.offsetLeft, canvas.offsetTop, canvas.offsetWidth, canvas.offsetHeight];
        overlay.canvasBoxAt = now;
      }
      if (overlay.clipAt === undefined || now - overlay.clipAt > 250) {
        overlay.clipWorld = ancestorClipRect(node);
        overlay.clipAt = now;
      }
      const [canvasLeft, canvasTop, canvasWidth, canvasHeight] = overlay.canvasBox;
      // Clip overlay strictly to the intersection of all `clipsContent` ancestor frames
      let clipLeft = 0;
      let clipTop = 0;
      let clipRight = canvasWidth;
      let clipBottom = canvasHeight;
      const clipWorld = overlay.clipWorld;
      if (clipWorld) {
        clipLeft = Math.max(clipLeft, (clipWorld.x - bounds.x) * zoom);
        clipTop = Math.max(clipTop, (clipWorld.y - bounds.y) * zoom);
        clipRight = Math.min(clipRight, (clipWorld.x + clipWorld.width - bounds.x) * zoom);
        clipBottom = Math.min(clipBottom, (clipWorld.y + clipWorld.height - bounds.y) * zoom);
      }
      const clipW = Math.max(0, clipRight - clipLeft);
      const clipH = Math.max(0, clipBottom - clipTop);
      const opacity = String(node.opacity ?? 1);
      const tx = (e + a * ox + c * oy - bounds.x) * zoom - clipLeft;
      const ty = (f + b * ox + d * oy - bounds.y) * zoom - clipTop;
      overlay.view = `${bounds.x},${bounds.y},${zoom},${e},${f},${boxWidth},${boxHeight}`;
      const placed = `${canvasLeft + clipLeft},${canvasTop + clipTop},${clipW},${clipH},${boxWidth * zoom},${boxHeight * zoom},${opacity},${a},${b},${c},${d},${tx},${ty}`;
      // Nothing's written to the page when nothing moved
      if (placed !== overlay.placed || !overlay.box) {
        overlay.placed = placed;
        const place = {
          left: `${canvasLeft + clipLeft}px`,
          top: `${canvasTop + clipTop}px`,
          width: `${clipW}px`,
          height: `${clipH}px`,
        };
        for (const [key, value] of Object.entries(place)) if (layer.style[key] !== value) layer.style[key] = value;
        Object.assign(picture.style, {
          width: `${boxWidth * zoom}px`,
          height: `${boxHeight * zoom}px`,
          opacity,
          transform: `matrix(${a}, ${b}, ${c}, ${d}, ${tx}, ${ty})`,
        });
        // Whether any of the layer shows inside its clip, from its corners
        const [w, h] = [boxWidth * zoom, boxHeight * zoom];
        const xs = [tx, a * w + tx, c * h + tx, a * w + c * h + tx];
        const ys = [ty, b * w + ty, d * h + ty, b * w + d * h + ty];
        const inside = Math.max(...xs) > 0 && Math.min(...xs) < clipW && Math.max(...ys) > 0 && Math.min(...ys) < clipH;
        overlay.box = { pixels: Math.max(boxWidth, boxHeight) * zoom * (devicePixelRatio || 1), boxWidth, boxHeight, visible: clipW > 0.5 && clipH > 0.5 && inside };
      }
      return overlay.box;
    } catch {
      return null;
    }
  };
  // Draws the model into the picture, at the size the layer is on screen
  const placeOverlay = (current) => {
    const overlay = current.overlay;
    const box = positionOverlay(current);
    if (!box || !box.visible) return;
    // Smaller while it's moving or playing, as it's drawn every frame
    const moving = quick(current);
    const [width, height] = frameSize(box, current.previewPlaying ? 768 : moving ? 1024 : 2048, 64);
    const drawn = renderer.draw(current.scene, current.settings, width, height, 1, { quick: moving, direct: true });
    if (!drawn) return;
    // During live preview playback (when not dragging/committing), use non-mutating
    // 3-layer compositing so web/other viewers always keep seeing the static frame
    const nonMutating = current.previewPlaying && !current.dirty && !current.dragging;
    paintOverlayFrame(current, drawn, width, height, nonMutating);
    overlay.pixels = box.pixels;
    if (current.dirty || current.dragging) hideImage(current);
  };
  const cleanupOrphanedOverlays = () => {
    const owned = new Set();
    if (edit?.overlay?.layer) owned.add(edit.overlay.layer);
    if (closing?.overlay?.layer) owned.add(closing.overlay.layer);
    for (const player of livePlayers.values()) {
      if (player.overlay?.layer) owned.add(player.overlay.layer);
    }
    for (const el of document.querySelectorAll(`[${ROOT}="overlay"]`)) {
      if (!owned.has(el)) el.remove();
    }
  };
  const hideOverlay = (current, delay) => {
    if (!current.overlay) return;
    clearTimeout(current.overlayTimer);
    const removeNow = () => {
      // Still ahead of the image: looked at again shortly, so it's never
      // left on the canvas once its editor's gone
      const open = current === edit;
      if (current.committing || (open && (current.dirty || current.dragging || current.previewPlaying))) {
        hideOverlay(current, 300);
        return;
      }
      clearTimeout(current.overlay?.sharpen);
      cancelAnimationFrame(current.overlay?.frame);
      try { current.overlay?.layer?.remove(); } catch {}
      current.overlay = null;
      cleanupOrphanedOverlays();
    };
    if (delay <= 0 && !current.committing && current !== edit) {
      removeNow();
      return;
    }
    // The new image takes a moment to load in, so the overlay stays until
    // it has
    current.overlayTimer = setTimeout(removeNow, delay);
  };
  // A press let go anywhere ends a drag, as a slider pressed without moving
  // never says it changed
  for (const type of ["pointerup", "pointercancel"]) {
    addEventListener(
      type,
      () => {
        if (!edit?.dragging) return;
        edit.dragging = false;
        if (edit.dirty) schedule();
      },
      true,
    );
  }

  const drawPreview = () => {
    const current = edit;
    if (!current?.preview) return;
    cancelAnimationFrame(current.previewFrame);
    current.previewFrame = requestAnimationFrame(() => {
      const { preview, node } = current;
      const ratio = devicePixelRatio || 1;
      const box = preview.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) return;
      const aspect = node.removed ? 1 : node.width / node.height;
      // The model as the layer frames it, inside the preview
      let [width, height] = [box.width, box.width / aspect];
      if (height > box.height) [width, height] = [box.height * aspect, box.height];
      // Lights mode stands back, so lights round the model show too
      if (current.mode === "lights") {
        const zoom = current.lightsZoom ?? LIGHTS_ZOOM;
        [width, height] = [width * zoom, height * zoom];
      }
      const [pixelWidth, pixelHeight] = [Math.round(box.width * ratio), Math.round(box.height * ratio)];
      if (preview.width !== pixelWidth || preview.height !== pixelHeight) Object.assign(preview, { width: pixelWidth, height: pixelHeight });
      const viewSettings = previewSettingsOf(current);
      const drawn = renderer.draw(current.scene, viewSettings, width * ratio, height * ratio, 1, { quick: quick(current), direct: true });
      const context = preview.getContext("2d");
      // Without a new picture, the last one stays rather than a blank
      if (drawn) context.clearRect(0, 0, pixelWidth, pixelHeight);
      const [left, top] = [Math.round(((box.width - width) / 2) * ratio), Math.round(((box.height - height) / 2) * ratio)];
      if (drawn && current.mode === "lights") {
        // Greyed, as the model can't be moved here: the lights can
        context.filter = "grayscale(1) opacity(0.55)";
        paintDrawn(context, drawn, left, top);
        context.filter = "none";
      } else if (drawn) paintDrawn(context, drawn, left, top);
      // How the camera sees the scene in the preview, for the light handles
      const fov = (clamp(viewSettings.fov, 5, 120) * Math.PI) / 180;
      const frameAspect = width / height;
      const narrow = frameAspect < 1 ? 2 * Math.atan(Math.tan(fov / 2) * frameAspect) : fov;
      current.view = { left: (box.width - width) / 2, top: (box.height - height) / 2, width, height, fov, aspect: frameAspect, distance: 1.04 / Math.sin(narrow / 2) };
      if (current.fitLights && current.mode === "lights") {
        current.fitLights = false;
        const zoom = lightsFit(current, box);
        if (Math.abs(zoom - (current.lightsZoom ?? LIGHTS_ZOOM)) > 0.001) {
          current.lightsZoom = zoom;
          drawPreview();
          return;
        }
      }
      placeLamp(current);
      drawGizmo(current);
      drawPresets(current);
    });
  };

  // Whether the Materials section is folded away
  const FOLDED = "ligma-3d-materials-folded";

  const ICONS = {
    chevron: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 6.75 8 9.25l2.5-2.5"/></svg>`,
    expand: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 6.5h4v4M10.5 17.5h-4v-4M17.5 6.5l-4.5 4.5M6.5 17.5l4.5-4.5"/></svg>`,
    collapse: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 10.5h-4v-4M6.5 13.5h4v4M13.5 10.5l4-4M10.5 13.5l-4 4"/></svg>`,
    sun: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 5.5v1.5M12 17v1.5M5.5 12H7M17 12h1.5M7.4 7.4l1.06 1.06M15.54 15.54l1.06 1.06M7.4 16.6l1.06-1.06M15.54 8.46l1.06-1.06"/></svg>`,
    point: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 15.5c0-1.6-2-2.6-2-5a4.5 4.5 0 0 1 9 0c0 2.4-2 3.4-2 5Z"/><path d="M10 18h4"/></svg>`,
    eye: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M5 12s2.5-4.5 7-4.5 7 4.5 7 4.5-2.5 4.5-7 4.5S5 12 5 12Z" stroke-linejoin="round"/><circle cx="12" cy="12" r="2"/></svg>`,
    eyeOff: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><path d="M5 12s2.5-4.5 7-4.5c1.2 0 2.2.3 3.1.8M19 12s-2.5 4.5-7 4.5c-1.2 0-2.2-.3-3.1-.8M6.5 17.5l11-11"/></svg>`,
    add: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 7.5v9M7.5 12h9" stroke="currentColor" stroke-linecap="round"/></svg>`,
    replace: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M16.5 10A4.5 4.5 0 0 0 8 8.3M7.5 14a4.5 4.5 0 0 0 8.5 1.7" stroke="currentColor" stroke-linecap="round"/><path d="M8.5 5.5V8.5H11.5M15.5 18.5V15.5H12.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    remove: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M7.5 12h9" stroke="currentColor" stroke-linecap="round"/></svg>`,
    close: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="m7.5 7.5 9 9m0-9-9 9" stroke="currentColor" stroke-linecap="round"/></svg>`,
    copy: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="9.5" y="9.5" width="8" height="8" rx="1.5"/><path d="M14.5 6.5H8A1.5 1.5 0 0 0 6.5 8v6.5" stroke-linecap="round"/></svg>`,
    paste: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9.5 6.5H8A1.5 1.5 0 0 0 6.5 8v9.5A1.5 1.5 0 0 0 8 19h8a1.5 1.5 0 0 0 1.5-1.5V8A1.5 1.5 0 0 0 16 6.5h-1.5" stroke-linejoin="round"/><rect x="9.5" y="5" width="5" height="3" rx="1"/></svg>`,
    cube: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 5.5 18 9v6l-6 3.5L6 15V9l6-3.5Zm0 0v0M6 9l6 3.5m0 0L18 9m-6 3.5v6" stroke="var(--fpl-icon-color, var(--color-icon, currentColor))" stroke-linejoin="round"/></svg>`,
    // On the 16 pixel grid of Figma's own layer icons
    layer: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.5 13 5.25v5.5L8 13.5l-5-2.75v-5.5L8 2.5ZM3 5.25 8 8l5-2.75M8 8v5.5" stroke="var(--fpl-icon-color, var(--color-icon, currentColor))" stroke-linejoin="round"/></svg>`,
    play: `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5 3.6v8.8a.6.6 0 0 0 .92.51l7-4.4a.6.6 0 0 0 0-1.02l-7-4.4A.6.6 0 0 0 5 3.6Z"/></svg>`,
    pause: `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="3.2" width="2.8" height="9.6" rx="0.8"/><rect x="9.2" y="3.2" width="2.8" height="9.6" rx="0.8"/></svg>`,
    frame: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 5.5v-2a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2"/><circle cx="8" cy="8" r="1.5"/></svg>`,
    reset: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8a4.5 4.5 0 1 0 1.2-3.05L3 6.5"/><path d="M3 3.5v3h3"/></svg>`,
  };

  // Changes to the files kept with the model run one at a time for each
  // editor, so each reads what the last left
  const queueFiles = (current, task) => (current.fileQueue = (current.fileQueue ?? Promise.resolve()).then(task).catch((error) => console.warn("Ligma 3D:", error)));

  // Rewrites the files kept with the model: `alter` changes the Map of them
  // by name, and `check`, when given, reads the model with them first, so
  // they're kept only if it can. Nothing's kept once the editor that asked
  // has closed. Returns them, with what `check` made and `packed`, or null
  // when they weren't kept. Set as the editor's `staged`, they're saved
  // with the next image made, so one that fails leaves the model as it was
  const rewriteFiles = async (current, alter, check) => {
    const figma = api();
    const live = () => edit === current && !current.node.removed;
    if (!figma || !live()) return null;
    try {
      const packed = current.staged ?? storedModel(current.node);
      if (!packed) throw new ModelError("missing");
      const { main, files } = await unpack(packed);
      alter(files);
      const checked = check ? await check(main, files) : null;
      if (check && !checked) return null;
      const repacked = await pack(main, files);
      if (repacked.length > MAX_PACKED) throw new ModelError("large");
      if (!live()) return null;
      return { main, files, checked, packed: repacked };
    } catch (error) {
      console.warn("Ligma 3D:", error);
      notify(figma, REASONS[error instanceof ModelError ? error.message : ""] ?? "无法将这些文件随模型一起保存");
      return null;
    }
  };

  // Keeps `file` with the model as the texture for `key` (a material's
  // name, or "*" for the whole model) in place of any picked before for it,
  // or none without a file
  const slug = (key) => (key === "*" ? "all" : key.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "material");
  const setTexture = async (current, key, file) => {
    let bytes = null;
    let image = null;
    if (file) {
      try {
        bytes = new Uint8Array(await file.arrayBuffer());
        image = await bitmap(bytes, file.type);
      } catch {}
      if (!image) {
        notify(api(), "无法读取该图片");
        return;
      }
    }
    await queueFiles(current, async () => {
      const textures = { ...current.settings.textures };
      const before = textures[key];
      delete textures[key];
      let name = "";
      const kept = await rewriteFiles(current, (files) => {
        if (before && !Object.values(textures).includes(before)) files.delete(before);
        if (!file) return;
        // Numbered when it's taken, as two materials' names can make the
        // same slug, or two files picked have the same name
        const base = `texture-${slug(key)}-${baseName(file.name)}`;
        const dot = base.lastIndexOf(".");
        const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ""];
        name = base;
        for (let n = 2; files.has(name); n++) name = `${stem} (${n})${ext}`;
        files.set(name, bytes);
      });
      if (!kept || edit !== current) return;
      current.staged = kept.packed;
      if (name) {
        textures[key] = name;
        current.scene.picked.set(key, { name, bitmap: image });
      } else current.scene.picked.delete(key);
      change({ textures });
    });
  };

  // An .mtl and textures, or a glTF's .bin and images, picked or dropped
  // after the model, kept with it, and the model read again with them
  const addFiles = async (current, list) => {
    const added = [];
    try {
      for (const file of list) {
        if (!COMPANION.test(file.name)) continue;
        added.push([baseName(file.name), new Uint8Array(await file.arrayBuffer())]);
      }
    } catch (error) {
      console.warn("Ligma 3D:", error);
      notify(api(), "无法读取这些文件");
      return;
    }
    if (!added.length) return;
    await queueFiles(current, async () => {
      const kept = await rewriteFiles(
        current,
        (files) => {
          for (const [name, bytes] of added) files.set(name, bytes);
        },
        async (main, files) => {
          try {
            return (await parse(main, files)).scene;
          } catch (error) {
            console.warn("Ligma 3D:", error);
            notify(api(), "无法使用这些文件读取模型");
            return null;
          }
        },
      );
      if (!kept || edit !== current) return;
      current.staged = kept.packed;
      const scene = kept.checked;
      scene.picked = new Map(current.scene.picked);
      // The editor's alone until its image is made with it and its files
      // are kept. The one before is let go of, unless it's the one kept
      const before = current.scene;
      current.scene = scene;
      release(before);
      buildMaterials(current);
      change({});
      notify(api(), `已添加 ${added.length} 个文件`, 2000);
    });
  };

  // The model's materials, at the top of the list, each a row drawn as one
  // of Figma's Fill section: a swatch, its name and texture, and buttons to
  // replace or remove what's picked for it. A row opens the file picker and
  // takes an image dropped on it. A model with one material has one row,
  // for the whole model. Files the model names but didn't come with are
  // listed, with a button to add them
  const IMAGE_TYPES = "image/png,image/jpeg,image/webp,image/gif,image/bmp";
  const SWATCH = 24;
  const drawSwatch = (canvas, image, color) => {
    const ratio = devicePixelRatio || 1;
    const side = Math.round(SWATCH * ratio);
    Object.assign(canvas, { width: side, height: side });
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, side, side);
    if (!image && !color) return;
    const cell = side / 4;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      context.fillStyle = (x + y) % 2 ? "#e6e6e6" : "#ffffff";
      context.fillRect(x * cell, y * cell, cell, cell);
    }
    if (image) {
      const crop = Math.min(image.width, image.height);
      context.drawImage(image, (image.width - crop) / 2, (image.height - crop) / 2, crop, crop, 0, 0, side, side);
    } else {
      const [r, g, b, a] = color.map((value, i) => (i < 3 ? Math.round(Math.pow(clamp(value, 0, 1), 1 / 2.2) * 255) : value));
      context.fillStyle = `rgb(${r} ${g} ${b} / ${a})`;
      context.fillRect(0, 0, side, side);
    }
  };
  const isImage = (file) => file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name);

  const materialRow = (current, look) => {
    const key = textureKey(current.scene, look);
    const whole = key === "*";
    const row = document.createElement("div");
    row.className = "texture";
    const input = row.appendChild(Object.assign(document.createElement("input"), { type: "file", accept: IMAGE_TYPES, hidden: true }));
    const pick = row.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "pick" }));
    const swatch = pick.appendChild(document.createElement("canvas"));
    swatch.className = "swatch-image";
    const words = pick.appendChild(document.createElement("span"));
    words.className = "words";
    const name = words.appendChild(document.createElement("span"));
    name.className = "name";
    const meta = words.appendChild(document.createElement("span"));
    meta.className = "meta";
    const replace = row.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon", innerHTML: ICONS.replace }));
    const remove = row.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon", innerHTML: ICONS.remove }));
    const choose = () => input.click();
    pick.addEventListener("click", choose);
    replace.addEventListener("click", choose);
    remove.addEventListener("click", () => {
      const bare = current.settings.bare ?? [];
      if (current.scene.picked.get(key)) setTexture(current, key, null);
      else if (bare.includes(key)) change({ bare: bare.filter((each) => each !== key) });
      else if (look.texture) change({ bare: [...bare, key] });
    });
    input.addEventListener("change", () => {
      const [file] = input.files;
      input.value = "";
      if (file) setTexture(current, key, file);
    });
    const carries = (event) => [...(event.dataTransfer?.items ?? [])].some((item) => item.kind === "file");
    row.addEventListener("dragover", (event) => {
      if (!carries(event)) return;
      event.preventDefault();
      event.stopPropagation();
      row.classList.add("dropping");
    });
    row.addEventListener("dragleave", (event) => {
      if (!row.contains(event.relatedTarget)) row.classList.remove("dropping");
    });
    row.addEventListener("drop", (event) => {
      row.classList.remove("dropping");
      const files = [...(event.dataTransfer?.files ?? [])];
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      // An .mtl or a model's other files go with the model; an image alone
      // is this material's texture
      if (files.some((file) => /\.(mtl|bin)$/i.test(file.name)) || files.length > 1) addFiles(current, files);
      else if (isImage(files[0])) setTexture(current, key, files[0]);
    });
    let shown = "";
    const label = whole ? "" : look.name || "默认";
    const sync = () => {
      const chosen = current.scene.picked.get(key);
      const off = (current.settings.bare ?? []).includes(key);
      const own = off ? null : look.texture;
      const image = chosen?.bitmap ?? own ?? null;
      const prefix = `texture-${slug(key)}-`;
      const file = chosen ? (chosen.name.startsWith(prefix) ? chosen.name.slice(prefix.length) : chosen.name.replace(/^texture-/, "")) : "";
      const size = image ? `${image.width} × ${image.height}` : "";
      row.classList.toggle("empty", !image && (look.plain || whole));
      // Remove keeps its place while there's nothing to remove, so Replace
      // lines up down the list. With the model's own texture turned off,
      // it brings it back
      const restoring = !chosen && off && !!look.texture;
      replace.hidden = !image;
      remove.hidden = !image && !restoring;
      remove.style.visibility = image || restoring ? "" : "hidden";
      if (remove.dataset.restoring !== String(restoring)) {
        remove.dataset.restoring = String(restoring);
        remove.innerHTML = restoring ? ICONS.add : ICONS.remove;
      }
      const source = current.scene.kind === "obj" ? "来自 .mtl" : "内置于文件";
      if (whole) {
        name.textContent = chosen ? file : own ? source : restoring ? "已移除贴图" : "添加贴图";
        meta.textContent = image ? size : "PNG、JPG 或 WebP";
      } else {
        name.textContent = label;
        meta.textContent = chosen ? `${file} · ${size}` : own ? `${source} · ${size}` : restoring ? "已移除贴图" : "无贴图";
      }
      const subject = whole ? "模型" : label;
      pick.title = image ? `替换${subject}的贴图` : `为${subject}选择贴图`;
      pick.setAttribute("aria-label", pick.title);
      replace.title = `替换${subject}的贴图`;
      remove.title = restoring ? `恢复${subject}自带贴图` : chosen && look.texture && !off ? `改回${subject}自带贴图` : `移除${subject}的贴图`;
      replace.setAttribute("aria-label", replace.title);
      remove.setAttribute("aria-label", remove.title);
      // Drawn again only once what it shows changes
      const color = look.plain || whole ? null : look.color;
      if (image) image.__ligmaSwatch ??= Math.random();
      const now = `${image?.__ligmaSwatch ?? ""}|${color?.join() ?? ""}`;
      if (shown === now) return;
      shown = now;
      drawSwatch(swatch, image, color);
    };
    return { row, sync };
  };

  const buildAnimation = (current) => {
    const box = current.animationBox;
    if (!box) return;
    box.replaceChildren();
    const anims = current.scene.rig?.animations ?? [];
    if (!anims.length) {
      box.hidden = true;
      current.syncAnimation = null;
      return;
    }
    box.hidden = false;
    const head = box.appendChild(document.createElement("div"));
    head.className = "section";
    head.textContent = "动画";

    const clipRow = box.appendChild(document.createElement("div"));
    clipRow.className = "row menu";
    const clipLabel = clipRow.appendChild(document.createElement("span"));
    clipLabel.className = "label";
    clipLabel.textContent = "动作";
    const select = clipRow.appendChild(document.createElement("select"));
    select.setAttribute("aria-label", "动作");
    select.append(Object.assign(document.createElement("option"), { value: "-1", textContent: "默认姿势（静态）" }));
    anims.forEach((anim, i) => {
      const dur = anim.duration > 0 ? ` (${anim.duration.toFixed(1)}s)` : "";
      select.append(Object.assign(document.createElement("option"), { value: String(i), textContent: `${anim.name}${dur}` }));
    });
    select.addEventListener("change", () => {
      const next = parseInt(select.value, 10);
      if (next < 0) {
        current.previewPlaying = false;
        change({ animation: -1, animTime: 0, animPlay: false });
      } else {
        current.previewPlaying = true;
        current.lastAnimTick = performance.now();
        change({ animation: next, animTime: 0 });
        showOverlay();
      }
    });

    const playRow = box.appendChild(document.createElement("div"));
    playRow.className = "anim-play-row";
    const playBtn = playRow.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon anim-play-btn" }));
    const range = playRow.appendChild(Object.assign(document.createElement("input"), { type: "range", min: 0, max: 1, step: 0.01, className: "anim-range" }));
    range.setAttribute("aria-label", "动画进度");
    const timeText = playRow.appendChild(document.createElement("span"));
    timeText.className = "anim-time";

    playBtn.addEventListener("click", () => {
      if (current.settings.animation < 0) return;
      current.previewPlaying = !current.previewPlaying;
      current.lastAnimTick = performance.now();
      current.syncAnimation?.();
      if (current.previewPlaying) {
        showOverlay();
      } else {
        current.dirty = true;
        drawPreview();
        showOverlay();
        schedule();
      }
    });
    range.addEventListener("pointerdown", () => {
      current.dragging = true;
      if (current.previewPlaying) {
        current.previewPlaying = false;
        current.syncAnimation?.();
      }
    });
    range.addEventListener("input", () => {
      const t = Math.max(0, parseFloat(range.value) || 0);
      change({ animTime: t });
    });
    range.addEventListener("change", () => {
      current.dragging = false;
      schedule();
    });

    const speedRow = box.appendChild(document.createElement("div"));
    speedRow.className = "row choices";
    const speedLabel = speedRow.appendChild(document.createElement("span"));
    speedLabel.className = "label";
    speedLabel.textContent = "倍速";
    const speedGroup = speedRow.appendChild(document.createElement("div"));
    speedGroup.className = "segments";
    speedGroup.setAttribute("role", "radiogroup");
    speedGroup.setAttribute("aria-label", "倍速");
    const speeds = [0.5, 1, 2];
    const speedButtons = speeds.map((value) => {
      const btn = speedGroup.appendChild(Object.assign(document.createElement("button"), { type: "button", textContent: `${value}×` }));
      btn.setAttribute("role", "radio");
      btn.addEventListener("click", () => change({ animSpeed: value }));
      return btn;
    });

    const liveRow = box.appendChild(document.createElement("label"));
    liveRow.className = "row toggle";
    liveRow.title = "关闭编辑面板后仍在 Pigma 画布上动态播放（导出或他人查看时为当前定格帧）";
    const liveBox = liveRow.appendChild(Object.assign(document.createElement("input"), { type: "checkbox" }));
    liveRow.append("画布实时播放");
    liveBox.addEventListener("change", () => {
      const on = liveBox.checked;
      if (on) {
        current.previewPlaying = true;
        current.lastAnimTick = performance.now();
        if (current.settings.animation < 0 && anims.length > 0) {
          change({ animation: 0, animTime: 0, animPlay: true });
        } else {
          change({ animPlay: true });
        }
        showOverlay();
      } else {
        change({ animPlay: false });
      }
    });

    current.syncAnimation = () => {
      const idx = current.settings.animation ?? -1;
      const valid = idx >= 0 && idx < anims.length;
      if (select.value !== String(valid ? idx : -1)) select.value = String(valid ? idx : -1);
      playRow.hidden = !valid;
      speedRow.hidden = !valid;
      liveRow.hidden = !anims.length;
      liveBox.checked = !!current.settings.animPlay;
      if (!valid) return;
      const dur = Math.max(0.01, anims[idx].duration || 0);
      const t = clamp(current.settings.animTime ?? 0, 0, dur);
      range.max = String(dur);
      if (document.activeElement !== range) range.value = String(t);
      timeText.textContent = `${t.toFixed(1)}/${dur.toFixed(1)}s`;
      const playing = !!current.previewPlaying;
      if (playBtn.dataset.playing !== String(playing)) {
        playBtn.dataset.playing = String(playing);
        playBtn.innerHTML = playing ? ICONS.pause : ICONS.play;
        playBtn.title = playing ? "暂停预览并定格当前帧" : "播放动画预览";
        playBtn.setAttribute("aria-label", playBtn.title);
      }
      speedButtons.forEach((btn, i) => btn.setAttribute("aria-checked", String(Math.abs((current.settings.animSpeed ?? 1) - speeds[i]) < 0.01)));
    };
    current.syncAnimation();
  };

  const buildMaterials = (current) => {
    const box = current.materials;
    if (!box) return;
    box.replaceChildren();
    const { scene } = current;
    const looks = scene.materials.length > 1 ? scene.materials : scene.materials.slice(0, 1);
    const head = box.appendChild(document.createElement("div"));
    head.className = "section with-action";
    // Folded away, for a model of many materials, and kept so for every
    // model until it's opened again
    const toggle = head.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "fold" }));
    toggle.append(looks.length > 1 ? "材质列表" : "贴图");
    toggle.insertAdjacentHTML("beforeend", ICONS.chevron);
    const list = document.createElement("div");
    list.className = "rows";
    list.id = `ligma-3d-materials-${current.settings.model ?? "model"}`;
    toggle.setAttribute("aria-controls", list.id);
    const fold = (folded) => {
      list.hidden = folded;
      toggle.setAttribute("aria-expanded", String(!folded));
      toggle.title = folded ? "展开材质" : "收起材质";
    };
    let folded = false;
    try {
      folded = localStorage.getItem(FOLDED) === "1";
    } catch {}
    fold(folded);
    toggle.addEventListener("click", () => {
      fold(!list.hidden);
      try {
        localStorage.setItem(FOLDED, list.hidden ? "1" : "0");
      } catch {}
    });
    // OBJ, glTF and FBX files name others, which can be added after, as
    // can a GLB's when it names any it wasn't dropped with
    if (["obj", "gltf", "fbx"].includes(scene.kind) || (scene.kind === "glb" && scene.missing.length)) {
      const input = box.appendChild(Object.assign(document.createElement("input"), { type: "file", multiple: true, accept: `.mtl,.bin,${IMAGE_TYPES}`, hidden: true }));
      const add = head.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon", innerHTML: ICONS.add }));
      add.title = { obj: "添加模型的 .mtl 与贴图文件", gltf: "添加模型的 .bin 与图片文件", glb: "添加模型的 .bin 与图片文件", fbx: "添加模型的贴图文件" }[scene.kind];
      add.setAttribute("aria-label", add.title);
      add.addEventListener("click", () => input.click());
      input.addEventListener("change", () => {
        const files = [...input.files];
        input.value = "";
        if (files.length) addFiles(current, files);
      });
    }
    const rows = looks.map((look) => materialRow(current, look));
    for (const { row } of rows) list.append(row);
    box.append(list);
    current.syncTexture = () => {
      for (const { sync } of rows) sync();
    };
    current.syncTexture();
  };

  const build = (current) => {
    const panel = document.createElement("div");
    panel.setAttribute(ROOT, "panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "3D 模型");
    const head = panel.appendChild(document.createElement("div"));
    head.className = "head";
    const headMark = head.appendChild(document.createElement("span"));
    headMark.className = "head-mark";
    headMark.innerHTML = ICONS.layer;
    const title = head.appendChild(document.createElement("div"));
    title.className = "title";
    title.textContent = "3D 模型";
    const file = head.appendChild(document.createElement("div"));
    file.className = "file";
    file.textContent = current.settings.file ?? "";
    file.title = current.settings.file ?? "";
    const closeButton = head.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon", title: "关闭", innerHTML: ICONS.close }));
    closeButton.setAttribute("aria-label", "关闭");
    closeButton.addEventListener("click", () => close());

    const stage = panel.appendChild(document.createElement("div"));
    stage.className = "stage";
    current.mode ??= "object";
    current.light ??= 0;
    current.stage = stage;
    const preview = stage.appendChild(document.createElement("canvas"));
    preview.className = "preview";
    // The light handles, Lights mode's
    const gizmo = stage.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
    gizmo.setAttribute("class", "gizmo");
    current.gizmo = gizmo;
    // Object or Lights: what dragging in the preview moves, and which
    // controls show
    const modes = stage.appendChild(document.createElement("div"));
    modes.className = "modes";
    modes.setAttribute("role", "radiogroup");
    modes.setAttribute("aria-label", "编辑模式");
    current.modeButtons = {};
    gizmo.addEventListener("pointerdown", (event) => event.button === 0 && dragGizmo(current, event));
    for (const [mode, shortLabel, label, icon] of [
      ["object", "模型", "模型：旋转、平移与缩放模型", ICONS.layer],
      ["lights", "灯光", "灯光：添加与移动光源", ICONS.sun],
    ]) {
      const button = modes.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "mode-pill", title: label, innerHTML: `${icon}<span>${shortLabel}</span>` }));
      button.setAttribute("role", "radio");
      button.setAttribute("aria-label", label);
      button.addEventListener("click", () => setMode(current, mode));
      current.modeButtons[mode] = button;
    }
    modes.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const next = current.mode === "object" ? "lights" : "object";
      setMode(current, next);
      current.modeButtons[next].focus();
    });
    const stageActions = stage.appendChild(document.createElement("div"));
    stageActions.className = "stage-actions";
    const stageAutoFrame = stageActions.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon stage-btn", title: "自动取景", innerHTML: ICONS.frame }));
    stageAutoFrame.setAttribute("aria-label", "自动取景");
    stageAutoFrame.addEventListener("click", () => {
      if (!current.draftCamera) return;
      const aspect = layerAspectOf(current);
      if (!current.draftCamera.isOpen()) current.draftCamera.open(viewFromSettings(current.settings, aspect));
      current.draftCamera.autoFrame({ center: [0, 0, 0], radius: 1 }, aspect, current.settings.fov);
    });
    const stageReset = stageActions.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon stage-btn", title: "重置视角", innerHTML: ICONS.reset }));
    stageReset.setAttribute("aria-label", "重置视角");
    stageReset.addEventListener("click", () => {
      if (current.mode === "lights") {
        zoomLights(current, null);
        return;
      }
      if (current.draftCamera) {
        const aspect = layerAspectOf(current);
        if (!current.draftCamera.isOpen()) current.draftCamera.open(viewFromSettings(current.settings, aspect));
        current.draftCamera.reset({ center: [0, 0, 0], radius: 1 }, aspect, DEFAULTS.fov);
      } else {
        change({ rx: DEFAULTS.rx, ry: DEFAULTS.ry, rz: DEFAULTS.rz, scale: DEFAULTS.scale, fov: DEFAULTS.fov });
      }
    });
    // Larger, in the middle of the screen, for finer control over the
    // model and its lights
    const expand = stageActions.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon stage-btn expand" }));
    expand.addEventListener("click", () => setExpanded(current, !current.expanded));
    current.expandButton = expand;
    preview.title = "左键拖动旋转，Shift+中键或右键平移，滚轮缩放，双击重置";
    current.preview = preview;
    // The light, dragged around the model on a sphere facing the camera,
    // or behind it with Alt (Option). It stays where it's put as the model
    // turns
    const ring = stage.appendChild(document.createElement("div"));
    ring.className = "ring";
    const lamp = stage.appendChild(document.createElement("div"));
    lamp.className = "lamp";
    lamp.title = "拖动调整主光位置，按住 Alt 拖动可移到模型背面";
    current.lamp = lamp;
    current.ring = ring;
    lamp.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      lamp.setPointerCapture(event.pointerId);
      current.dragging = true;
      stage.classList.add("lighting");
      const move = (moved) => {
        const { cx, cy, radius } = lampSpace(current);
        const box = stage.getBoundingClientRect();
        let [x, y] = [(moved.clientX - box.left - cx) / radius, (cy - (moved.clientY - box.top)) / radius];
        const length = Math.hypot(x, y);
        if (length > 1) [x, y] = [x / length, y / length];
        const z = Math.sqrt(Math.max(0, 1 - x * x - y * y)) * (moved.altKey ? -1 : 1);
        const lights = current.settings.lights.map((light, i) => (i === 0 ? { ...light, azimuth: Math.round((Math.atan2(x, z) * 180) / Math.PI), elevation: Math.round((Math.asin(clamp(y, -1, 1)) * 180) / Math.PI) } : light));
        change({ lights });
      };
      const up = () => {
        lamp.removeEventListener("pointermove", move);
        lamp.removeEventListener("pointerup", up);
        lamp.removeEventListener("pointercancel", up);
        stage.classList.remove("lighting");
        current.dragging = false;
        if (current.dirty) schedule();
      };
      lamp.addEventListener("pointermove", move);
      lamp.addEventListener("pointerup", up);
      lamp.addEventListener("pointercancel", up);
    });
    const hint = panel.appendChild(document.createElement("div"));
    hint.className = "hint";
    current.hint = hint;

    // Dragging the preview turns the model with left-drag, pans camera draft with Shift+middle or right-drag
    if (pigmaView.bindViewportGestures && current.draftCamera) {
      let lastRollX = 0;
      current.unbindGestures = pigmaView.bindViewportGestures(preview, {
        shouldStart: (mode, event) => {
          if (current.mode !== "object") return false;
          if (mode === "orbit" && event.altKey) lastRollX = event.clientX;
          return true;
        },
        shouldZoom: () => true,
        onGestureStart: () => {
          current.dragging = true;
        },
        onOrbit: (dx, dy, event) => {
          if (event.altKey) {
            const s = current.settings;
            const now = multiply(rotation("z", s.rz), multiply(rotation("x", s.rx), rotation("y", s.ry)));
            const rollDx = event.clientX - lastRollX;
            lastRollX = event.clientX;
            change(eulerOf(multiply(rotation("z", -rollDx * 0.5), now)));
            return;
          }
          const s = current.settings;
          const now = multiply(rotation("z", s.rz), multiply(rotation("x", s.rx), rotation("y", s.ry)));
          const by = multiply(rotation("y", dx * 0.5), rotation("x", dy * 0.5));
          const next = eulerOf(multiply(by, now));
          change(next);
          if (!current.draftCamera.isOpen()) {
            current.draftCamera.setBaseline(pigmaView.anglesToCameraView(next.rx, next.ry, next.rz, s.scale, s.fov, layerAspectOf(current)), { silent: true });
          }
        },
        onPan: (dx, dy, height) => {
          const aspect = layerAspectOf(current);
          if (!current.draftCamera.isOpen()) {
            current.draftCamera.open(viewFromSettings(current.settings, aspect));
          }
          current.draftCamera.pan(dx, dy, height, aspect);
        },
        onZoom: (deltaY) => {
          if (current.mode === "lights") zoomLights(current, Math.exp(-deltaY * 0.002));
          else change({ scale: clamp(Math.round(current.settings.scale * Math.exp(-deltaY * 0.002)), 10, 400) });
        },
        onGestureEnd: () => {
          current.dragging = false;
          if (current.dirty) schedule();
        },
      });
    } else {
      preview.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || current.mode !== "object") return;
        event.preventDefault();
        preview.setPointerCapture(event.pointerId);
        current.dragging = true;
        let [lastX, lastY] = [event.clientX, event.clientY];
        const move = (moved) => {
          const [dx, dy] = [moved.clientX - lastX, moved.clientY - lastY];
          [lastX, lastY] = [moved.clientX, moved.clientY];
          const s = current.settings;
          const now = multiply(rotation("z", s.rz), multiply(rotation("x", s.rx), rotation("y", s.ry)));
          const by = moved.altKey ? rotation("z", -dx * 0.5) : multiply(rotation("y", dx * 0.5), rotation("x", dy * 0.5));
          change(eulerOf(multiply(by, now)));
        };
        const up = () => {
          preview.removeEventListener("pointermove", move);
          preview.removeEventListener("pointerup", up);
          preview.removeEventListener("pointercancel", up);
          current.dragging = false;
          if (current.dirty) schedule();
        };
        preview.addEventListener("pointermove", move);
        preview.addEventListener("pointerup", up);
        preview.addEventListener("pointercancel", up);
      });
      preview.addEventListener(
        "wheel",
        (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (current.mode === "lights") zoomLights(current, Math.exp(-event.deltaY * 0.002));
          else change({ scale: clamp(Math.round(current.settings.scale * Math.exp(-event.deltaY * 0.002)), 10, 400) });
        },
        { passive: false },
      );
    }
    preview.addEventListener("dblclick", () => {
      if (current.mode === "object") change({ rx: DEFAULTS.rx, ry: DEFAULTS.ry, rz: DEFAULTS.rz });
      else zoomLights(current, null);
    });
    // And from the keyboard: the arrow keys turn it (Shift by more), + and
    // - scale it and 0 resets its rotation
    preview.tabIndex = 0;
    preview.setAttribute("role", "img");
    preview.setAttribute("aria-label", "模型预览，方向键旋转，按住 Shift 步进更大，加减键缩放，按 0 重置旋转");
    preview.addEventListener("keydown", (event) => {
      if (current.mode === "lights" && ["+", "=", "-", "_", "0"].includes(event.key)) {
        event.preventDefault();
        zoomLights(current, event.key === "0" ? null : ["+", "="].includes(event.key) ? 1.15 : 1 / 1.15);
        return;
      }
      if (current.mode !== "object") return;
      const by = event.shiftKey ? 15 : 5;
      const s = current.settings;
      const turns = { ArrowLeft: [0, -by], ArrowRight: [0, by], ArrowUp: [-by, 0], ArrowDown: [by, 0] };
      if (turns[event.key]) {
        const [dx, dy] = turns[event.key];
        const now = multiply(rotation("z", s.rz), multiply(rotation("x", s.rx), rotation("y", s.ry)));
        change(eulerOf(multiply(multiply(rotation("y", dy), rotation("x", dx)), now)));
      } else if (event.key === "+" || event.key === "=") change({ scale: clamp(Math.round(s.scale * 1.1), 10, 400) });
      else if (event.key === "-" || event.key === "_") change({ scale: clamp(Math.round(s.scale / 1.1), 10, 400) });
      else if (event.key === "0") change({ rx: DEFAULTS.rx, ry: DEFAULTS.ry, rz: DEFAULTS.rz });
      else return;
      event.preventDefault();
    });

    const scroller = panel.appendChild(document.createElement("div"));
    scroller.className = "controls";
    current.fields = [];
    const boxes = { object: scroller.appendChild(document.createElement("div")), lights: scroller.appendChild(document.createElement("div")) };
    current.boxes = boxes;
    current.animationBox = boxes.object.appendChild(document.createElement("div"));
    current.animationBox.className = "animation-box";
    buildAnimation(current);
    if (pigmaView.buildCameraSection && current.draftCamera) {
      const cameraUI = pigmaView.buildCameraSection({
        onAutoFrame: () => {
          const aspect = layerAspectOf(current);
          const bounds = { center: [0, 0, 0], radius: 1 };
          if (!current.draftCamera.isOpen()) {
            current.draftCamera.open(viewFromSettings(current.settings, aspect));
          }
          current.draftCamera.autoFrame(bounds, aspect, current.settings.fov);
        },
        onReset: () => {
          const aspect = layerAspectOf(current);
          const bounds = { center: [0, 0, 0], radius: 1 };
          if (!current.draftCamera.isOpen()) {
            current.draftCamera.open(viewFromSettings(current.settings, aspect));
          }
          current.draftCamera.reset(bounds, aspect, DEFAULTS.fov);
        },
        onApply: () => current.draftCamera.apply(),
        onCancel: () => current.draftCamera.cancel(),
        onScrubStart: () => {
          current.dragging = true;
        },
        onScrubEnd: () => {
          current.dragging = false;
          if (current.dirty) schedule();
        },
        onFieldChange: (field, index, value) => {
          const aspect = layerAspectOf(current);
          if (field === "fov" && !current.draftCamera.isOpen() && Number.isFinite(value) && value >= 5 && value <= 120) {
            const nextFov = clamp(Math.round(value * 10) / 10, 5, 120);
            change({ fov: nextFov });
            current.draftCamera.setBaseline(viewFromSettings(current.settings, aspect), { silent: true });
            return;
          }
          if (!current.draftCamera.isOpen()) {
            current.draftCamera.open(viewFromSettings(current.settings, aspect));
          }
          current.draftCamera.update((draft) => {
            if (field === "fov") return { ...draft, fov: value };
            const next = [...draft[field]];
            next[index] = value;
            return { ...draft, [field]: next };
          });
        },
      });
      boxes.object.appendChild(cameraUI.element);
      current.cameraUI = cameraUI;
      current.syncCamera = () => {
        if (current._syncingCamera) return;
        current._syncingCamera = true;
        try {
          const aspect = layerAspectOf(current);
          if (!current.draftCamera.isOpen()) {
            current.draftCamera.setBaseline(viewFromSettings(current.settings, aspect), { silent: true });
          }
          const st = current.draftCamera.getState();
          cameraUI.sync(st.view, st);
        } finally {
          current._syncingCamera = false;
        }
      };
      current.syncCamera();
    }
    current.materials = boxes.object.appendChild(document.createElement("div"));
    current.materials.className = "materials";
    buildMaterials(current);
    buildLightList(current, boxes.lights);
    const valueOf = (control) => (control.get ? control.get(current.settings) : current.settings[control.key]);
    const apply = (control, value) => change(control.patch ? control.patch(value, current.settings) : { [control.key]: value });
    for (const control of [...CONTROLS, ...LIGHT_CONTROLS]) {
      const controls = boxes[control.mode ?? "object"];
      if (control.section) {
        if (control.visible && !control.visible(current.settings, current)) continue;
        const heading = controls.appendChild(document.createElement("div"));
        heading.className = "section";
        heading.textContent = control.section;
        continue;
      }
      if (control.menu) {
        const row = controls.appendChild(document.createElement("div"));
        row.className = "row menu";
        const label = row.appendChild(document.createElement("span"));
        label.className = "label";
        label.textContent = control.label;
        const select = row.appendChild(document.createElement("select"));
        select.setAttribute("aria-label", control.label);
        for (const choice of control.choices) select.append(Object.assign(document.createElement("option"), { value: choice.value, textContent: choice.label, title: choice.title }));
        select.addEventListener("change", () => apply(control, select.value));
        current.fields.push({ control, select, row });
        continue;
      }
      if (control.choices) {
        const row = controls.appendChild(document.createElement("div"));
        row.className = "row choices";
        const label = row.appendChild(document.createElement("span"));
        label.className = "label";
        label.textContent = control.label;
        const group = row.appendChild(document.createElement("div"));
        group.className = "segments";
        group.setAttribute("role", "radiogroup");
        group.setAttribute("aria-label", control.label);
        const buttons = control.choices.map((choice) => {
          const button = group.appendChild(Object.assign(document.createElement("button"), { type: "button", textContent: choice.label, title: choice.title }));
          button.setAttribute("role", "radio");
          button.addEventListener("click", () => apply(control, choice.value));
          return button;
        });
        const readout = control.readout ? row.appendChild(document.createElement("span")) : null;
        if (readout) readout.className = "readout";
        current.fields.push({ control, buttons, readout, row });
        continue;
      }
      if (control.toggle) {
        const row = controls.appendChild(document.createElement("label"));
        row.className = "row toggle";
        row.title = control.hint ?? "";
        const box = row.appendChild(Object.assign(document.createElement("input"), { type: "checkbox" }));
        row.append(control.label);
        box.addEventListener("change", () => apply(control, box.checked));
        current.fields.push({ control, box, row });
        continue;
      }
      const row = controls.appendChild(document.createElement("div"));
      row.className = "row";
      const label = row.appendChild(document.createElement("span"));
      label.className = "label";
      label.textContent = control.label;
      if (control.hint) row.title = control.hint;
      const range = row.appendChild(Object.assign(document.createElement("input"), { type: "range", min: control.min, max: control.max, step: control.step ?? 1 }));
      range.setAttribute("aria-label", control.label);
      const number = row.appendChild(Object.assign(document.createElement("input"), { type: "text", inputMode: "numeric", className: "number" }));
      number.setAttribute("aria-label", `${control.label} (${control.unit})`);
      const step = control.step ?? 1;
      const set = (value) => {
        if (!Number.isFinite(value)) return;
        value = Math.round(value / step) * step;
        if (step < 1) value = Math.round(value * 100) / 100;
        apply(control, control.wrap ? wrapAngle(value) : clamp(value, control.min, control.max));
      };
      range.addEventListener("pointerdown", (event) => {
        current.dragging = true;
        if (!control.wrap || event.button !== 0) return;
        // An angle's slider goes round and round: dragged past one end it
        // carries on from the other, so a turn can be done more than once
        event.preventDefault();
        range.focus({ preventScroll: true });
        range.setPointerCapture(event.pointerId);
        const box = range.getBoundingClientRect();
        const span = control.max - control.min;
        // A press jumps to where it is, as on any slider, then it's dragged
        let value = control.min + clamp((event.clientX - box.left) / box.width, 0, 1) * span;
        let last = event.clientX;
        set(value);
        const move = (moved) => {
          value = wrapAngle(value + ((moved.clientX - last) / box.width) * span);
          last = moved.clientX;
          set(value);
        };
        const up = () => {
          range.removeEventListener("pointermove", move);
          range.removeEventListener("pointerup", up);
          range.removeEventListener("pointercancel", up);
          current.dragging = false;
          if (current.dirty) schedule();
        };
        range.addEventListener("pointermove", move);
        range.addEventListener("pointerup", up);
        range.addEventListener("pointercancel", up);
      });
      range.addEventListener("input", () => set(+range.value));
      range.addEventListener("change", () => {
        current.dragging = false;
        schedule();
      });
      number.addEventListener("change", () => set(parseFloat(number.value)));
      number.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        set(valueOf(control) + (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1) * step);
      });
      // The label scrubs the value, as After Effects' and Figma's do
      label.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        try { label.setPointerCapture(event.pointerId); } catch {}
        current.dragging = true;
        let last = event.clientX;
        const move = (moved) => {
          const delta = moved.clientX - last;
          if (!delta) return;
          last = moved.clientX;
          set(valueOf(control) + delta * (moved.shiftKey ? 10 : 1) * step);
        };
        const up = () => {
          label.removeEventListener("pointermove", move);
          label.removeEventListener("pointerup", up);
          label.removeEventListener("pointercancel", up);
          label.removeEventListener("lostpointercapture", up);
          current.dragging = false;
          if (current.dirty) schedule();
        };
        label.addEventListener("pointermove", move);
        label.addEventListener("pointerup", up);
        label.addEventListener("pointercancel", up);
        label.addEventListener("lostpointercapture", up);
      });
      current.fields.push({ control, range, number, row });
      if (control.color) {
        const swatch = row.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "swatch" }));
        const name = control.colorLabel ?? `${control.label}颜色`;
        swatch.title = name;
        swatch.setAttribute("aria-label", name);
        swatch.setAttribute("aria-haspopup", "dialog");
        const color = typeof control.color === "object" ? control.color : { get: (settings) => settings[control.color], patch: (value) => ({ [control.color]: value }) };
        swatch.addEventListener("click", () => pickColor(current, swatch, name, () => color.get(current.settings), (value) => change(color.patch(value, current.settings))));
        current.fields.push({ control: { key: "color", color: true }, swatch, get: color.get });
      } else row.classList.add("plain");
    }

    const foot = panel.appendChild(document.createElement("div"));
    foot.className = "foot";
    const reset = foot.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "text", textContent: "恢复默认" }));
    // Everything but the texture, animation clip and how scaling frames the model
    reset.addEventListener("click", () => {
      const { fit, fitScale, textures, bare, resolution, animation, animTime, animSpeed, animPlay } = current.settings;
      change({ ...DEFAULTS, fit, fitScale, textures, bare, resolution, animation, animTime, animSpeed, animPlay });
    });

    // Keys typed here stay out of Figma's shortcuts, Escape cancels camera draft before closing
    panel.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        if (current.draftCamera?.handleKeyDown(event)) return;
        if (current.picker) closePicker(current);
        else if (current.expanded) setExpanded(current, false);
        else close();
      }
    });
    for (const type of ["pointerdown", "mousedown", "wheel", "copy", "paste", "cut"]) panel.addEventListener(type, (event) => event.stopPropagation());

    // Moved by its head
    head.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || event.target.closest("button")) return;
      event.preventDefault();
      head.setPointerCapture(event.pointerId);
      const box = panel.getBoundingClientRect();
      const [startX, startY] = [event.clientX - box.left, event.clientY - box.top];
      const move = (moved) => {
        panel.style.left = `${clamp(moved.clientX - startX, 0, innerWidth - box.width)}px`;
        panel.style.top = `${clamp(moved.clientY - startY, 0, innerHeight - 40)}px`;
        panel.style.right = "auto";
        if (current.expanded) {
          placeStage(current);
          drawPreview();
        }
      };
      const up = () => {
        head.removeEventListener("pointermove", move);
        head.removeEventListener("pointerup", up);
      };
      head.addEventListener("pointermove", move);
      head.addEventListener("pointerup", up);
    });

    // Over the canvas's top right, left of the properties panel
    const box = mainCanvas()?.getBoundingClientRect();
    if (box) {
      panel.style.top = `${Math.max(8, box.top + 12)}px`;
      panel.style.right = `${Math.max(8, innerWidth - box.right + 12)}px`;
    }
    document.body.append(panel);
    current.panel = panel;
    setExpanded(current, !!current.expanded);
    setMode(current, current.mode);
  };

  // In the middle of the room the panel leaves on the screen, on whichever
  // side of it has more
  const placeStage = (current) => {
    const { stage, panel } = current;
    if (!stage) return;
    if (!current.expanded || !panel) {
      for (const key of ["left", "top", "width", "height"]) stage.style.removeProperty(key);
      return;
    }
    const box = panel.getBoundingClientRect();
    const [before, after] = [box.left - 16, innerWidth - box.right - 16];
    const [from, to] = before >= after ? [16, box.left - 16] : [box.right + 16, innerWidth - 16];
    const height = clamp(innerHeight - 96, 200, 840);
    const width = clamp(Math.min(to - from, height * 1.5), 200, 1260);
    Object.assign(stage.style, { left: `${from + Math.max(0, (to - from - width) / 2)}px`, top: `${(innerHeight - height) / 2}px`, width: `${width}px`, height: `${height}px` });
  };
  addEventListener("resize", () => {
    if (!edit?.expanded) return;
    placeStage(edit);
    drawPreview();
  });
  const setExpanded = (current, expanded) => {
    current.expanded = expanded;
    current.stage?.classList.toggle("expanded", expanded);
    placeStage(current);
    const button = current.expandButton;
    if (button) {
      button.innerHTML = expanded ? ICONS.collapse : ICONS.expand;
      button.title = expanded ? "收起放大预览" : "放大预览";
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-pressed", String(expanded));
    }
    drawPreview();
  };

  // A color picker of Ligma's own, as the system's opens a window of its
  // own that's slow to show and doesn't update the model while it's open.
  // Saturation and brightness in the square, hue below it, the hex code,
  // and light colors to start from. The model's drawn as it changes, and
  // its image made once the picker's let go of
  const hexToHsv = (hex) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
    const high = Math.max(r, g, b);
    const range = high - Math.min(r, g, b);
    let hue = 0;
    if (range) {
      if (high === r) hue = ((g - b) / range) % 6;
      else if (high === g) hue = (b - r) / range + 2;
      else hue = (r - g) / range + 4;
    }
    return [((hue * 60) + 360) % 360, high ? range / high : 0, high];
  };
  const hsvToHex = ([hue, saturation, value]) => {
    const channel = (n) => {
      const k = (n + hue / 60) % 6;
      return value - value * saturation * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return `#${[5, 3, 1].map((n) => Math.round(channel(n) * 255).toString(16).padStart(2, "0")).join("")}`;
  };
  const LIGHT_COLORS = ["#ffffff", "#fff1d6", "#ffd9a0", "#ffb547", "#ff7a59", "#ff5fa2", "#c58bff", "#9ec5ff", "#5b8cff", "#7dffd2"];
  const closePicker = (current) => {
    const picker = current.picker;
    if (!picker) return;
    current.picker = null;
    picker.element.remove();
    removeEventListener("pointerdown", picker.outside, true);
    picker.anchor.setAttribute("aria-expanded", "false");
    if (picker.anchor.isConnected) picker.anchor.focus({ preventScroll: true });
  };
  const pickColor = (current, anchor, name, get, set) => {
    const reopen = current.picker?.anchor !== anchor;
    closePicker(current);
    if (!reopen) return;
    const element = current.panel.appendChild(document.createElement("div"));
    element.className = "picker";
    element.setAttribute("role", "dialog");
    element.setAttribute("aria-label", name);
    element.innerHTML = `<div class="square" role="slider" tabindex="0"><div class="knob"></div></div><div class="hue" role="slider" tabindex="0" aria-valuemin="0" aria-valuemax="360"><div class="knob"></div></div><div class="hex-row"><span class="dot"></span><input class="hex" spellcheck="false" maxlength="7"></div><div class="presets"></div>`;
    const [square, hue, hex, presets] = [".square", ".hue", ".hex", ".presets"].map((selector) => element.querySelector(selector));
    square.setAttribute("aria-label", `${name}，饱和度与明度`);
    hue.setAttribute("aria-label", `${name}，色相`);
    hex.setAttribute("aria-label", `${name}，十六进制色值`);
    let hsv = hexToHsv(get());
    const show = () => {
      const value = hsvToHex(hsv);
      square.style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv[0]} 100% 50%))`;
      Object.assign(square.firstChild.style, { left: `${hsv[1] * 100}%`, top: `${(1 - hsv[2]) * 100}%`, background: value });
      Object.assign(hue.firstChild.style, { left: `${(hsv[0] / 360) * 100}%`, background: `hsl(${hsv[0]} 100% 50%)` });
      square.setAttribute("aria-valuetext", `饱和度 ${Math.round(hsv[1] * 100)}%，明度 ${Math.round(hsv[2] * 100)}%`);
      hue.setAttribute("aria-valuenow", String(Math.round(hsv[0])));
      element.querySelector(".dot").style.background = value;
      if (document.activeElement !== hex) hex.value = value.slice(1).toUpperCase();
      for (const each of presets.children) each.setAttribute("aria-pressed", String(each.dataset.value === value));
    };
    const apply = () => {
      show();
      const value = hsvToHex(hsv);
      if (value !== get()) set(value);
    };
    // Dragged in the square or along the hue, held as a drag so the image
    // isn't made until it's let go
    const drag = (area, move) => {
      area.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        area.focus({ preventScroll: true });
        area.setPointerCapture(event.pointerId);
        current.dragging = true;
        const at = (moved) => {
          const box = area.getBoundingClientRect();
          move(clamp((moved.clientX - box.left) / box.width, 0, 1), clamp((moved.clientY - box.top) / box.height, 0, 1));
          apply();
        };
        at(event);
        const up = () => {
          area.removeEventListener("pointermove", at);
          area.removeEventListener("pointerup", up);
          area.removeEventListener("pointercancel", up);
          current.dragging = false;
          if (current.dirty) schedule();
        };
        area.addEventListener("pointermove", at);
        area.addEventListener("pointerup", up);
        area.addEventListener("pointercancel", up);
      });
    };
    drag(square, (x, y) => (hsv = [hsv[0], x, 1 - y]));
    drag(hue, (x) => (hsv = [x * 360, hsv[1], hsv[2]]));
    square.addEventListener("keydown", (event) => {
      const step = event.shiftKey ? 0.1 : 0.01;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key];
      if (!moves) return;
      event.preventDefault();
      hsv = [hsv[0], clamp(hsv[1] + moves[0], 0, 1), clamp(hsv[2] + moves[1], 0, 1)];
      apply();
    });
    hue.addEventListener("keydown", (event) => {
      const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      hsv = [clamp(hsv[0] + step * (event.shiftKey ? 10 : 1), 0, 360), hsv[1], hsv[2]];
      apply();
    });
    const typed = () => {
      const value = hex.value.trim().replace(/^#/, "");
      const full = /^[\da-f]{3}$/i.test(value) ? value.replace(/./g, "$&$&") : value;
      if (!/^[\da-f]{6}$/i.test(full)) return show();
      hsv = hexToHsv(`#${full.toLowerCase()}`);
      apply();
    };
    hex.addEventListener("change", typed);
    hex.addEventListener("keydown", (event) => event.key === "Enter" && typed());
    for (const value of LIGHT_COLORS) {
      const each = presets.appendChild(Object.assign(document.createElement("button"), { type: "button" }));
      each.dataset.value = value;
      each.style.background = value;
      each.title = value.toUpperCase();
      each.setAttribute("aria-label", value.toUpperCase());
      each.addEventListener("click", () => {
        hsv = hexToHsv(value);
        apply();
      });
    }
    // Beside the swatch, inside the window
    const box = anchor.getBoundingClientRect();
    const width = 224;
    const height = element.offsetHeight || 260;
    let left = box.left - width - 12;
    if (left < 8) left = Math.min(innerWidth - width - 8, box.right + 12);
    element.style.left = `${left}px`;
    element.style.top = `${clamp(box.top - 40, 8, innerHeight - height - 8)}px`;
    const outside = (event) => {
      if (element.contains(event.target) || anchor.contains(event.target)) return;
      closePicker(current);
    };
    addEventListener("pointerdown", outside, true);
    anchor.setAttribute("aria-expanded", "true");
    current.picker = { element, anchor, outside };
    show();
    square.focus({ preventScroll: true });
  };

  // Lighting presets, each shown on the model as it's turned now, drawn a
  // little at a time so opening Lights mode doesn't wait on them
  const buildPresets = (current, box) => {
    const head = box.appendChild(document.createElement("div"));
    head.className = "section with-action";
    head.append("光照预设");
    const actions = head.appendChild(document.createElement("span"));
    actions.className = "adds";
    const copy = actions.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon", title: "复制光照", innerHTML: ICONS.copy }));
    copy.setAttribute("aria-label", copy.title);
    const paste = actions.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon", title: "粘贴光照", innerHTML: ICONS.paste }));
    paste.setAttribute("aria-label", paste.title);
    current.syncPaste = () => (paste.disabled = !copiedLighting());
    current.syncPaste();
    copy.addEventListener("click", () => {
      const taken = Object.fromEntries(LIGHTING.map((key) => [key, current.settings[key]]));
      try {
        localStorage.setItem(COPIED, JSON.stringify(taken));
      } catch {
        notify(api(), "无法复制光照设置", 2000);
        return;
      }
      current.syncPaste();
      notify(api(), "已复制光照设置", 1500);
    });
    paste.addEventListener("click", () => {
      const saved = copiedLighting();
      if (!saved) return;
      // Checked as a layer's own settings are, so a bad copy can't break it
      const checked = settingsOf({ getSharedPluginData: () => JSON.stringify({ ...DEFAULTS, ...saved, model: "lighting" }) });
      if (!checked) return;
      current.light = 0;
      change(Object.fromEntries(LIGHTING.map((key) => [key, checked[key]])));
    });
    const grid = box.appendChild(document.createElement("div"));
    grid.className = "preset-grid";
    current.presets = PRESETS.map((preset) => {
      const button = grid.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "preset", title: preset.title }));
      const canvas = button.appendChild(document.createElement("canvas"));
      button.append(preset.name);
      button.addEventListener("click", () => {
        current.light = 0;
        change(JSON.parse(JSON.stringify(preset.settings)));
      });
      return { preset, button, canvas };
    });
    current.drawn = "";
  };
  const PRESET_SIZE = 64;
  const drawPresets = (current) => {
    if (!current.presets || current.mode !== "lights") return;
    const chosen = presetOf(current.settings);
    for (const { preset, button } of current.presets) button.setAttribute("aria-pressed", String(preset === chosen));
    const { rx, ry, rz, scale, fit, fitScale, fov, alpha, textures, bare, plain, plainColor, quality, specular, shininess, highlights, shading, bands, ink, inkWidth, inkColor, metalness, glass, frost, shadowTint, shadowColor, pattern, clayGloss, clayLumps, clayDetail, warm, warmColor, cool, coolColor } = current.settings;
    const key = JSON.stringify([rx, ry, rz, scale, fit, fitScale, fov, alpha, textures, bare, plain, plainColor, quality, specular, shininess, highlights, shading, bands, ink, inkWidth, inkColor, metalness, glass, frost, shadowTint, shadowColor, pattern, clayGloss, clayLumps, clayDetail, warm, warmColor, cool, coolColor, current.scene.picked.size]);
    if (current.drawn === key) return;
    current.drawn = key;
    clearTimeout(current.presetTimer);
    const ratio = devicePixelRatio || 1;
    const side = Math.round(PRESET_SIZE * ratio);
    let next = 0;
    const one = () => {
      if (current !== edit || current.drawn !== key) return;
      const { preset, canvas } = current.presets[next++];
      const drawn = renderer.draw(current.scene, { ...current.settings, ...preset.settings }, side, side, 1, { quick: true });
      if (drawn) {
        Object.assign(canvas, { width: side, height: side });
        canvas.getContext("2d").putImageData(drawn, 0, 0);
      }
      if (next < current.presets.length) current.presetTimer = setTimeout(one, 16);
    };
    current.presetTimer = setTimeout(one, 60);
  };

  // Object mode turns and scales the model; Lights mode greys it out and
  // shows the lights to pick, add and move instead
  const setMode = (current, mode) => {
    // Every light in view, each time Lights mode opens
    if (mode === "lights" && current.mode !== "lights") {
      current.lightsZoom = LIGHTS_ZOOM;
      current.fitLights = true;
    }
    current.mode = mode;
    for (const [each, button] of Object.entries(current.modeButtons ?? {})) {
      button.setAttribute("aria-checked", String(each === mode));
      button.tabIndex = each === mode ? 0 : -1;
    }
    if (current.boxes) {
      current.boxes.object.hidden = mode !== "object";
      current.boxes.lights.hidden = mode !== "lights";
    }
    current.stage?.classList.toggle("lighting-mode", mode === "lights");
    if (current.hint) current.hint.textContent = mode === "object" ? "左键旋转，右键平移，滚轮缩放，拖动光点调整主光" : "拖动光源移动，按住 Alt 移至背面，滚轮缩放，双击适配全部光源";
    syncControls();
    drawPreview();
  };

  // The lights, a row each: picked to edit below, shown or hidden, or
  // removed. Suns and points are added from the heading
  const lightName = (light, i) => `${light.type === "sun" ? "平行光" : "点光源"} ${i + 1}`;
  const buildLightList = (current, box) => {
    buildPresets(current, box);
    const head = box.appendChild(document.createElement("div"));
    head.className = "section with-action";
    head.append("光源列表");
    const adds = head.appendChild(document.createElement("span"));
    adds.className = "adds";
    for (const [type, label, icon] of [
      ["sun", "添加平行光", ICONS.sun],
      ["point", "添加点光源", ICONS.point],
    ]) {
      const button = adds.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon", title: label, innerHTML: icon }));
      button.setAttribute("aria-label", label);
      button.addEventListener("click", () => {
        const lights = current.settings.lights;
        if (lights.length >= MAX_LIGHTS) {
          notify(api(), `最多添加 ${MAX_LIGHTS} 个光源`, 2000);
          return;
        }
        // Across from the first, so it shows as it's added
        const key = lights[0] ?? KEY_LIGHT;
        const added = lightOf({ type, intensity: 80, azimuth: wrapAngle(key.azimuth + 180), elevation: 20, position: [1.2, 0.8, 0.6] });
        current.light = lights.length;
        change({ lights: [...lights, added] });
      });
    }
    const list = box.appendChild(document.createElement("div"));
    list.className = "lights";
    current.syncLights = () => {
      const lights = current.settings.lights;
      current.light = clamp(current.light, 0, lights.length - 1);
      while (list.children.length > lights.length) list.lastChild.remove();
      while (list.children.length < lights.length) {
        const index = list.children.length;
        const row = list.appendChild(document.createElement("div"));
        row.className = "light";
        const pick = row.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "pick" }));
        pick.innerHTML = `<span class="kind"></span><span class="dot"></span><span class="name"></span>`;
        pick.addEventListener("click", () => {
          current.light = index;
          syncControls();
          drawGizmo(current);
        });
        const eye = row.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon eye" }));
        eye.addEventListener("click", () => {
          const lights = current.settings.lights;
          change({ lights: lights.map((light, i) => (i === index ? { ...light, on: !light.on } : light)) });
        });
        const remove = row.appendChild(Object.assign(document.createElement("button"), { type: "button", className: "icon", innerHTML: ICONS.remove }));
        remove.addEventListener("click", () => {
          const lights = current.settings.lights;
          if (lights.length < 2) return;
          if (current.light >= index && current.light > 0) current.light--;
          change({ lights: lights.filter((_, i) => i !== index) });
        });
      }
      lights.forEach((light, i) => {
        const row = list.children[i];
        const [pick, eye, remove] = row.children;
        const name = lightName(light, i);
        row.classList.toggle("picked", i === current.light);
        row.classList.toggle("off", !light.on);
        const kind = pick.querySelector(".kind");
        if (kind.dataset.type !== light.type) {
          kind.dataset.type = light.type;
          kind.innerHTML = light.type === "sun" ? ICONS.sun : ICONS.point;
        }
        pick.querySelector(".dot").style.background = light.color;
        pick.querySelector(".name").textContent = name;
        pick.setAttribute("aria-pressed", String(i === current.light));
        pick.title = `编辑 ${name}`;
        if (eye.dataset.on !== String(light.on)) {
          eye.dataset.on = String(light.on);
          eye.innerHTML = light.on ? ICONS.eye : ICONS.eyeOff;
        }
        eye.title = light.on ? `隐藏 ${name}` : `显示 ${name}`;
        eye.setAttribute("aria-label", eye.title);
        remove.title = `移除 ${name}`;
        remove.setAttribute("aria-label", remove.title);
        remove.disabled = lights.length < 2;
      });
    };
  };

  // Lights mode's handles over the preview: each light where it is, a sun
  // round the model on the side its light comes from, and for the picked
  // point light, an arrow along each axis, red X, green Y and blue Z, as
  // Blender's. Dragging a light moves it across the view, or a sun round
  // the model; dragging an arrow moves the light along that axis only
  const SUN_REACH = 1.4;
  // How far Lights mode stands back, with lights as far as SUN_REACH or a
  // little more in view. It stands further back to fit lights further away,
  // and scrolling zooms it in or out
  const LIGHTS_ZOOM = 0.42;
  // The zoom that puts every light where it's drawn now inside the
  // preview, as where they're drawn grows with the zoom
  const lightsFit = (current, box) => {
    const view = current.view;
    if (!view) return LIGHTS_ZOOM;
    const [cx, cy] = [view.left + view.width / 2, view.top + view.height / 2];
    let reach = 0;
    for (const light of current.settings.lights) {
      const at = project(current, placeOf(light));
      if (!at) continue;
      reach = Math.max(reach, Math.abs(at[0] - cx) / (box.width * 0.42), Math.abs(at[1] - cy) / (box.height * 0.42));
    }
    const zoom = current.lightsZoom ?? LIGHTS_ZOOM;
    return reach > 0 ? clamp(zoom / reach, 0.05, LIGHTS_ZOOM) : LIGHTS_ZOOM;
  };
  // `by` scales the view, or null fits every light in it again
  const zoomLights = (current, by) => {
    if (by === null) current.fitLights = true;
    else current.lightsZoom = clamp((current.lightsZoom ?? LIGHTS_ZOOM) * by, 0.05, 1);
    drawPreview();
  };
  const SVG = "http://www.w3.org/2000/svg";
  const project = (current, point) => {
    const { left, top, width, height, fov, aspect, distance } = current.view;
    const focal = 1 / Math.tan(fov / 2);
    const depth = distance - point[2];
    if (depth <= 0.01) return null;
    return [left + width / 2 + ((point[0] * focal) / aspect / depth) * 0.5 * width, top + height / 2 - ((point[1] * focal) / depth) * 0.5 * height, depth];
  };
  const placeOf = (light) => (light.type === "sun" ? sunDirection(light).map((value) => value * SUN_REACH) : light.position);
  const drawGizmo = (current) => {
    const { gizmo } = current;
    if (!gizmo || !current.view) return;
    gizmo.replaceChildren();
    if (current.mode !== "lights") return;
    const shape = (name, attributes, parent = gizmo) => {
      const element = parent.appendChild(document.createElementNS(SVG, name));
      for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
      return element;
    };
    const middle = project(current, [0, 0, 0]);
    if (!middle) return;
    // The picked light drawn last, over the others
    const order = current.settings.lights.map((light, i) => [light, i]).sort((a, b) => (a[1] === current.light) - (b[1] === current.light));
    for (const [light, i] of order) {
      const at = project(current, placeOf(light));
      if (!at) continue;
      const picked = i === current.light;
      const behind = light.type === "sun" ? sunDirection(light)[2] < 0 : at[2] > current.view.distance;
      const group = shape("g", { class: `handle${picked ? " picked" : ""}${light.on ? "" : " off"}${behind ? " behind" : ""}` });
      shape("line", { x1: middle[0], y1: middle[1], x2: at[0], y2: at[1], class: "ray" }, group);
      if (picked && light.type === "point") {
        for (const [axis, color] of [
          [0, "#f2545b"],
          [1, "#4cc38a"],
          [2, "#3d9bff"],
        ]) {
          const tip = project(current, light.position.map((value, k) => value + (k === axis ? 0.6 : 0)));
          if (!tip) continue;
          const arrow = shape("g", { class: "axis", "data-axis": axis }, group);
          shape("line", { x1: at[0], y1: at[1], x2: tip[0], y2: tip[1], stroke: color, class: "shaft" }, arrow);
          shape("circle", { cx: tip[0], cy: tip[1], r: 4.5, fill: color, class: "tip" }, arrow);
          shape("line", { x1: at[0], y1: at[1], x2: tip[0], y2: tip[1], class: "grab" }, arrow);
        }
      }
      if (light.type === "sun") {
        for (let k = 0; k < 8; k++) {
          const angle = (k * Math.PI) / 4;
          shape("line", { x1: at[0] + Math.cos(angle) * 8.5, y1: at[1] + Math.sin(angle) * 8.5, x2: at[0] + Math.cos(angle) * 11.5, y2: at[1] + Math.sin(angle) * 11.5, class: "beam" }, group);
        }
      }
      const knob = shape("circle", { cx: at[0], cy: at[1], r: 6, fill: light.color, class: "knob", "data-light": i }, group);
      const title = knob.appendChild(document.createElementNS(SVG, "title"));
      title.textContent = lightName(light, i);
    }
  };
  // Dragging the handles
  const dragGizmo = (current, event) => {
    const knob = event.target.closest?.(".knob");
    const arrow = event.target.closest?.(".axis");
    if (!knob && !arrow) return;
    event.preventDefault();
    event.stopPropagation();
    if (knob) current.light = +knob.dataset.light;
    const index = current.light;
    const axis = arrow ? +arrow.dataset.axis : null;
    const { gizmo } = current;
    gizmo.setPointerCapture(event.pointerId);
    current.dragging = true;
    const box = gizmo.getBoundingClientRect();
    let last = [event.clientX - box.left, event.clientY - box.top];
    syncControls();
    drawGizmo(current);
    const move = (moved) => {
      const light = current.settings.lights[index];
      if (!light || !current.view) return;
      const now = [moved.clientX - box.left, moved.clientY - box.top];
      const delta = [now[0] - last[0], now[1] - last[1]];
      last = now;
      let next;
      if (light.type === "sun") {
        // Round the model, on a sphere facing the camera, behind with Alt
        const middle = project(current, [0, 0, 0]);
        const edge = project(current, [SUN_REACH, 0, 0]);
        const radius = Math.max(8, Math.abs(edge[0] - middle[0]));
        let [x, y] = [(now[0] - middle[0]) / radius, (middle[1] - now[1]) / radius];
        const length = Math.hypot(x, y);
        if (length > 1) [x, y] = [x / length, y / length];
        const z = Math.sqrt(Math.max(0, 1 - x * x - y * y)) * (moved.altKey ? -1 : 1);
        next = { ...light, azimuth: Math.round((Math.atan2(x, z) * 180) / Math.PI), elevation: Math.round((Math.asin(clamp(y, -1, 1)) * 180) / Math.PI) };
      } else if (axis !== null) {
        const from = project(current, light.position);
        const to = project(current, light.position.map((value, k) => value + (k === axis ? 1 : 0)));
        if (!from || !to) return;
        const along = [to[0] - from[0], to[1] - from[1]];
        const length = along[0] ** 2 + along[1] ** 2;
        if (length < 1) return;
        const amount = (delta[0] * along[0] + delta[1] * along[1]) / length;
        const nearest = current.view.distance - 0.4;
        next = { ...light, position: light.position.map((value, k) => (k === axis ? clamp(Math.round((value + amount) * 100) / 100, -6, k === 2 ? Math.min(6, nearest) : 6) : value)) };
      } else {
        // Across the view, at the depth it's at
        const { width, height, fov, aspect, distance } = current.view;
        const depth = distance - light.position[2];
        const focal = 1 / Math.tan(fov / 2);
        const dx = ((delta[0] / width) * 2 * depth * aspect) / focal;
        const dy = -((delta[1] / height) * 2 * depth) / focal;
        next = { ...light, position: [clamp(Math.round((light.position[0] + dx) * 100) / 100, -6, 6), clamp(Math.round((light.position[1] + dy) * 100) / 100, -6, 6), light.position[2]] };
      }
      change({ lights: current.settings.lights.map((each, i) => (i === index ? next : each)) });
    };
    const up = () => {
      gizmo.removeEventListener("pointermove", move);
      gizmo.removeEventListener("pointerup", up);
      gizmo.removeEventListener("pointercancel", up);
      current.dragging = false;
      if (current.dirty) schedule();
    };
    gizmo.addEventListener("pointermove", move);
    gizmo.addEventListener("pointerup", up);
    gizmo.addEventListener("pointercancel", up);
  };

  // Where the light's handle moves in the preview: around its middle
  const lampSpace = (current) => {
    const box = current.preview.getBoundingClientRect();
    return { cx: box.width / 2, cy: box.height / 2, radius: Math.max(8, Math.min(box.width, box.height) / 2 - 12) };
  };
  const placeLamp = (current) => {
    if (!current.lamp) return;
    const key = current.settings.lights[0];
    current.lamp.hidden = current.mode === "lights" || key?.type !== "sun";
    if (current.lamp.hidden) return;
    const { cx, cy, radius } = lampSpace(current);
    const [x, y, z] = sunDirection(key);
    Object.assign(current.lamp.style, { left: `${cx + x * radius}px`, top: `${cy - y * radius}px`, background: key.color });
    current.lamp.classList.toggle("behind", z < 0);
    Object.assign(current.ring.style, { left: `${cx - radius}px`, top: `${cy - radius}px`, width: `${radius * 2}px`, height: `${radius * 2}px` });
  };

  const syncControls = () => {
    if (!edit) return;
    placeLamp(edit);
    edit.syncAnimation?.();
    edit.syncCamera?.();
    edit.syncTexture?.();
    edit.syncLights?.();
    for (const { control, range, number, swatch, box, buttons, select, readout, row, get } of edit.fields) {
      if (row && control.visible) row.hidden = !control.visible(edit.settings, edit);
      const value = get ? get(edit.settings) : control.get ? control.get(edit.settings) : edit.settings[control.key];
      if (select) {
        if (select.value !== value) select.value = value;
        continue;
      }
      if (buttons) {
        buttons.forEach((button, i) => button.setAttribute("aria-checked", String(control.choices[i].value === value)));
        try {
          if (readout) readout.textContent = control.readout(edit.settings, edit.node);
        } catch {}
        continue;
      }
      if (box) {
        box.checked = !!value;
        continue;
      }
      if (swatch) {
        if (swatch.dataset.value !== value) {
          swatch.dataset.value = value;
          swatch.style.background = value;
        }
        continue;
      }
      if (+range.value !== value) range.value = value;
      if (document.activeElement !== number) number.value = `${control.step && control.step < 1 ? (+value).toFixed(2) : value}${control.unit}`;
    }
  };

  // ---------- The image bar's button and keeping in step ----------

  // Edit 3D before Crop in the bar Figma shows above the toolbar for a
  // selected image, for one 3D layer. Crop is told by its icon
  const BAR = '[data-secondary-toolbelt="true"] > div';
  // By the shape of its frame, which Figma has drawn starting from
  // different corners
  const CROP = 'path[d*=".5.5V15h6V9"]';
  const selectedModel = (figma) => {
    try {
      const selection = figma.currentPage.selection;
      return selection.length === 1 && isModel(selection[0]) ? selection[0] : null;
    } catch {
      return null;
    }
  };
  const addBarButton = () => {
    const bar = document.querySelector(BAR);
    for (const ours of document.querySelectorAll("[data-ligma-3d-bar]")) {
      if (ours.parentElement !== bar) ours.remove();
    }
    if (!bar) return;
    const figma = state.on && api();
    const node = figma && selectedModel(figma);
    let crop = bar.querySelector(CROP)?.closest("button");
    if (crop?.parentElement !== bar) crop = null;
    let button = bar.querySelector("[data-ligma-3d-bar]");
    if (!node || !crop) {
      button?.remove();
      return;
    }
    if (!button) {
      button = Object.assign(document.createElement("button"), { type: "button", className: crop.className });
      button.setAttribute("data-ligma-3d-bar", "");
      const label = crop.querySelector("span")?.cloneNode(false) ?? document.createElement("span");
      label.textContent = "编辑 3D";
      button.innerHTML = ICONS.cube;
      button.append(label);
      // Pressed here, not handed to Figma's bar first, which may take the
      // press for itself
      for (const type of ["pointerdown", "mousedown"]) {
        button.addEventListener(type, (event) => {
          event.preventDefault();
          event.stopImmediatePropagation();
        });
      }
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        const target = selectedModel(api());
        if (!target) return;
        if (edit?.node === target) close();
        else open(target);
      });
    }
    if (crop.previousElementSibling !== button) crop.before(button);
  };

  // Double-clicking a selected 3D layer opens its editor, in place of
  // Figma's image editing. Figma tells a double click from two presses
  // itself, so the second press is kept from it, with what follows it. A
  // press the system counts as a second click is one too, as the first
  // may only have focused the page
  const DOUBLE_CLICK = 500;
  let lastPress = null;
  let swallowing = false;
  const swallow = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onLayer = (figma, canvas, node, event) => {
    try {
      const rect = canvas.getBoundingClientRect();
      const { bounds, zoom } = figma.viewport;
      const [x, y] = [bounds.x + (event.clientX - rect.left) / zoom, bounds.y + (event.clientY - rect.top) / zoom];
      const box = node.absoluteBoundingBox;
      return !!box && x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
    } catch {
      return false;
    }
  };
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"]) {
    addEventListener(
      type,
      (event) => {
        if (type !== "pointerdown") {
          if (!swallowing) return;
          swallow(event);
          if (type === "dblclick") swallowing = false;
          return;
        }
        swallowing = false;
        const canvas = state.on && event.button === 0 && mainCanvas();
        if (!canvas || event.target !== canvas) {
          lastPress = null;
          return;
        }
        const before = lastPress;
        const press = { at: event.timeStamp, x: event.clientX, y: event.clientY };
        lastPress = press;
        const twice = event.detail >= 2 || (before && press.at - before.at <= DOUBLE_CLICK && Math.hypot(press.x - before.x, press.y - before.y) <= 6);
        if (!twice) return;
        if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
        const figma = api();
        const node = figma && selectedModel(figma);
        if (!node || !onLayer(figma, canvas, node, event)) return;
        lastPress = null;
        swallowing = true;
        swallow(event);
        if (edit?.node !== node) open(node);
      },
      true,
    );
  }

  const liveSolid = (paint) => paint.type === "SOLID" && paint.color && (paint.blendMode ?? "NORMAL") === "NORMAL";
  const livePaints = (paints) => paints.filter((paint) => paint.visible !== false);
  const liveRgb = ({ color: { r, g, b }, opacity = 1 }) => `rgba(${r * 255}, ${g * 255}, ${b * 255}, ${opacity})`;
  const liveAxisAligned = ({ absoluteTransform: [[a, c], [b, d]] }) => a > 0 && d > 0 && Math.abs(b) < 1e-4 && Math.abs(c) < 1e-4;
  const liveEffects = (node) => (node.effects ?? []).filter((effect) => effect.visible !== false);
  const liveNormalBlend = (node) => !node.isMask && [undefined, "NORMAL", "PASS_THROUGH"].includes(node.blendMode);
  const livePlain = (node) => liveNormalBlend(node) && !liveEffects(node).length;
  const liveHasSquareCorners = (node) => [node.cornerRadius, node.topLeftRadius, node.topRightRadius, node.bottomLeftRadius, node.bottomRightRadius]
    .every((radius) => radius === undefined || radius === 0);
  const liveVisible = (node) => !node.removed && node.visible !== false && node.opacity !== 0;
  const liveExportable = (node, hasRenderBounds) => {
    if (!liveNormalBlend(node) || ["INSTANCE", "SECTION", "WIDGET", "EMBED", "VIDEO"].includes(node.type)) return false;
    // Layer blur is baked into the isolated PNG, including pixels outside its geometry
    if (liveEffects(node).some(({ type }) => type !== "LAYER_BLUR" || !hasRenderBounds)) return false;
    // A whole subtree can be exported, but not one depending on the live backdrop
    for (const paints of [node.fills, node.strokes]) {
      if (Array.isArray(paints) && livePaints(paints).some((paint) => paint.type === "VIDEO" || ![undefined, "NORMAL"].includes(paint.blendMode))) return false;
    }
    return !node.children?.some((child) => liveVisible(child) && !liveExportable(child, hasRenderBounds));
  };
  // Foreground blur can read model pixels even when its output is outside the replacement
  const liveReadsBackdrop = (node, area, clip) => {
    for (const effect of liveEffects(node)) {
      if (!["BACKGROUND_BLUR", "GLASS"].includes(effect.type)) continue;
      const bounds = node.absoluteRenderBounds;
      if (!bounds) return true;
      const box = intersectRect(bounds, clip);
      if (box.width <= 0 || box.height <= 0) continue;
      if (effect.type === "GLASS") {
        if (rectsOverlap(area, box)) return true;
        continue;
      }
      // Allow for the blur kernel's halo, not just the bounds of the frosted shape
      const [[a, c], [b, d]] = node.absoluteTransform;
      const radius = Math.max(effect.radius, effect.startRadius ?? 0);
      const pad = 3 * radius * Math.max(1, Math.abs(a) + Math.abs(c), Math.abs(b) + Math.abs(d));
      if (!Number.isFinite(pad) || rectsOverlap(area, {
        x: box.x - pad, y: box.y - pad, width: box.width + 2 * pad, height: box.height + 2 * pad,
      })) return true;
    }
    const childClip = node.clipsContent ? intersectRect(clip, node.absoluteBoundingBox) : clip;
    if (childClip && (childClip.width <= 0 || childClip.height <= 0)) return false;
    return node.children?.some((child) => liveVisible(child) && liveReadsBackdrop(child, area, childClip));
  };
  const liveHasEffects = (node) => liveEffects(node).length
    || node.children?.some((child) => liveVisible(child) && liveHasEffects(child));
  // Keep the native frame if a full-density snapshot would exceed the raster budget
  const liveSurfaceFits = (width, height) => width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 4_194_304;
  const liveStack = (page, player) => {
    const { node, settings } = player;
    const fills = livePaints(node.fills);
    if (node.type !== "RECTANGLE" || fitGrowth(settings) !== 1 || !liveAxisAligned(node) || !livePlain(node) || !liveHasSquareCorners(node)
      || (node.opacity ?? 1) !== 1 || livePaints(node.strokes ?? []).length || fills.length !== 1) return null;
    const [fill] = fills;
    if (fill.type !== "IMAGE" || fill.imageHash !== settings.hash || fill.scaleMode !== "FILL" || (fill.opacity ?? 1) !== 1
      || (fill.blendMode ?? "NORMAL") !== "NORMAL" || Object.values(fill.filters ?? {}).some((value) => value !== 0)) return null;
    const [rawBase, ...extra] = livePaints(page.backgrounds ?? []);
    const base = rawBase ?? (extra.length ? null : { type: "SOLID", color: { r: 0.96, g: 0.96, b: 0.96 }, opacity: 1 });
    if (!base || extra.length || !liveSolid(base) || (base.opacity ?? 1) !== 1) return null;
    const target = node.absoluteBoundingBox;
    if (!target || target.width <= 0 || target.height <= 0) return null;
    for (const other of livePlayers.values()) {
      // Two opaque replacements cannot overlap: either could erase the other's model
      if (other !== player && liveVisible(other.node) && rectsOverlap(target, nodeWorldBounds(other.node, fitGrowth(other.settings)))) return null;
    }
    const chain = [];
    for (let at = node; at?.type !== "PAGE"; at = at.parent) {
      if (!at?.parent) return null;
      chain.unshift(at);
    }
    if (chain[0]?.parent.id !== page.id) return null;
    const below = [], above = [];
    let area = target;
    for (const ancestor of chain.slice(0, -1)) {
      if (ancestor.clipsContent) area = intersectRect(area, ancestor.absoluteBoundingBox);
    }
    if (area.width <= 0 || area.height <= 0) return null;
    let clip = null;
    const add = (list, siblings, foreground) => {
      for (const sib of siblings) {
        if (!liveVisible(sib)) continue;
        const renderBounds = sib.absoluteRenderBounds;
        const box = renderBounds ?? sib.absoluteBoundingBox;
        if (!box) return false;
        if (!rectsOverlap(box, area)) {
          // Geometry alone cannot rule out an effect extending into the replacement
          if ((!renderBounds && liveHasEffects(sib)) || (foreground && liveReadsBackdrop(sib, area, clip))) return false;
          continue;
        }
        if (!liveAxisAligned(sib) || !liveExportable(sib, !!renderBounds)) return false;
        list.push({ node: sib, box, clip });
      }
      return true;
    };
    for (const cur of chain) {
      const parent = cur.parent;
      if (parent.type !== "PAGE") {
        const box = parent.absoluteBoundingBox;
        if (!["FRAME", "GROUP", "SECTION"].includes(parent.type) || !box || !liveVisible(parent) || (parent.opacity ?? 1) !== 1
          || !livePlain(parent) || !liveAxisAligned(parent) || !liveHasSquareCorners(parent) || parent.itemReverseZIndex
          || livePaints(parent.strokes ?? []).length) return null;
        const paints = livePaints(parent.fills ?? []);
        if (paints.length > 1 || !paints.every(liveSolid)) return null;
        if (paints.length) below.push({ box, clip, paints });
        if (parent.clipsContent) clip = intersectRect(clip, box);
      }
      const children = parent.children;
      const index = children.findIndex((child) => child.id === cur.id);
      // A sibling mask can affect the model even if the mask itself doesn't overlap it
      if (index < 0 || children.some((child) => child.visible !== false && child.isMask)) return null;
      const upper = [];
      if (!add(below, children.slice(0, index), false) || !add(upper, children.slice(index + 1), true)) return null;
      above.unshift(...upper);
    }
    return { target, area, base, below, above, chain };
  };

  // Page notifications invalidate decoded snapshots, not each animation frame
  let livePage = null;
  let liveApi = null;
  let liveWatching = false;
  const invalidateLivePlayer = (player) => {
    player.revision = (player.revision ?? 0) + 1;
    if (!player.overlay) return;
    player.overlay.failedKey = "";
    discardLiveRaster(player.overlay);
    player.overlay.clipAt = undefined;
  };
  const invalidateLive = () => {
    for (const player of livePlayers.values()) invalidateLivePlayer(player);
  };
  const livePlanSignature = ({ target, area, base, below, above, chain }) => {
    const items = (list) => list.map(({ node, box, clip, paints }) => [node?.id, box, clip, paints?.map(liveRgb)]);
    return JSON.stringify([target, area, liveRgb(base), items(below), items(above), chain.map(({ id }) => id)]);
  };
  const liveLocalProperties = new Set(["fills", "strokes", "opacity", "effects", "visible", "x", "y", "relativeTransform"]);
  const onLiveChange = (event) => {
    // Only skip well-formed local property changes; style, structure and unknown host events are global
    const paths = [];
    try {
      const changes = event?.nodeChanges ?? event?.documentChanges;
      if (!Array.isArray(changes) || !changes.length) return invalidateLive();
      for (const { type, node, id, properties } of changes) {
        if (type !== "PROPERTY_CHANGE" || !node || node.removed || (id !== undefined && id !== node.id)
          || !Array.isArray(properties) || !properties.length || !properties.every((p) => liveLocalProperties.has(p))) return invalidateLive();
        const path = [];
        let at = node;
        for (; at && at.type !== "PAGE"; at = at.parent) {
          if (!at.id || ["COMPONENT", "COMPONENT_SET", "INSTANCE"].includes(at.type)) return invalidateLive();
          path.push(at.id);
        }
        if (!path.length || !at?.id) return invalidateLive();
        if (at.id === livePage.id) paths.push(path);
      }
    } catch { return invalidateLive(); }
    if (!paths.length) return;
    for (const player of livePlayers.values()) {
      const snapshot = player.overlay?.ready ?? player.overlay?.pending;
      if (snapshot && !paths.some(([id, ...ancestors]) => snapshot.chain.has(id)
        || [id, ...ancestors].some((ancestor) => snapshot.exports.has(ancestor)))) {
        try {
          // Recheck exclusions: a formerly distant node may now cover or sample the model
          const plan = liveStack(livePage, player);
          if (plan && livePlanSignature(plan) === snapshot.signature) continue;
        } catch {}
      }
      invalidateLivePlayer(player);
    }
  };
  const watchLivePage = (figma) => {
    const page = figma?.currentPage ?? null;
    if (page?.id === livePage?.id && figma === liveApi) return;
    try { livePage?.off("nodechange", onLiveChange); } catch {}
    try { liveApi?.off("documentchange", onLiveChange); } catch {}
    try { liveApi?.off("stylechange", invalidateLive); } catch {}
    livePage = page;
    liveApi = figma;
    liveWatching = false;
    invalidateLive();
    if (!page) return;
    try { page.on("nodechange", onLiveChange); liveWatching = true; } catch {}
    try { figma.on("documentchange", onLiveChange); liveWatching = true; } catch {}
    try { figma.on("stylechange", invalidateLive); } catch {}
    if (!liveWatching && typeof page.loadAsync === "function") {
      page.loadAsync().then(() => {
        if (livePage !== page || liveWatching) return;
        try { page.on("nodechange", onLiveChange); liveWatching = true; } catch {}
      }).catch(() => {});
    }
  };
  const liveMeetsEditor = (target, current) => {
    if (!current || current.node.removed) return false;
    const bounds = nodeWorldBounds(current.node, fitGrowth(current.settings));
    return !bounds || rectsOverlap(target, bounds) || rectsOverlap(target, current.node.absoluteRenderBounds);
  };
  const liveDemand = (figma, player) => {
    const { node, overlay } = player;
    const page = figma.currentPage;
    if (page.id !== livePage?.id || !state.on || document.hidden || !overlay.layer.isConnected
      || !overlay.canvas.isConnected || node.removed || !liveVisible(node) || edit?.node.id === node.id || closing?.node.id === node.id
      || storedSettings(node) !== player.stored) return null;
    const { zoom, bounds } = figma.viewport;
    const dpr = devicePixelRatio || 1;
    const scale = zoom * dpr;
    const rect = node.absoluteBoundingBox;
    if (!rect || liveMeetsEditor(rect, edit) || liveMeetsEditor(rect, closing)) return null;
    const { x, y, width, height } = rect;
    // Anchor the raster to the device grid, not to the fractional model edge
    const phase = (at) => Math.round((at - Math.floor(at)) * 1e6) % 1e6 / 1e6;
    const [left, top] = overlay.canvasBox ?? [0, 0];
    const px = phase((x - bounds.x) * scale + left * dpr), py = phase((y - bounds.y) * scale + top * dpr);
    const pixelWidth = Math.ceil(width * scale + px), pixelHeight = Math.ceil(height * scale + py);
    if (!liveSurfaceFits(pixelWidth, pixelHeight)) return null;
    const key = `${page.id}:${player.revision ?? 0}:${scale}:${dpr}:${x},${y},${width},${height}:${node.absoluteTransform}:${px},${py}`;
    return { page, key, scale, pixelWidth, pixelHeight, px, py, dpr, width, height,
      left: left + (x - bounds.x) * zoom - px / dpr,
      top: top + (y - bounds.y) * zoom - py / dpr,
    };
  };
  // Shared by ready snapshots, in-progress snapshots and PNG decode buffers
  const LIVE_RASTER_PIXELS = 16_777_216;
  const LIVE_CAPTURE_SLOTS = 2;
  let liveRasterPixels = 0;
  let liveCaptures = 0;
  const discardLiveRaster = (overlay) => {
    overlay.layer.style.visibility = "hidden";
    overlay.pending?.cancel();
    overlay.ready?.dispose();
    overlay.ready = null;
  };
  const positionLiveRaster = (overlay, layers, { left, top }) => {
    const x = `${left - parseFloat(overlay.layer.style.left)}px`;
    const y = `${top - parseFloat(overlay.layer.style.top)}px`;
    for (const canvas of [layers.bg, layers.fg]) {
      if (!canvas) continue;
      if (canvas.style.left !== x) canvas.style.left = x;
      if (canvas.style.top !== y) canvas.style.top = y;
    }
  };
  const livePngSize = (bytes) => {
    if (bytes?.length >= 24) {
      const header = new DataView(bytes.buffer, bytes.byteOffset, 24);
      if (header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a
        && header.getUint32(8) === 13 && header.getUint32(12) === 0x49484452) {
        return [header.getUint32(16), header.getUint32(20)];
      }
    }
    throw new Error("Invalid layer PNG");
  };
  const captureLiveStack = async ({ scale, pixelWidth, pixelHeight, px, py }, { target, base, below, above }, layers, current) => {
    const raster = async (canvas, list, backdrop) => {
      const ctx = canvas.getContext("2d", { alpha: !backdrop });
      if (backdrop) {
        ctx.fillStyle = liveRgb(base);
        ctx.fillRect(0, 0, pixelWidth, pixelHeight);
      }
      ctx.setTransform(scale, 0, 0, scale, px - target.x * scale, py - target.y * scale);
      for (const { node, box, clip, paints } of list) {
        if (!current()) return null;
        ctx.save();
        if (clip) {
          ctx.beginPath();
          ctx.rect(clip.x, clip.y, clip.width, clip.height);
          ctx.clip();
        }
        if (paints) {
          for (const paint of paints) {
            ctx.fillStyle = liveRgb(paint);
            ctx.fillRect(box.x, box.y, box.width, box.height);
          }
        } else {
          const bytes = await node.exportAsync({ format: "PNG", contentsOnly: true, constraint: { type: "SCALE", value: scale } });
          if (!current()) return null;
          const [w, h] = livePngSize(bytes);
          const expectedW = box.width * scale, expectedH = box.height * scale;
          // Do not decode a bitmap larger than the reservation made from the render bounds
          if (!liveSurfaceFits(w, h) || w > Math.ceil(expectedW) || h > Math.ceil(expectedH)
            || expectedW - w > 1 || expectedH - h > 1) return null;
          const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
          try {
            if (!current() || image.width !== w || image.height !== h) return null;
            // Keep PNG rounding as padding instead of stretching the whole export
            ctx.drawImage(image, box.x, box.y, image.width / scale, image.height / scale);
          } finally {
            image.close();
          }
        }
        ctx.restore();
      }
      return canvas;
    };
    if (!await raster(layers.bg, below, true) || !current()) return false;
    return !layers.fg || !!await raster(layers.fg, above, false);
  };
  const prepareLiveOverlay = (figma, player, settling) => {
    const { overlay } = player;
    let demand;
    try { demand = liveDemand(figma, player); } catch {}
    const key = demand?.key;
    if (demand && key === overlay.ready?.key) {
      positionLiveRaster(overlay, overlay.ready, demand);
      return overlay.ready;
    }
    if (!demand || (overlay.pending && overlay.pending.key !== key) || overlay.ready) discardLiveRaster(overlay);
    if (!demand || settling || overlay.pending || overlay.failedKey === key || liveCaptures >= LIVE_CAPTURE_SLOTS) return null;
    const retry = overlay.retry?.key === key ? overlay.retry : null;
    if (retry && performance.now() < retry.at) return null;
    if (overlay.pressure?.key === key && liveRasterPixels + overlay.pressure.pixels > LIVE_RASTER_PIXELS) return null;
    const { page, scale, pixelWidth, pixelHeight, px, py, dpr, width, height } = demand;
    let plan;
    try { plan = liveStack(page, player); } catch {}
    if (!plan) {
      overlay.failedKey = key;
      return null;
    }
    let scratchPixels = 0;
    for (const { node, box } of [...plan.below, ...plan.above]) {
      if (!node) continue;
      const w = Math.ceil(box.width * scale), h = Math.ceil(box.height * scale);
      // exportAsync has no exact region crop; do not export a downscaled sibling
      if (!liveSurfaceFits(w, h)) {
        overlay.failedKey = key;
        return null;
      }
      scratchPixels = Math.max(scratchPixels, w * h);
    }
    const stackPixels = pixelWidth * pixelHeight * (plan.above.length ? 2 : 1);
    if (liveRasterPixels + stackPixels + scratchPixels > LIVE_RASTER_PIXELS) {
      overlay.pressure = { key, pixels: stackPixels + scratchPixels };
      return null;
    }
    overlay.pressure = null;
    liveRasterPixels += stackPixels + scratchPixels;
    liveCaptures++;
    const surface = () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: pixelWidth, height: pixelHeight });
      canvas.setAttribute(ROOT, "live-raster");
      Object.assign(canvas.style, {
        width: `${pixelWidth / dpr}px`, height: `${pixelHeight / dpr}px`,
        clipPath: `inset(${py / dpr}px ${(pixelWidth - px - width * scale) / dpr}px ${(pixelHeight - py - height * scale) / dpr}px ${px / dpr}px)`,
      });
      return canvas;
    };
    const dependencies = {
      signature: livePlanSignature(plan),
      chain: new Set(plan.chain.map(({ id }) => id)),
      exports: new Set([...plan.below, ...plan.above].flatMap(({ node }) => node ? [node.id] : [])),
    };
    const layers = { key, ...dependencies, bg: surface(), fg: plan.above.length ? surface() : null, dispose() {
      for (const canvas of [layers.bg, layers.fg]) if (canvas) {
        canvas.remove();
        canvas.width = canvas.height = 0;
      }
      liveRasterPixels -= stackPixels;
    } };
    const current = () => {
      try { return overlay.pending === job && player.overlay === overlay && liveDemand(figma, player)?.key === key; } catch { return false; }
    };
    const retryLater = () => {
      const delay = Math.min(4000, (retry?.delay ?? 250) * 2);
      overlay.retry = { key, delay, at: performance.now() + delay };
    };
    const job = { key, ...dependencies, cancel() {
      clearTimeout(timeout);
      overlay.pending = null;
      layers.dispose();
    } };
    overlay.pending = job;
    const timeout = setTimeout(() => {
      if (current()) retryLater();
      job.cancel();
    }, 5000);
    captureLiveStack(demand, plan, layers, current).then((complete) => {
      if (!current()) return;
      if (complete) {
        clearTimeout(timeout);
        overlay.pending = null;
        overlay.ready = layers;
        overlay.retry = null;
      } else overlay.failedKey = key;
    }, () => {
      if (current()) retryLater();
    }).finally(() => {
      // Figma exports cannot be aborted; a stale host call still occupies its slot
      liveCaptures--;
      liveRasterPixels -= scratchPixels;
      clearTimeout(timeout);
      if (overlay.pending === job) job.cancel();
    });
    return null;
  };
  const paintLiveOverlay = (overlay, drawn, width, height, layers) => {
    const { layer, picture, model } = overlay;
    if (model.width !== width || model.height !== height) Object.assign(model, { width, height });
    const ctx = model.getContext("2d");
    ctx.clearRect(0, 0, width, height);
    paintDrawn(ctx, drawn);
    if (layer.firstChild !== layers.bg) {
      picture.before(layers.bg);
      if (layers.fg) picture.after(layers.fg);
    }
    layer.style.visibility = "visible";
  };

  // Live canvas animation playback for 3D layers with `animPlay: true` even
  // when the 3D editor panel is closed. Never mutates `node.fills` so web
  // and other clients always see the baked static frame
  const invalidateLiveOverlaps = ({ node, settings }) => {
    const bounds = nodeWorldBounds(node, fitGrowth(settings));
    for (const peer of livePlayers.values()) {
      if (peer.node.id !== node.id && (!bounds || rectsOverlap(bounds, nodeWorldBounds(peer.node)))) invalidateLivePlayer(peer);
    }
  };
  const stopLive = (id) => {
    const player = livePlayers.get(id);
    if (!player) return;
    livePlayers.delete(id);
    invalidateLiveOverlaps(player);
    if (player.overlay) {
      discardLiveRaster(player.overlay);
      player.overlay.layer.remove();
      player.overlay = null;
    }
    release(player.scene);
  };
  const stopAllLive = () => {
    for (const id of [...livePlayers.keys()]) stopLive(id);
  };
  addEventListener("beforeunload", stopAllLive);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) invalidateLive();
  });

  let lastLiveScan = 0;
  let lastFullScan = 0;
  let lastLivePage = "";
  let lastLiveEdit = null;
  let knownModels = [];
  // The page's 3D layers, found by Figma by their data where it can, as
  // walking every layer of a large page through the API is slow
  const findModels = (page) => {
    try {
      return page.findAllWithCriteria({ sharedPluginData: { namespace: PLUGIN, keys: [SETTINGS] } }).filter(isModel);
    } catch {
      return page.findAll((node) => isModel(node));
    }
  };
  const scanLiveAnimations = (figma) => {
    const now = performance.now();
    const pageId = figma.currentPage?.id ?? "";
    if (pageId !== lastLivePage) {
      stopAllLive();
      lastLivePage = pageId;
      lastLiveScan = 0;
      lastFullScan = 0;
    }
    // An editor opened or closed, as on a layer just placed, looks again at once
    const editing = edit?.node ?? null;
    if (editing !== lastLiveEdit) {
      lastLiveEdit = editing;
      lastLiveScan = 0;
      lastFullScan = 0;
    }
    if (now - lastLiveScan < 700) return;
    lastLiveScan = now;
    // The whole page now and then, else only the 3D layers already found
    const full = now - lastFullScan > 4000;
    let nodes = [];
    if (full) {
      try {
        nodes = findModels(figma.currentPage);
      } catch {
        return;
      }
      knownModels = nodes;
      lastFullScan = now;
    } else nodes = knownModels;
    const wanted = new Map();
    for (const node of nodes) {
      if (node.removed) continue;
      // Recover any 3D layer left hidden in Figma by an earlier session or crash
      if (full && edit?.node !== node && closing?.node !== node) {
        unhide(node);
      }
      if (node.visible === false || edit?.node === node) continue;
      const settings = settingsOf(node);
      if (!settings?.animPlay || settings.animation < 0) continue;
      if (wanted.size >= MAX_LIVE) break;
      wanted.set(node.id, { node, settings });
    }
    for (const id of [...livePlayers.keys()]) {
      if (!wanted.has(id)) stopLive(id);
    }
    const canvas = mainCanvas();
    if (!canvas) return;
    for (const [id, { node, settings }] of wanted) {
      const stored = storedSettings(node);
      const source = JSON.stringify([settings.model, settings.textures]);
      const existing = livePlayers.get(id);
      if (existing?.source === source) {
        if (existing.stored !== stored) {
          invalidateLivePlayer(existing);
          invalidateLiveOverlaps(existing);
          invalidateLiveOverlaps({ node, settings });
        } else if (!liveWatching && existing.overlay?.ready) {
          try {
            const plan = liveStack(figma.currentPage, existing);
            if (!plan || livePlanSignature(plan) !== existing.overlay.ready.signature) invalidateLivePlayer(existing);
          } catch {
            invalidateLivePlayer(existing);
          }
        }
        existing.node = node;
        existing.settings = settings;
        existing.stored = stored;
        continue;
      }
      if (existing) stopLive(id);
      const player = {
        node,
        settings,
        scene: null,
        overlay: null,
        time: settings.animTime ?? 0,
        lastDraw: 0,
        lastTick: performance.now(),
        source,
        stored,
        loading: true,
      };
      livePlayers.set(id, player);
      invalidateLiveOverlaps(player);
      sceneOf(node, settings)
        .then((scene) => {
          if (livePlayers.get(id) !== player || node.removed || edit?.node === node) {
            release(scene);
            return;
          }
          if (!scene.rig?.animations?.length) {
            stopLive(id);
            return;
          }
          const c = mainCanvas();
          if (!c) {
            stopLive(id);
            return;
          }
          const layer = document.createElement("div");
          layer.setAttribute(ROOT, "overlay");
          layer.style.visibility = "hidden";
          const picture = layer.appendChild(document.createElement("div"));
          picture.setAttribute(ROOT, "live-picture");
          const model = picture.appendChild(document.createElement("canvas"));
          c.after(layer);
          player.scene = scene;
          player.overlay = { layer, picture, model, canvas: c, view: "" };
          player.loading = false;
          player.lastTick = performance.now();
        })
        .catch(() => { if (livePlayers.get(id) === player) stopLive(id); });
    }
  };

  const syncLiveNow = (figma) => {
    if (!figma || !state.on) return;
    lastLiveScan = 0;
    lastFullScan = 0;
    scanLiveAnimations(figma);
    watchLivePage(livePlayers.size ? figma : null);
  };

  // Closes the editor once its layer isn't selected, takes in an undo or redo, and makes the image again once the
  // layer's resized
  const tick = () => {
    const figma = state.on && api();
    if (!figma) {
      close();
      stopAllLive();
      watchLivePage(null);
      return;
    }
    // An undo back to a step Figma ended while the editor had the image
    // hidden, as picking another layer does, shows it again. Not undone
    // with the next undo, which goes on past that step
    for (const node of hiddenOnce) {
      if (node.removed) hiddenOnce.delete(node);
      else if (edit?.node !== node && closing?.node !== node) unhide(node);
    }
    try {
      const selKey = (figma.currentPage?.selection ?? []).map((n) => n.id).join(",");
      if (selKey !== lastSelectionKey) {
        lastSelectionKey = selKey;
        selectionChangeRev++;
      }
    } catch {}
    scanLiveAnimations(figma);
    watchLivePage(livePlayers.size ? figma : null);
    const current = edit;
    if (current) {
      if (current.node.removed || selectedModel(figma) !== current.node) {
        // Another 3D layer picked, as a copy just made of this one, has the
        // editor in its place
        const next = selectedModel(figma);
        close();
        if (next) open(next, current);
        return;
      }
      if (!current.committing && !current.dirty && !current.dragging) {
        const stored = storedSettings(current.node);
        const saved = stored !== current.stored && settingsOf(current.node);
        current.stored = stored;
        if (saved) {
          current.settings = saved;
          current.hash = saved.hash;
          const picked = Object.fromEntries([...current.scene.picked].map(([key, { name }]) => [key, name]));
          if (JSON.stringify(saved.textures) !== JSON.stringify(picked)) {
            scenes.delete(sceneKey(current.node, saved));
            sceneOf(current.node, saved)
              .then((scene) => {
                if (edit !== current) return;
                const before = current.scene;
                current.scene = scene;
                release(before);
                buildMaterials(current);
                syncControls();
                drawPreview();
              })
              .catch(() => {});
          }
          syncControls();
          drawPreview();
        }
      }
      if (current.overlay) positionOverlay(current);
    }
    const node = selectedModel(figma);
    if (!node) return;
    const saved = settingsOf(node);
    const [width, height] = saved?.size ?? [0, 0];
    if (!saved || (Math.abs(node.width - width) < 0.5 && Math.abs(node.height - height) < 0.5)) return;
    // Only once it's stopped changing, not on every step of a resize
    const size = `${node.id}:${node.width}x${node.height}`;
    if (size !== lastSize) {
      lastSize = size;
      return;
    }
    if (current?.node === node) {
      // Not tried again every tick once it's failed, until it's changed
      if (!current.committing && !current.dragging && !current.failed) {
        drawPreview();
        commit(current);
      }
      return;
    }
    // Resized without the editor open, tried once for each size
    if (resizing === node.id || failedSize === size) return;
    resizing = node.id;
    sceneOf(node, saved)
      .then((scene) => {
        if (edit?.node === node || node.removed) return;
        const quiet = { node, scene, settings: saved, hash: saved.hash, dirty: false, committing: null };
        return commit(quiet);
      })
      .then((made) => {
        if (made === false) failedSize = size;
      })
      .catch(() => (failedSize = size))
      .finally(() => (resizing = null));
  };
  let resizing = null;
  let failedSize = "";
  let lastSize = "";
  setInterval(() => {
    if (document.visibilityState === "visible") tick();
  }, 250);

  // Keeps overlays synced as the canvas pans and zooms, and advances active
  // 3D animations in both the editor panel and live canvas layers. While
  // the canvas pans or zooms, frames are only moved with it, and drawn
  // again once it settles, so Figma's own drawing isn't held up
  let liveView = "";
  let liveViewAt = 0;
  let liveTurn = 0;
  let liveCost = 8;
  const SETTLE = 140;
  const follow = (now = performance.now()) => {
    const figma = state.on && !document.hidden ? api() : null;
    let settling = false;
    if (figma) {
      try {
        const { bounds, zoom } = figma.viewport;
        const view = `${bounds.x},${bounds.y},${zoom}`;
        if (view !== liveView) {
          liveView = view;
          liveViewAt = now;
        }
        settling = now - liveViewAt < SETTLE;
      } catch {}
    }
    const current = edit;
    if (current) {
      if (current.previewPlaying && current.settings.animation >= 0 && !current.dragging) {
        const anim = current.scene.rig?.animations?.[current.settings.animation];
        if (anim && anim.duration > 0) {
          const dt = current.lastAnimTick ? Math.min(0.1, (now - current.lastAnimTick) / 1000) : 0;
          if (settling && current.overlay) positionOverlay(current);
          else if (!current.lastAnimTick || now - current.lastAnimTick >= 33) {
            current.lastAnimTick = now;
            current.settings.animTime = ((current.settings.animTime ?? 0) + dt * (current.settings.animSpeed ?? 1)) % anim.duration;
            current.syncAnimation?.();
            drawPreview();
            if (!current.overlay) showOverlay();
            else placeOverlay(current);
          }
        }
      } else if (current.overlay && figma) {
        try {
          const { bounds } = figma.viewport;
          const [[, , e], [, , f]] = current.node.absoluteTransform;
          const grow = fitGrowth(current.settings);
          const view = `${bounds.x},${bounds.y},${figma.viewport.zoom},${e},${f},${current.node.width * grow},${current.node.height * grow}`;
          const overlay = current.overlay;
          if (view !== overlay.view) {
            const box = positionOverlay(current);
            // Drawn again sharper once zooming in has settled, not every step
            clearTimeout(overlay.sharpen);
            if (box && box.pixels > (overlay.pixels ?? 0) * 1.25) overlay.sharpen = setTimeout(() => current.overlay === overlay && placeOverlay(current), 150);
          }
        } catch {}
      }
    }
    if (closing?.overlay && figma) {
      try {
        positionOverlay(closing);
      } catch {}
    }
    if (figma && livePlayers.size > 0) {
      // One layer drawn a frame, in turn, each no more often than the
      // drawing takes time for, so several playing never hold up the page
      const interval = clamp(liveCost * 3, 33, 100);
      const cap = livePlayers.size > 1 ? 512 : 640;
      const players = [...livePlayers];
      let drew = false;
      for (let k = 0; k < players.length; k++) {
        const [id, player] = players[(liveTurn + k) % players.length];
        if (player.loading || !player.scene || !player.overlay) continue;
        if (player.node.removed || player.node.visible === false || edit?.node === player.node || !player.overlay.canvas.isConnected) {
          stopLive(id);
          continue;
        }
        const overlay = player.overlay;
        const box = positionOverlay(player);
        if (!box?.visible) {
          discardLiveRaster(overlay);
          continue;
        }
        const layers = prepareLiveOverlay(figma, player, settling);
        if (!layers || settling || drew) continue;
        if (now - player.lastDraw < interval) continue;
        const anim = player.scene.rig?.animations?.[player.settings.animation];
        if (!anim) continue;
        const dt = Math.max(0, (now - player.lastTick) / 1000);
        player.lastTick = now;
        player.lastDraw = now;
        if (anim.duration > 0) {
          player.time = (player.time + dt * (player.settings.animSpeed ?? 1)) % anim.duration;
        }
        const [width, height] = frameSize(box, cap, 32);
        const started = performance.now();
        player.drawSettings = Object.assign(player.drawSettings ?? {}, player.settings, { animTime: player.time });
        const drawn = renderer.draw(player.scene, player.drawSettings, width, height, 1, { quick: true, direct: true });
        if (!drawn) {
          overlay.layer.style.visibility = "hidden";
          continue;
        }
        paintLiveOverlay(overlay, drawn, width, height, layers);
        liveCost = liveCost * 0.8 + (performance.now() - started) * 0.2;
        liveTurn = (liveTurn + k + 1) % players.length;
        drew = true;
      }
    }
    requestAnimationFrame(follow);
  };
  requestAnimationFrame(follow);

  // The layers panel's rows, for the cube on 3D layers. Figma's newer
  // panel, in Design mode, has a row's type icon as its one `role="img"`
  // outside the row's name; the older one, with layer previews (see
  // layers.rs), has the `object_row` classes
  const ROW = '[data-testid="layer-row"], [data-testid="layer-row-with-children"], [class*="object_row--row--"]';
  const ROW_ID = '[data-testid$="-layers-panel-row"]';
  const ROW_CONTENT = '[data-testid="tree-grid-row-content"]';
  const LAYER_ICON = '[class*="object_row--layerIcon--"]';
  const MARKED = "data-ligma-3d-layer";

  const style = document.createElement("style");
  style.textContent = `
    [${ROOT}="overlay"] { position: absolute; overflow: hidden; pointer-events: none; }
    [${MARKED}] > :not([${ROOT}="layer-icon"]) { display: none !important; }
    [${ROOT}="layer-icon"] { display: grid; place-items: center; width: 100%; height: 100%; }
    [${ROOT}="overlay"] { background: none !important; }
    [${ROOT}="overlay"] canvas, [${ROOT}="live-picture"] { position: absolute; left: 0; top: 0; transform-origin: 0 0; background: none !important; }
    [${ROOT}="live-picture"] canvas { width: 100%; height: 100%; }
    [${ROOT}="panel"] {
      position: fixed; z-index: 20; width: 272px; max-height: calc(100vh - 88px); display: flex; flex-direction: column; box-sizing: border-box;
      border-radius: 12px; border: 1px solid var(--color-border, #444);
      background: var(--color-bg, #2c2c2c); color: var(--color-text, #fff);
      box-shadow: var(--elevation-400-menu-panel, 0 8px 24px rgb(0 0 0 / 0.24), 0 2px 8px rgb(0 0 0 / 0.14));
      font: 400 11px/16px var(--ligma-font, Inter), "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
      user-select: none;
    }
    [${ROOT}="panel"] .head { display: flex; align-items: center; gap: 6px; height: 36px; padding: 0 6px 0 12px; cursor: grab; border-bottom: 1px solid var(--color-border, #444); }
    [${ROOT}="panel"] .head-mark { display: grid; place-items: center; width: 16px; height: 16px; flex: none; color: var(--color-icon-secondary, var(--color-icon, #b3b3b3)); }
    [${ROOT}="panel"] .title { font-weight: 600; white-space: nowrap; }
    [${ROOT}="panel"] .file { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-text-tertiary, var(--color-text-secondary, #b3b3b3)); }
    [${ROOT}="panel"] button.icon { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 5px; background: none; color: var(--color-icon, #fff); cursor: pointer; }
    [${ROOT}="panel"] button.icon:hover { background: var(--color-bg-hover, #383838); }
    [${ROOT}="panel"] .section.with-action { display: flex; align-items: center; justify-content: space-between; height: 24px; padding: 8px 0 4px; margin-right: -4px; box-sizing: content-box; }
    [${ROOT}="panel"] .section .fold { display: inline-flex; align-items: center; gap: 2px; height: 24px; margin-left: -4px; padding: 0 2px 0 4px; border: 0; border-radius: 5px; background: none; color: inherit; font: inherit; cursor: pointer; }
    [${ROOT}="panel"] .section .fold:hover { background: var(--color-bg-hover, #383838); }
    [${ROOT}="panel"] .section .fold svg { color: var(--color-icon-secondary, var(--color-icon, #b3b3b3)); transition: transform 120ms ease-out; }
    [${ROOT}="panel"] .section .fold[aria-expanded="false"] svg { transform: rotate(-90deg); }
    [${ROOT}="panel"] .rows[hidden] { display: none; }
    [${ROOT}="panel"] .section .fold:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: -2px; }
    [${ROOT}="panel"] .section.with-action .icon { color: var(--color-icon-secondary, var(--color-icon, #b3b3b3)); }
    [${ROOT}="panel"] .section.with-action .icon:hover { color: var(--color-icon, #fff); background: var(--color-bg-hover, #383838); }
    [${ROOT}="panel"] .texture { display: flex; align-items: center; gap: 2px; height: 32px; margin: 0 -6px 0 -4px; padding: 0 0 0 2px; border-radius: 5px; }
    [${ROOT}="panel"] .texture:hover, [${ROOT}="panel"] .texture:focus-within { background: var(--color-bg-hover, #383838); }
    [${ROOT}="panel"] .texture.dropping { background: var(--color-bg-selected, rgb(13 153 255 / 0.15)); box-shadow: inset 0 0 0 1px var(--color-border-selected, #0d99ff); }
    [${ROOT}="panel"] .texture .pick {
      display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; height: 32px; padding: 0 4px; border: 0; border-radius: 5px;
      background: none; color: inherit; font: inherit; text-align: left; cursor: pointer;
    }
    [${ROOT}="panel"] .texture .pick:focus-visible, [${ROOT}="panel"] .texture .icon:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: -2px; }
    [${ROOT}="panel"] .swatch-image { flex: none; width: 24px; height: 24px; border-radius: 4px; box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.1); background: var(--color-bg-secondary, #383838); }
    [${ROOT}="panel"] .texture.empty .swatch-image {
      background: none; box-shadow: none; outline: 1px dashed var(--color-border-strong, #6b6b6b); outline-offset: -1px;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%23999'%3E%3Cpath d='M12 8.5v7M8.5 12h7' stroke-linecap='round'/%3E%3C/svg%3E");
    }
    [${ROOT}="panel"] .texture .words { display: flex; flex-direction: column; min-width: 0; line-height: 14px; }
    [${ROOT}="panel"] .texture .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-text, #fff); }
    [${ROOT}="panel"] .texture .meta { overflow: hidden; text-overflow: ellipsis; color: var(--color-text-tertiary, #8a8a8a); font-variant-numeric: tabular-nums; white-space: nowrap; }
    [${ROOT}="panel"] .texture.empty .name { color: var(--color-text-secondary, #b3b3b3); }
    [${ROOT}="panel"] .texture.empty:hover .name { color: var(--color-text, #fff); }
    [${ROOT}="panel"] .texture .icon { flex: none; color: var(--color-icon-secondary, var(--color-icon, #b3b3b3)); }
    [${ROOT}="panel"] .texture .icon:hover { color: var(--color-icon, #fff); background: var(--color-bg-tertiary, #444); }
    [${ROOT}="panel"] .texture [hidden] { display: none; }
    [${ROOT}="panel"] .stage {
      position: relative; margin: 10px 12px 4px; border-radius: 8px; overflow: hidden;
      border: 1px solid var(--color-border, #444);
      background: var(--color-bg-secondary, #383838);
    }
    [${ROOT}="panel"] .gizmo { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: hidden; border-radius: 7px; }
    [${ROOT}="panel"] .lighting-mode .preview { cursor: default; }
    [${ROOT}="panel"] .gizmo .ray { stroke: rgb(255 255 255 / 0.35); stroke-width: 1; stroke-dasharray: 3 3; }
    [${ROOT}="panel"] .gizmo .beam { stroke: rgb(255 255 255 / 0.85); stroke-width: 1.5; stroke-linecap: round; }
    [${ROOT}="panel"] .gizmo .knob { stroke: #fff; stroke-width: 2; cursor: move; pointer-events: all; filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.5)); }
    [${ROOT}="panel"] .gizmo .picked .knob { stroke: var(--color-border-selected, #0d99ff); stroke-width: 2.5; }
    [${ROOT}="panel"] .gizmo .off { opacity: 0.4; }
    [${ROOT}="panel"] .gizmo .behind .knob { stroke-dasharray: 2 2; }
    [${ROOT}="panel"] .gizmo .shaft { stroke-width: 2; stroke-linecap: round; }
    [${ROOT}="panel"] .gizmo .grab { stroke: transparent; stroke-width: 12; pointer-events: stroke; cursor: grab; }
    [${ROOT}="panel"] .gizmo .tip { pointer-events: all; cursor: grab; }
    [${ROOT}="panel"] .modes {
      position: absolute; top: 6px; left: 6px; display: flex; gap: 2px; padding: 2px; border-radius: 7px;
      background: color-mix(in srgb, var(--color-bg, #2c2c2c) 82%, transparent);
      border: 1px solid var(--color-border, #444);
      backdrop-filter: blur(8px);
    }
    [${ROOT}="panel"] .modes .mode-pill {
      display: inline-flex; align-items: center; gap: 3px; height: 22px; padding: 0 7px 0 5px; border: 0; border-radius: 5px;
      background: none; color: var(--color-text-secondary, #b3b3b3); font: 500 10px/14px inherit; cursor: pointer; white-space: nowrap;
    }
    [${ROOT}="panel"] .modes .mode-pill svg { width: 14px; height: 14px; flex: none; }
    [${ROOT}="panel"] .modes .mode-pill:hover { background: var(--color-bg-hover, #383838); color: var(--color-text, #fff); }
    [${ROOT}="panel"] .modes .mode-pill[aria-checked="true"] { background: var(--color-bg-brand, #0d99ff); color: #fff; }
    [${ROOT}="panel"] .modes .mode-pill[aria-checked="true"] svg { stroke: #fff; }
    [${ROOT}="panel"] .modes .mode-pill:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: -2px; }
    [${ROOT}="panel"] .stage-actions {
      position: absolute; top: 6px; right: 6px; display: flex; align-items: center; gap: 2px; padding: 2px; border-radius: 7px;
      background: color-mix(in srgb, var(--color-bg, #2c2c2c) 82%, transparent);
      border: 1px solid var(--color-border, #444);
      backdrop-filter: blur(8px);
    }
    [${ROOT}="panel"] .stage-btn { width: 22px !important; height: 22px !important; border-radius: 5px !important; color: var(--color-icon-secondary, var(--color-text-secondary, #b3b3b3)) !important; }
    [${ROOT}="panel"] .stage-btn svg { width: 14px; height: 14px; }
    [${ROOT}="panel"] .stage-btn:hover { background: var(--color-bg-hover, #383838) !important; color: var(--color-text, #fff) !important; }
    [${ROOT}="panel"] .stage-btn:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: -2px; }
    [${ROOT}="panel"] .lighting-mode .lamp, [${ROOT}="panel"] .lighting-mode .ring { display: none; }
    [${ROOT}="panel"] .adds { display: flex; }
    [${ROOT}="panel"] .lights { display: flex; flex-direction: column; margin: 0 -6px 4px -4px; }
    [${ROOT}="panel"] .light { display: flex; align-items: center; height: 28px; padding-left: 2px; border-radius: 5px; }
    [${ROOT}="panel"] .light:hover { background: var(--color-bg-hover, #383838); }
    [${ROOT}="panel"] .light.picked { background: var(--color-bg-selected, rgb(13 153 255 / 0.2)); }
    [${ROOT}="panel"] .light.off .pick { opacity: 0.5; }
    [${ROOT}="panel"] .light .pick { display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0; height: 28px; padding: 0 4px; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    [${ROOT}="panel"] .light .pick:focus-visible, [${ROOT}="panel"] .light .icon:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: -2px; }
    [${ROOT}="panel"] .light .kind { display: grid; place-items: center; width: 16px; height: 16px; color: var(--color-icon-secondary, #b3b3b3); }
    [${ROOT}="panel"] .light .kind svg { width: 20px; height: 20px; }
    [${ROOT}="panel"] .light .dot { flex: none; width: 10px; height: 10px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.25); }
    [${ROOT}="panel"] .light .icon { color: var(--color-icon-secondary, #b3b3b3); }
    [${ROOT}="panel"] .light .icon:hover { color: var(--color-icon, #fff); background: var(--color-bg-tertiary, #444); }
    [${ROOT}="panel"] .light .icon:disabled { visibility: hidden; }
    [${ROOT}="panel"] .adds .icon:disabled { opacity: 0.4; pointer-events: none; }
    [${ROOT}="panel"] [hidden] { display: none !important; }
    [${ROOT}="panel"] .ring { position: absolute; box-sizing: border-box; border: 1px dashed var(--color-border-strong, rgb(255 255 255 / 0.35)); border-radius: 50%; pointer-events: none; opacity: 0; transition: opacity 120ms; }
    [${ROOT}="panel"] .stage:hover .ring, [${ROOT}="panel"] .stage.lighting .ring { opacity: 1; }
    [${ROOT}="panel"] .lamp {
      position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; box-sizing: border-box; border-radius: 50%; cursor: move; touch-action: none;
      border: 2px solid #fff; box-shadow: 0 0 0 1px rgb(0 0 0 / 0.45), 0 0 8px 1px rgb(255 220 120 / 0.55);
    }
    [${ROOT}="panel"] .lamp.behind { opacity: 0.45; border-style: dashed; box-shadow: 0 0 0 1px rgb(0 0 0 / 0.45); }
    [${ROOT}="panel"] .row.choices { grid-template-columns: 72px auto; justify-content: start; height: auto; min-height: 28px; row-gap: 2px; }
    [${ROOT}="panel"] .row.menu { grid-template-columns: 72px 1fr; }
    [${ROOT}="panel"] .row.menu select { height: 24px; min-width: 0; padding: 0 6px; border: 1px solid transparent; border-radius: 5px; background: var(--color-bg-secondary, #383838); color: var(--color-text, #fff); font: inherit; }
    [${ROOT}="panel"] .row.menu select:hover { border-color: var(--color-border, #444); }
    [${ROOT}="panel"] .row.menu select:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: -2px; }
    [${ROOT}="panel"] .segments { display: flex; gap: 2px; padding: 2px; border-radius: 6px; background: var(--color-bg-secondary, #383838); }
    [${ROOT}="panel"] .segments button { min-width: 28px; height: 20px; padding: 0 6px; border: 0; border-radius: 4px; background: none; color: var(--color-text-secondary, #b3b3b3); font: inherit; white-space: nowrap; cursor: pointer; }
    [${ROOT}="panel"] .segments button:hover { color: var(--color-text, #fff); }
    [${ROOT}="panel"] .segments button[aria-checked="true"] { background: var(--color-bg, #2c2c2c); color: var(--color-text, #fff); box-shadow: 0 0 0 1px var(--color-border, #444); }
    [${ROOT}="panel"] .readout { grid-column: 2; color: var(--color-text-tertiary, #8a8a8a); font-variant-numeric: tabular-nums; white-space: nowrap; }
    [${ROOT}="panel"] .row.toggle { display: flex; align-items: center; gap: 8px; color: var(--color-text, #fff); cursor: pointer; }
    [${ROOT}="panel"] .row.toggle input { margin: 0; accent-color: var(--color-bg-brand, #0d99ff); }
    [${ROOT}="panel"] .animation-box { padding-bottom: 6px; border-bottom: 1px solid var(--color-border, #444); }
    [${ROOT}="panel"] .pigma-camera-section { padding: 4px 0 8px; border-bottom: 1px solid var(--color-border, #444); }
    [${ROOT}="panel"] .pigma-camera-head { padding: 6px 0 4px; margin-right: 0; }
    [${ROOT}="panel"] .pigma-camera-title { font-weight: 600; }
    [${ROOT}="panel"] .pigma-camera-actions, [${ROOT}="panel"] .pigma-camera-draft-buttons { display: flex; align-items: center; gap: 4px; }
    [${ROOT}="panel"] .pigma-chip-btn {
      height: 22px; padding: 0 7px; border: 1px solid var(--color-border, #444); border-radius: 5px;
      background: var(--color-bg-secondary, #383838); color: var(--color-text, #fff); font: 500 10px/14px inherit; cursor: pointer; white-space: nowrap;
    }
    [${ROOT}="panel"] .pigma-chip-btn:hover:not(:disabled) { background: var(--color-bg-hover, #444); }
    [${ROOT}="panel"] .pigma-chip-btn.primary { border-color: transparent; background: var(--color-bg-brand, #0d99ff); color: #fff; }
    [${ROOT}="panel"] .pigma-chip-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    [${ROOT}="panel"] .pigma-camera-draft-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 6px; margin: 4px 0 6px; padding: 5px 7px;
      border-radius: 6px; background: var(--color-bg-selected, rgb(13 153 255 / 0.14)); border: 1px solid var(--color-border-selected, #0d99ff);
    }
    [${ROOT}="panel"] .pigma-camera-draft-hint { color: var(--color-text, #fff); font-size: 11px; font-weight: 500; white-space: nowrap; }
    [${ROOT}="panel"] .pigma-camera-error {
      margin: 4px 0; padding: 5px 7px; border-radius: 6px; font-size: 11px; line-height: 15px;
      color: var(--color-text-danger, #f24822); background: rgb(242 72 34 / 0.12); border: 1px solid rgb(242 72 34 / 0.35);
    }
    [${ROOT}="panel"] .pigma-camera-fov-row { grid-template-columns: 72px 1fr 56px 0 !important; height: 28px; }
    [${ROOT}="panel"] .pigma-scrub-label { cursor: ew-resize; touch-action: none; }
    [${ROOT}="panel"] .pigma-fov-input-wrap {
      display: flex; align-items: center; height: 24px; padding: 0 5px 0 4px; border-radius: 5px;
      background: var(--color-bg-secondary, #383838); border: 1px solid transparent; box-sizing: border-box;
    }
    [${ROOT}="panel"] .pigma-fov-input-wrap:focus-within { border-color: var(--color-border-selected, #0d99ff); }
    [${ROOT}="panel"] .pigma-fov-input {
      height: 22px; padding: 0; background: none !important; border: 0 !important; text-align: right;
      min-width: 0; font-variant-numeric: tabular-nums;
    }
    [${ROOT}="panel"] .pigma-fov-unit { color: var(--color-text-tertiary, #8a8a8a); margin-left: 1px; flex: none; }
    [${ROOT}="panel"] .pigma-camera-advanced-toggle {
      display: flex; align-items: center; justify-content: space-between; width: 100%; height: 24px; padding: 0 4px; margin: 2px -4px 0;
      border: 0; border-radius: 5px; background: none; color: var(--color-text-secondary, #b3b3b3); font: inherit; cursor: pointer;
    }
    [${ROOT}="panel"] .pigma-camera-advanced-toggle:hover { background: var(--color-bg-hover, #383838); color: var(--color-text, #fff); }
    [${ROOT}="panel"] .pigma-camera-advanced-toggle svg { transition: transform 120ms ease-out; }
    [${ROOT}="panel"] .pigma-camera-advanced-toggle[aria-expanded="false"] svg { transform: rotate(-90deg); }
    [${ROOT}="panel"] .pigma-camera-advanced { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
    [${ROOT}="panel"] .pigma-camera-group-label { margin-bottom: 3px; color: var(--color-text-secondary, #b3b3b3); font-size: 11px; }
    [${ROOT}="panel"] .pigma-axis-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; }
    [${ROOT}="panel"] .pigma-axis-cell {
      display: flex; align-items: center; gap: 3px; height: 24px; padding: 0 5px; border-radius: 5px;
      background: var(--color-bg-secondary, #383838); border: 1px solid transparent; box-sizing: border-box;
    }
    [${ROOT}="panel"] .pigma-axis-cell:focus-within { border-color: var(--color-border-selected, #0d99ff); }
    [${ROOT}="panel"] .pigma-axis-tag { color: var(--color-text-tertiary, #8a8a8a); font-size: 10px; font-weight: 600; flex: none; cursor: ew-resize; touch-action: none; }
    [${ROOT}="panel"] .pigma-axis-input { height: 22px; padding: 0; background: none !important; border: 0 !important; text-align: right; min-width: 0; font-variant-numeric: tabular-nums; }
    [${ROOT}="panel"] .pigma-camera-gesture-hint { color: var(--color-text-tertiary, #8a8a8a); font-size: 10px; line-height: 14px; }
    [${ROOT}="panel"] .anim-play-row { display: flex; align-items: center; gap: 6px; height: 28px; }
    [${ROOT}="panel"] .anim-play-btn { flex: none; width: 24px; height: 24px; border-radius: 5px; background: var(--color-bg-secondary, #383838); color: var(--color-text, #fff); }
    [${ROOT}="panel"] .anim-play-btn:hover { background: var(--color-bg-hover, #444); }
    [${ROOT}="panel"] .anim-range { flex: 1; min-width: 0; margin: 0; accent-color: var(--color-bg-brand, #0d99ff); }
    [${ROOT}="panel"] .anim-time { flex: none; min-width: 58px; text-align: right; font-variant-numeric: tabular-nums; color: var(--color-text-secondary, #b3b3b3); }
    [${ROOT}="panel"] .preview {
      display: block; width: 100%; height: 184px; cursor: grab; touch-action: none;
      background: repeating-conic-gradient(var(--color-bg-secondary, #383838) 0 25%, var(--color-bg, #2c2c2c) 0 50%) 0 0 / 12px 12px;
    }
    [${ROOT}="panel"] .preview:active { cursor: grabbing; }
    [${ROOT}="panel"] .hint { padding: 2px 12px 8px; font-size: 10px; line-height: 14px; color: var(--color-text-tertiary, var(--color-text-secondary, #b3b3b3)); border-bottom: 1px solid var(--color-border, #444); }
    [${ROOT}="panel"] button:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: -2px; }
    [${ROOT}="panel"] .preview:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: -2px; }
    [${ROOT}="panel"] .gizmo .knob, [${ROOT}="panel"] .gizmo .grab, [${ROOT}="panel"] .gizmo .tip { touch-action: none; }
    [${ROOT}="panel"] .controls { overflow-x: hidden; overflow-y: auto; padding: 2px 12px 10px; }
    [${ROOT}="panel"] .section { padding: 10px 0 4px; font-weight: 600; color: var(--color-text, #fff); }
    [${ROOT}="panel"] .row { display: grid; grid-template-columns: 72px 1fr 48px 20px; align-items: center; gap: 6px; height: 28px; }
    [${ROOT}="panel"] .row.plain { grid-template-columns: 72px 1fr 48px 0; }
    [${ROOT}="panel"] .label { color: var(--color-text-secondary, #b3b3b3); cursor: ew-resize; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; touch-action: none; }
    [${ROOT}="panel"] input[type="range"] { width: 100%; min-width: 0; margin: 0; accent-color: var(--color-bg-brand, #0d99ff); }
    [${ROOT}="panel"] .number {
      width: 100%; height: 24px; box-sizing: border-box; padding: 0 6px; border: 1px solid transparent; border-radius: 5px; outline: none;
      background: var(--color-bg-secondary, #383838); color: var(--color-text, #fff); font: inherit; text-align: right; font-variant-numeric: tabular-nums;
    }
    [${ROOT}="panel"] .number:focus { border-color: var(--color-border-selected, #0d99ff); }
    [${ROOT}="panel"] .swatch { width: 20px; height: 20px; padding: 0; border: 0; border-radius: 4px; box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.2), 0 0 0 1px var(--color-border, #444); cursor: pointer; }
    [${ROOT}="panel"] .swatch[aria-expanded="true"], [${ROOT}="panel"] .swatch:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: 1px; }
    [${ROOT}="panel"] .picker {
      position: fixed; z-index: 3; width: 224px; box-sizing: border-box; padding: 12px; display: flex; flex-direction: column; gap: 10px;
      border-radius: 12px; border: 1px solid var(--color-border, #444); background: var(--color-bg, #2c2c2c);
      box-shadow: var(--elevation-400-menu-panel, 0 8px 24px rgb(0 0 0 / 0.3), 0 2px 8px rgb(0 0 0 / 0.2));
    }
    [${ROOT}="panel"] .picker .square { position: relative; height: 150px; border-radius: 5px; cursor: crosshair; touch-action: none; }
    [${ROOT}="panel"] .picker .hue { position: relative; height: 12px; border-radius: 6px; cursor: ew-resize; touch-action: none; background: linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00); }
    [${ROOT}="panel"] .picker .knob { position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; box-sizing: border-box; border: 2px solid #fff; border-radius: 50%; box-shadow: 0 0 0 1px rgb(0 0 0 / 0.35), 0 1px 3px rgb(0 0 0 / 0.4); pointer-events: none; }
    [${ROOT}="panel"] .picker .hue .knob { top: 50%; }
    [${ROOT}="panel"] .picker .square:focus-visible, [${ROOT}="panel"] .picker .hue:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: 2px; }
    [${ROOT}="panel"] .picker .hex-row { display: flex; align-items: center; gap: 8px; height: 24px; padding: 0 8px; border-radius: 5px; background: var(--color-bg-secondary, #383838); }
    [${ROOT}="panel"] .picker .hex-row:focus-within { box-shadow: inset 0 0 0 1px var(--color-border-selected, #0d99ff); }
    [${ROOT}="panel"] .picker .dot { flex: none; width: 12px; height: 12px; border-radius: 3px; box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.25); }
    [${ROOT}="panel"] .picker .hex { flex: 1; min-width: 0; border: 0; outline: none; background: none; color: var(--color-text, #fff); font: inherit; text-transform: uppercase; font-variant-numeric: tabular-nums; }
    [${ROOT}="panel"] .picker .presets { display: grid; grid-template-columns: repeat(10, 1fr); gap: 4px; }
    [${ROOT}="panel"] .picker .presets button { aspect-ratio: 1; padding: 0; border: 0; border-radius: 50%; box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.25); cursor: pointer; }
    [${ROOT}="panel"] .picker .presets button[aria-pressed="true"], [${ROOT}="panel"] .picker .presets button:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: 1px; }
    [${ROOT}="panel"] .preset-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; margin: 0 -2px; }
    [${ROOT}="panel"] .preset {
      display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 4px 4px 3px; border: 0; border-radius: 6px;
      background: none; color: var(--color-text-secondary, #b3b3b3); font: inherit; cursor: pointer;
    }
    [${ROOT}="panel"] .preset canvas {
      width: 100%; aspect-ratio: 1; border-radius: 5px;
      background: repeating-conic-gradient(var(--color-bg-secondary, #383838) 0 25%, var(--color-bg, #2c2c2c) 0 50%) 0 0 / 8px 8px;
    }
    [${ROOT}="panel"] .preset:hover { background: var(--color-bg-hover, #383838); color: var(--color-text, #fff); }
    [${ROOT}="panel"] .preset[aria-pressed="true"] { color: var(--color-text, #fff); }
    [${ROOT}="panel"] .preset[aria-pressed="true"] canvas { box-shadow: 0 0 0 2px var(--color-border-selected, #0d99ff); }
    [${ROOT}="panel"] .preset:focus-visible { outline: 2px solid var(--color-border-selected, #0d99ff); outline-offset: -2px; }
    [${ROOT}="panel"] .stage.expanded {
      position: fixed; z-index: 2; margin: 0;
      box-sizing: border-box; border-radius: 12px; background: var(--color-bg, #2c2c2c);
      box-shadow: var(--elevation-400-menu-panel, 0 8px 24px rgb(0 0 0 / 0.3), 0 2px 8px rgb(0 0 0 / 0.2));
    }
    [${ROOT}="panel"] .stage.expanded .preview { height: 100%; }
    [${ROOT}="panel"] .stage.expanded .gizmo { border-radius: 11px; }
    [${ROOT}="panel"] .stage.expanded .modes { top: 10px; left: 10px; }
    [${ROOT}="panel"] .stage.expanded .stage-actions { top: 10px; right: 10px; }
    [${ROOT}="panel"] .foot { display: flex; justify-content: flex-end; padding: 8px 12px 10px; border-top: 1px solid var(--color-border, #444); }
    [${ROOT}="panel"] button.text { height: 24px; padding: 0 10px; border: 1px solid var(--color-border, #444); border-radius: 5px; background: none; color: var(--color-text, #fff); font: inherit; cursor: pointer; }
    [${ROOT}="panel"] button.text:hover { background: var(--color-bg-hover, #383838); }
  `;
  const addStyle = () => {
    if (!style.isConnected && document.head) document.head.append(style);
  };

  // ---------- The layers panel ----------

  // 3D layers show a cube in the layers panel rather than an image's icon,
  // named 3D model where the icon's named for its tooltip
  const LABEL = "3D 模型";
  const NAMES = ["data-tooltip", "aria-label"];
  const iconOf = (row) => {
    const old = row.querySelector(LAYER_ICON);
    if (old) return { icon: old, cube: ICONS.cube };
    const content = row.querySelector(ROW_CONTENT);
    const icon = [...row.querySelectorAll('[role="img"]')].find((each) => !content?.contains(each));
    return icon ? { icon, cube: ICONS.layer } : null;
  };
  // The names Figma gave the icon, put back once it's not a 3D layer's.
  // Only while they're still ours: a row reused for another layer has
  // Figma's names for that one
  const names = new WeakMap();
  const mark = (icon, cube) => {
    const ours = icon.appendChild(document.createElement("span"));
    ours.setAttribute(ROOT, "layer-icon");
    ours.innerHTML = cube;
    icon.setAttribute(MARKED, "");
    const before = {};
    for (const name of NAMES) {
      if (!icon.hasAttribute(name)) continue;
      before[name] = icon.getAttribute(name);
      icon.setAttribute(name, LABEL);
    }
    names.set(icon, before);
  };
  const unmark = (icon) => {
    icon.removeAttribute(MARKED);
    icon.querySelector(`[${ROOT}="layer-icon"]`)?.remove();
    for (const [name, value] of Object.entries(names.get(icon) ?? {})) {
      if (icon.getAttribute(name) === LABEL) icon.setAttribute(name, value);
    }
    names.delete(icon);
  };
  let marking = false;
  const markLayers = async () => {
    if (marking) return;
    const figma = state.on && api();
    const rows = document.querySelectorAll(ROW);
    if (!figma) {
      for (const icon of document.querySelectorAll(`[${MARKED}]`)) unmark(icon);
      return;
    }
    if (!rows.length) return;
    marking = true;
    try {
      const found = await Promise.all(
        [...rows].map(async (row) => {
          const id = row.querySelector(ROW_ID)?.dataset.testid?.slice(0, -"-layers-panel-row".length);
          let node = null;
          try {
            node = id ? await figma.getNodeByIdAsync(id) : null;
          } catch {}
          return [row, isModel(node)];
        }),
      );
      for (const [row, model] of found) {
        const { icon, cube } = (row.isConnected && iconOf(row)) || {};
        if (!icon) continue;
        const ours = icon.querySelector(`[${ROOT}="layer-icon"]`);
        if (model && !ours) {
          // Figma drew it again without ours, and maybe with its names
          if (icon.hasAttribute(MARKED)) unmark(icon);
          mark(icon, cube);
        } else if (!model && icon.hasAttribute(MARKED)) unmark(icon);
      }
    } finally {
      marking = false;
    }
  };
  setInterval(() => {
    if (document.visibilityState === "visible") markLayers();
  }, 500);

  // `document`, not its <html>: WebView2 runs this before there is one
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      addStyle();
      addBarButton();
    });
  }).observe(document, { childList: true, subtree: true });

  // From Ligma: the setting when it changes
  window.__ligma3d = {
    siblings: (job, files) => waiting.get(job)?.(files.map(([name, value]) => [name.toLowerCase(), fromBase64(value)])),
    set: (next) => {
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {}
      state = next;
      if (!state.on) {
        close();
        stopAllLive();
        watchLivePage(null);
      }
      addBarButton();
    },
  };
  // From another tab, or while this one was frozen and missed it
  const sync = () => {
    try {
      const stored = JSON.parse(localStorage.getItem(KEY));
      if (stored?.session === state.session && stored.rev > state.rev) window.__ligma3d.set(stored);
    } catch {}
  };
  addEventListener("storage", (event) => {
    if (event.key === KEY) sync();
    if (event.key === COPIED) edit?.syncPaste?.();
  });
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && sync());
})();
