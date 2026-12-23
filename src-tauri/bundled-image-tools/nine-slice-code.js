"use strict";
(() => {
  // ../packages/nine-slice/src/index.ts
  function createNineSlicePlan(size, margins, overlap = false) {
    const { width, height } = size;
    if (![width, height].every((value) => Number.isFinite(value) && value > 0) || ![margins.left, margins.top, margins.right, margins.bottom].every((value) => Number.isFinite(value) && value >= 0) || margins.left + margins.right >= width || margins.top + margins.bottom >= height) {
      throw new RangeError("\u8FB9\u8DDD\u5FC5\u987B\u4E3A\u6709\u9650\u975E\u8D1F\u6570\uFF0C\u4E14\u5DE6\u53F3\u4E4B\u548C\u5C0F\u4E8E\u5BBD\u5EA6\u3001\u4E0A\u4E0B\u4E4B\u548C\u5C0F\u4E8E\u9AD8\u5EA6\uFF1B\u56FE\u7247\u5C3A\u5BF8\u5FC5\u987B\u4E3A\u6709\u9650\u6B63\u6570\u3002");
    }
    const columns = [margins.left, width - margins.left - margins.right, margins.right];
    const rows = [margins.top, height - margins.top - margins.bottom, margins.bottom];
    const xs = [0, margins.left, width - margins.right];
    const ys = [0, margins.top, height - margins.bottom];
    const constraints = ["MIN", "STRETCH", "MAX"];
    const slices = [];
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        if (columns[column] === 0 || rows[row] === 0) continue;
        let x = xs[column], sliceWidth = columns[column], sliceHeight = rows[row];
        if (overlap) {
          if (column < 2) sliceWidth += 1;
          if (row < 2) sliceHeight += 1;
          if (column > 0) {
            x -= 0.5;
            sliceWidth += 0.5;
          }
        }
        slices.push({
          x,
          y: ys[row],
          width: sliceWidth,
          height: sliceHeight,
          row,
          column,
          horizontal: constraints[column],
          vertical: constraints[row]
        });
      }
    }
    return { width, height, slices };
  }

  // ../packages/nine-slice/src/figma.ts
  function applyNineSliceComponent(host, component, image, margins, options = {}) {
    const plan = createNineSlicePlan(image, margins, options.overlap);
    const prepared = [];
    try {
      for (const slice of plan.slices) {
        const rect = host.createRectangle();
        prepared.push({ rect, slice });
        rect.name = `\u5207\u7247 ${slice.row + 1}-${slice.column + 1}`;
        rect.resize(slice.width, slice.height);
        rect.constraints = { horizontal: slice.horizontal, vertical: slice.vertical };
        rect.fills = [{
          ...image.fill,
          scaleMode: "CROP",
          imageTransform: [
            [slice.width / plan.width, 0, slice.x / plan.width],
            [0, slice.height / plan.height, slice.y / plan.height]
          ]
        }];
        rect.locked = true;
      }
    } catch (error) {
      for (const { rect } of prepared) {
        try {
          rect.remove();
        } catch (removeError) {
          console.error("\u6E05\u7406\u4E5D\u5BAB\u683C\u5207\u7247\u5931\u8D25", removeError);
        }
      }
      throw error;
    }
    const previousChildren = [...component.children];
    const previous = {
      width: component.width,
      height: component.height,
      fills: Array.isArray(component.fills) ? [...component.fills] : [],
      layoutMode: component.layoutMode
    };
    const touchedChildren = [];
    try {
      component.resize(plan.width, plan.height);
      component.fills = [];
      component.layoutMode = "NONE";
      for (const { rect, slice } of prepared) {
        component.appendChild(rect);
        rect.x = slice.x;
        rect.y = slice.y;
      }
      for (const child of previousChildren) {
        touchedChildren.push(child);
        child.remove();
      }
    } catch (error) {
      for (const { rect } of prepared) {
        try {
          if (!rect.removed) rect.remove();
        } catch (removeError) {
          console.error("\u6E05\u7406\u4E5D\u5BAB\u683C\u5207\u7247\u5931\u8D25", removeError);
        }
      }
      for (const child of touchedChildren) {
        try {
          component.appendChild(child);
        } catch (restoreError) {
          console.error("\u6062\u590D\u65E7\u5B50\u5C42\u5931\u8D25", restoreError);
        }
      }
      try {
        component.fills = previous.fills;
        component.layoutMode = previous.layoutMode;
        component.resize(previous.width, previous.height);
      } catch (restoreError) {
        console.error("\u6062\u590D\u7EC4\u4EF6\u586B\u5145\u6216\u5C3A\u5BF8\u5931\u8D25", restoreError);
      }
      throw error;
    }
    return component;
  }
  function createNineSliceComponent(host, image, margins, options = {}) {
    const component = host.createComponent();
    try {
      return applyNineSliceComponent(host, component, image, margins, options);
    } catch (error) {
      component.remove();
      throw error;
    }
  }

  // ../packages/nine-slice/src/record.ts
  function validMargins(value) {
    if (!value || typeof value !== "object") return false;
    const margins = value;
    return [margins.left, margins.top, margins.right, margins.bottom].every((item) => typeof item === "number" && Number.isFinite(item) && item >= 0);
  }
  function validSize(value) {
    return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 1e6;
  }
  function parseSliceGeometry(value) {
    if (!value || typeof value !== "object") return void 0;
    const record = value;
    if (record.schemaVersion !== 1 || !validMargins(record.margins) || typeof record.overlap !== "boolean" || !validSize(record.width) || !validSize(record.height)) return void 0;
    const imageSize = record.imageSize;
    return {
      schemaVersion: 1,
      margins: record.margins,
      overlap: record.overlap,
      width: record.width,
      height: record.height,
      ...imageSize && validSize(imageSize.width) && validSize(imageSize.height) ? { imageSize: { width: imageSize.width, height: imageSize.height } } : {}
    };
  }
  function nineSliceImageSize(record) {
    return record.imageSize ?? { width: record.width, height: record.height };
  }
  function scaleMargins(margins, from, to) {
    const scaleX = from.width > 0 && to.width > 0 ? to.width / from.width : 1;
    const scaleY = from.height > 0 && to.height > 0 ? to.height / from.height : 1;
    return {
      left: margins.left * scaleX,
      top: margins.top * scaleY,
      right: margins.right * scaleX,
      bottom: margins.bottom * scaleY
    };
  }

  // code.ts
  var NINE_SLICE_RECORD_KEY = "myfigma.nineSlice.v1";
  var NINE_SLICE_SHARED_NAMESPACE = "myfigma_nine_slice";
  var NINE_SLICE_SHARED_KEY = "record";
  var COVERAGE_TOLERANCE = 0.01;
  figma.showUI(__html__, { width: 360, height: 620, themeColors: true });
  var currentLang = "en";
  function preferences({ overlap = false, batchMode: batchMode2 = false, lang = "auto" }) {
    return { overlap, batchMode: batchMode2, lang, settingsVersion: 2 };
  }
  var notifications = {
    zh: { no_img: "\u274C \u8BF7\u5728\u753B\u5E03\u9009\u4E2D\u56FE\u7247\u56FE\u5C42", success: "\u2705 \u4E5D\u5BAB\u683C\u7EC4\u4EF6\u5DF2\u751F\u6210" },
    en: { no_img: "\u274C Please select at least one image layer", success: "\u2705 9-Slice Component Generated" },
    ja: { no_img: "\u274C \u753B\u50CF\u30EC\u30A4\u30E4\u30FC\u3092\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044", success: "\u2705 \u30B3\u30F3\u30DD\u30FC\u30CD\u30F3\u30C8\u4F5C\u6210\u5B8C\u4E86" },
    ko: { no_img: "\u274C \uC774\uBBF8\uC9C0 \uB808\uC774\uC5B4\uB97C \uC120\uD0DD\uD558\uC138\uC694", success: "\u2705 \uAD6C\uC131 \uC694\uC18C \uC0DD\uC131 \uC644\uB8CC" },
    ru: { no_img: "\u274C \u0412\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u0441\u043B\u043E\u0439 \u0441 \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u0435\u043C", success: "\u2705 \u041A\u043E\u043C\u043F\u043E\u043D\u0435\u043D\u0442 \u0441\u043E\u0437\u0434\u0430\u043D" },
    de: { no_img: "\u274C Bildebene ausw\xE4hlen", success: "\u2705 Komponente erstellt" },
    fr: { no_img: "\u274C S\xE9lectionnez un calque image", success: "\u2705 Composant g\xE9n\xE9r\xE9" }
  };
  function notify(key) {
    figma.notify(notifications[currentLang][key]);
  }
  function notifyLocalized(zh, en, options) {
    figma.notify(currentLang === "zh" ? zh : en, options);
  }
  function isLanguage(value) {
    return Object.prototype.hasOwnProperty.call(notifications, value);
  }
  function isImageNode(node) {
    return !!imageFill(node);
  }
  function visibleFills(node) {
    if (node.visible === false) return [];
    return "fills" in node && Array.isArray(node.fills) ? node.fills.filter((fill) => fill.visible !== false) : [];
  }
  function visibleImageFills(node) {
    return visibleFills(node).filter((fill) => fill.type === "IMAGE");
  }
  function usesAutoLayout(node) {
    return "layoutMode" in node && node.layoutMode !== "NONE";
  }
  function hasVisibleStrokes(node) {
    return node.visible !== false && "strokes" in node && Array.isArray(node.strokes) && node.strokes.some((stroke) => stroke.visible !== false);
  }
  function hasVisibleEffects(node) {
    return node.visible !== false && "effects" in node && Array.isArray(node.effects) && node.effects.some((effect) => effect.visible !== false);
  }
  function hasRoundedCorners(node) {
    const corner = node;
    return typeof corner.cornerRadius === "number" && corner.cornerRadius > 0 || [corner.topLeftRadius, corner.topRightRadius, corner.bottomLeftRadius, corner.bottomRightRadius].some((radius) => typeof radius === "number" && radius > 0);
  }
  function hasVisibleContent(node) {
    return visibleFills(node).length > 0 || hasVisibleStrokes(node) || hasVisibleEffects(node);
  }
  function childCount(node) {
    return "children" in node ? node.children.length : 0;
  }
  function hasVisibleAppearance(node) {
    return hasRoundedCorners(node) || hasVisibleStrokes(node) || hasVisibleEffects(node);
  }
  function hasVisibleExtraContent(node) {
    return hasVisibleContent(node) || hasRoundedCorners(node);
  }
  function coversComponent(child, component) {
    return Math.abs(child.x) <= COVERAGE_TOLERANCE && Math.abs(child.y) <= COVERAGE_TOLERANCE && Math.abs(child.width - component.width) <= COVERAGE_TOLERANCE && Math.abs(child.height - component.height) <= COVERAGE_TOLERANCE;
  }
  function isConvertibleImageNode(node) {
    return node.type !== "INSTANCE" && node.type !== "COMPONENT" && isImageNode(node);
  }
  function imageFill(node, fills = visibleFills(node)) {
    return fills.find((fill) => fill.type === "IMAGE");
  }
  function isSliceNode(node) {
    return node.type === "RECTANGLE" && /^切片 [1-3]-[1-3]$/.test(node.name);
  }
  function deriveSlice(component) {
    const byName = new Map(component.children.filter(isSliceNode).map((node) => [node.name, node]));
    const children = [...byName.values()];
    const overlap = children.some((child) => !Number.isInteger(child.x) || !Number.isInteger(child.y));
    const centerX = byName.get("\u5207\u7247 1-2");
    const centerY = byName.get("\u5207\u7247 2-1");
    const right = byName.get("\u5207\u7247 1-3");
    const bottom = byName.get("\u5207\u7247 3-1");
    return {
      overlap,
      margins: {
        left: centerX ? centerX.x + (overlap ? 0.5 : 0) : 0,
        top: centerY?.y ?? 0,
        right: right ? right.width - (overlap ? 0.5 : 0) : 0,
        bottom: bottom?.height ?? 0
      }
    };
  }
  function readPrivateRecord(component) {
    try {
      return { ok: true, value: component.getPluginData(NINE_SLICE_RECORD_KEY) };
    } catch {
      return { ok: false, value: "" };
    }
  }
  function readSharedRecord(component) {
    const shared = component;
    if (typeof shared.getSharedPluginData !== "function") return "";
    try {
      return shared.getSharedPluginData(NINE_SLICE_SHARED_NAMESPACE, NINE_SLICE_SHARED_KEY) || "";
    } catch {
      return "";
    }
  }
  function readNineSliceRecord(component) {
    const priv = readPrivateRecord(component);
    if (priv.ok && priv.value) return priv.value;
    return readSharedRecord(component);
  }
  function isMissingPluginIdError(error) {
    if (figma.__pigmaNoPluginId === true) return true;
    const message = error && typeof error === "object" && "message" in error ? String(error.message) : String(error ?? "");
    return /plugin.?id|without an id|from a plugin|not running.*plugin/i.test(message);
  }
  function writeSharedRecord(component, raw) {
    const shared = component;
    if (typeof shared.setSharedPluginData !== "function") return false;
    shared.setSharedPluginData(NINE_SLICE_SHARED_NAMESPACE, NINE_SLICE_SHARED_KEY, raw);
    return true;
  }
  function writeNineSliceRecord(component, raw) {
    try {
      component.setPluginData(NINE_SLICE_RECORD_KEY, raw);
      try {
        writeSharedRecord(component, raw);
      } catch {
      }
      return true;
    } catch (error) {
      if (isMissingPluginIdError(error)) {
        try {
          if (writeSharedRecord(component, raw)) return true;
        } catch (sharedError) {
          console.error("\u4FDD\u5B58\u5171\u4EAB\u4E5D\u5BAB\u683C\u4FE1\u606F\u5931\u8D25", sharedError);
          return false;
        }
      }
      console.error("\u4FDD\u5B58\u4E5D\u5BAB\u683C\u4FE1\u606F\u5931\u8D25", error);
      return false;
    }
  }
  function savedMargins(component) {
    const raw = readNineSliceRecord(component);
    if (!raw) return void 0;
    try {
      return parseSliceGeometry(JSON.parse(raw));
    } catch {
      return void 0;
    }
  }
  function canvasMargins(imageSize, canvas, margins) {
    return imageSize.width === canvas.width && imageSize.height === canvas.height ? margins : scaleMargins(margins, imageSize, canvas);
  }
  function planFits(size, margins, overlap) {
    try {
      createNineSlicePlan(size, margins, overlap);
      return true;
    } catch {
      return false;
    }
  }
  function findEditable(node) {
    if (!node) return null;
    const component = node.type === "COMPONENT" ? node : null;
    if (!component || !component.children.length || !component.children.every(isSliceNode)) return null;
    const fills = component.children.map((child) => imageFill(child)).filter((fill) => !!fill);
    if (!fills.length || new Set(fills.map((fill) => fill.imageHash)).size !== 1) return null;
    const saved = savedMargins(component);
    const derived = deriveSlice(component);
    const canvas = { width: component.width, height: component.height };
    const imageSize = saved ? nineSliceImageSize(saved) : canvas;
    let margins = saved?.margins ?? derived.margins;
    let overlap = saved?.overlap ?? derived.overlap;
    if (!planFits(canvas, canvasMargins(imageSize, canvas, margins), overlap)) {
      if (!saved) return null;
      margins = scaleMargins(derived.margins, canvas, imageSize);
      overlap = derived.overlap;
      if (!planFits(canvas, derived.margins, overlap)) return null;
    }
    return {
      component,
      margins,
      overlap,
      fill: fills[0],
      width: component.width,
      height: component.height,
      target: "component",
      imageSize,
      record: saved,
      legacy: !saved
    };
  }
  function inspectPlainImageComponent(node) {
    if (!node || node.type !== "COMPONENT") return null;
    const component = node;
    const children = component.children;
    const rootImages = visibleImageFills(component);
    if (children.length === 0) {
      if (rootImages.length === 0) return null;
      if (usesAutoLayout(component)) return { ok: false, reason: "auto-layout" };
      if (visibleFills(component).length !== 1) return { ok: false, reason: "extra-content" };
      if (hasVisibleAppearance(component)) return { ok: false, reason: "extra-content" };
      return { ok: true, fill: rootImages[0] };
    }
    if (children.length > 1) {
      if (rootImages.length === 0 && !children.some((child2) => visibleImageFills(child2).length > 0)) return null;
      return { ok: false, reason: "multiple-children" };
    }
    const child = children[0];
    const childImages = visibleImageFills(child);
    if (childImages.length === 0) return rootImages.length ? { ok: false, reason: "extra-content" } : null;
    if (usesAutoLayout(component) || usesAutoLayout(child)) return { ok: false, reason: "auto-layout" };
    if (hasVisibleExtraContent(component)) return { ok: false, reason: "extra-content" };
    if (visibleFills(child).length !== 1) return { ok: false, reason: "extra-content" };
    if (childCount(child) > 0) return { ok: false, reason: "extra-content" };
    if (hasVisibleAppearance(child)) return { ok: false, reason: "image-child-decorated" };
    if (!coversComponent(child, component)) return { ok: false, reason: "image-child-not-filled" };
    return { ok: true, fill: childImages[0] };
  }
  function upgradeRejection(node) {
    const inspection = inspectPlainImageComponent(node);
    return inspection && !inspection.ok ? inspection.reason : null;
  }
  async function imagePixelSize(fill) {
    if (!fill.imageHash) return null;
    try {
      const image = figma.getImageByHash(fill.imageHash);
      const size = image ? await image.getSizeAsync() : null;
      if (size && Number.isFinite(size.width) && size.width > 0 && Number.isFinite(size.height) && size.height > 0)
        return { width: size.width, height: size.height };
    } catch (error) {
      console.error("\u8BFB\u53D6\u539F\u56FE\u5C3A\u5BF8\u5931\u8D25", error);
    }
    return null;
  }
  async function findUpgradeable(node) {
    if (!node || node.type !== "COMPONENT") return null;
    const inspection = inspectPlainImageComponent(node);
    if (!inspection?.ok) return null;
    const imageSize = await imagePixelSize(inspection.fill);
    if (!imageSize) return null;
    const record = savedMargins(node);
    const usable = !!record && planFits(imageSize, record.margins, record.overlap);
    return {
      component: node,
      fill: inspection.fill,
      imageSize,
      margins: usable ? record.margins : { left: 0, top: 0, right: 0, bottom: 0 },
      overlap: usable ? record.overlap : false
    };
  }
  function rememberSlice(component, margins, overlap, imageSize) {
    const record = {
      schemaVersion: 1,
      margins,
      overlap,
      width: component.width,
      height: component.height,
      imageSize
    };
    return writeNineSliceRecord(component, JSON.stringify(record));
  }
  function editPayload(edit, editable) {
    return {
      margins: edit.margins,
      overlap: edit.overlap,
      target: edit.target,
      targetId: edit.component.id,
      name: edit.component.name,
      editable,
      legacy: edit.legacy,
      imageSize: { width: edit.imageSize.width, height: edit.imageSize.height }
    };
  }
  function upgradePayload(upgrade, editable) {
    return {
      margins: upgrade.margins,
      overlap: upgrade.overlap,
      target: "upgrade",
      targetId: upgrade.component.id,
      name: upgrade.component.name,
      editable,
      imageSize: { width: upgrade.imageSize.width, height: upgrade.imageSize.height }
    };
  }
  var previewVersion = 0;
  var batchMode = false;
  var batchSnapshot;
  var pageVersion = 0;
  function batchImagePreview({ node, name, width, height, scaleMode }) {
    return { id: node.id, name, width, height, scaleMode };
  }
  async function sendBatchPreview(snapshot) {
    const { token, items, page } = snapshot;
    const batch = { token, count: items.length };
    for (const { source } of items) {
      if (token !== previewVersion || !batchMatches(snapshot)) return;
      if (!source) continue;
      try {
        const image = figma.getImageByHash(source.hash);
        if (!image) continue;
        const bytes = await image.getBytesAsync();
        if (!sameBatchSource(source, page) || !bytes.length) continue;
        if (token === previewVersion && batchMatches(snapshot))
          figma.ui.postMessage({
            type: "update-preview",
            batch,
            bytes,
            width: source.width,
            height: source.height,
            plainImage: batchImagePreview(source)
          });
        return;
      } catch (error) {
        console.error("\u8BFB\u53D6\u6279\u91CF\u53C2\u8003\u56FE\u5931\u8D25", error);
      }
    }
    if (token === previewVersion && batchMatches(snapshot))
      figma.ui.postMessage({ type: "update-preview", batch, bytes: null });
  }
  async function sendSelectionToUI() {
    const version = ++previewVersion;
    const page = figma.currentPage;
    try {
      await page.loadAsync();
    } catch (error) {
      console.error("\u52A0\u8F7D\u5F53\u524D\u9875\u5931\u8D25", error);
    }
    if (version !== previewVersion || page !== figma.currentPage) return;
    const selection = [...page.selection];
    if (batchMode) {
      batchSnapshot = {
        token: version,
        page,
        root: figma.root,
        items: selection.map((node2) => ({ node: node2, name: node2.name, source: batchSource(node2, page) }))
      };
      await sendBatchPreview(batchSnapshot);
      return;
    }
    batchSnapshot = void 0;
    const batchAvailable = selection.some(isConvertibleImageNode);
    const node = selection[0];
    const edit = findEditable(node);
    let instanceComponent = null;
    if (!edit && node?.type === "INSTANCE") {
      try {
        instanceComponent = await node.getMainComponentAsync();
      } catch (error) {
        console.error("\u8BFB\u53D6\u5B9E\u4F8B\u4E3B\u7EC4\u4EF6\u5931\u8D25", error);
      }
    }
    if (version !== previewVersion) return;
    const view = edit ?? (instanceComponent ? findEditable(instanceComponent) : null);
    let upgrade = null;
    const upgradeTarget = node?.type === "COMPONENT" ? node : instanceComponent ?? void 0;
    if (!view && upgradeTarget) {
      upgrade = await findUpgradeable(upgradeTarget);
      if (version !== previewVersion) return;
    }
    const payload = edit ? editPayload(edit, true) : view ? editPayload(view, false) : upgrade ? upgradePayload(upgrade, node?.type === "COMPONENT") : null;
    const plainSource = !payload && node && isConvertibleImageNode(node) ? node : null;
    const unsupported = payload || !node ? null : node.type === "INSTANCE" ? "instance" : node.type === "COMPONENT" ? upgradeRejection(node) ?? "component" : plainSource ? null : "not-image";
    const fill = view?.fill ?? upgrade?.fill ?? (node ? imageFill(node) : void 0);
    const width = view?.imageSize.width ?? upgrade?.imageSize.width ?? (node && "width" in node ? node.width : 0);
    const height = view?.imageSize.height ?? upgrade?.imageSize.height ?? (node && "height" in node ? node.height : 0);
    const plainImage = plainSource ? { id: plainSource.id, name: plainSource.name, width, height, scaleMode: fill?.scaleMode ?? "FILL" } : void 0;
    try {
      const hash = fill?.imageHash;
      const image = hash ? figma.getImageByHash(hash) : null;
      if (image) {
        const bytes = await image.getBytesAsync();
        if (version === previewVersion) {
          figma.ui.postMessage({ type: "update-preview", bytes, width, height, edit: payload, unsupported, plainImage, batchAvailable });
        }
        return;
      }
    } catch (error) {
      console.error("\u8BFB\u53D6\u56FE\u7247\u9884\u89C8\u5931\u8D25", error);
    }
    if (version === previewVersion) {
      figma.ui.postMessage({
        type: "update-preview",
        bytes: null,
        edit: payload,
        batchAvailable,
        unsupported: unsupported ?? (plainSource ? "image-unreadable" : null)
      });
    }
  }
  async function initSettings() {
    let saved = {};
    try {
      saved = await figma.clientStorage.getAsync("nineSliceSettings") || {};
    } catch (error) {
      console.error("\u8BFB\u53D6\u8BBE\u7F6E\u5931\u8D25", error);
    }
    const settings = preferences(saved);
    if (saved.settingsVersion !== 2) {
      settings.overlap = false;
      settings.batchMode = false;
    }
    if (isLanguage(settings.lang)) currentLang = settings.lang;
    figma.ui.postMessage({ type: "init-settings", settings });
  }
  figma.on("selectionchange", () => {
    void sendSelectionToUI();
  });
  figma.on("currentpagechange", () => {
    ++pageVersion;
    pendingBatchPixels?.finish(null);
    void sendSelectionToUI();
  });
  void initSettings();
  void sendSelectionToUI();
  var sourceAppearanceKeys = [
    "x",
    "y",
    "relativeTransform",
    "absoluteTransform",
    "visible",
    "opacity",
    "blendMode",
    "fills",
    "fillStyleId",
    "strokes",
    "strokeStyleId",
    "strokeWeight",
    "strokeAlign",
    "strokeTopWeight",
    "strokeRightWeight",
    "strokeBottomWeight",
    "strokeLeftWeight",
    "strokeJoin",
    "strokeCap",
    "strokeMiterLimit",
    "dashPattern",
    "strokeGeometry",
    "cornerRadius",
    "cornerSmoothing",
    "topLeftRadius",
    "topRightRadius",
    "bottomLeftRadius",
    "bottomRightRadius",
    "effects",
    "effectStyleId",
    "fillGeometry",
    "boundVariables"
  ];
  function sourceAppearance(node) {
    return JSON.stringify(
      sourceAppearanceKeys.map((key) => Reflect.get(node, key)),
      (_key, value) => typeof value === "symbol" ? String(value) : value
    );
  }
  function batchSource(node, page) {
    if (node.removed || !isConvertibleImageNode(node) || "children" in node || node.type === "TEXT" || "isMask" in node && node.isMask) return null;
    const fills = visibleFills(node);
    const fill = fills.length === 1 ? imageFill(node, fills) : void 0;
    const parent = node.parent;
    if (!fill?.imageHash || !parent) return null;
    let layout;
    let ancestor = parent;
    while (ancestor.type !== "PAGE") {
      if (ancestor.type !== "FRAME" && ancestor.type !== "GROUP" && ancestor.type !== "SECTION") return null;
      if (usesAutoLayout(ancestor)) layout = ancestor;
      if (!ancestor.parent || ancestor.removed) return null;
      ancestor = ancestor.parent;
    }
    if (ancestor !== page) return null;
    let layoutParent = parent;
    while (layoutParent?.type === "GROUP") layoutParent = layoutParent.parent;
    const outerLayout = layoutParent?.type === "FRAME" && usesAutoLayout(layoutParent) ? layout : void 0;
    return {
      node,
      parent,
      anchor: outerLayout ?? node,
      destination: outerLayout ? page : parent,
      name: node.name,
      hash: fill.imageHash,
      scaleMode: fill.scaleMode,
      appearance: sourceAppearance(node),
      width: node.width,
      height: node.height
    };
  }
  function layerPixelSize({ width, height }) {
    const whole = (value) => Math.max(1, Math.round(value));
    return { width: whole(width), height: whole(height) };
  }
  function sameBatchSource(source, page) {
    const current = batchSource(source.node, page);
    return !!current && current.parent === source.parent && current.anchor === source.anchor && current.destination === source.destination && current.width === source.width && current.height === source.height && current.name === source.name && current.appearance === source.appearance;
  }
  function coordinateParent(parent) {
    while (parent.type === "GROUP") parent = parent.parent;
    return parent;
  }
  function pagePoint(parent, { x, y }) {
    if (parent.type === "PAGE") return { x, y };
    const [[a, b, tx], [c, d, ty]] = parent.absoluteTransform;
    return { x: a * x + b * y + tx, y: c * x + d * y + ty };
  }
  function localPoint(parent, x, y) {
    if (parent.type === "PAGE") return { x, y };
    const [[a, b, tx], [c, d, ty]] = parent.absoluteTransform;
    const det = a * d - b * c;
    return { x: (d * (x - tx) - b * (y - ty)) / det, y: (a * (y - ty) - c * (x - tx)) / det };
  }
  function boundsIn(node, parent) {
    const bounds = ("absoluteRenderBounds" in node ? node.absoluteRenderBounds : null) ?? node.absoluteBoundingBox;
    if (!bounds) return { x: node.x, y: node.y, width: node.width, height: node.height };
    const points = [bounds.x, bounds.x + bounds.width].flatMap((x) => [bounds.y, bounds.y + bounds.height].map((y) => localPoint(parent, x, y)));
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    return {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys)
    };
  }
  function clipAxes(parent, frame, size) {
    const project = (x, y) => {
      const point = pagePoint(parent, { x, y });
      return localPoint(frame, point.x, point.y);
    };
    const origin = project(0, 0), alongX = project(1, 0), alongY = project(0, 1);
    return ["x", "y"].map((axis) => {
      const xAxis = alongX[axis] - origin[axis], yAxis = alongY[axis] - origin[axis];
      const dx = xAxis * size.width, dy = yAxis * size.height;
      const min = -Math.min(0, dx) - Math.min(0, dy);
      const max = (axis === "x" ? frame.width : frame.height) - Math.max(0, dx) - Math.max(0, dy);
      return { atX: (x) => origin[axis] + xAxis * x, yAxis, min, max };
    });
  }
  function batchPosition(source, group, size) {
    const parent = coordinateParent(source.destination);
    const anchors = group.filter((item) => !item.node.removed && !item.anchor.removed && item.node.parent === item.parent).map((item) => boundsIn(item.anchor, parent));
    let startX = -Infinity, startY = Infinity;
    for (const anchor of anchors) {
      startX = Math.max(startX, anchor.x + anchor.width + COMPACT_GAP);
      startY = Math.min(startY, anchor.y);
    }
    if (!Number.isFinite(startX) || !Number.isFinite(startY)) return null;
    const obstacles = [];
    const clipLimits = [];
    let branch = null;
    for (let container = source.destination; container && "children" in container; container = container.parent) {
      if (container.type === "FRAME" && container.clipsContent) clipLimits.push(...clipAxes(parent, container, size));
      for (const item of container.children) {
        if (item.type !== "PAGE" && item !== branch && !item.removed && item.visible !== false)
          obstacles.push(boundsIn(item, parent));
      }
      if (container.type === "PAGE") break;
      branch = container;
    }
    obstacles.sort((a, b) => a.x - b.x);
    const rows = [startY];
    if (clipLimits.length) {
      const candidates = new Set(obstacles.flatMap((rect) => [rect.y - size.height, rect.y + rect.height]));
      const columns = /* @__PURE__ */ new Set([startX, ...obstacles.map((rect) => rect.x + rect.width + COMPACT_GAP)]);
      for (const x of columns) {
        if (x < startX) continue;
        let minY = -Infinity, maxY = Infinity;
        for (const { atX, yAxis, min, max } of clipLimits) {
          if (Math.abs(yAxis) < 1e-9) continue;
          const a = (min - atX(x)) / yAxis, b = (max - atX(x)) / yAxis;
          minY = Math.max(minY, Math.min(a, b));
          maxY = Math.min(maxY, Math.max(a, b));
        }
        if (minY <= maxY) {
          if (Number.isFinite(minY)) candidates.add(minY);
          if (Number.isFinite(maxY)) candidates.add(maxY);
        }
      }
      candidates.delete(startY);
      for (const y of Array.from(candidates).sort((a, b) => Math.abs(a - startY) - Math.abs(b - startY))) rows.push(y);
    }
    for (const y of rows) {
      let x = startX;
      for (const rect of obstacles) {
        if (y < rect.y + rect.height && y + size.height > rect.y && x < rect.x + rect.width + COMPACT_GAP && x + size.width + COMPACT_GAP > rect.x)
          x = rect.x + rect.width + COMPACT_GAP;
      }
      const fits = clipLimits.every(({ atX, yAxis, min, max }) => {
        const value = atX(x) + yAxis * y;
        return value >= min - 1e-3 && value <= max + 1e-3;
      });
      if (fits) return { x, y };
    }
    return null;
  }
  var batchReasons = {
    unsupported: ["\u4E0D\u662F\u53D7\u652F\u6301\u7684\u666E\u901A\u56FE\u7247\u56FE\u5C42\u6216\u6240\u5728\u7ED3\u6784\u4E0D\u652F\u6301", "Not a supported image layer or container"],
    margins: ["\u6B64\u56FE\u4E0D\u9002\u7528\u5F53\u524D\u8FB9\u8DDD", "These margins do not fit this image"],
    space: ["\u539F\u5BB9\u5668\u53F3\u4FA7\u6CA1\u6709\u53EF\u89C1\u7684\u653E\u7F6E\u7A7A\u95F4", "No visible space to the right in the source container"],
    changed: ["\u6765\u6E90\u6216\u9875\u9762\u5DF2\u53D8\u5316", "The source or page changed"],
    unreadable: ["\u65E0\u6CD5\u8BFB\u53D6\u56FE\u7247\u50CF\u7D20", "Could not read the image pixels"],
    processing: ["\u50CF\u7D20\u5904\u7406\u5931\u8D25", "Image processing failed"],
    write: ["\u5199\u5165\u7ED3\u679C\u5931\u8D25", "Could not write the output"],
    "output-changed": ["\u751F\u6210\u7ED3\u679C\u5DF2\u79FB\u8D70\u6216\u5220\u9664", "The generated output was moved or removed"],
    "delete-check": ["\u65E0\u6CD5\u786E\u8BA4\u539F\u56FE\u53EF\u5B89\u5168\u5220\u9664", "Could not verify that originals are safe to delete"],
    "delete-checkpoint": ["\u65E0\u6CD5\u5EFA\u7ACB\u5220\u9664\u524D\u7684\u64A4\u9500\u70B9", "Could not create an undo checkpoint before deletion"],
    "delete-failed": ["\u5220\u9664\u539F\u56FE\u5931\u8D25", "Could not delete the original"],
    "restore-failed": ["\u672A\u80FD\u786E\u8BA4\u539F\u56FE\u5DF2\u6062\u590D", "Could not confirm the original was restored"],
    interrupted: ["\u6279\u91CF\u5904\u7406\u610F\u5916\u4E2D\u6B62", "Batch processing stopped unexpectedly"]
  };
  var errorDetail = (error) => error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
  var pendingBatchPixels;
  function requestBatchPixels(token, index, source, bytes) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(null), 6e4);
      function finish(value) {
        clearTimeout(timer);
        pendingBatchPixels = void 0;
        resolve(value);
      }
      pendingBatchPixels = { token, index, finish };
      try {
        figma.ui.postMessage({ type: "batch-source", token, index, source: batchImagePreview(source), bytes });
      } catch (error) {
        console.error("\u53D1\u9001\u6279\u91CF\u56FE\u7247\u5931\u8D25", error);
        finish(null);
      }
    });
  }
  function batchMatches(snapshot) {
    return figma.currentPage === snapshot.page && figma.root === snapshot.root;
  }
  async function generateBatch(msg) {
    const snapshot = batchSnapshot;
    const selection = figma.currentPage.selection;
    const sameSelection = snapshot && snapshot.items.length === selection.length && snapshot.items.every(({ node }, index) => node === selection[index]);
    if (!batchMode || !snapshot || msg.token !== previewVersion || msg.token !== snapshot.token || !batchMatches(snapshot) || !sameSelection || !snapshot.items.length || !["compress", "splice", "original"].includes(msg.mode) || msg.output !== "component" && (msg.mode === "original" || msg.output !== "image")) {
      figma.ui.postMessage({ type: "batch-rejected", token: msg.token });
      return;
    }
    generating = true;
    batchSnapshot = void 0;
    const { page, token } = snapshot;
    const epoch = pageVersion;
    const stillOnPage = () => epoch === pageVersion && batchMatches(snapshot);
    const original = msg.mode === "original";
    const deleteOriginal = original && msg.output === "component" && msg.deleteOriginal === true;
    const overlap = original && msg.overlap === true;
    const groups = /* @__PURE__ */ new Map();
    const groupKey = (source) => source.destination === source.parent ? source.parent : source.anchor;
    for (const { source } of snapshot.items) {
      if (!source) continue;
      const key = groupKey(source);
      const group = groups.get(key) ?? [];
      group.push(source);
      groups.set(key, group);
    }
    const issues = [];
    const outputs = [];
    let skipped = 0, failed = 0;
    let interrupted = false;
    for (const [index, { name, source }] of snapshot.items.entries()) {
      try {
        const skip = (reason) => {
          skipped++;
          issues.push({ name, reason, status: "skipped" });
        };
        const fail = (reason) => {
          failed++;
          issues.push({ name, reason, status: "failed" });
        };
        if (!source) {
          skip("unsupported");
          continue;
        }
        if (!stillOnPage() || !sameBatchSource(source, page)) {
          skip("changed");
          continue;
        }
        if (!validMargins(msg.margins)) {
          skip("margins");
          continue;
        }
        let size, margins = msg.margins, bytes;
        try {
          const image = figma.getImageByHash(source.hash);
          if (!image) {
            fail("unreadable");
            continue;
          }
          size = original ? layerPixelSize(source) : { width: source.width, height: source.height };
          if (original && !planFits(size, margins, overlap)) {
            skip("margins");
            continue;
          }
          bytes = await image.getBytesAsync();
          if (!bytes.length) {
            fail("unreadable");
            continue;
          }
        } catch (error) {
          console.error("\u8BFB\u53D6\u6279\u91CF\u6E90\u56FE\u7247\u5931\u8D25", error);
          fail("unreadable");
          continue;
        }
        if (!stillOnPage() || !sameBatchSource(source, page)) {
          skip("changed");
          continue;
        }
        if (!original) {
          const pixels = await requestBatchPixels(token, index, source, bytes);
          if (!stillOnPage() || !sameBatchSource(source, page)) {
            skip("changed");
            continue;
          }
          if (pixels?.issue === "margins") {
            skip("margins");
            continue;
          }
          if (pixels?.issue === "unreadable") {
            fail("unreadable");
            continue;
          }
          if (!pixels || !validRequestSize(pixels.width) || !validRequestSize(pixels.height) || !validPixelMargins(pixels.margins) || !pixels.bytes?.length) {
            fail("processing");
            continue;
          }
          size = { width: pixels.width, height: pixels.height };
          margins = pixels.margins;
          bytes = pixels.bytes;
          if (!planFits(size, margins, false)) {
            fail("processing");
            continue;
          }
        }
        try {
          const position = batchPosition(source, groups.get(groupKey(source)), size);
          if (!position) {
            skip("space");
            continue;
          }
          const fill = {
            type: "IMAGE",
            scaleMode: "FILL",
            imageHash: original ? source.hash : figma.createImage(bytes).hash
          };
          const node = createOutput({
            output: msg.output,
            name: source.name,
            size,
            fill,
            margins,
            overlap,
            parent: source.destination,
            position,
            recordSize: !original
          });
          outputs.push({ source, node });
        } catch (error) {
          console.error("\u5199\u5165\u6279\u91CF\u4E5D\u5BAB\u683C\u7ED3\u679C\u5931\u8D25", error);
          fail("write");
        }
      } catch (error) {
        console.error("\u6279\u91CF\u4E5D\u5BAB\u683C\u751F\u6210\u4E2D\u65AD", error);
        interrupted = true;
        failed++;
        issues.push({ name, reason: "interrupted", status: "failed", detail: errorDetail(error) });
        break;
      }
    }
    const success = outputs.length;
    if (deleteOriginal && success === snapshot.items.length) {
      try {
        for (const issue of await removeBatchOriginals(outputs, page, stillOnPage)) issues.push(issue);
      } catch (error) {
        interrupted = true;
        for (const { source } of outputs)
          issues.push({ name: source.name, reason: "interrupted", status: "deletion", detail: errorDetail(error) });
      }
    }
    figma.ui.postMessage({
      type: interrupted ? "batch-interrupted" : "batch-result",
      token,
      success,
      skipped,
      failed,
      issues,
      deletionFailed: issues.some((issue) => issue.status === "deletion"),
      reasons: batchReasons
    });
  }
  function isOnPage(node, page) {
    for (let ancestor = node; ancestor && !ancestor.removed; ancestor = ancestor.parent)
      if (ancestor === page) return true;
    return false;
  }
  async function removeBatchOriginals(outputs, page, stillOnPage) {
    const issues = [];
    const report = (name, reason, detail) => issues.push({ name, reason, status: "deletion", detail });
    for (const { source, node } of outputs) {
      try {
        if (!stillOnPage() || !sameBatchSource(source, page)) report(source.name, "changed");
        if (node.removed || node.parent !== source.destination || !isOnPage(node, page)) report(source.name, "output-changed");
      } catch (error) {
        report(source.name, "delete-check", errorDetail(error));
      }
    }
    if (issues.length) return issues;
    const originals = outputs.map(({ source }) => ({
      node: source.node,
      name: source.name,
      id: source.node.id,
      parentId: source.parent.id
    }));
    try {
      figma.commitUndo();
    } catch (error) {
      for (const { name } of originals) report(name, "delete-checkpoint", errorDetail(error));
      return issues;
    }
    for (const { node, name } of originals) {
      try {
        node.remove();
        if (!node.removed) report(name, "delete-failed");
      } catch (error) {
        report(name, "delete-failed", errorDetail(error));
      }
      if (issues.length) break;
    }
    if (!issues.length) return issues;
    const removed = originals.filter(({ node }) => node.removed);
    if (!removed.length) return issues;
    try {
      figma.triggerUndo();
    } catch (error) {
      for (const { name } of removed) report(name, "restore-failed", errorDetail(error));
      return issues;
    }
    for (const { id, parentId, name } of removed) {
      try {
        const restored = await figma.getNodeByIdAsync(id);
        if (!restored || restored.removed || restored.parent?.id !== parentId || !isOnPage(restored, page))
          report(name, "restore-failed");
      } catch (error) {
        report(name, "restore-failed", errorDetail(error));
      }
    }
    return issues;
  }
  var COMPACT_GAP = 50;
  function validRequestSize(value) {
    return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 1e6;
  }
  function validPixelMargins(value) {
    return validMargins(value) && [value.left, value.top, value.right, value.bottom].every((item) => Number.isInteger(item));
  }
  function notifyCompactRejected(reason) {
    const zh = {
      selection: "\u751F\u6210\u4E5D\u5BAB\u683C\u56FE\u7247\u6216\u7EC4\u4EF6\u53EA\u5904\u7406\u666E\u901A\u56FE\u7247\u56FE\u5C42\uFF1B\u5DF2\u6709\u7EC4\u4EF6\u6216\u975E\u56FE\u7247\u56FE\u5C42\u4E0D\u4F1A\u8D70\u8BE5\u5165\u53E3\uFF0C\u672A\u505A\u4FEE\u6539\u3002",
      stale: "\u753B\u5E03\u9009\u62E9\u5DF2\u53D8\u5316\uFF0C\u672A\u751F\u6210\u4E5D\u5BAB\u683C\uFF1B\u8BF7\u91CD\u65B0\u9009\u4E2D\u539F\u56FE\u7247\u56FE\u5C42\u3002",
      size: "\u4E5D\u5BAB\u683C\u56FE\u7247\u5C3A\u5BF8\u65E0\u6548\uFF0C\u672A\u751F\u6210\uFF1B\u8BF7\u91CD\u65B0\u9009\u4E2D\u56FE\u7247\u56FE\u5C42\u540E\u518D\u8BD5\u3002",
      margins: "\u4E5D\u5BAB\u683C\u56FE\u7247\u8981\u6C42\u6574\u6570\u50CF\u7D20\u8FB9\u8DDD\uFF0C\u4E14\u5DE6\u53F3\u4E4B\u548C\u5C0F\u4E8E\u5BBD\u5EA6\u3001\u4E0A\u4E0B\u4E4B\u548C\u5C0F\u4E8E\u9AD8\u5EA6\uFF1B\u672A\u751F\u6210\uFF0C\u539F\u56FE\u672A\u4FEE\u6539\u3002"
    }[reason];
    const en = {
      selection: "Generating a nine-slice image or component only handles plain image layers; components and non-image layers are not changed.",
      stale: "The canvas selection changed, so nothing was generated. Select the source image layer again.",
      size: "The nine-slice image size is invalid, so nothing was generated. Select the image layer again and retry.",
      margins: "A nine-slice image needs whole-pixel margins whose sums stay smaller than the width and height. Nothing was generated and the source is unchanged."
    }[reason];
    notifyLocalized(zh, en, { error: true });
  }
  function createOutput({ output, name, size, fill, margins, overlap, parent, position, recordSize }) {
    let created;
    try {
      if (output === "image") {
        created = figma.createRectangle();
        created.resize(size.width, size.height);
        created.fills = [fill];
      } else {
        created = createNineSliceComponent(figma, { ...size, fill }, margins, { overlap });
        if (!rememberSlice(created, margins, overlap, recordSize ? size : void 0))
          throw new Error("\u4E5D\u5BAB\u683C\u8BB0\u5F55\u5199\u5165\u5931\u8D25");
      }
      created.name = name;
      if (parent) parent.appendChild(created);
      created.x = position.x;
      created.y = position.y;
      return created;
    } catch (error) {
      if (created && !created.removed) {
        try {
          created.remove();
        } catch (removeError) {
          console.error("\u6E05\u7406\u4E5D\u5BAB\u683C\u534A\u6210\u54C1\u5931\u8D25", removeError);
        }
      }
      throw error;
    }
  }
  async function generateCompact(msg) {
    if (msg.lang && isLanguage(msg.lang)) currentLang = msg.lang;
    if (generating || batchMode) return;
    const source = figma.currentPage.selection[0];
    if (!source || !isConvertibleImageNode(source)) {
      notifyCompactRejected("selection");
      return;
    }
    if (msg.sourceId && source.id && source.id !== msg.sourceId) {
      notifyCompactRejected("stale");
      return;
    }
    const width = msg.width, height = msg.height;
    if (!validRequestSize(width) || !validRequestSize(height)) {
      notifyCompactRejected("size");
      return;
    }
    const margins = msg.margins;
    const overlap = false;
    if (!validPixelMargins(margins) || !planFits({ width, height }, margins, overlap)) {
      notifyCompactRejected("margins");
      return;
    }
    if (!msg.bytes || msg.bytes.length === 0) {
      notifyUnsupported("image-unreadable");
      return;
    }
    generating = true;
    const previousSelection = [...figma.currentPage.selection];
    let createdNode = null;
    try {
      const fill = { type: "IMAGE", imageHash: figma.createImage(msg.bytes).hash, scaleMode: "FILL" };
      const output = msg.type === "generate-compact-image" ? "image" : "component";
      createdNode = createOutput({
        output,
        name: source.name,
        size: { width, height },
        fill,
        margins,
        overlap,
        parent: source.parent,
        position: { x: source.x + source.width + COMPACT_GAP, y: source.y },
        recordSize: true
      });
      figma.currentPage.selection = [createdNode];
      figma.viewport.scrollAndZoomIntoView([createdNode]);
      if (output === "image") notifyLocalized("\u2705 \u5DF2\u751F\u6210\u4E5D\u5BAB\u683C\u56FE\u7247\uFF0C\u539F\u56FE\u4FDD\u7559\u3002", "\u2705 Nine-slice image generated; the source layer was kept.");
      else notifyLocalized("\u2705 \u5DF2\u751F\u6210\u4E5D\u5BAB\u683C\u7EC4\u4EF6\uFF0C\u539F\u56FE\u4FDD\u7559\u3002", "\u2705 Nine-slice component generated; the source layer was kept.");
    } catch (error) {
      console.error("\u751F\u6210\u4E5D\u5BAB\u683C\u56FE\u7247\u6216\u7EC4\u4EF6\u5931\u8D25", error);
      if (createdNode && !createdNode.removed) {
        try {
          createdNode.remove();
        } catch (removeError) {
          console.error("\u6E05\u7406\u4E5D\u5BAB\u683C\u534A\u6210\u54C1\u5931\u8D25", removeError);
        }
      }
      figma.currentPage.selection = previousSelection;
      notifyLocalized(
        "\u751F\u6210\u4E5D\u5BAB\u683C\u56FE\u7247\u6216\u7EC4\u4EF6\u5931\u8D25\uFF0C\u539F\u56FE\u672A\u4FEE\u6539\uFF1B\u8BF7\u67E5\u770B\u63D2\u4EF6\u63A7\u5236\u53F0\u3002",
        "Generating the nine-slice image or component failed; the source was not changed. Check the plugin console.",
        { error: true }
      );
    } finally {
      generating = false;
    }
  }
  function notifyInvalidMargins(where) {
    figma.notify(currentLang === "zh" ? where === "image" ? "\u8FB9\u8DDD\u5FC5\u987B\u4E3A\u975E\u8D1F\u6570\uFF0C\u4E14\u5DE6\u53F3\u4E4B\u548C\u5C0F\u4E8E\u539F\u56FE\u5BBD\u5EA6\u3001\u4E0A\u4E0B\u4E4B\u548C\u5C0F\u4E8E\u539F\u56FE\u9AD8\u5EA6\uFF08\u5347\u7EA7\u524D\u8BF7\u5148\u786E\u8BA4\u539F\u56FE\u50CF\u7D20\u5C3A\u5BF8\uFF09\u3002" : "\u8FB9\u8DDD\u5FC5\u987B\u4E3A\u975E\u8D1F\u6570\uFF0C\u4E14\u5DE6\u53F3\u4E4B\u548C\u5C0F\u4E8E\u7EC4\u4EF6\u5BBD\u5EA6\u3001\u4E0A\u4E0B\u4E4B\u548C\u5C0F\u4E8E\u7EC4\u4EF6\u9AD8\u5EA6\u3002" : where === "image" ? "Margins must be non-negative; their sums must be smaller than the original image width and height." : "Margins must be non-negative; their sums must be smaller than the component width and height.", { error: true });
  }
  async function upgradePlainComponent(upgrade, msg) {
    const canvas = { width: upgrade.component.width, height: upgrade.component.height };
    const margins = { left: msg.left, top: msg.top, right: msg.right, bottom: msg.bottom };
    if (!planFits(upgrade.imageSize, margins, msg.overlap)) {
      notifyInvalidMargins("image");
      return;
    }
    const scaled = canvasMargins(upgrade.imageSize, canvas, margins);
    if (!planFits(canvas, scaled, msg.overlap)) {
      notifyInvalidMargins("canvas");
      return;
    }
    generating = true;
    const previousRecord = readNineSliceRecord(upgrade.component);
    if (!rememberSlice(upgrade.component, margins, msg.overlap, upgrade.imageSize)) {
      generating = false;
      notifyLocalized(
        "\u4E5D\u5BAB\u683C\u8BB0\u5F55\u5199\u5165\u5931\u8D25\uFF0C\u672A\u5347\u7EA7\uFF1B\u7EC4\u4EF6\u4FDD\u6301\u666E\u901A\u56FE\u7247\u3002\u8BF7\u91CD\u8BD5\u6216\u68C0\u67E5\u63D2\u4EF6\u6743\u9650\u3002",
        "The nine-slice record could not be written, so the component was not upgraded. Retry or check plugin permissions.",
        { error: true }
      );
      return;
    }
    try {
      applyNineSliceComponent(
        figma,
        upgrade.component,
        { width: canvas.width, height: canvas.height, fill: upgrade.fill },
        scaled,
        { overlap: msg.overlap }
      );
      figma.viewport.scrollAndZoomIntoView([upgrade.component]);
      void sendSelectionToUI();
      notifyLocalized(
        "\u5DF2\u5728\u540C\u4E00\u4E2A\u4E3B\u7EC4\u4EF6\u4E0A\u5B8C\u6210\u624B\u52A8\u4E5D\u5BAB\u683C\u5347\u7EA7\uFF1B\u7EC4\u4EF6 ID\u3001\u5F53\u524D\u5BBD\u9AD8\u4E0E\u5B9E\u4F8B\u5173\u8054\u5747\u4FDD\u7559\u3002",
        "Manual 9-slice upgrade finished on the same main component; its ID, current size and instances stay intact."
      );
    } catch (error) {
      console.error("\u5347\u7EA7\u666E\u901A\u5355\u56FE\u7EC4\u4EF6\u5931\u8D25", error);
      try {
        writeNineSliceRecord(upgrade.component, previousRecord);
      } catch (recordError) {
        console.error("\u56DE\u6EDA\u4E5D\u5BAB\u683C\u8BB0\u5F55\u5931\u8D25", recordError);
      }
      notifyLocalized(
        "\u5347\u7EA7\u5931\u8D25\uFF1B\u5DF2\u5C3D\u529B\u4FDD\u7559\u539F\u7EC4\u4EF6\uFF0C\u82E5\u5185\u5BB9\u4E0D\u5B8C\u6574\u8BF7\u67E5\u770B\u63D2\u4EF6\u63A7\u5236\u53F0\u3002",
        "Upgrade failed; the original component was kept as far as possible. Check the plugin console if its content looks incomplete.",
        { error: true }
      );
    } finally {
      generating = false;
    }
  }
  var generating = false;
  var upgradeRejectionText = {
    "not-image": {
      zh: "\u751F\u6210\u4E5D\u5BAB\u683C\u56FE\u7247\u6216\u7EC4\u4EF6\u53EA\u5904\u7406\u666E\u901A\u56FE\u7247\u56FE\u5C42\uFF1B\u5DF2\u6709\u7EC4\u4EF6\u6216\u975E\u56FE\u7247\u56FE\u5C42\u4E0D\u4F1A\u8D70\u8BE5\u5165\u53E3\uFF0C\u672A\u505A\u4FEE\u6539\u3002",
      en: "Generating a nine-slice image or component only handles plain image layers; components and non-image layers are not changed."
    },
    "image-unreadable": {
      zh: "\u65E0\u6CD5\u8BFB\u53D6\u8BE5\u56FE\u7247\u7684\u50CF\u7D20\u6570\u636E\uFF0C\u672A\u751F\u6210\u4E5D\u5BAB\u683C\u56FE\u7247\u6216\u7EC4\u4EF6\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002",
      en: "The pixels of this image cannot be read, so no nine-slice image or component was generated. The source is unchanged."
    },
    "auto-layout": {
      zh: "\u8BE5\u7EC4\u4EF6\u4F7F\u7528\u4E86 Auto Layout\uFF0C\u666E\u901A\u5355\u56FE\u7EC4\u4EF6\u5347\u7EA7\u4E0D\u652F\u6301\u81EA\u52A8\u5E03\u5C40\uFF1B\u672A\u505A\u4FEE\u6539\u3002",
      en: "This component uses Auto Layout, which the plain single-image upgrade does not support. Nothing changed."
    },
    "image-child-not-filled": {
      zh: "\u56FE\u7247\u5B50\u5C42\u672A\u5B8C\u6574\u94FA\u6EE1\u7EC4\u4EF6\uFF08\u9700\u4F4D\u4E8E 0,0 \u4E14\u5C3A\u5BF8\u7B49\u4E8E\u7EC4\u4EF6\u753B\u5E03\uFF09\uFF1B\u672A\u505A\u4FEE\u6539\u3002",
      en: "The image child does not fully cover the component (it must sit at 0,0 with the component canvas size). Nothing changed."
    },
    "image-child-decorated": {
      zh: "\u56FE\u7247\u5B50\u5C42\u5E26\u5706\u89D2\u3001\u63CF\u8FB9\u6216\u6548\u679C\uFF1B\u5347\u7EA7\u4F1A\u4E22\u5931\u8FD9\u4E9B\u89C6\u89C9\u5C5E\u6027\uFF0C\u56E0\u6B64\u672A\u505A\u4FEE\u6539\u3002",
      en: "The image child uses corner radius, strokes or effects that the upgrade would drop. Nothing changed."
    },
    "multiple-children": {
      zh: "\u666E\u901A\u5355\u56FE\u7EC4\u4EF6\u53EA\u80FD\u5305\u542B\u4E00\u5F20\u53EF\u89C1\u56FE\u7247\uFF1B\u8BE5\u7EC4\u4EF6\u6709\u591A\u4E2A\u5B50\u5C42\uFF0C\u672A\u505A\u4FEE\u6539\u3002",
      en: "A plain single-image component may contain only one visible image; this component has multiple child layers. Nothing changed."
    },
    "extra-content": {
      zh: "\u666E\u901A\u5355\u56FE\u7EC4\u4EF6\u4E0D\u80FD\u6DF7\u5165\u989D\u5916\u53EF\u89C1\u5185\u5BB9\uFF1B\u8BE5\u7EC4\u4EF6\u9664\u4E00\u5F20\u56FE\u7247\u5916\u8FD8\u6709\u5176\u4ED6\u5185\u5BB9\uFF0C\u672A\u505A\u4FEE\u6539\u3002",
      en: "A plain single-image component cannot contain extra visible content; this component has more than one image or an additional fill. Nothing changed."
    }
  };
  function notifyUnsupported(reason) {
    const detail = reason ? upgradeRejectionText[reason] : null;
    notifyLocalized(
      detail?.zh ?? "\u65E0\u6CD5\u8BC6\u522B\u8BE5\u7EC4\u4EF6\uFF1A\u8BF7\u9009\u62E9\u672C\u5DE5\u5177\u751F\u6210\u7684\u4E5D\u5BAB\u683C\u4E3B\u7EC4\u4EF6\u3001\u666E\u901A\u5355\u56FE\u7EC4\u4EF6\u6216\u666E\u901A\u56FE\u7247\u56FE\u5C42\u3002\u672A\u505A\u4FEE\u6539\u3002",
      detail?.en ?? "Unrecognized component. Select a 9-slice main component created by this tool, a plain single-image component, or an image layer. Nothing changed.",
      { error: true }
    );
  }
  async function locateMainComponent() {
    const node = figma.currentPage.selection[0];
    if (node?.type !== "INSTANCE") {
      notifyLocalized("\u8BF7\u9009\u4E2D\u5B9E\u4F8B\u540E\u518D\u5B9A\u4F4D\u4E3B\u7EC4\u4EF6\u3002", "Select an instance first, then locate its main component.", { error: true });
      return;
    }
    let main = null;
    try {
      main = await node.getMainComponentAsync();
    } catch (error) {
      console.error("\u8BFB\u53D6\u5B9E\u4F8B\u4E3B\u7EC4\u4EF6\u5931\u8D25", error);
    }
    if (!main) {
      notifyLocalized(
        "\u65E0\u6CD5\u8BFB\u53D6\u8BE5\u5B9E\u4F8B\u7684\u4E3B\u7EC4\u4EF6\uFF1B\u5B9E\u4F8B\u548C\u4E3B\u7EC4\u4EF6\u90FD\u672A\u4FEE\u6539\u3002",
        "The main component of this instance cannot be read; nothing changed.",
        { error: true }
      );
      return;
    }
    figma.currentPage.selection = [main];
    figma.viewport.scrollAndZoomIntoView([main]);
    notifyLocalized("\u5DF2\u5B9A\u4F4D\u5230\u4E3B\u7EC4\u4EF6\uFF1B\u4FEE\u6539\u4F1A\u5F71\u54CD\u6240\u6709\u5B9E\u4F8B\u3002", "Located the main component; changes affect every instance.");
    void sendSelectionToUI();
  }
  figma.ui.onmessage = async (msg) => {
    if (msg?.type === "batch-mode") {
      batchMode = msg.enabled === true;
      await sendSelectionToUI();
      return;
    }
    if (msg?.type === "batch-pixels") {
      if (pendingBatchPixels?.token === msg.token && pendingBatchPixels.index === msg.index)
        pendingBatchPixels.finish(msg);
      return;
    }
    if (msg?.type === "batch-start") {
      if (generating) return;
      try {
        await generateBatch(msg);
      } catch (error) {
        console.error("\u6279\u91CF\u4E5D\u5BAB\u683C\u751F\u6210\u4E2D\u65AD", error);
        figma.ui.postMessage({ type: "batch-interrupted", token: msg.token, success: 0, skipped: 0, failed: 0 });
      } finally {
        generating = false;
        void sendSelectionToUI().catch((error) => console.error("\u5237\u65B0\u6279\u91CF\u9884\u89C8\u5931\u8D25", error));
      }
      return;
    }
    if (msg?.type === "generate-compact-image" || msg?.type === "generate-compact-component") {
      await generateCompact(msg);
      return;
    }
    if (msg?.type === "ui-ready") {
      void sendSelectionToUI();
      return;
    }
    if (msg?.type === "locate-main-component") {
      await locateMainComponent();
      return;
    }
    if (!msg) return;
    if (msg.type === "save-only") {
      if (isLanguage(msg.lang)) currentLang = msg.lang;
      try {
        await figma.clientStorage.setAsync("nineSliceSettings", preferences(msg));
      } catch (error) {
        console.error("\u4FDD\u5B58\u8BBE\u7F6E\u5931\u8D25", error);
      }
      return;
    }
    if (msg.type !== "generate" && msg.type !== "update-component" && msg.type !== "upgrade-component") return;
    if ("lang" in msg && isLanguage(msg.lang)) currentLang = msg.lang;
    if (generating || batchMode || "batchMode" in msg && msg.batchMode) return;
    const page = figma.currentPage;
    const selection = page.selection[0];
    if (!selection) {
      notify("no_img");
      return;
    }
    if (!msg.targetId || selection.id !== msg.targetId || selection.removed) {
      notifyLocalized(
        "\u753B\u5E03\u9009\u62E9\u5DF2\u53D8\u5316\uFF0C\u672A\u505A\u4FEE\u6539\uFF1B\u8BF7\u91CD\u65B0\u9009\u62E9\u56FE\u5C42\u3002",
        "The canvas selection changed. Nothing changed; select the layer again.",
        { error: true }
      );
      return;
    }
    if (msg.type === "update-component") {
      const edit = findEditable(selection);
      if (!edit) {
        notifyUnsupported();
        return;
      }
      const canvas = { width: edit.width, height: edit.height };
      if (!planFits(edit.imageSize, msg, msg.overlap)) {
        notifyInvalidMargins("image");
        return;
      }
      const scaled = canvasMargins(edit.imageSize, canvas, msg);
      if (!planFits(canvas, scaled, msg.overlap)) {
        notifyInvalidMargins("canvas");
        return;
      }
      generating = true;
      try {
        const margins2 = { left: msg.left, top: msg.top, right: msg.right, bottom: msg.bottom };
        applyNineSliceComponent(
          figma,
          edit.component,
          { width: edit.imageSize.width, height: edit.imageSize.height, fill: edit.fill },
          margins2,
          { overlap: msg.overlap }
        );
        if (canvas.width !== edit.imageSize.width || canvas.height !== edit.imageSize.height)
          edit.component.resize(canvas.width, canvas.height);
        const imageSize = edit.record?.imageSize ?? (canvas.width === edit.imageSize.width && canvas.height === edit.imageSize.height ? void 0 : edit.imageSize);
        const recorded = rememberSlice(edit.component, margins2, msg.overlap, imageSize);
        figma.viewport.scrollAndZoomIntoView([edit.component]);
        if (recorded) notify("success");
        else notifyLocalized(
          "\u4E5D\u5BAB\u683C\u5207\u7247\u5DF2\u6309\u8FB9\u8DDD\u66F4\u65B0\uFF0C\u4F46\u4E5D\u5BAB\u683C\u8BB0\u5F55\u5199\u5165\u5931\u8D25\uFF0C\u672A\u4FDD\u5B58\u8FB9\u8DDD\u3002",
          "The slices were updated, but the nine-slice record could not be written. Margins were not saved.",
          { error: true }
        );
      } catch (error) {
        console.error("\u66F4\u65B0\u4E5D\u5BAB\u683C\u5931\u8D25", error);
        figma.notify(currentLang === "zh" ? "\u66F4\u65B0\u5931\u8D25\uFF0C\u8BF7\u67E5\u770B\u63D2\u4EF6\u63A7\u5236\u53F0\u3002" : "Update failed. Check the plugin console.", { error: true });
      } finally {
        generating = false;
      }
      return;
    }
    if (msg.type === "upgrade-component") {
      const upgrade = await findUpgradeable(selection);
      if (generating || batchMode || page !== figma.currentPage || selection !== page.selection[0] || selection.removed) return;
      if (upgrade) await upgradePlainComponent(upgrade, msg);
      else notifyUnsupported(upgradeRejection(selection));
      return;
    }
    if (selection.type === "INSTANCE") {
      notifyLocalized(
        "\u9009\u4E2D\u7684\u662F\u5B9E\u4F8B\uFF1B\u8BF7\u5B9A\u4F4D\u4E3B\u7EC4\u4EF6\u540E\u7F16\u8F91\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u6539\u9020\u5B9E\u4F8B\u3002",
        "An instance is selected. Locate its main component to edit; instances are never converted automatically.",
        { error: true }
      );
      return;
    }
    if (selection.type === "COMPONENT") {
      notifyUnsupported(upgradeRejection(selection));
      return;
    }
    if (!isConvertibleImageNode(selection)) {
      notify("no_img");
      return;
    }
    const image = imageFill(selection);
    if (!image) {
      notify("no_img");
      return;
    }
    const size = layerPixelSize(selection);
    const margins = {
      left: Math.round(msg.left),
      top: Math.round(msg.top),
      right: Math.round(msg.right),
      bottom: Math.round(msg.bottom)
    };
    const overlap = msg.overlap === true;
    if (!validMargins(msg) || !planFits(size, margins, overlap)) {
      figma.notify(currentLang === "zh" ? "\u8FB9\u8DDD\u5FC5\u987B\u4E3A\u975E\u8D1F\u6570\uFF0C\u4E14\u5DE6\u53F3\u4E4B\u548C\u5C0F\u4E8E\u5BBD\u5EA6\u3001\u4E0A\u4E0B\u4E4B\u548C\u5C0F\u4E8E\u9AD8\u5EA6\u3002" : "Margins must be non-negative; their sums must be smaller than the image width and height.", { error: true });
      return;
    }
    generating = true;
    let component;
    try {
      component = createOutput({
        output: "component",
        name: selection.name,
        size,
        fill: image,
        margins,
        overlap,
        parent: selection.parent,
        position: { x: selection.x + selection.width + COMPACT_GAP, y: selection.y },
        recordSize: false
      });
      figma.currentPage.selection = [component];
      figma.viewport.scrollAndZoomIntoView([component]);
      notify("success");
    } catch (error) {
      if (component && !component.removed) component.remove();
      console.error("\u751F\u6210\u5931\u8D25", error);
      figma.notify(currentLang === "zh" ? "\u751F\u6210\u5931\u8D25\uFF0C\u8BF7\u67E5\u770B\u63D2\u4EF6\u63A7\u5236\u53F0\u3002" : "Generation failed. Check the plugin console.", { error: true });
    } finally {
      generating = false;
    }
  };
})();
