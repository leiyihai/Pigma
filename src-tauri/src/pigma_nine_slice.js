// Windowless Headless Nine-Slice executor shared by Pi Panel and the external loopback bridge
// Relies on the single-source `@myfigma/nine-slice` bundle (`PigmaNineSliceCore`)

const NINE_SLICE_RECORD_KEY = 'myfigma.nineSlice.v1';
const NINE_SLICE_SHARED_NAMESPACE = 'myfigma_nine_slice';
const NINE_SLICE_SHARED_KEY = 'record';
const COMPACT_GAP = 50;
const COVERAGE_TOLERANCE = 0.01;
const ROTATION_TOLERANCE = 1e-6;

function normalizeNodeId(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(':')) return trimmed;
  const parts = trimmed.split('-');
  if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
    return `${parts[0]}:${parts[1]}`;
  }
  return trimmed;
}

function visibleFills(node) {
  if (!node || node.visible === false) return [];
  return 'fills' in node && Array.isArray(node.fills)
    ? node.fills.filter((fill) => fill && fill.visible !== false)
    : [];
}

function visibleImageFills(node) {
  return visibleFills(node).filter((fill) => fill.type === 'IMAGE');
}

function usesAutoLayout(node) {
  return !!node && 'layoutMode' in node && node.layoutMode !== 'NONE';
}

function hasVisibleStrokes(node) {
  return (
    !!node &&
    node.visible !== false &&
    'strokes' in node &&
    Array.isArray(node.strokes) &&
    node.strokes.some((stroke) => stroke && stroke.visible !== false)
  );
}

function hasVisibleEffects(node) {
  return (
    !!node &&
    node.visible !== false &&
    'effects' in node &&
    Array.isArray(node.effects) &&
    node.effects.some((effect) => effect && effect.visible !== false)
  );
}

function hasRoundedCorners(node) {
  if (!node) return false;
  if (typeof node.cornerRadius === 'number' && node.cornerRadius > 0) return true;
  return [
    node.topLeftRadius,
    node.topRightRadius,
    node.bottomLeftRadius,
    node.bottomRightRadius,
  ].some((radius) => typeof radius === 'number' && radius > 0);
}

function hasVisibleAppearance(node) {
  return hasRoundedCorners(node) || hasVisibleStrokes(node) || hasVisibleEffects(node);
}

function hasVisibleExtraContent(node) {
  return (
    visibleFills(node).length > 0 ||
    hasVisibleStrokes(node) ||
    hasVisibleEffects(node) ||
    hasRoundedCorners(node)
  );
}

function isRotated(node) {
  return !!node && 'rotation' in node && typeof node.rotation === 'number' && Math.abs(node.rotation) > ROTATION_TOLERANCE;
}

function coversComponent(child, component) {
  return (
    Math.abs(child.x) <= COVERAGE_TOLERANCE &&
    Math.abs(child.y) <= COVERAGE_TOLERANCE &&
    Math.abs(child.width - component.width) <= COVERAGE_TOLERANCE &&
    Math.abs(child.height - component.height) <= COVERAGE_TOLERANCE
  );
}

function isSliceNode(node) {
  return !!node && node.type === 'RECTANGLE' && /^切片 [1-3]-[1-3]$/.test(node.name);
}

function layerPixelSize(node) {
  const whole = (value) => Math.max(1, Math.round(value));
  return { width: whole(node.width), height: whole(node.height) };
}

function canvasMargins(core, imageSize, canvas, margins) {
  return imageSize.width === canvas.width && imageSize.height === canvas.height
    ? margins
    : core.scaleMargins(margins, imageSize, canvas);
}

function readPrivateRecord(component) {
  if (typeof component.getPluginData !== 'function') return { ok: false, value: '' };
  try {
    return { ok: true, value: component.getPluginData(NINE_SLICE_RECORD_KEY) || '' };
  } catch {
    return { ok: false, value: '' };
  }
}

function readSharedRecord(component) {
  if (typeof component.getSharedPluginData !== 'function') return '';
  try {
    return component.getSharedPluginData(NINE_SLICE_SHARED_NAMESPACE, NINE_SLICE_SHARED_KEY) || '';
  } catch {
    return '';
  }
}

function readNineSliceRecord(component) {
  const priv = readPrivateRecord(component);
  if (priv.ok && priv.value) return priv.value;
  return readSharedRecord(component);
}

function writeNineSliceRecord(component, raw) {
  let sharedOk = false;
  if (typeof component.setSharedPluginData === 'function') {
    try {
      component.setSharedPluginData(NINE_SLICE_SHARED_NAMESPACE, NINE_SLICE_SHARED_KEY, raw);
      sharedOk = true;
    } catch {
      sharedOk = false;
    }
  }
  let privateOk = false;
  if (typeof component.setPluginData === 'function') {
    try {
      component.setPluginData(NINE_SLICE_RECORD_KEY, raw);
      privateOk = true;
    } catch {
      privateOk = false;
    }
  }
  return sharedOk || privateOk;
}

function savedMargins(core, component) {
  const raw = readNineSliceRecord(component);
  if (!raw) return undefined;
  try {
    return core.parseSliceGeometry(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function rememberSlice(component, margins, overlap, imageSize) {
  const record = {
    schemaVersion: 1,
    margins: {
      left: margins.left,
      top: margins.top,
      right: margins.right,
      bottom: margins.bottom,
    },
    overlap: overlap === true,
    width: component.width,
    height: component.height,
    ...(imageSize ? { imageSize: { width: imageSize.width, height: imageSize.height } } : {}),
  };
  return writeNineSliceRecord(component, JSON.stringify(record));
}

function deriveSlice(component) {
  const byName = new Map(component.children.filter(isSliceNode).map((node) => [node.name, node]));
  const children = [...byName.values()];
  const overlap = children.some((child) => !Number.isInteger(child.x) || !Number.isInteger(child.y));
  const centerX = byName.get('切片 1-2');
  const centerY = byName.get('切片 2-1');
  const right = byName.get('切片 1-3');
  const bottom = byName.get('切片 3-1');
  return {
    overlap,
    margins: {
      left: centerX ? centerX.x + (overlap ? 0.5 : 0) : 0,
      top: centerY ? centerY.y : 0,
      right: right ? right.width - (overlap ? 0.5 : 0) : 0,
      bottom: bottom ? bottom.height : 0,
    },
  };
}

function validateMarginsObject(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, code: 'INVALID_MARGINS', error: '缺少有效的边距参数 margins（需包含 left、top、right、bottom）' };
  }
  const fields = ['left', 'top', 'right', 'bottom'];
  const margins = {};
  for (const field of fields) {
    const value = raw[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, code: 'INVALID_MARGINS', error: `边距 ${field} 必须为有限数字` };
    }
    if (value < 0) {
      return { ok: false, code: 'INVALID_MARGINS', error: '边距不能为负数' };
    }
    margins[field] = value;
  }
  return { ok: true, margins };
}

function checkPlanFits(core, size, margins, overlap, scopeLabel) {
  if (!Number.isFinite(size.width) || size.width <= 0 || !Number.isFinite(size.height) || size.height <= 0) {
    return { ok: false, code: 'INVALID_SIZE', error: `${scopeLabel}尺寸必须为有限正数` };
  }
  if (margins.left + margins.right >= size.width) {
    return {
      ok: false,
      code: 'INVALID_MARGINS',
      error: `左右边距之和（${margins.left + margins.right}）必须小于${scopeLabel}宽度（${size.width}）`,
    };
  }
  if (margins.top + margins.bottom >= size.height) {
    return {
      ok: false,
      code: 'INVALID_MARGINS',
      error: `上下边距之和（${margins.top + margins.bottom}）必须小于${scopeLabel}高度（${size.height}）`,
    };
  }
  try {
    core.createNineSlicePlan(size, margins, overlap);
    return { ok: true };
  } catch (error) {
    const msg = error && typeof error === 'object' && 'message' in error
      ? String(error.message).replace(/。$/, '')
      : '边距不适用于当前尺寸';
    return { ok: false, code: 'INVALID_MARGINS', error: msg };
  }
}

async function resolveNodeById(figma, nodeId) {
  if (typeof figma.getNodeByIdAsync === 'function') {
    return await figma.getNodeByIdAsync(nodeId);
  }
  if (typeof figma.getNodeById === 'function') {
    return figma.getNodeById(nodeId);
  }
  return null;
}

async function getImagePixelSize(figma, fill) {
  if (!fill || !fill.imageHash) return null;
  try {
    const image = figma.getImageByHash(fill.imageHash);
    if (!image || typeof image.getSizeAsync !== 'function') return null;
    const size = await image.getSizeAsync();
    if (size && Number.isFinite(size.width) && size.width > 0 && Number.isFinite(size.height) && size.height > 0) {
      return { width: size.width, height: size.height };
    }
  } catch {
    return null;
  }
  return null;
}

async function defaultDecodeImage(bytes) {
  if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function') {
    const blob = new Blob([bytes]);
    const bitmap = await createImageBitmap(blob);
    try {
      const width = bitmap.width;
      const height = bitmap.height;
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      const img = ctx.getImageData(0, 0, width, height);
      return { width, height, data: img.data };
    } finally {
      bitmap.close?.();
    }
  }
  if (typeof document !== 'undefined' && typeof Image !== 'undefined') {
    const blob = new Blob([bytes]);
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('无法解码图片像素'));
        el.src = url;
      });
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return { width, height, data: ctx.getImageData(0, 0, width, height).data };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  throw new Error('当前环境不支持图片像素解码');
}

async function defaultEncodePng(rgba) {
  if (typeof OffscreenCanvas === 'function') {
    const canvas = new OffscreenCanvas(rgba.width, rgba.height);
    const ctx = canvas.getContext('2d');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.data), rgba.width, rgba.height), 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = rgba.width;
    canvas.height = rgba.height;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.data), rgba.width, rgba.height), 0, 0);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((out) => (out ? resolve(out) : reject(new Error('PNG 编码失败'))), 'image/png');
    });
    return new Uint8Array(await blob.arrayBuffer());
  }
  throw new Error('当前环境不支持 PNG 编码');
}

function fail(code, error) {
  return { ok: false, code, error };
}

function inspectPlainImageComponent(component) {
  const children = Array.isArray(component.children) ? component.children : [];
  const rootImages = visibleImageFills(component);
  if (children.length === 0) {
    if (rootImages.length === 0) {
      return { ok: false, code: 'NOT_IMAGE', error: '该主组件不包含可见图片，未做修改' };
    }
    if (usesAutoLayout(component)) {
      return { ok: false, code: 'AUTO_LAYOUT', error: '该组件使用了 Auto Layout，普通单图组件升级不支持自动布局' };
    }
    if (visibleFills(component).length !== 1) {
      return { ok: false, code: 'EXTRA_CONTENT', error: '普通单图组件不能混入多填充或额外背景，未做修改' };
    }
    if (hasVisibleAppearance(component)) {
      return { ok: false, code: 'EXTRA_CONTENT', error: '普通单图组件不能带圆角、描边或效果，未做修改' };
    }
    return { ok: true, fill: rootImages[0] };
  }
  if (children.length > 1) {
    return { ok: false, code: 'MULTIPLE_CHILDREN', error: '普通单图组件只能包含一张可见图片，该组件有多个子层' };
  }
  const child = children[0];
  const childImages = visibleImageFills(child);
  if (childImages.length === 0) {
    return { ok: false, code: 'EXTRA_CONTENT', error: '普通单图组件的子层不是有效图片，未做修改' };
  }
  if (isRotated(child)) {
    return { ok: false, code: 'ROTATED', error: '图片子层存在旋转角度，不支持九宫格升级' };
  }
  if (usesAutoLayout(component) || usesAutoLayout(child)) {
    return { ok: false, code: 'AUTO_LAYOUT', error: '该组件或图片子层使用了 Auto Layout，不支持自动布局升级' };
  }
  if (hasVisibleExtraContent(component)) {
    return { ok: false, code: 'EXTRA_CONTENT', error: '普通单图组件根节点不能带额外填充、圆角、描边或效果' };
  }
  if (visibleFills(child).length !== 1) {
    return { ok: false, code: 'EXTRA_CONTENT', error: '图片子层存在多填充或非单图结构，未做修改' };
  }
  if ('children' in child && Array.isArray(child.children) && child.children.length > 0) {
    return { ok: false, code: 'EXTRA_CONTENT', error: '图片子层不能包含下级子节点，未做修改' };
  }
  if (hasVisibleAppearance(child)) {
    return { ok: false, code: 'IMAGE_CHILD_DECORATED', error: '图片子层带圆角、描边或效果，升级会丢失这些属性' };
  }
  if (!coversComponent(child, component)) {
    return { ok: false, code: 'IMAGE_CHILD_NOT_FILLED', error: '图片子层未完整铺满组件（需位于 0,0 且尺寸等于组件画布）' };
  }
  return { ok: true, fill: childImages[0] };
}

function findEditableComponent(core, component) {
  const children = Array.isArray(component.children) ? component.children : [];
  if (!children.length || !children.every(isSliceNode)) return null;
  const fills = children
    .map((child) => visibleImageFills(child)[0])
    .filter((fill) => !!fill);
  if (!fills.length || new Set(fills.map((fill) => fill.imageHash)).size !== 1) return null;
  const saved = savedMargins(core, component);
  const derived = deriveSlice(component);
  const canvas = { width: component.width, height: component.height };
  const imageSize = saved ? core.nineSliceImageSize(saved) : canvas;
  let margins = saved ? saved.margins : derived.margins;
  let overlap = saved ? saved.overlap : derived.overlap;
  if (!checkPlanFits(core, canvas, canvasMargins(core, imageSize, canvas, margins), overlap, '组件').ok) {
    if (!saved) return null;
    margins = core.scaleMargins(derived.margins, canvas, imageSize);
    overlap = derived.overlap;
    if (!checkPlanFits(core, canvas, derived.margins, overlap, '组件').ok) return null;
  }
  return { component, fill: fills[0], canvas, imageSize, margins, overlap, record: saved };
}

function restoreRecordSafe(component, previousRecord) {
  if (previousRecord) {
    writeNineSliceRecord(component, previousRecord);
    return;
  }
  if (typeof component.setSharedPluginData === 'function') {
    try { component.setSharedPluginData(NINE_SLICE_SHARED_NAMESPACE, NINE_SLICE_SHARED_KEY, ''); } catch { /* noop */ }
  }
  if (typeof component.setPluginData === 'function') {
    try { component.setPluginData(NINE_SLICE_RECORD_KEY, ''); } catch { /* noop */ }
  }
}

async function handleCreate(figma, core, node, rawMargins, params, codec) {
  if (node.type === 'INSTANCE') {
    return fail('INSTANCE_NOT_SUPPORTED', '选中的是组件实例，请先定位主组件后再操作九宫格');
  }
  if (node.type === 'COMPONENT') {
    return fail('COMPONENT_NOT_CONVERTIBLE', '选中的是主组件，请使用 upgrade 或 update 操作');
  }
  if (isRotated(node)) {
    return fail('ROTATED', '旋转图层不支持创建九宫格组件，请先将旋转角度归零');
  }
  if (usesAutoLayout(node.parent)) {
    return fail('AUTO_LAYOUT', '原图所在父容器使用了 Auto Layout，无法安全放置九宫格组件');
  }
  const fills = visibleFills(node);
  const imageFills = fills.filter((fill) => fill.type === 'IMAGE');
  if (imageFills.length === 0) {
    return fail('NOT_IMAGE', '请选择包含可见图片填充的普通图层');
  }
  if (fills.length !== 1) {
    return fail('MULTI_FILL', '仅支持单一图片填充的图层，多填充图层未做修改');
  }
  const fill = imageFills[0];
  if (!fill.imageHash) {
    return fail('IMAGE_UNREADABLE', '无法读取该图层的图片引用，未做修改');
  }
  const rawMode = typeof params.mode === 'string' ? params.mode.trim() : params.mode;
  const mode = rawMode === undefined || rawMode === null || rawMode === '' ? 'compact' : rawMode;
  if (mode !== 'direct' && mode !== 'compact') {
    return fail('INVALID_MODE', 'mode 仅支持 "direct" 或 "compact"');
  }
  const overlap = mode === 'compact' ? false : params.overlap === true;
  const outputName = typeof params.name === 'string' && params.name.trim() ? params.name.trim() : node.name;

  if (mode === 'direct') {
    const size = layerPixelSize(node);
    const margins = {
      left: Math.round(rawMargins.left),
      top: Math.round(rawMargins.top),
      right: Math.round(rawMargins.right),
      bottom: Math.round(rawMargins.bottom),
    };
    const fit = checkPlanFits(core, size, margins, overlap, '图片');
    if (!fit.ok) return fit;

    let component = null;
    try {
      component = core.createNineSliceComponent(figma, { ...size, fill }, margins, { overlap });
      component.name = outputName;
      if (node.parent && typeof node.parent.appendChild === 'function') {
        node.parent.appendChild(component);
      }
      component.x = node.x + node.width + COMPACT_GAP;
      component.y = node.y;
      if (!rememberSlice(component, margins, overlap, undefined)) {
        throw new Error('九宫格记录写入失败');
      }
      return {
        ok: true,
        componentId: component.id,
        name: component.name,
        width: component.width,
        height: component.height,
        margins,
        mode: 'direct',
      };
    } catch (error) {
      if (component && !component.removed) {
        try { component.remove(); } catch { /* noop */ }
      }
      return fail('CREATE_FAILED', `创建九宫格组件失败：${error?.message || String(error)}`);
    }
  }

  // compact mode: read bytes, decode RGBA, run single-source compactImage, encode PNG
  let sourceImage = null;
  try {
    const imgObj = figma.getImageByHash(fill.imageHash);
    if (!imgObj || typeof imgObj.getBytesAsync !== 'function') {
      return fail('IMAGE_UNREADABLE', '无法读取图片像素数据，未生成紧凑九宫格组件');
    }
    const bytes = await imgObj.getBytesAsync();
    if (!bytes || !bytes.length) {
      return fail('IMAGE_UNREADABLE', '图片像素数据为空，未生成紧凑九宫格组件');
    }
    const decode = codec?.decodeImage ?? defaultDecodeImage;
    sourceImage = await decode(bytes);
  } catch (error) {
    return fail('IMAGE_UNREADABLE', `无法解码图片像素数据：${error?.message || String(error)}`);
  }

  const integerMargins = {
    left: Math.round(rawMargins.left),
    top: Math.round(rawMargins.top),
    right: Math.round(rawMargins.right),
    bottom: Math.round(rawMargins.bottom),
  };
  const sourceFit = checkPlanFits(core, sourceImage, integerMargins, false, '原图');
  if (!sourceFit.ok) return sourceFit;

  let component = null;
  try {
    const compacted = core.compactImage(sourceImage, integerMargins);
    const encode = codec?.encodePng ?? defaultEncodePng;
    const pngBytes = await encode({
      width: compacted.plan.width,
      height: compacted.plan.height,
      data: compacted.data,
    });
    const newImage = figma.createImage(pngBytes);
    const compactFill = { type: 'IMAGE', scaleMode: 'FILL', imageHash: newImage.hash };
    const size = { width: compacted.plan.width, height: compacted.plan.height };
    const margins = compacted.plan.pixelMargins;
    component = core.createNineSliceComponent(figma, { ...size, fill: compactFill }, margins, { overlap: false });
    component.name = outputName;
    if (node.parent && typeof node.parent.appendChild === 'function') {
      node.parent.appendChild(component);
    }
    component.x = node.x + node.width + COMPACT_GAP;
    component.y = node.y;
    if (!rememberSlice(component, margins, false, size)) {
      throw new Error('九宫格记录写入失败');
    }
    return {
      ok: true,
      componentId: component.id,
      name: component.name,
      width: component.width,
      height: component.height,
      margins,
      mode: 'compact',
    };
  } catch (error) {
    if (component && !component.removed) {
      try { component.remove(); } catch { /* noop */ }
    }
    return fail('CREATE_FAILED', `创建紧凑九宫格组件失败：${error?.message || String(error)}`);
  }
}

async function handleUpgrade(figma, core, node, margins, params) {
  if (node.type === 'INSTANCE') {
    return fail('INSTANCE_NOT_SUPPORTED', '选中的是组件实例，请先定位主组件后再执行 upgrade');
  }
  if (node.type !== 'COMPONENT') {
    return fail('NOT_COMPONENT', 'upgrade 仅支持普通单图主组件');
  }
  if (isRotated(node)) {
    return fail('ROTATED', '旋转主组件不支持九宫格升级');
  }
  const inspection = inspectPlainImageComponent(node);
  if (!inspection.ok) return inspection;

  const imageSize = await getImagePixelSize(figma, inspection.fill);
  if (!imageSize) {
    return fail('IMAGE_UNREADABLE', '无法读取原图像素尺寸，未升级主组件');
  }
  const overlap = params.overlap === true;
  const imageFit = checkPlanFits(core, imageSize, margins, overlap, '原图');
  if (!imageFit.ok) return imageFit;

  const canvas = { width: node.width, height: node.height };
  const scaled = canvasMargins(core, imageSize, canvas, margins);
  const canvasFit = checkPlanFits(core, canvas, scaled, overlap, '组件');
  if (!canvasFit.ok) return canvasFit;

  const previousRecord = readNineSliceRecord(node);
  if (!rememberSlice(node, margins, overlap, imageSize)) {
    return fail('RECORD_WRITE_FAILED', '九宫格记录写入失败，未升级主组件');
  }
  try {
    core.applyNineSliceComponent(figma, node, { width: canvas.width, height: canvas.height, fill: inspection.fill }, scaled, { overlap });
    return {
      ok: true,
      componentId: node.id,
      name: node.name,
      width: node.width,
      height: node.height,
      margins,
      mode: 'upgrade',
    };
  } catch (error) {
    restoreRecordSafe(node, previousRecord);
    return fail('UPGRADE_FAILED', `升级九宫格主组件失败，已尝试回滚：${error?.message || String(error)}`);
  }
}

async function handleUpdate(figma, core, node, margins, params) {
  if (node.type === 'INSTANCE') {
    return fail('INSTANCE_NOT_SUPPORTED', '选中的是组件实例，请先定位主组件后再执行 update');
  }
  if (node.type !== 'COMPONENT') {
    return fail('NOT_COMPONENT', 'update 仅支持已有的九宫格主组件');
  }
  if (isRotated(node)) {
    return fail('ROTATED', '旋转主组件不支持更新九宫格切片');
  }
  const edit = findEditableComponent(core, node);
  if (!edit) {
    return fail('NOT_NINE_SLICE', '该组件不是可编辑的九宫格主组件（请先使用 upgrade 或 create）');
  }
  const overlap = params.overlap === undefined ? edit.overlap : params.overlap === true;
  const imageFit = checkPlanFits(core, edit.imageSize, margins, overlap, '原图');
  if (!imageFit.ok) return imageFit;

  const scaled = canvasMargins(core, edit.imageSize, edit.canvas, margins);
  const canvasFit = checkPlanFits(core, edit.canvas, scaled, overlap, '组件');
  if (!canvasFit.ok) return canvasFit;

  const previousRecord = readNineSliceRecord(node);
  const nextImageSize = edit.record?.imageSize ??
    (edit.canvas.width === edit.imageSize.width && edit.canvas.height === edit.imageSize.height ? undefined : edit.imageSize);
  try {
    core.applyNineSliceComponent(
      figma,
      node,
      { width: edit.imageSize.width, height: edit.imageSize.height, fill: edit.fill },
      margins,
      { overlap },
    );
    if (edit.canvas.width !== edit.imageSize.width || edit.canvas.height !== edit.imageSize.height) {
      node.resize(edit.canvas.width, edit.canvas.height);
    }
    if (!rememberSlice(node, margins, overlap, nextImageSize)) {
      restoreRecordSafe(node, previousRecord);
      return fail('RECORD_WRITE_FAILED', '九宫格切片已重建，但记录写入失败');
    }
    return {
      ok: true,
      componentId: node.id,
      name: node.name,
      width: node.width,
      height: node.height,
      margins,
      mode: 'update',
    };
  } catch (error) {
    restoreRecordSafe(node, previousRecord);
    return fail('UPDATE_FAILED', `更新九宫格主组件失败：${error?.message || String(error)}`);
  }
}

async function executeNineSlice(figma, core, params, codec) {
  if (!figma || typeof figma !== 'object') {
    return fail('NO_FIGMA_API', '当前标签页未就绪或无 Figma 插件 API');
  }
  if (!core || typeof core.createNineSlicePlan !== 'function') {
    return fail('MISSING_CORE', '未加载 @myfigma/nine-slice 单源核心');
  }
  if (!params || typeof params !== 'object') {
    return fail('INVALID_PARAMS', '缺少参数对象');
  }
  const action = params.action;
  if (action !== 'create' && action !== 'upgrade' && action !== 'update') {
    return fail('INVALID_ACTION', 'action 仅支持 "create"、"upgrade" 或 "update"');
  }
  const nodeId = normalizeNodeId(params.nodeId);
  if (!nodeId) {
    return fail('INVALID_PARAMS', '缺少目标图层 nodeId');
  }
  const marginsCheck = validateMarginsObject(params.margins);
  if (!marginsCheck.ok) return marginsCheck;

  const node = await resolveNodeById(figma, nodeId);
  if (!node || node.removed) {
    return fail('NODE_NOT_FOUND', `未找到目标图层 ${nodeId}`);
  }

  if (action === 'create') {
    return await handleCreate(figma, core, node, marginsCheck.margins, params, codec);
  }
  if (action === 'upgrade') {
    return await handleUpgrade(figma, core, node, marginsCheck.margins, params);
  }
  return await handleUpdate(figma, core, node, marginsCheck.margins, params);
}

if (typeof globalThis !== 'undefined') {
  globalThis.__pigmaExecuteNineSlice = executeNineSlice;
}
