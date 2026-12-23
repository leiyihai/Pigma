// One native evaluation per operation; nothing callable is installed in Figma.
// Uses the same live console plugin API as Ligma's Figwright adapter, not its
// generic runner or websocket. Positive integer dimensions are passed from the
// verified host PNG payload, and the read-only WebView2 SharedBuffer token is
// checked synchronously right before createImage and right before createRectangle.
({ fileKey, expected, png, width, height, layerName, deadline, gateId, tokenLo, tokenHi }) => {
  const unavailable = { kind: 'unavailable' };
  const stale = { kind: 'stale' };
  const unknown = { kind: 'unknown' };
  const needGate = { kind: 'needGate' };
  const gate = window.__myfigmaPiGate;
  const gateOk = () =>
    !!gate &&
    typeof tokenLo === 'number' && typeof tokenHi === 'number' &&
    (tokenLo !== 0 || tokenHi !== 0) &&
    gate.matches(gateId, tokenLo, tokenHi);

  if (expected) {
    if (!gateOk() || document.hidden || Date.now() >= deadline) return stale;
  } else {
    if (!gate || gate.id() !== gateId) return needGate;
  }

  function inspect() {
    const [kind, key] = location.pathname.split('/').slice(1);
    if (!['https://www.figma.com', 'https://figma.com'].includes(location.origin) ||
        !['design', 'file'].includes(kind) || key !== fileKey || document.hidden || Date.now() >= deadline) return null;
    const api = window.figma;
    if (window.__ligmaClosePlugin || api?.fileKey !== fileKey || api.editorType !== 'figma' || api.mode !== 'default' ||
        typeof api.createImage !== 'function' || typeof api.createRectangle !== 'function') return null;
    const page = api.currentPage;
    const center = api.viewport?.center;
    if (!Number.isFinite(center?.x) || !Number.isFinite(center?.y)) return null;
    const target = { fileKey, fileName: api.root?.name, pageId: page?.id, pageName: page?.name, documentEpoch: performance.timeOrigin };
    if (![target.fileName, target.pageId, target.pageName].every(value =>
      typeof value === 'string' && value.trim().length && value.length <= 512)) return null;
    return { api, page, target, center };
  }
  const sameTarget = (a, b) => a.fileKey === b.fileKey && a.pageId === b.pageId && a.documentEpoch === b.documentEpoch;

  let live;
  try { live = inspect(); } catch { return unavailable; }
  if (!live) return unavailable;
  const { api, page, target, center } = live;
  if (!expected) return { kind: 'target', target };
  if (!sameTarget(expected, target)) return stale;

  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || width > 8192 || height < 1 || height > 8192) {
    return unavailable;
  }
  if (typeof layerName !== 'string' || !layerName.trim().length || layerName.length > 128) {
    return unavailable;
  }
  const resolvedName = layerName.trim();
  const w = width;
  const h = height;

  let bytes;
  try {
    if (typeof png !== 'string' || !png.length) return unavailable;
    bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
  } catch {
    return unavailable;
  }

  // Synchronous last-use gate (a): right before api.createImage(bytes).
  let last;
  try { last = inspect(); } catch { return unavailable; }
  if (!gateOk()) return stale;
  if (!last || last.api !== api || !sameTarget(last.target, expected)) return stale;

  // createImage does not mutate any page layers; a throwing call (e.g., a
  // read-only file rejecting writes in default mode) is cleanly unavailable.
  let hash;
  try {
    const image = api.createImage(bytes);
    hash = image?.hash;
    if (typeof hash !== 'string' || !hash) return unavailable;
  } catch {
    return unavailable;
  }

  // Synchronous last-use gate (b): right after api.createImage(bytes) and
  // right before api.createRectangle().
  let bound;
  try { bound = inspect(); } catch { return unavailable; }
  if (!gateOk()) return stale;
  if (!bound || bound.api !== api || !sameTarget(bound.target, expected)) return stale;

  let node;
  try {
    node = api.createRectangle();
    if (node.parent?.id !== page.id || typeof node.id !== 'string' || !node.id) throw new Error();
    node.name = resolvedName;
    node.resize(w, h);
    node.x = center.x - w / 2;
    node.y = center.y - h / 2;
    node.fills = [{ type: 'IMAGE', imageHash: hash, scaleMode: 'FILL' }];
    return { kind: 'written', target: expected, nodeId: node.id };
  } catch {
    // A throwing mutation after createRectangle starts may have modified the
    // canvas; try best-effort cleanup while still reporting unknown.
    try { node?.remove(); } catch {}
    return unknown;
  }
}
