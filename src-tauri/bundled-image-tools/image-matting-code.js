"use strict";
(() => {
  // ../packages/image-matting/src/white-background.ts
  var WHITE_BG_ALPHA_FLOOR = 0.15;
  var ALPHA_FLOOR_BYTE = Math.ceil(WHITE_BG_ALPHA_FLOOR * 255);

  // ../packages/image-matting/src/icon-cluster.ts
  function clusterTolerance(sizes) {
    if (sizes.length === 0) return 4;
    const values = sizes.map((size) => Math.max(1, size - 1)).sort((a, b) => a - b);
    const median = values[Math.floor(values.length / 2)];
    return Math.max(4, median * 0.5);
  }

  // ../packages/image-matting/src/icon-layout.ts
  var ICON_LAYOUT_GAP = 40;
  var ICON_TILE_GAP = 8;
  function isFiniteNumber(value) {
    return typeof value === "number" && Number.isFinite(value);
  }
  function validRect(rect, label) {
    if (!rect || !isFiniteNumber(rect.x) || !isFiniteNumber(rect.y) || !isFiniteNumber(rect.width) || !isFiniteNumber(rect.height) || rect.width < 0 || rect.height < 0) {
      throw new RangeError(`${label}\u5FC5\u987B\u662F\u6709\u9650\u7684\u9875\u5750\u6807\u77E9\u5F62\u3002`);
    }
  }
  function validBox(box) {
    if (!box || !Number.isInteger(box.x) || !Number.isInteger(box.y) || !Number.isInteger(box.width) || !Number.isInteger(box.height) || box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0) {
      throw new RangeError("\u56FE\u6807\u5916\u63A5\u6846\u5FC5\u987B\u662F\u6B63\u6574\u6570\u533A\u57DF\u3002");
    }
  }
  function validScale(value, label) {
    if (!isFiniteNumber(value) || value <= 0) {
      throw new RangeError(`${label}\u5FC5\u987B\u662F\u5927\u4E8E 0 \u7684\u6709\u9650\u6570\u503C\u3002`);
    }
  }
  function overlaps(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  }
  function clusterCenters(centers, tolerance) {
    const order = centers.map((center, index) => ({ center, index })).sort((a, b) => a.center - b.center || a.index - b.index);
    const clusterCenters2 = [];
    const memberCounts = [];
    const assignments = new Array(centers.length).fill(0);
    for (const entry of order) {
      let cluster = -1;
      for (let index = 0; index < clusterCenters2.length; index += 1) {
        if (Math.abs(entry.center - clusterCenters2[index]) <= tolerance) {
          cluster = index;
          break;
        }
      }
      if (cluster === -1) {
        cluster = clusterCenters2.length;
        clusterCenters2.push(entry.center);
        memberCounts.push(1);
      } else {
        clusterCenters2[cluster] = (clusterCenters2[cluster] * memberCounts[cluster] + entry.center) / (memberCounts[cluster] + 1);
        memberCounts[cluster] += 1;
      }
      assignments[entry.index] = cluster;
    }
    return assignments;
  }
  function rowColumnIndices(icons) {
    return {
      rows: clusterCenters(
        icons.map((icon) => icon.y + icon.height / 2),
        clusterTolerance(icons.map((icon) => icon.height))
      ),
      columns: clusterCenters(
        icons.map((icon) => icon.x + icon.width / 2),
        clusterTolerance(icons.map((icon) => icon.width))
      )
    };
  }
  function planSplitLayout(montage, options = {}) {
    if (!montage) throw new RangeError("\u7F3A\u5C11\u5408\u56FE\u5E03\u5C40\u4FE1\u606F\u3002");
    validRect(montage.bounds, "\u5408\u56FE\u5305\u56F4\u76D2");
    const icons = montage.icons ?? [];
    for (const icon of icons) validBox(icon);
    const gap = options.gap ?? ICON_LAYOUT_GAP;
    if (!isFiniteNumber(gap) || gap < 0) throw new RangeError("\u7ED3\u679C\u5757\u95F4\u8DDD\u5FC5\u987B\u662F\u5927\u4E8E\u7B49\u4E8E 0 \u7684\u6709\u9650\u6570\u503C\u3002");
    const tileGap = options.tileGap ?? ICON_TILE_GAP;
    if (!isFiniteNumber(tileGap) || tileGap < 0) throw new RangeError("\u526F\u672C\u95F4\u8DDD\u5FC5\u987B\u662F\u5927\u4E8E\u7B49\u4E8E 0 \u7684\u6709\u9650\u6570\u503C\u3002");
    const requestedTileSize = options.tileSize;
    const tileSize = Number.isInteger(requestedTileSize) && requestedTileSize > 0 ? requestedTileSize : void 0;
    const occupied = options.occupied ?? [];
    for (const rect of occupied) validRect(rect, "\u5DF2\u5360\u7528\u7ED3\u679C\u5757");
    const scaleX = options.scaleX ?? 1;
    const scaleY = options.scaleY ?? 1;
    validScale(scaleX, "\u5408\u56FE\u6A2A\u5411\u7F29\u653E");
    validScale(scaleY, "\u5408\u56FE\u7EB5\u5411\u7F29\u653E");
    const maxX = icons.reduce((value, icon) => Math.max(value, icon.x + icon.width), 0);
    const maxY = icons.reduce((value, icon) => Math.max(value, icon.y + icon.height), 0);
    const minY = icons.reduce((value, icon) => Math.min(value, icon.y), Number.POSITIVE_INFINITY);
    const block = {
      x: montage.bounds.x + montage.bounds.width + gap,
      y: montage.bounds.y,
      width: maxX * scaleX,
      height: maxY * scaleY
    };
    let tileBlock;
    let tileGrid;
    let tileWidth = 0;
    if (tileSize !== void 0 && icons.length > 0) {
      tileGrid = rowColumnIndices(icons);
      tileWidth = tileSize;
      const rowCount = Math.max(...tileGrid.rows) + 1;
      const columnCount = Math.max(...tileGrid.columns) + 1;
      tileBlock = {
        x: block.x + block.width + gap,
        y: block.y + minY * scaleY,
        width: columnCount * (tileSize + tileGap) - tileGap,
        height: rowCount * (tileSize + tileGap) - tileGap
      };
    }
    if (occupied.length > 0 && (block.width > 0 || block.height > 0)) {
      let shift = 0;
      let moved = true;
      while (moved) {
        moved = false;
        const scatterAt = { ...block, y: block.y + shift };
        const tileAt = tileBlock ? { ...tileBlock, y: tileBlock.y + shift } : void 0;
        let bottom = Number.NEGATIVE_INFINITY;
        for (const rect of occupied) {
          if (overlaps(scatterAt, rect) || tileAt !== void 0 && overlaps(tileAt, rect)) {
            bottom = Math.max(bottom, rect.y + rect.height);
          }
        }
        if (bottom > Number.NEGATIVE_INFINITY) {
          shift = bottom + gap - block.y;
          moved = true;
        }
      }
      block.y += shift;
      if (tileBlock) tileBlock.y += shift;
    }
    const scatter = icons.map((icon, iconIndex) => ({
      iconIndex,
      x: block.x + icon.x * scaleX,
      y: block.y + icon.y * scaleY,
      width: icon.width * scaleX,
      height: icon.height * scaleY
    }));
    const tiles = [];
    if (tileBlock && tileGrid) {
      const { rows, columns } = tileGrid;
      for (let iconIndex = 0; iconIndex < icons.length; iconIndex += 1) {
        tiles.push({
          iconIndex,
          row: rows[iconIndex],
          column: columns[iconIndex],
          x: tileBlock.x + columns[iconIndex] * (tileWidth + tileGap),
          y: tileBlock.y + rows[iconIndex] * (tileWidth + tileGap),
          size: tileWidth
        });
      }
    }
    return { block, scatter, tiles, ...tileBlock ? { tileBlock } : {} };
  }

  // ../packages/image-matting/src/icon-tile.ts
  var ICON_TILE_DEFAULT_CORNER_RATIO = 0.14;
  var ICON_TILE_MIN_CORNER_RATIO = 0.01;
  var ICON_TILE_MAX_CORNER_RATIO = 0.5;
  var ICON_TILE_MIN_SIZE = 16;
  var ICON_TILE_MAX_SIZE = 2048;
  function clampIconCornerRatio(value) {
    const numeric = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(numeric)) return ICON_TILE_DEFAULT_CORNER_RATIO;
    return Math.min(ICON_TILE_MAX_CORNER_RATIO, Math.max(ICON_TILE_MIN_CORNER_RATIO, numeric));
  }

  // ../packages/image-matting/src/outline.ts
  var OUTLINE_CLEAR_MARGIN = 1;
  function parseOutlineOptions(value) {
    if (!value || typeof value !== "object") return null;
    const { thickness, color, opacity } = value;
    if (typeof thickness !== "number" || !Number.isInteger(thickness) || thickness < 1 || thickness > 64 || typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color) || typeof opacity !== "number" || !Number.isInteger(opacity) || opacity < 0 || opacity > 100) {
      return null;
    }
    return { thickness, color, opacity };
  }

  // ../packages/image-matting/src/unmult.ts
  var UNMULT_EPSILON = 1 / 255;
  var AUTO_BLACK_THRESHOLD = 32 / 255;
  var AUTO_WHITE_THRESHOLD = 223 / 255;
  var DEFRINGE_EDGE_MIN = 0.02;
  var DEFRINGE_EDGE_MAX = 0.98;
  var OPAQUE_ALPHA_MIN = 0.999;
  var DEFRINGE_WEIGHT_FLOOR = 1e-6;
  var EPSILON = Math.fround(UNMULT_EPSILON);
  var OPAQUE_ALPHA_LIMIT = Math.fround(OPAQUE_ALPHA_MIN);
  var EDGE_MIN = Math.fround(DEFRINGE_EDGE_MIN);
  var EDGE_MAX = Math.fround(DEFRINGE_EDGE_MAX);
  var WEIGHT_FLOOR = Math.fround(DEFRINGE_WEIGHT_FLOOR);

  // code.ts
  var RESULT_GAP = 40;
  var COLUMN_ALIGN_TOLERANCE = 0.5;
  var RESULT_SUFFIX = "\u7279\u6548\u62A0\u56FE";
  var SMART_SUFFIX = "\u667A\u80FD\u62A0\u56FE";
  var WHITE_BG_SUFFIX = "\u767D\u5E95\u62A0\u56FE";
  var CROP_SUFFIX = "\u88C1\u5207";
  var INVERT_SUFFIX = "\u53CD\u76F8";
  var OUTLINE_SUFFIX = "\u63CF\u8FB9";
  var RESULT_MARKER_KEY = "myfigma.matting";
  var SHARED_MARKER_NAMESPACE = "myfigma_matting";
  var SHARED_MARKER_KEY = "role";
  var RESULT_MARKER_VALUE = "result";
  var ICON_MARKER_VALUE = "icon";
  var ICON_TILE_MARKER_VALUE = "icon-tile";
  var PAIRING_KEY = "imageMatting.pairing.v1";
  var COMPACT_WIDTH = 440;
  var PANEL_HEIGHT = 624;
  var QUICK_HEIGHT = 72;
  var EDITOR_WIDTH = 720;
  var EDITOR_HEIGHT = 720;
  var EDITOR_MAX_HOLES = 512;
  var EDITOR_EXPIRED_MESSAGE = "\u8FD9\u6B21\u5927\u56FE\u7F16\u8F91\u5DF2\u7ECF\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u540E\u518D\u751F\u6210\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002";
  var EDITOR_PAGE_CHANGED_MESSAGE = "\u5DF2\u5207\u6362\u9875\u9762\uFF0C\u672C\u6B21\u7F16\u8F91\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002";
  var EDITOR_CANCELLED_MESSAGE = "\u5DF2\u53D6\u6D88\u5927\u56FE\u7F16\u8F91\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002";
  var SPLIT_MODES = /* @__PURE__ */ new Set(["auto", "white", "model"]);
  var TILE_SHAPES = /* @__PURE__ */ new Set(["square", "circle", "rounded"]);
  var UNSUPPORTED_TEXT = {
    container: {
      prompt: "\u8BF7\u76F4\u63A5\u9009\u4E2D\u56FE\u7247\u56FE\u5C42\u672C\u8EAB\u3002\u63D2\u4EF6\u4E0D\u4F1A\u5728\u7EC4\u3001Frame\u3001\u7EC4\u4EF6\u6216\u5B9E\u4F8B\u91CC\u67E5\u627E\u56FE\u7247\u3002",
      skip: "\u63D2\u4EF6\u4E0D\u4F1A\u5C55\u5F00\u7EC4\u3001Frame\u3001\u7EC4\u4EF6\u6216\u5B9E\u4F8B\uFF0C\u5DF2\u8DF3\u8FC7\u3002"
    },
    "not-image": {
      prompt: "\u9009\u4E2D\u7684\u56FE\u5C42\u6CA1\u6709\u56FE\u7247\u586B\u5145\u3002\u8BF7\u9009\u62E9\u53EA\u6709\u4E00\u5F20\u56FE\u7247\u586B\u5145\u7684\u56FE\u7247\u56FE\u5C42\u3002",
      skip: "\u6CA1\u6709\u56FE\u7247\u586B\u5145\uFF0C\u5DF2\u8DF3\u8FC7\u3002"
    },
    "multiple-fills": {
      prompt: "\u8BE5\u56FE\u5C42\u6709\u591A\u4E2A\u53EF\u89C1\u586B\u5145\uFF0C\u63D2\u4EF6\u4E0D\u5408\u6210\u591A\u91CD\u586B\u5145\u3002\u8BF7\u53EA\u4FDD\u7559\u4E00\u5F20\u56FE\u7247\u586B\u5145\u3002",
      skip: "\u6709\u591A\u4E2A\u53EF\u89C1\u586B\u5145\uFF0C\u63D2\u4EF6\u4E0D\u5408\u6210\u591A\u91CD\u586B\u5145\uFF0C\u5DF2\u8DF3\u8FC7\u3002"
    },
    masked: {
      prompt: "\u8BE5\u56FE\u5C42\u88AB\u7528\u4F5C\u906E\u7F69\uFF0C\u63D2\u4EF6\u4E0D\u5408\u6210\u906E\u7F69\u6548\u679C\u3002\u8BF7\u9009\u62E9\u666E\u901A\u7684\u56FE\u7247\u586B\u5145\u56FE\u5C42\u3002",
      skip: "\u8BE5\u56FE\u5C42\u88AB\u7528\u4F5C\u906E\u7F69\uFF0C\u63D2\u4EF6\u4E0D\u5408\u6210\u906E\u7F69\u6548\u679C\uFF0C\u5DF2\u8DF3\u8FC7\u3002"
    },
    unreadable: {
      prompt: "\u65E0\u6CD5\u8BFB\u53D6\u8BE5\u56FE\u7247\u7684\u539F\u59CB\u50CF\u7D20\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u56FE\u7247\u56FE\u5C42\u3002",
      skip: "\u65E0\u6CD5\u8BFB\u53D6\u8BE5\u56FE\u7247\u7684\u539F\u59CB\u50CF\u7D20\uFF0C\u5DF2\u8DF3\u8FC7\u3002"
    }
  };
  var EMPTY_TEXT = "\u8BF7\u5728\u753B\u5E03\u4E2D\u76F4\u63A5\u9009\u4E2D\u4E00\u4E2A\u6216\u591A\u4E2A\u53EA\u6709\u56FE\u7247\u586B\u5145\u7684\u56FE\u7247\u56FE\u5C42\uFF0C\u518D\u8FD0\u884C\u63D2\u4EF6\u3002";
  var CONTAINER_TYPES = /* @__PURE__ */ new Set([
    "FRAME",
    "GROUP",
    "COMPONENT",
    "COMPONENT_SET",
    "INSTANCE",
    "SECTION",
    "BOOLEAN_OPERATION"
  ]);
  var previewVersion = 0;
  var pageVersion = 0;
  var runSequence = 0;
  var activeBatch;
  var lastStoppedBatch;
  var editorSession;
  var cropSession;
  var uiView = "quick";
  var panelHeight = PANEL_HEIGHT;
  function viewSize(view) {
    if (view === "editor" || view === "crop") return { width: EDITOR_WIDTH, height: EDITOR_HEIGHT };
    if (view === "panel") return { width: COMPACT_WIDTH, height: panelHeight };
    return { width: COMPACT_WIDTH, height: QUICK_HEIGHT };
  }
  function applyUiView(next) {
    if (uiView === "editor" || uiView === "crop" || uiView === next) return;
    const target = viewSize(next);
    try {
      figma.ui.resize(target.width, target.height);
    } catch (error) {
      console.error("\u5207\u6362\u63D2\u4EF6\u7A97\u53E3\u5C3A\u5BF8\u5931\u8D25", error);
      return;
    }
    uiView = next;
  }
  figma.showUI(__html__, { width: COMPACT_WIDTH, height: QUICK_HEIGHT, themeColors: true });
  function validPairing(value) {
    if (!value || typeof value !== "object") return false;
    const pairing = value;
    return pairing.schemaVersion === 1 && typeof pairing.address === "string" && /^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/.test(pairing.address) && typeof pairing.token === "string" && /^[a-f0-9]{64}$/.test(pairing.token);
  }
  function visibleFills(node) {
    if (node.visible === false) return [];
    return "fills" in node && Array.isArray(node.fills) ? node.fills.filter((fill) => fill.visible !== false) : [];
  }
  function structureReason(node) {
    if (CONTAINER_TYPES.has(node.type)) return "container";
    if ("children" in node && node.children.length > 0) return "container";
    if ("isMask" in node && node.isMask) return "masked";
    const fills = visibleFills(node);
    const images = fills.filter((fill) => fill.type === "IMAGE");
    if (images.length === 0) return "not-image";
    if (images.length > 1 || fills.length > 1) return "multiple-fills";
    return void 0;
  }
  function isPositiveSize(value) {
    return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 1e6;
  }
  function isOnPage(node, page) {
    for (let ancestor = node; ancestor && !ancestor.removed; ancestor = ancestor.parent) {
      if (ancestor === page) return true;
    }
    return false;
  }
  function pageBounds(node) {
    const bounds = node.absoluteBoundingBox;
    if (bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)) {
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    }
    const transform = node.absoluteTransform;
    if (transform && transform.length === 2) {
      return { x: transform[0][2], y: transform[1][2], width: node.width, height: node.height };
    }
    const positioned = node;
    return {
      x: typeof positioned.x === "number" ? positioned.x : 0,
      y: typeof positioned.y === "number" ? positioned.y : 0,
      width: node.width,
      height: node.height
    };
  }
  function makeSkip(node, reason) {
    return { id: node.id, name: node.name, type: node.type, reason, message: UNSUPPORTED_TEXT[reason].skip };
  }
  async function inspectNode(node, readBytes) {
    const reason = structureReason(node);
    if (reason) return { ok: false, reason };
    const fill = visibleFills(node).find((entry) => entry.type === "IMAGE");
    if (!fill || !fill.imageHash) return { ok: false, reason: "unreadable" };
    try {
      const image = figma.getImageByHash(fill.imageHash);
      if (!image) return { ok: false, reason: "unreadable" };
      const size = await image.getSizeAsync();
      if (!size || !isPositiveSize(size.width) || !isPositiveSize(size.height)) {
        return { ok: false, reason: "unreadable" };
      }
      let bytes;
      if (readBytes) {
        bytes = await image.getBytesAsync();
        if (!bytes || bytes.length === 0) return { ok: false, reason: "unreadable" };
      }
      return {
        ok: true,
        imageHash: fill.imageHash,
        bytes,
        source: {
          id: node.id,
          name: node.name,
          layerWidth: node.width,
          layerHeight: node.height,
          imageWidth: size.width,
          imageHeight: size.height
        }
      };
    } catch (error) {
      console.error("\u8BFB\u53D6\u56FE\u7247\u539F\u59CB\u50CF\u7D20\u5931\u8D25", error);
      return { ok: false, reason: "unreadable" };
    }
  }
  async function inspectSelection() {
    const page = figma.currentPage;
    const selection = [...page.selection];
    if (selection.length === 0) return { state: "empty", message: EMPTY_TEXT };
    if (selection.length === 1) {
      const inspection = await inspectNode(selection[0], true);
      if (!inspection.ok) {
        return { state: "unsupported", reason: inspection.reason, message: UNSUPPORTED_TEXT[inspection.reason].prompt };
      }
      return {
        state: "ready",
        sources: [inspection.source],
        skipped: [],
        total: 1,
        source: inspection.source,
        bytes: inspection.bytes
      };
    }
    const sources = [];
    const skipped = [];
    for (const node of selection) {
      const inspection = await inspectNode(node, false);
      if (inspection.ok) sources.push(inspection.source);
      else skipped.push(makeSkip(node, inspection.reason));
    }
    if (sources.length === 0) {
      return {
        state: "unsupported",
        reason: skipped[0].reason,
        message: `\u9009\u4E2D\u7684 ${selection.length} \u4E2A\u5BF9\u8C61\u90FD\u4E0D\u80FD\u5904\u7406\uFF1A` + skipped.map((entry) => `\u300C${entry.name}\u300D${entry.message}`).join("\uFF1B"),
        skipped
      };
    }
    return { state: "ready", sources, skipped, total: selection.length };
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
    const state = await inspectSelection();
    if (version !== previewVersion || page !== figma.currentPage) return;
    figma.ui.postMessage({ type: "selection", ...state });
  }
  async function sendOutlinePreview({ requestId, sourceId }) {
    const page = figma.currentPage;
    const version = previewVersion;
    const node = page.selection.find((entry) => entry.id === sourceId);
    const inspection = node && await inspectNode(node, true);
    if (version !== previewVersion || page !== figma.currentPage) return;
    figma.ui.postMessage({
      type: "outline-preview",
      requestId,
      sourceId,
      ...inspection?.ok ? { bytes: inspection.bytes } : {}
    });
  }
  function postRunFailure(message) {
    figma.ui.postMessage({ type: "done", ok: false, message });
  }
  function postItemOutcome(batch, item, ok, message, extra = {}) {
    figma.ui.postMessage({
      type: "done",
      token: batch.token,
      itemToken: item.itemToken,
      itemIndex: item.index,
      total: batch.total,
      ok,
      message,
      ...extra
    });
  }
  function postBatchDone(batch, stopped) {
    figma.ui.postMessage({
      type: "batch-done",
      token: batch.token,
      total: batch.total,
      succeeded: batch.succeeded,
      skippedCount: batch.skippedCount,
      failedCount: batch.failed,
      processed: batch.skippedCount + batch.succeeded + batch.failed,
      icons: batch.iconCount,
      tiles: batch.tileCount,
      ...stopped ? { stopped } : {},
      message: summaryText(batch)
    });
  }
  function summaryText(batch) {
    const counts = [`\u6210\u529F ${batch.succeeded} \u5F20`];
    if (batch.skippedCount > 0) counts.push(`\u8DF3\u8FC7 ${batch.skippedCount} \u5F20`);
    if (batch.failed > 0) counts.push(`\u5931\u8D25 ${batch.failed} \u5F20`);
    const processed = batch.skippedCount + batch.succeeded + batch.failed;
    if (processed < batch.total) counts.push(`\u672A\u5904\u7406 ${batch.total - processed} \u4E2A`);
    const split = batch.mode === "split";
    const detail = split ? `\uFF0C\u5171\u62C6\u51FA ${batch.iconCount} \u4E2A\u56FE\u6807` + (batch.tileCount > 0 ? `\u3001${batch.tileCount} \u4E2A\u7EDF\u4E00\u5C3A\u5BF8\u526F\u672C` : "") : "";
    const sourceLabel = split ? "\u539F\u5408\u56FE" : "\u539F\u56FE";
    const head = `\u672C\u6279 ${batch.total} \u4E2A\u5BF9\u8C61\uFF0C\u5DF2\u5904\u7406 ${processed} \u4E2A\uFF1A${counts.join("\uFF0C")}${detail}\u3002`;
    if (batch.stopped === "page") {
      return `\u5DF2\u5207\u6362\u9875\u9762\uFF0C\u672C\u6279\u5728\u6B64\u505C\u6B62\uFF1B${head}\u5DF2\u751F\u6210\u7684\u7ED3\u679C\u4FDD\u7559\u5728\u539F\u9875\u9762\uFF0C${sourceLabel}\u4E0E\u5DF2\u6709\u7ED3\u679C\u672A\u4FEE\u6539\u3002`;
    }
    return `${head}${sourceLabel}\u4E0E\u5DF2\u6709\u7ED3\u679C\u672A\u4FEE\u6539\u3002`;
  }
  function readResultMarker(node) {
    const candidate = node;
    if (typeof candidate.getPluginData === "function") {
      try {
        const value = candidate.getPluginData(RESULT_MARKER_KEY);
        if (value) return value;
      } catch (error) {
        console.error("\u8BFB\u53D6\u79C1\u6709\u62A0\u56FE\u7ED3\u679C\u6807\u8BB0\u5931\u8D25", error);
      }
    }
    if (typeof candidate.getSharedPluginData === "function") {
      try {
        return candidate.getSharedPluginData(SHARED_MARKER_NAMESPACE, SHARED_MARKER_KEY) || "";
      } catch (error) {
        console.error("\u8BFB\u53D6\u5171\u4EAB\u62A0\u56FE\u7ED3\u679C\u6807\u8BB0\u5931\u8D25", error);
      }
    }
    return "";
  }
  function writeResultMarker(node, value) {
    const candidate = node;
    let written = false;
    if (typeof candidate.setPluginData === "function") {
      try {
        candidate.setPluginData(RESULT_MARKER_KEY, value);
        written = true;
      } catch (error) {
        console.error("\u5199\u5165\u79C1\u6709\u62A0\u56FE\u7ED3\u679C\u6807\u8BB0\u5931\u8D25", error);
      }
    }
    if (typeof candidate.setSharedPluginData === "function") {
      try {
        candidate.setSharedPluginData(SHARED_MARKER_NAMESPACE, SHARED_MARKER_KEY, value);
        written = true;
      } catch (error) {
        console.error("\u5199\u5165\u5171\u4EAB\u62A0\u56FE\u7ED3\u679C\u6807\u8BB0\u5931\u8D25", error);
      }
    }
    if (!written) {
      throw new Error("\u5199\u5165\u62A0\u56FE\u7ED3\u679C\u6807\u8BB0\u5931\u8D25");
    }
  }
  function isMattingResult(node) {
    return readResultMarker(node) === RESULT_MARKER_VALUE;
  }
  function isIconResult(node) {
    const marker = readResultMarker(node);
    return marker === ICON_MARKER_VALUE || marker === ICON_TILE_MARKER_VALUE;
  }
  function existingIconBlocks(page) {
    const blocks = [];
    for (const child of page.children) {
      if (!isIconResult(child)) continue;
      try {
        blocks.push(pageBounds(child));
      } catch (error) {
        console.error("\u8BFB\u53D6\u5DF2\u6709\u56FE\u6807\u62C6\u5206\u7ED3\u679C\u4F4D\u7F6E\u5931\u8D25", error);
      }
    }
    return blocks;
  }
  function existingResultsBottom(page, columnX, maxX = columnX) {
    let bottom = -Infinity;
    for (const child of page.children) {
      if (!isMattingResult(child)) continue;
      try {
        const bounds = pageBounds(child);
        if (bounds.x < columnX - COLUMN_ALIGN_TOLERANCE || bounds.x > maxX + COLUMN_ALIGN_TOLERANCE) continue;
        bottom = Math.max(bottom, bounds.y + bounds.height + RESULT_GAP);
      } catch (error) {
        console.error("\u8BFB\u53D6\u5DF2\u6709\u7ED3\u679C\u4F4D\u7F6E\u5931\u8D25", error);
      }
    }
    return bottom;
  }
  function containsSelection(nodes, requested) {
    if (requested.length === 0) return true;
    if (requested.length > nodes.length) return false;
    const current = new Set(nodes.map((node) => node.id));
    return requested.every((id) => current.has(id));
  }
  function parseSplitTiles(value) {
    if (value === void 0 || value === null) return { ok: true };
    if (typeof value !== "object") {
      return { ok: false, message: "\u526F\u672C\u53C2\u6570\u65E0\u6548\uFF1A\u8BF7\u91CD\u65B0\u9009\u62E9\u8F93\u51FA\u6A21\u5F0F\u3002" };
    }
    const raw = value;
    if (typeof raw.size !== "number" || !Number.isInteger(raw.size) || raw.size < ICON_TILE_MIN_SIZE || raw.size > ICON_TILE_MAX_SIZE) {
      return {
        ok: false,
        message: `\u7EDF\u4E00\u5C3A\u5BF8\u526F\u672C\u7684\u8FB9\u957F\u5FC5\u987B\u662F ${ICON_TILE_MIN_SIZE}\u2013${ICON_TILE_MAX_SIZE} \u7684\u6574\u6570\u3002`
      };
    }
    if (raw.mode !== void 0) {
      if (raw.mode !== "normalize" && raw.mode !== "fit" || raw.shape !== void 0 || raw.radiusRatio !== void 0) {
        return { ok: false, message: "\u526F\u672C\u8F93\u51FA\u6A21\u5F0F\u65E0\u6548\uFF1A\u8BF7\u53EA\u9009\u62E9\u4E00\u79CD\u8F93\u51FA\u6A21\u5F0F\u3002" };
      }
      return { ok: true, tiles: { size: raw.size, mode: raw.mode } };
    }
    if (typeof raw.shape !== "string" || !TILE_SHAPES.has(raw.shape)) {
      return { ok: false, message: "\u7EDF\u4E00\u5C3A\u5BF8\u526F\u672C\u7684\u5F62\u72B6\u53EA\u80FD\u662F\u65B9\u5F62\u3001\u5706\u5F62\u6216\u5706\u89D2\u3002" };
    }
    return {
      ok: true,
      tiles: {
        size: raw.size,
        shape: raw.shape,
        radiusRatio: clampIconCornerRatio(raw.radiusRatio ?? ICON_TILE_DEFAULT_CORNER_RATIO)
      }
    };
  }
  function parseCrop(value, width, height) {
    if (!value || typeof value !== "object") {
      return { ok: false, message: "\u88C1\u5207\u53C2\u6570\u65E0\u6548\uFF1A\u8BF7\u91CD\u65B0\u62D6\u52A8\u6807\u8BB0\u7EBF\u6216\u8F93\u5165\u8FB9\u8DDD\u540E\u518D\u8BD5\u3002" };
    }
    const raw = value;
    const edges = [raw.left, raw.right, raw.top, raw.bottom];
    if (edges.some((edge) => typeof edge !== "number" || !Number.isInteger(edge) || edge < 0)) {
      return { ok: false, message: "\u88C1\u5207\u8FB9\u8DDD\u5FC5\u987B\u662F\u539F\u56FE\u5185\u7684\u975E\u8D1F\u6574\u6570\u3002" };
    }
    if (raw.left + raw.right >= width || raw.top + raw.bottom >= height) {
      return { ok: false, message: "\u88C1\u5207\u4FDD\u7559\u533A\u81F3\u5C11\u9700\u8981 1 \xD7 1 \u50CF\u7D20\uFF0C\u8BF7\u7559\u51FA\u4ECD\u8981\u4FDD\u7559\u7684\u533A\u57DF\u3002" };
    }
    if (raw.keepSize !== void 0 && typeof raw.keepSize !== "boolean") {
      return { ok: false, message: "\u88C1\u5207\u8F93\u51FA\u65B9\u5F0F\u65E0\u6548\uFF1A\u8BF7\u91CD\u65B0\u9009\u62E9\u662F\u5426\u4FDD\u7559\u539F\u5C3A\u5BF8\u3002" };
    }
    if (edges.every((edge) => edge === 0)) {
      return { ok: false, message: "\u56DB\u6761\u8FB9\u90FD\u5728\u539F\u4F4D\uFF0C\u6CA1\u6709\u53EF\u88C1\u5207\u7684\u8303\u56F4\uFF1B\u8BF7\u5148\u62D6\u52A8\u6807\u8BB0\u7EBF\u6216\u8F93\u5165\u8FB9\u8DDD\u3002" };
    }
    return {
      ok: true,
      crop: {
        left: raw.left,
        right: raw.right,
        top: raw.top,
        bottom: raw.bottom,
        keepSize: raw.keepSize === true
      }
    };
  }
  async function startRun(message) {
    const mode = message.mode;
    if (mode !== "auto" && mode !== "black" && mode !== "white" && mode !== "smart" && mode !== "white-bg" && mode !== "split" && mode !== "crop" && mode !== "invert" && mode !== "outline") {
      postRunFailure("\u672A\u77E5\u7684\u56FE\u7247\u5904\u7406\u65B9\u5F0F\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u5DE5\u5177\u3002");
      return;
    }
    const outline = mode === "outline" ? parseOutlineOptions(message.outline) : null;
    if (mode === "outline" && (!outline || outline.opacity === 0)) {
      postRunFailure("\u8BF7\u9009\u62E9\u6709\u6548\u7684\u63CF\u8FB9\u7C97\u7EC6\u3001\u989C\u8272\u548C\u5927\u4E8E 0% \u7684\u4E0D\u900F\u660E\u5EA6\u3002");
      return;
    }
    if (editorSession) {
      closeEditor(editorSession.token, false, "\u5DF2\u5F00\u59CB\u65B0\u7684\u62A0\u56FE\uFF0C\u5927\u56FE\u7F16\u8F91\u5DF2\u5173\u95ED\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
    }
    if (cropSession) {
      closeCropSession(
        cropSession.token,
        "\u5DF2\u5F00\u59CB\u65B0\u7684\u5904\u7406\uFF0C\u5927\u56FE\u88C1\u5207\u5DF2\u6536\u8D77\uFF1B\u672A\u751F\u6210\u88C1\u5207\u56FE\u5C42\u3002",
        { cancelled: true }
      );
    }
    const requestedDefringe = message.defringeStrength ?? 0;
    if (typeof requestedDefringe !== "number" || !Number.isFinite(requestedDefringe)) {
      postRunFailure("\u53BB\u8FB9\u5F3A\u5EA6\u5FC5\u987B\u662F 0 \u5230 1 \u4E4B\u95F4\u7684\u6709\u9650\u6570\u503C\u3002");
      return;
    }
    const defringeStrength = Math.min(1, Math.max(0, requestedDefringe));
    const rebuildAlpha = message.rebuildAlpha === true;
    const trim = message.trim !== false;
    const splitMode = message.splitMode === void 0 ? "auto" : message.splitMode;
    if (mode === "split" && !SPLIT_MODES.has(splitMode)) {
      postRunFailure("\u672A\u77E5\u7684\u56FE\u6807\u62C6\u5206\u62A0\u56FE\u65B9\u5F0F\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u81EA\u52A8\u3001\u767D\u5E95\u62A0\u56FE\u6216\u667A\u80FD\u6A21\u578B\u3002");
      return;
    }
    let tiles;
    if (mode === "split") {
      const parsed = parseSplitTiles(message.tiles);
      if (!parsed.ok) {
        postRunFailure(parsed.message + "\u539F\u5408\u56FE\u672A\u4FEE\u6539\u3002");
        return;
      }
      tiles = parsed.tiles;
    }
    const page = figma.currentPage;
    try {
      await page.loadAsync();
    } catch (error) {
      console.error("\u52A0\u8F7D\u5F53\u524D\u9875\u5931\u8D25", error);
      postRunFailure("\u65E0\u6CD5\u52A0\u8F7D\u5F53\u524D\u9875\u7684\u9009\u533A\uFF0C\u672C\u6B21\u6CA1\u6709\u5F00\u59CB\u5904\u7406\u3002\u8BF7\u7B49\u9875\u9762\u663E\u793A\u5B8C\u6210\u540E\u518D\u8FD0\u884C\u63D2\u4EF6\uFF1B\u82E5\u4ECD\u5931\u8D25\uFF0C\u8BF7\u5207\u6362\u9875\u9762\u6216\u91CD\u65B0\u6253\u5F00\u6587\u4EF6\u540E\u91CD\u8BD5\u3002\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    if (page !== figma.currentPage) {
      postRunFailure("\u5DF2\u5207\u6362\u9875\u9762\uFF0C\u672C\u6B21\u6CA1\u6709\u5F00\u59CB\u5904\u7406\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const nodes = [...page.selection];
    if (nodes.length === 0) {
      postRunFailure(EMPTY_TEXT);
      return;
    }
    if (mode === "crop" && nodes.length !== 1) {
      postRunFailure("\u88C1\u5207\u4E00\u6B21\u53EA\u5904\u7406\u4E00\u5F20\u56FE\u7247\uFF1A\u8BF7\u5728\u753B\u5E03\u4E2D\u53EA\u9009\u4E2D\u4E00\u5F20\u56FE\u7247\u56FE\u5C42\u540E\u518D\u8BD5\u3002");
      return;
    }
    const requested = Array.isArray(message.sourceIds) && message.sourceIds.length > 0 ? message.sourceIds.filter((id) => typeof id === "string") : typeof message.sourceId === "string" ? [message.sourceId] : [];
    if (requested.length > 0 && !containsSelection(nodes, requested)) {
      postRunFailure("\u753B\u5E03\u9009\u62E9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u4E2D\u56FE\u7247\u56FE\u5C42\u540E\u518D\u8BD5\u3002");
      return;
    }
    if (activeBatch) stopBatch(activeBatch, "replaced");
    const items = [];
    const skipped = [];
    for (const node of nodes) {
      const inspection = await inspectNode(node, false);
      if (!inspection.ok) {
        skipped.push(makeSkip(node, inspection.reason));
        continue;
      }
      let bounds = { x: 0, y: 0, width: 0, height: 0 };
      try {
        bounds = pageBounds(node);
      } catch (error) {
        console.error("\u8BFB\u53D6\u539F\u56FE\u4F4D\u7F6E\u5931\u8D25", error);
      }
      items.push({
        index: items.length,
        itemToken: 0,
        node,
        imageHash: inspection.imageHash,
        source: inspection.source,
        bounds
      });
    }
    if (page !== figma.currentPage) {
      postRunFailure("\u5DF2\u5207\u6362\u9875\u9762\uFF0C\u672C\u6B21\u6CA1\u6709\u5F00\u59CB\u5904\u7406\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    if (items.length === 0) {
      postRunFailure(`\u9009\u4E2D\u7684 ${nodes.length} \u4E2A\u5BF9\u8C61\u90FD\u4E0D\u80FD\u5904\u7406\uFF0C\u6CA1\u6709\u5F00\u59CB\u4EFB\u52A1\uFF1A` + skipped.map((entry) => `\u300C${entry.name}\u300D${entry.message}`).join("\uFF1B"));
      return;
    }
    let crop;
    if (mode === "crop") {
      const parsed = parseCrop(message.crop, items[0].source.imageWidth, items[0].source.imageHeight);
      if (!parsed.ok) {
        postRunFailure(parsed.message + "\u539F\u56FE\u672A\u4FEE\u6539\u3002");
        return;
      }
      crop = parsed.crop;
    }
    let minY = Infinity;
    let maxRight = -Infinity;
    for (const item of items) {
      if (Number.isFinite(item.bounds.y)) minY = Math.min(minY, item.bounds.y);
      if (Number.isFinite(item.bounds.x + item.bounds.width)) {
        maxRight = Math.max(maxRight, item.bounds.x + item.bounds.width);
      }
    }
    if (!Number.isFinite(minY)) minY = 0;
    if (!Number.isFinite(maxRight)) maxRight = 0;
    const columnX = maxRight + RESULT_GAP;
    const existingBottom = mode === "split" ? -Infinity : mode === "crop" ? existingResultsBottom(page, columnX, columnX + items[0].source.imageWidth) : existingResultsBottom(page, columnX);
    const slotY = Number.isFinite(existingBottom) ? Math.max(minY, existingBottom) : minY;
    const token = ++runSequence;
    for (const item of items) item.itemToken = ++runSequence;
    const batch = {
      token,
      page,
      pageEpoch: pageVersion,
      mode,
      defringeStrength: mode === "crop" ? 0 : defringeStrength,
      rebuildAlpha,
      trim: mode !== "crop" && mode !== "invert" && mode !== "outline" && trim,
      splitMode: mode === "split" ? splitMode : "auto",
      tiles,
      crop,
      ...outline ? { outline } : {},
      total: items.length + skipped.length,
      items,
      skipped,
      columnX,
      slotY,
      blocks: mode === "split" ? existingIconBlocks(page) : [],
      cursor: 0,
      succeeded: 0,
      failed: 0,
      skippedCount: skipped.length,
      iconCount: 0,
      tileCount: 0,
      created: []
    };
    activeBatch = batch;
    figma.ui.postMessage({
      type: "batch",
      token,
      mode,
      total: batch.total,
      items: items.map((item) => ({
        index: item.index,
        name: item.source.name,
        imageWidth: item.source.imageWidth,
        imageHeight: item.source.imageHeight
      })),
      skipped: skipped.map((entry) => ({ name: entry.name, message: entry.message, reason: entry.reason }))
    });
    await advanceBatch(batch);
  }
  function recordFailure(batch, item, message) {
    batch.failed += 1;
    batch.active = void 0;
    postItemOutcome(batch, item, false, message, { outcome: "failed" });
  }
  async function advanceBatch(batch) {
    while (activeBatch === batch && !batch.stopped) {
      if (figma.currentPage !== batch.page || pageVersion !== batch.pageEpoch) {
        stopBatch(batch, "page");
        return;
      }
      const item = batch.items[batch.cursor];
      if (!item) {
        finishBatch(batch);
        return;
      }
      batch.cursor += 1;
      batch.active = item;
      if (item.node.removed || !isOnPage(item.node, batch.page)) {
        recordFailure(batch, item, `\u300C${item.source.name}\u300D\u5DF2\u88AB\u5220\u9664\u6216\u79FB\u51FA\u5F53\u524D\u9875\uFF0C\u672A\u751F\u6210\u7ED3\u679C\uFF1B\u7EE7\u7EED\u5904\u7406\u5176\u4F59\u56FE\u7247\u3002`);
        continue;
      }
      let bytes;
      let failure = "";
      try {
        const image = figma.getImageByHash(item.imageHash);
        if (!image) throw new Error("\u56FE\u5C42\u5F15\u7528\u7684\u56FE\u7247\u4E0D\u5B58\u5728");
        const read = await image.getBytesAsync();
        if (!read || read.length === 0) throw new Error("\u56FE\u7247\u5B57\u8282\u4E3A\u7A7A");
        const size = await image.getSizeAsync();
        if (!size || !isPositiveSize(size.width) || !isPositiveSize(size.height)) throw new Error("\u56FE\u7247\u5C3A\u5BF8\u65E0\u6548");
        if (size.width !== item.source.imageWidth || size.height !== item.source.imageHeight) {
          throw new Error("\u56FE\u7247\u5C3A\u5BF8\u5728\u6279\u6B21\u5F00\u59CB\u540E\u53D1\u751F\u53D8\u5316");
        }
        bytes = read;
      } catch (error) {
        console.error("\u8BFB\u53D6\u56FE\u7247\u539F\u59CB\u50CF\u7D20\u5931\u8D25", error);
        failure = `\u8BFB\u53D6\u300C${item.source.name}\u300D\u7684\u539F\u59CB\u50CF\u7D20\u5931\u8D25\uFF0C\u672A\u751F\u6210\u7ED3\u679C\uFF1B\u7EE7\u7EED\u5904\u7406\u5176\u4F59\u56FE\u7247\u3002`;
      }
      if (failure) {
        recordFailure(batch, item, failure);
        continue;
      }
      if (activeBatch !== batch || batch.stopped) return;
      if (figma.currentPage !== batch.page || pageVersion !== batch.pageEpoch) {
        stopBatch(batch, "page");
        return;
      }
      figma.ui.postMessage({
        type: "process",
        token: batch.token,
        itemToken: item.itemToken,
        itemIndex: item.index,
        total: batch.total,
        mode: batch.mode,
        defringeStrength: batch.defringeStrength,
        rebuildAlpha: batch.rebuildAlpha,
        trim: batch.trim,
        ...batch.mode === "split" ? { splitMode: batch.splitMode, ...batch.tiles ? { tiles: batch.tiles } : {} } : {},
        ...batch.mode === "crop" && batch.crop ? { crop: batch.crop } : {},
        ...batch.outline ? { outline: batch.outline } : {},
        source: item.source,
        bytes
      });
      return;
    }
  }
  function finishBatch(batch) {
    if (activeBatch !== batch || batch.stopped) return;
    activeBatch = void 0;
    batch.active = void 0;
    const editorRun = batch.mode === "white-bg-holes";
    if (batch.created.length > 0 && batch.page === figma.currentPage) {
      try {
        figma.viewport.scrollAndZoomIntoView([batch.created[0]]);
      } catch (error) {
        console.error("\u6EDA\u52A8\u5230\u62A0\u56FE\u7ED3\u679C\u5931\u8D25", error);
      }
    }
    postBatchDone(batch);
    if (editorRun) closeEditor(batch.token, batch.succeeded > 0, editorFinishMessage(batch));
  }
  function editorFinishMessage(batch) {
    const created = batch.created.length > 0 ? batch.created[batch.created.length - 1].name : "";
    if (batch.succeeded > 0 && created) {
      return `\u2705 \u5DF2\u751F\u6210\u300C${created}\u300D\uFF0C\u4F4D\u4E8E\u539F\u56FE\u53F3\u4FA7\uFF1B\u5DF2\u6062\u590D\u5C0F\u7A97\uFF0C\u539F\u56FE\u672A\u4FEE\u6539\u3002`;
    }
    if (batch.failed > 0) return "\u751F\u6210\u7ED3\u679C\u5931\u8D25\uFF0C\u672A\u521B\u5EFA\u56FE\u5C42\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002";
    return summaryText(batch);
  }
  function stopBatch(batch, reason) {
    if (batch.stopped) return;
    batch.stopped = reason;
    batch.active = void 0;
    if (activeBatch === batch) activeBatch = void 0;
    if (reason === "page") {
      lastStoppedBatch = batch;
      postBatchDone(batch, "page");
    }
  }
  function singleItemBatch(options) {
    const batch = {
      token: options.token,
      page: options.page,
      pageEpoch: options.pageEpoch,
      mode: options.mode,
      defringeStrength: 0,
      rebuildAlpha: false,
      trim: options.trim,
      splitMode: "auto",
      total: 1,
      items: [options.item],
      skipped: [],
      columnX: options.columnX,
      slotY: options.slotY,
      blocks: [],
      cursor: 1,
      succeeded: 0,
      failed: 0,
      skippedCount: 0,
      iconCount: 0,
      tileCount: 0,
      created: [],
      active: options.item
    };
    if (options.crop) batch.crop = options.crop;
    return batch;
  }
  function resultModeLabel(mode, background) {
    if (mode === "auto") {
      if (background === "black") return "\u81EA\u52A8\u5224\u65AD\xB7\u9ED1\u5E95";
      if (background === "white") return "\u81EA\u52A8\u5224\u65AD\xB7\u767D\u5E95";
      return "\u81EA\u52A8\u5224\u65AD";
    }
    return mode === "black" ? "\u9ED1\u5E95" : "\u767D\u5E95";
  }
  async function applyResult(message) {
    const batch = activeBatch;
    if (!batch || message.token !== batch.token) {
      if (lastStoppedBatch && message.token === lastStoppedBatch.token) {
        postRunFailure("\u5DF2\u5207\u6362\u9875\u9762\uFF0C\u672C\u6279\u7ED3\u679C\u4E0D\u518D\u56DE\u8D34\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      } else {
        postRunFailure("\u8FD9\u6B21\u5904\u7406\u5DF2\u7ECF\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u9009\u4E2D\u56FE\u7247\u56FE\u5C42\u540E\u518D\u8BD5\u3002");
      }
      return;
    }
    const item = batch.active;
    if (!item || message.itemToken != null && message.itemToken !== item.itemToken) {
      postRunFailure("\u8FD9\u6B21\u5904\u7406\u5DF2\u7ECF\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u9009\u4E2D\u56FE\u7247\u56FE\u5C42\u540E\u518D\u8BD5\u3002");
      return;
    }
    if (figma.currentPage !== batch.page || pageVersion !== batch.pageEpoch) {
      stopBatch(batch, "page");
      return;
    }
    batch.active = void 0;
    const failItem = async (reason) => {
      recordFailure(batch, item, reason);
      await advanceBatch(batch);
    };
    if (batch.mode === "split") {
      await applySplitResult(batch, item, message);
      return;
    }
    if (message.skipped) {
      batch.skippedCount += 1;
      const reasonText = message.message || "\u6E90\u56FE\u5DF2\u6EE1\u8DB3\u8DF3\u8FC7\u6761\u4EF6\uFF0C\u672A\u751F\u6210\u7ED3\u679C\u3002";
      try {
        figma.notify(`\u26A0\uFE0F \u5DF2\u8DF3\u8FC7\u300C${item.source.name}\u300D\uFF1A${reasonText}`);
      } catch (error) {
        console.error("\u63D0\u793A\u8DF3\u8FC7\u7ED3\u679C\u5931\u8D25", error);
      }
      postItemOutcome(batch, item, false, `\u5DF2\u8DF3\u8FC7\u300C${item.source.name}\u300D\uFF1A${reasonText}`, {
        outcome: "skipped",
        skipped: true,
        reason: message.reason ?? ""
      });
      await advanceBatch(batch);
      return;
    }
    if (message.failed) {
      await failItem(message.message || "\u50CF\u7D20\u5904\u7406\u5931\u8D25\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    if (!isPositiveSize(message.width) || !isPositiveSize(message.height)) {
      await failItem("\u7ED3\u679C\u5C3A\u5BF8\u65E0\u6548\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const offsetX = message.offsetX == null ? 0 : message.offsetX;
    const offsetY = message.offsetY == null ? 0 : message.offsetY;
    if (batch.outline) {
      const padding = (batch.outline.thickness + OUTLINE_CLEAR_MARGIN) * 2;
      if (offsetX !== 0 || offsetY !== 0 || message.width < item.source.imageWidth || message.width > item.source.imageWidth + padding || message.height < item.source.imageHeight || message.height > item.source.imageHeight + padding) {
        await failItem("\u63CF\u8FB9\u7ED3\u679C\u5C3A\u5BF8\u65E0\u6548\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
        return;
      }
    } else if (!Number.isInteger(offsetX) || !Number.isInteger(offsetY) || offsetX < 0 || offsetY < 0 || message.width + offsetX > item.source.imageWidth || message.height + offsetY > item.source.imageHeight) {
      await failItem("\u7ED3\u679C\u5C3A\u5BF8\u6216\u504F\u79FB\u8D85\u51FA\u62A0\u56FE\u539F\u56FE\u8303\u56F4\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    if (batch.mode === "invert" && (message.width !== item.source.imageWidth || message.height !== item.source.imageHeight || offsetX !== 0 || offsetY !== 0)) {
      await failItem("\u53CD\u76F8\u7ED3\u679C\u5FC5\u987B\u4FDD\u7559\u6E90\u56FE\u5C3A\u5BF8\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const bytes = message.bytes;
    if (!bytes || bytes.length === 0) {
      await failItem("\u6CA1\u6709\u6536\u5230\u900F\u660E\u56FE\u7247\u6570\u636E\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    if (item.node.removed || !isOnPage(item.node, batch.page)) {
      await failItem("\u539F\u56FE\u5DF2\u88AB\u5220\u9664\u6216\u79FB\u51FA\u5F53\u524D\u9875\uFF0C\u672A\u751F\u6210\u56FE\u5C42\u3002");
      return;
    }
    const width = message.width;
    const height = message.height;
    let created;
    try {
      const image = figma.createImage(bytes);
      created = figma.createRectangle();
      created.resize(width, height);
      created.fills = [{ type: "IMAGE", imageHash: image.hash, scaleMode: "FILL" }];
      if (batch.mode === "crop") {
        created.name = `${item.source.name} ${CROP_SUFFIX}`;
      } else if (batch.mode === "invert") {
        created.name = `${item.source.name} ${INVERT_SUFFIX}`;
      } else if (batch.mode === "outline") {
        created.name = `${item.source.name} ${OUTLINE_SUFFIX}`;
      } else if (batch.mode === "smart") {
        created.name = `${item.source.name} ${SMART_SUFFIX}`;
      } else if (batch.mode === "white-bg" || batch.mode === "white-bg-holes") {
        created.name = `${item.source.name} ${WHITE_BG_SUFFIX}`;
      } else {
        created.name = `${item.source.name} ${RESULT_SUFFIX}\uFF08${resultModeLabel(batch.mode, message.background)}\uFF09`;
      }
      writeResultMarker(created, RESULT_MARKER_VALUE);
      batch.page.appendChild(created);
      created.x = batch.columnX + offsetX;
      created.y = batch.slotY + offsetY;
      batch.slotY += offsetY + height + RESULT_GAP;
      batch.created.push(created);
      batch.succeeded += 1;
      try {
        figma.notify(`\u2705 \u5DF2\u751F\u6210\u300C${created.name}\u300D\uFF0C\u539F\u56FE\u672A\u4FEE\u6539\u3002`);
      } catch (error) {
        console.error("\u63D0\u793A\u62A0\u56FE\u7ED3\u679C\u5931\u8D25", error);
      }
      postItemOutcome(
        batch,
        item,
        true,
        `\u2705 \u5DF2\u751F\u6210\u300C${created.name}\u300D\uFF0C\u5C3A\u5BF8 ${width} \xD7 ${height}` + (message.trimEmpty ? "\uFF08\u6574\u5F20\u51E0\u4E4E\u5168\u900F\u660E\uFF0C\u4FDD\u7559\u539F\u5C3A\u5BF8\uFF09" : "") + "\uFF0C\u4F4D\u4E8E\u539F\u56FE\u53F3\u4FA7\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002",
        {
          outcome: "success",
          name: created.name,
          width,
          height,
          ...message.trimEmpty ? { trimEmpty: true } : {}
        }
      );
    } catch (error) {
      console.error("\u751F\u6210\u62A0\u56FE\u7ED3\u679C\u5931\u8D25", error);
      if (created && !created.removed) {
        try {
          created.remove();
        } catch (removeError) {
          console.error("\u6E05\u7406\u62A0\u56FE\u534A\u6210\u54C1\u5931\u8D25", removeError);
        }
      }
      recordFailure(batch, item, "\u751F\u6210\u62A0\u56FE\u7ED3\u679C\u5931\u8D25\uFF0C\u672A\u4FEE\u6539\u539F\u56FE\uFF1B\u8BF7\u67E5\u770B\u63D2\u4EF6\u63A7\u5236\u53F0\u3002");
    }
    await advanceBatch(batch);
  }
  function validSplitIcon(icon, source) {
    if (!icon || typeof icon !== "object") return void 0;
    const { x, y, width, height, bytes, tile } = icon;
    if (!isPositiveSize(width) || !isPositiveSize(height)) return void 0;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) {
      return void 0;
    }
    if (x + width > source.imageWidth || y + height > source.imageHeight) {
      return void 0;
    }
    if (!bytes || bytes.length === 0) return void 0;
    const validTile = tile && typeof tile === "object" && typeof tile.byteLength === "number" && tile.byteLength > 0 ? tile : void 0;
    return { x, y, width, height, bytes, ...validTile ? { tile: validTile } : {} };
  }
  async function applySplitResult(batch, item, message) {
    const failItem = async (reason) => {
      recordFailure(batch, item, reason);
      await advanceBatch(batch);
    };
    if (message.failed) {
      await failItem(message.message || "\u56FE\u6807\u62C6\u5206\u5931\u8D25\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u5408\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    if (item.node.removed || !isOnPage(item.node, batch.page)) {
      await failItem("\u539F\u5408\u56FE\u5DF2\u88AB\u5220\u9664\u6216\u79FB\u51FA\u5F53\u524D\u9875\uFF0C\u672A\u751F\u6210\u56FE\u5C42\u3002");
      return;
    }
    const payloads = Array.isArray(message.icons) ? message.icons : [];
    if (payloads.length === 0) {
      await failItem("\u6CA1\u6709\u6536\u5230\u62C6\u51FA\u7684\u56FE\u6807\u6570\u636E\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u5408\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const icons = [];
    for (const payload of payloads) {
      const icon = validSplitIcon(payload, item.source);
      if (!icon) {
        await failItem("\u62C6\u5206\u7ED3\u679C\u65E0\u6548\uFF08\u5C3A\u5BF8\u3001\u5750\u6807\u6216\u56FE\u7247\u6570\u636E\u4E0D\u5408\u6CD5\uFF09\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u5408\u56FE\u672A\u4FEE\u6539\u3002");
        return;
      }
      icons.push(icon);
    }
    if (batch.tiles && icons.some((icon) => !icon.tile)) {
      await failItem("\u7EDF\u4E00\u5C3A\u5BF8\u526F\u672C\u6570\u636E\u65E0\u6548\u6216\u7F3A\u5931\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u5408\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const boxes = icons.map((icon) => ({
      x: icon.x,
      y: icon.y,
      width: icon.width,
      height: icon.height
    }));
    const scaleX = item.source.layerWidth / item.source.imageWidth;
    const scaleY = item.source.layerHeight / item.source.imageHeight;
    const plan = planSplitLayout(
      { bounds: item.bounds, icons: boxes },
      {
        gap: RESULT_GAP,
        occupied: batch.blocks,
        scaleX,
        scaleY,
        ...batch.tiles ? { tileSize: batch.tiles.size } : {}
      }
    );
    const layers = [];
    try {
      for (let index = 0; index < icons.length; index += 1) {
        const icon = icons[index];
        const placed = plan.scatter[index];
        const image = figma.createImage(icon.bytes);
        const layer = figma.createRectangle();
        layer.resize(placed.width, placed.height);
        layer.fills = [{ type: "IMAGE", imageHash: image.hash, scaleMode: "FILL" }];
        layer.name = `${item.source.name} ${String(index + 1).padStart(3, "0")}`;
        writeResultMarker(layer, ICON_MARKER_VALUE);
        batch.page.appendChild(layer);
        layer.x = placed.x;
        layer.y = placed.y;
        layers.push(layer);
      }
      if (batch.tiles) {
        for (const tile of plan.tiles) {
          const bytes = icons[tile.iconIndex].tile;
          if (!bytes) throw new Error("\u7F3A\u5C11\u7EDF\u4E00\u5C3A\u5BF8\u526F\u672C\u6570\u636E");
          const image = figma.createImage(bytes);
          const layer = figma.createRectangle();
          layer.resize(tile.size, tile.size);
          layer.fills = [{ type: "IMAGE", imageHash: image.hash, scaleMode: "FILL" }];
          layer.name = `${item.source.name} ${String(tile.iconIndex + 1).padStart(3, "0")} \xB7 ${tile.size}`;
          writeResultMarker(layer, ICON_TILE_MARKER_VALUE);
          batch.page.appendChild(layer);
          layer.x = tile.x;
          layer.y = tile.y;
          layers.push(layer);
        }
      }
    } catch (error) {
      console.error("\u751F\u6210\u56FE\u6807\u62C6\u5206\u7ED3\u679C\u5931\u8D25", error);
      for (const layer of layers) {
        if (layer.removed) continue;
        try {
          layer.remove();
        } catch (removeError) {
          console.error("\u6E05\u7406\u56FE\u6807\u62C6\u5206\u534A\u6210\u54C1\u5931\u8D25", removeError);
        }
      }
      await failItem("\u751F\u6210\u56FE\u6807\u62C6\u5206\u7ED3\u679C\u5931\u8D25\uFF0C\u672A\u4FEE\u6539\u539F\u5408\u56FE\uFF1B\u8BF7\u67E5\u770B\u63D2\u4EF6\u63A7\u5236\u53F0\u3002");
      return;
    }
    batch.created.push(...layers);
    batch.blocks.push(plan.block);
    if (plan.tileBlock) batch.blocks.push(plan.tileBlock);
    batch.iconCount += icons.length;
    batch.tileCount += plan.tiles.length;
    batch.succeeded += 1;
    const tileText = plan.tiles.length > 0 ? `\u3001${plan.tiles.length} \u4E2A\u7EDF\u4E00\u5C3A\u5BF8\u526F\u672C` : "";
    const singleBlockText = message.singleBlock === true ? `\uFF1B\u53EA\u62C6\u51FA 1 \u4E2A\u56FE\u6807\uFF0C\u5982\u679C\u5408\u56FE\u91CC\u6709\u591A\u4E2A\u56FE\u6807\uFF0C\u8BF7\u5148\u8865\u767D\u7F1D\u518D\u91CD\u8BD5` : "";
    try {
      figma.notify(`\u2705 \u5DF2\u4ECE\u300C${item.source.name}\u300D\u62C6\u51FA ${icons.length} \u4E2A\u56FE\u6807${tileText}${singleBlockText}\uFF0C\u539F\u5408\u56FE\u672A\u4FEE\u6539\u3002`);
    } catch (error) {
      console.error("\u63D0\u793A\u56FE\u6807\u62C6\u5206\u7ED3\u679C\u5931\u8D25", error);
    }
    postItemOutcome(
      batch,
      item,
      true,
      `\u2705 \u5DF2\u4ECE\u300C${item.source.name}\u300D\u62C6\u51FA ${icons.length} \u4E2A\u56FE\u6807${tileText}\uFF0C\u4F4D\u4E8E\u5408\u56FE\u53F3\u4FA7\uFF1B\u539F\u5408\u56FE\u672A\u4FEE\u6539${singleBlockText}\u3002`,
      {
        outcome: "success",
        icons: icons.length,
        tiles: plan.tiles.length,
        names: layers.map((layer) => layer.name)
      }
    );
    await advanceBatch(batch);
  }
  async function openEditor(sourceId) {
    if (editorSession) {
      postEditorOpenFailure("\u5DF2\u7ECF\u6709\u4E00\u4E2A\u5927\u56FE\u7F16\u8F91\u4F1A\u8BDD\uFF0C\u8BF7\u5148\u53D6\u6D88\u6216\u751F\u6210\u7ED3\u679C\u3002");
      return;
    }
    if (cropSession) {
      postEditorOpenFailure("\u5927\u56FE\u88C1\u5207\u8FD8\u5F00\u7740\uFF0C\u8BF7\u5148\u6536\u8D77\u5B83\u518D\u6253\u5F00\u70B9\u9009\u53BB\u9542\u7A7A\u3002");
      return;
    }
    if (activeBatch) {
      postEditorOpenFailure("\u6B63\u5728\u5904\u7406\u4E0A\u4E00\u6279\u56FE\u7247\uFF0C\u8BF7\u7B49\u672C\u6279\u5B8C\u6210\u540E\u518D\u6253\u5F00\u5927\u56FE\u3002");
      return;
    }
    const page = figma.currentPage;
    try {
      await page.loadAsync();
    } catch (error) {
      console.error("\u52A0\u8F7D\u5F53\u524D\u9875\u5931\u8D25", error);
      postEditorOpenFailure("\u65E0\u6CD5\u52A0\u8F7D\u5F53\u524D\u9875\u7684\u9009\u533A\uFF0C\u5927\u56FE\u7F16\u8F91\u6CA1\u6709\u6253\u5F00\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    if (page !== figma.currentPage) {
      postEditorOpenFailure("\u5DF2\u5207\u6362\u9875\u9762\uFF0C\u5927\u56FE\u7F16\u8F91\u6CA1\u6709\u6253\u5F00\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const node = typeof sourceId === "string" ? page.selection.find((candidate) => candidate.id === sourceId) : void 0;
    if (!node) {
      postEditorOpenFailure("\u753B\u5E03\u9009\u62E9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u4E2D\u8981\u7F16\u8F91\u7684\u56FE\u7247\u56FE\u5C42\u540E\u518D\u6253\u5F00\u5927\u56FE\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const inspection = await inspectNode(node, true);
    if (!inspection.ok) {
      postEditorOpenFailure(UNSUPPORTED_TEXT[inspection.reason].prompt);
      return;
    }
    const bytes = inspection.bytes;
    if (!bytes || bytes.length === 0) {
      postEditorOpenFailure(UNSUPPORTED_TEXT.unreadable.prompt);
      return;
    }
    if (page !== figma.currentPage) {
      postEditorOpenFailure("\u5DF2\u5207\u6362\u9875\u9762\uFF0C\u5927\u56FE\u7F16\u8F91\u6CA1\u6709\u6253\u5F00\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const previousView = uiView === "quick" ? "quick" : "panel";
    const previousSize = viewSize(previousView);
    try {
      figma.ui.resize(EDITOR_WIDTH, EDITOR_HEIGHT);
    } catch (error) {
      console.error("\u653E\u5927\u63D2\u4EF6\u7A97\u53E3\u5931\u8D25", error);
      postEditorOpenFailure("\u65E0\u6CD5\u653E\u5927\u63D2\u4EF6\u7A97\u53E3\uFF0C\u5927\u56FE\u7F16\u8F91\u6CA1\u6709\u6253\u5F00\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    uiView = "editor";
    const session = {
      token: ++runSequence,
      node,
      imageHash: inspection.imageHash,
      source: inspection.source,
      bytes,
      page,
      pageEpoch: pageVersion,
      previousView,
      previousSize
    };
    editorSession = session;
    figma.ui.postMessage({
      type: "editor-ready",
      token: session.token,
      source: session.source,
      bytes
    });
  }
  function postEditorOpenFailure(message) {
    figma.ui.postMessage({ type: "editor-open-failed", message });
  }
  function closeEditor(token, ok, message, cancelled = false) {
    const session = editorSession;
    if (!session) return;
    if (token != null && token !== session.token) return;
    editorSession = void 0;
    uiView = session.previousView;
    try {
      figma.ui.resize(session.previousSize.width, session.previousSize.height);
    } catch (error) {
      console.error("\u6062\u590D\u9762\u677F\u5C3A\u5BF8\u5931\u8D25", error);
    }
    figma.ui.postMessage({ type: "editor-closed", token: session.token, ok, cancelled, message });
  }
  function validHoles(value, source) {
    if (!Array.isArray(value) || value.length > EDITOR_MAX_HOLES) return false;
    return value.every((hole) => {
      if (!hole || typeof hole !== "object") return false;
      const point = hole;
      return Number.isInteger(point.x) && Number.isInteger(point.y) && point.x >= 0 && point.y >= 0 && point.x < source.imageWidth && point.y < source.imageHeight;
    });
  }
  async function generateFromEditor(message) {
    const session = editorSession;
    if (!session) {
      figma.ui.postMessage({
        type: "editor-closed",
        token: message.token,
        ok: false,
        cancelled: false,
        message: EDITOR_EXPIRED_MESSAGE
      });
      return;
    }
    if (message.token !== session.token) {
      figma.ui.postMessage({
        type: "editor-closed",
        token: message.token,
        ok: false,
        cancelled: false,
        message: EDITOR_EXPIRED_MESSAGE
      });
      return;
    }
    if (!validHoles(message.holes, session.source)) {
      closeEditor(session.token, false, "\u70B9\u9009\u5750\u6807\u65E0\u6548\uFF08\u5FC5\u987B\u662F\u539F\u56FE\u5185\u7684\u6574\u6570\u50CF\u7D20\uFF09\uFF0C\u672C\u6B21\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    if (figma.currentPage !== session.page || pageVersion !== session.pageEpoch) {
      closeEditor(session.token, false, EDITOR_PAGE_CHANGED_MESSAGE);
      return;
    }
    if (session.node.removed || !isOnPage(session.node, session.page)) {
      closeEditor(session.token, false, "\u62A0\u56FE\u539F\u56FE\u5DF2\u88AB\u5220\u9664\u6216\u79FB\u51FA\u5F53\u524D\u9875\uFF0C\u672A\u751F\u6210\u56FE\u5C42\u3002");
      return;
    }
    const fill = visibleFills(session.node).find((entry) => entry.type === "IMAGE");
    if (!fill || fill.imageHash !== session.imageHash) {
      closeEditor(session.token, false, "\u62A0\u56FE\u539F\u56FE\u7684\u56FE\u7247\u586B\u5145\u5DF2\u53D8\u5316\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u8BF7\u91CD\u65B0\u6253\u5F00\u5927\u56FE\u540E\u518D\u8BD5\u3002");
      return;
    }
    if (activeBatch) {
      closeEditor(session.token, false, "\u6B63\u5728\u5904\u7406\u4E0A\u4E00\u6279\u56FE\u7247\uFF0C\u672C\u6B21\u7F16\u8F91\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u8BF7\u7A0D\u540E\u518D\u8BD5\u3002");
      return;
    }
    let bounds = { x: 0, y: 0, width: 0, height: 0 };
    try {
      bounds = pageBounds(session.node);
    } catch (error) {
      console.error("\u8BFB\u53D6\u62A0\u56FE\u539F\u56FE\u4F4D\u7F6E\u5931\u8D25", error);
    }
    const columnX = bounds.x + bounds.width + RESULT_GAP;
    const existingBottom = existingResultsBottom(session.page, columnX);
    const item = {
      index: 0,
      itemToken: ++runSequence,
      node: session.node,
      imageHash: session.imageHash,
      source: session.source,
      bounds
    };
    const batch = singleItemBatch({
      token: session.token,
      page: session.page,
      pageEpoch: session.pageEpoch,
      mode: "white-bg-holes",
      item,
      trim: message.trim !== false,
      columnX,
      slotY: Number.isFinite(existingBottom) ? Math.max(bounds.y, existingBottom) : bounds.y
    });
    activeBatch = batch;
    figma.ui.postMessage({
      type: "process",
      token: batch.token,
      itemToken: item.itemToken,
      itemIndex: 0,
      total: 1,
      mode: batch.mode,
      defringeStrength: batch.defringeStrength,
      rebuildAlpha: batch.rebuildAlpha,
      trim: batch.trim,
      holes: message.holes,
      source: session.source,
      bytes: session.bytes
    });
  }
  async function openCropSession(sourceId) {
    if (cropSession) {
      postCropOpenFailure("\u5DF2\u7ECF\u6709\u4E00\u4E2A\u5927\u56FE\u88C1\u5207\u4F1A\u8BDD\uFF0C\u8BF7\u5148\u6536\u8D77\u6216\u751F\u6210\u7ED3\u679C\u3002");
      return;
    }
    if (editorSession) {
      postCropOpenFailure("\u70B9\u9009\u53BB\u9542\u7A7A\u7684\u5927\u56FE\u8FD8\u5F00\u7740\uFF0C\u8BF7\u5148\u5B8C\u6210\u6216\u53D6\u6D88\u5B83\u518D\u8FDB\u5165\u88C1\u5207\u3002");
      return;
    }
    if (activeBatch) {
      postCropOpenFailure("\u6B63\u5728\u5904\u7406\u4E0A\u4E00\u6279\u56FE\u7247\uFF0C\u8BF7\u7B49\u672C\u6279\u5B8C\u6210\u540E\u518D\u8FDB\u5165\u88C1\u5207\u5927\u56FE\u3002");
      return;
    }
    const page = figma.currentPage;
    try {
      await page.loadAsync();
    } catch (error) {
      console.error("\u52A0\u8F7D\u5F53\u524D\u9875\u5931\u8D25", error);
      postCropOpenFailure("\u65E0\u6CD5\u52A0\u8F7D\u5F53\u524D\u9875\u7684\u9009\u533A\uFF0C\u88C1\u5207\u5927\u56FE\u6CA1\u6709\u6253\u5F00\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    if (page !== figma.currentPage) {
      postCropOpenFailure("\u5DF2\u5207\u6362\u9875\u9762\uFF0C\u88C1\u5207\u5927\u56FE\u6CA1\u6709\u6253\u5F00\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const selection = [...page.selection];
    if (selection.length !== 1) {
      postCropOpenFailure("\u88C1\u5207\u5927\u56FE\u4E00\u6B21\u53EA\u5904\u7406\u4E00\u5F20\u56FE\u7247\uFF1A\u8BF7\u5728\u753B\u5E03\u4E2D\u53EA\u9009\u4E2D\u4E00\u5F20\u56FE\u7247\u56FE\u5C42\u540E\u518D\u8BD5\u3002");
      return;
    }
    const node = typeof sourceId === "string" ? selection.find((candidate) => candidate.id === sourceId) : void 0;
    if (!node) {
      postCropOpenFailure("\u753B\u5E03\u9009\u62E9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u4E2D\u8981\u88C1\u5207\u7684\u56FE\u7247\u56FE\u5C42\u540E\u518D\u8FDB\u5165\u5927\u56FE\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const inspection = await inspectNode(node, true);
    if (!inspection.ok) {
      postCropOpenFailure(UNSUPPORTED_TEXT[inspection.reason].prompt);
      return;
    }
    const bytes = inspection.bytes;
    if (!bytes || bytes.length === 0) {
      postCropOpenFailure(UNSUPPORTED_TEXT.unreadable.prompt);
      return;
    }
    if (page !== figma.currentPage) {
      postCropOpenFailure("\u5DF2\u5207\u6362\u9875\u9762\uFF0C\u88C1\u5207\u5927\u56FE\u6CA1\u6709\u6253\u5F00\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    const previousView = uiView === "quick" ? "quick" : "panel";
    const previousSize = viewSize(previousView);
    try {
      figma.ui.resize(EDITOR_WIDTH, EDITOR_HEIGHT);
    } catch (error) {
      console.error("\u653E\u5927\u63D2\u4EF6\u7A97\u53E3\u5931\u8D25", error);
      postCropOpenFailure("\u65E0\u6CD5\u653E\u5927\u63D2\u4EF6\u7A97\u53E3\uFF0C\u88C1\u5207\u5927\u56FE\u6CA1\u6709\u6253\u5F00\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002");
      return;
    }
    uiView = "crop";
    const session = {
      token: ++runSequence,
      node,
      imageHash: inspection.imageHash,
      source: inspection.source,
      bytes,
      page,
      pageEpoch: pageVersion,
      previousView,
      previousSize
    };
    cropSession = session;
    figma.ui.postMessage({
      type: "crop-ready",
      token: session.token,
      source: session.source,
      bytes,
      draftKey: `${pageVersion}:${page.id}:${node.id}:${inspection.imageHash}`,
      view: previousView
    });
  }
  function postCropOpenFailure(message) {
    figma.ui.postMessage({ type: "crop-open-failed", message });
  }
  function closeCropSession(token, message, options = {}) {
    const session = cropSession;
    if (!session) return;
    if (token != null && token !== session.token) return;
    cropSession = void 0;
    if (session.batchToken != null && activeBatch && activeBatch.token === session.batchToken) {
      stopBatch(activeBatch, "replaced");
    }
    const target = options.toQuick === true ? "quick" : session.previousView;
    uiView = target;
    try {
      figma.ui.resize(viewSize(target).width, viewSize(target).height);
    } catch (error) {
      console.error("\u6062\u590D\u9762\u677F\u5C3A\u5BF8\u5931\u8D25", error);
    }
    figma.ui.postMessage({
      type: "crop-closed",
      token: session.token,
      ok: false,
      cancelled: options.cancelled === true,
      view: target,
      message
    });
  }
  async function generateFromCrop(message) {
    const session = cropSession;
    if (!session || message.token !== session.token) {
      figma.ui.postMessage({
        type: "crop-generate-failed",
        token: message.token,
        message: "\u8FD9\u6B21\u5927\u56FE\u88C1\u5207\u5DF2\u7ECF\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u8FDB\u5165\u540E\u518D\u751F\u6210\uFF1B\u539F\u56FE\u672A\u4FEE\u6539\u3002"
      });
      return;
    }
    const parsed = parseCrop(message.crop, session.source.imageWidth, session.source.imageHeight);
    if (!parsed.ok) {
      figma.ui.postMessage({
        type: "crop-generate-failed",
        token: session.token,
        message: parsed.message + "\u539F\u56FE\u672A\u4FEE\u6539\u3002"
      });
      return;
    }
    if (figma.currentPage !== session.page || pageVersion !== session.pageEpoch) {
      closeCropSession(session.token, EDITOR_PAGE_CHANGED_MESSAGE);
      return;
    }
    if (session.node.removed || !isOnPage(session.node, session.page)) {
      closeCropSession(session.token, "\u88C1\u5207\u539F\u56FE\u5DF2\u88AB\u5220\u9664\u6216\u79FB\u51FA\u5F53\u524D\u9875\uFF0C\u672A\u751F\u6210\u56FE\u5C42\u3002");
      return;
    }
    const fill = visibleFills(session.node).find((entry) => entry.type === "IMAGE");
    if (!fill || fill.imageHash !== session.imageHash) {
      closeCropSession(session.token, "\u88C1\u5207\u539F\u56FE\u7684\u56FE\u7247\u586B\u5145\u5DF2\u53D8\u5316\uFF0C\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u8BF7\u91CD\u65B0\u8FDB\u5165\u5927\u56FE\u540E\u518D\u8BD5\u3002");
      return;
    }
    if (activeBatch) {
      figma.ui.postMessage({
        type: "crop-generate-failed",
        token: session.token,
        message: "\u6B63\u5728\u5904\u7406\u4E0A\u4E00\u6279\u56FE\u7247\uFF0C\u672C\u6B21\u88C1\u5207\u672A\u751F\u6210\u56FE\u5C42\uFF1B\u8BF7\u7A0D\u540E\u518D\u8BD5\u3002"
      });
      return;
    }
    let bounds = { x: 0, y: 0, width: 0, height: 0 };
    try {
      bounds = pageBounds(session.node);
    } catch (error) {
      console.error("\u8BFB\u53D6\u88C1\u5207\u539F\u56FE\u4F4D\u7F6E\u5931\u8D25", error);
    }
    const columnX = bounds.x + bounds.width + RESULT_GAP;
    const existingBottom = existingResultsBottom(
      session.page,
      columnX,
      columnX + session.source.imageWidth
    );
    const item = {
      index: 0,
      itemToken: ++runSequence,
      node: session.node,
      imageHash: session.imageHash,
      source: session.source,
      bounds
    };
    const token = ++runSequence;
    const batch = singleItemBatch({
      token,
      page: session.page,
      pageEpoch: session.pageEpoch,
      mode: "crop",
      item,
      trim: false,
      crop: parsed.crop,
      columnX,
      slotY: Number.isFinite(existingBottom) ? Math.max(bounds.y, existingBottom) : bounds.y
    });
    activeBatch = batch;
    session.batchToken = token;
    figma.ui.postMessage({
      type: "process",
      token,
      itemToken: item.itemToken,
      itemIndex: 0,
      total: 1,
      mode: "crop",
      crop: parsed.crop,
      trim: false,
      defringeStrength: 0,
      rebuildAlpha: false,
      source: session.source,
      bytes: session.bytes
    });
  }
  async function handlePairing(message) {
    if (message.type !== "pairing-load" && message.type !== "pairing-save" && message.type !== "pairing-clear") return;
    const requestId = message.requestId;
    if (!Number.isInteger(requestId)) return;
    const reply = (result, error) => figma.ui.postMessage({ type: "pairing", requestId, result, error });
    try {
      if (message.type === "pairing-load") {
        const stored = await figma.clientStorage.getAsync(PAIRING_KEY);
        reply(validPairing(stored) ? stored : null);
        return;
      }
      if (message.type === "pairing-save") {
        if (!validPairing(message.pairing)) throw new Error("\u914D\u5BF9\u4FE1\u606F\u65E0\u6548\uFF1A\u8BF7\u68C0\u67E5\u52A9\u624B\u5730\u5740\u4E0E 64 \u4F4D\u4EE4\u724C\u3002");
        await figma.clientStorage.setAsync(PAIRING_KEY, message.pairing);
        reply(true);
        return;
      }
      await figma.clientStorage.deleteAsync(PAIRING_KEY);
      reply(true);
    } catch (error) {
      reply(null, error instanceof Error ? error.message : "\u914D\u5BF9\u4FE1\u606F\u4FDD\u5B58\u5931\u8D25");
    }
  }
  var pendingHollowLaunch = figma.command === "hollow";
  figma.on("selectionchange", () => {
    void sendSelectionToUI();
  });
  figma.on("currentpagechange", () => {
    ++pageVersion;
    if (activeBatch) stopBatch(activeBatch, "page");
    if (editorSession) closeEditor(editorSession.token, false, EDITOR_PAGE_CHANGED_MESSAGE);
    if (cropSession) closeCropSession(cropSession.token, EDITOR_PAGE_CHANGED_MESSAGE);
    void sendSelectionToUI();
  });
  void sendSelectionToUI();
  figma.ui.onmessage = async (message) => {
    if (!message) return;
    if (message.type === "ui-ready") {
      await sendSelectionToUI();
      if (pendingHollowLaunch) {
        pendingHollowLaunch = false;
        const selection = figma.currentPage.selection;
        if (selection.length === 1) {
          await openEditor(selection[0].id);
        } else {
          postEditorOpenFailure("\u8BF7\u5148\u5728\u753B\u5E03\u4E0A\u6070\u597D\u9009\u4E2D\u4E00\u5F20\u56FE\u7247\u56FE\u5C42\uFF0C\u518D\u6253\u5F00\u70B9\u9009\u53BB\u9542\u7A7A\u3002");
        }
      }
      return;
    }
    if (message.type === "start") {
      await startRun(message);
      return;
    }
    if (message.type === "outline-preview") {
      await sendOutlinePreview(message);
      return;
    }
    if (message.type === "result") {
      await applyResult(message);
      return;
    }
    if (message.type === "editor-open") {
      await openEditor(message.sourceId);
      return;
    }
    if (message.type === "editor-generate") {
      await generateFromEditor(message);
      return;
    }
    if (message.type === "editor-close") {
      closeEditor(message.token, false, EDITOR_CANCELLED_MESSAGE, true);
      return;
    }
    if (message.type === "crop-open") {
      await openCropSession(message.sourceId);
      return;
    }
    if (message.type === "crop-generate") {
      await generateFromCrop(message);
      return;
    }
    if (message.type === "crop-close") {
      closeCropSession(
        message.token,
        "\u5DF2\u6536\u8D77\u5927\u56FE\u88C1\u5207\uFF0C\u672A\u751F\u6210\u56FE\u5C42\u3002",
        { cancelled: true, toQuick: message.toQuick === true }
      );
      return;
    }
    if (message.type === "panel-expand") {
      applyUiView("panel");
      return;
    }
    if (message.type === "panel-collapse") {
      applyUiView("quick");
      return;
    }
    if (message.type === "panel-resize") {
      if (uiView !== "panel" || typeof message.height !== "number" || !Number.isFinite(message.height)) return;
      const height = Math.max(200, Math.min(PANEL_HEIGHT, Math.round(message.height)));
      if (height === panelHeight) return;
      try {
        figma.ui.resize(COMPACT_WIDTH, height);
        panelHeight = height;
      } catch (error) {
        console.error("\u8C03\u6574\u529F\u80FD\u9762\u677F\u9AD8\u5EA6\u5931\u8D25", error);
      }
      return;
    }
    if (message.type === "pairing-load" || message.type === "pairing-save" || message.type === "pairing-clear") {
      await handlePairing(message);
      return;
    }
  };
})();
