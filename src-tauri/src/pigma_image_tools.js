(() => {
  if (location.hostname !== "www.figma.com" || window.top !== window) return;

  const TOKEN = "__PIGMA_IMAGE_TOOLS_TOKEN__";
  const SIGNAL_BASE = "https://pigma-image-tools.ligma.invalid/launch";
  const BAR_SELECTOR = '[data-secondary-toolbelt="true"] > div';
  const CROP_ICON_SELECTOR = 'path[d*=".5.5V15h6V9"]';
  const TOOLBELT_SELECTOR = '[data-testid="design-toolbelt-wrapper"]';

  const TRIGGER_ATTR = "data-pigma-image-tools-trigger";
  const BAR_ITEM_ATTR = "data-pigma-image-tools-bar";
  const SWAPPED_BAR_ATTR = "data-pigma-swapped-bar";
  const PANEL_ATTR = "data-pigma-image-tools";
  const LIGMA_TOOL_SELECTORS = [
    '[data-ligma-adjustments-bar="copy"]',
    '[data-ligma-adjustments-bar="paste"]',
    "[data-ligma-select-object]",
    "[data-ligma-background]",
    "[data-ligma-vectorize]",
    "[data-ligma-heal-image]",
    "[data-ligma-upscale-image]",
  ];

  const RESULT_GAP = 40;
  const COLUMN_ALIGN_TOLERANCE = 0.5;
  const OUTLINE_MAX_EDGE = 4096;
  const PRIVATE_MARKER_KEY = "myfigma.matting";
  const SHARED_MARKER_NS = "myfigma_matting";
  const SHARED_MARKER_KEY = "role";

  const CONTAINER_TYPES = new Set([
    "FRAME",
    "GROUP",
    "SECTION",
    "COMPONENT",
    "COMPONENT_SET",
    "INSTANCE",
    "BOOLEAN_OPERATION",
  ]);

  const UNSUPPORTED_TEXT = {
    container: "容器图层不支持直接处理，请直接选中里面的图片图层",
    "not-image": "不是图片填充图层",
    "multiple-fills": "包含多个可见填充，仅支持单图片填充图层",
    masked: "蒙版图层不支持直接处理",
    unreadable: "无法读取源图字节或尺寸",
  };

  const sessionState = {
    effect: { mode: "auto", trim: true },
    split: { mode: "raw", size: 128, shape: "square", radiusPercent: 14 },
    outline: { thickness: 2, color: "#000000", opacity: 100 },
  };

  let drawerOpen = false;
  let activeSubbar = null; // null | "effect" | "split" | "outline"
  let busyJob = null;
  let pageEpoch = 0;
  let attachedFigma = null;
  let panelEl = null;
  let lastNativeBar = null;
  let isFallbackMode = false;
  let isDucked = false;
  let lastRenderKey = "";

  const core = () => window.PigmaImageMatting || null;

  // All editable Design files (not restricted to Free projects).
  const api = () => {
    const f = window.figma;
    try {
      if (!f || !f.currentPage || f.editorType !== "figma") return null;
      if (f.mode != null && f.mode !== "default") return null;
      return f;
    } catch {
      return null;
    }
  };

  const visibleFills = (node) => {
    if (!node || node.visible === false) return [];
    try {
      return "fills" in node && Array.isArray(node.fills)
        ? node.fills.filter((fill) => fill && fill.visible !== false)
        : [];
    } catch {
      return [];
    }
  };

  const structureReason = (node) => {
    if (!node) return "not-image";
    if (CONTAINER_TYPES.has(node.type)) return "container";
    if ("children" in node && Array.isArray(node.children) && node.children.length > 0) return "container";
    if ("isMask" in node && node.isMask) return "masked";
    const fills = visibleFills(node);
    const images = fills.filter((fill) => fill.type === "IMAGE");
    if (images.length === 0) return "not-image";
    if (images.length > 1 || fills.length > 1) return "multiple-fills";
    return undefined;
  };

  const isPositiveInt = (value) =>
    typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 1_000_000;

  const isOnPage = (node, page) => {
    for (let cur = node; cur && !cur.removed; cur = cur.parent) {
      if (cur === page) return true;
    }
    return false;
  };

  const pageBounds = (node) => {
    const bounds = node.absoluteBoundingBox;
    if (bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)) {
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    }
    const transform = node.absoluteTransform;
    if (transform && transform.length === 2) {
      return { x: transform[0][2], y: transform[1][2], width: node.width, height: node.height };
    }
    return {
      x: typeof node.x === "number" ? node.x : 0,
      y: typeof node.y === "number" ? node.y : 0,
      width: node.width,
      height: node.height,
    };
  };

  const readResultMarker = (node) => {
    if (!node) return "";
    if (typeof node.getPluginData === "function") {
      try {
        const value = node.getPluginData(PRIVATE_MARKER_KEY);
        if (value) return value;
      } catch {}
    }
    if (typeof node.getSharedPluginData === "function") {
      try {
        return node.getSharedPluginData(SHARED_MARKER_NS, SHARED_MARKER_KEY) || "";
      } catch {}
    }
    return "";
  };

  const writeResultMarker = (node, value) => {
    if (typeof node.setPluginData === "function") {
      try {
        node.setPluginData(PRIVATE_MARKER_KEY, value);
      } catch {}
    }
    if (typeof node.setSharedPluginData === "function") {
      try {
        node.setSharedPluginData(SHARED_MARKER_NS, SHARED_MARKER_KEY, value);
      } catch {}
    }
  };

  const existingResultsBottom = (page, columnX, columnWidth = 0) => {
    let bottom = -Infinity;
    const maxX = columnX + Math.max(0, columnWidth);
    for (const child of page.children || []) {
      if (readResultMarker(child) !== "result") continue;
      try {
        const b = pageBounds(child);
        if (b.x >= columnX - COLUMN_ALIGN_TOLERANCE && b.x <= maxX + COLUMN_ALIGN_TOLERANCE) {
          bottom = Math.max(bottom, b.y + b.height + RESULT_GAP);
        }
      } catch {}
    }
    return bottom;
  };

  const existingIconBlocks = (page) => {
    const blocks = [];
    for (const child of page.children || []) {
      const role = readResultMarker(child);
      if (role !== "icon" && role !== "icon-tile") continue;
      try {
        blocks.push(pageBounds(child));
      } catch {}
    }
    return blocks;
  };

  const notify = (figma, message, options) => {
    try {
      return figma?.notify?.(String(message), options);
    } catch {
      return null;
    }
  };

  const cancelToast = (handle) => {
    try {
      handle?.cancel?.();
    } catch {}
  };

  const decodePngToRgba = async (bytes) => {
    const blob = new Blob([bytes]);
    const bitmap = await createImageBitmap(blob);
    try {
      const width = bitmap.width;
      const height = bitmap.height;
      if (!isPositiveInt(width) || !isPositiveInt(height)) {
        throw new Error("解码图片尺寸无效");
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("无法创建 2D 画布");
      ctx.drawImage(bitmap, 0, 0);
      const imageData = ctx.getImageData(0, 0, width, height);
      return { width, height, data: imageData.data };
    } finally {
      try {
        bitmap.close();
      } catch {}
    }
  };

  const encodeRgbaToPng = async (data, width, height) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建 2D 画布");
    const clamped = data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data);
    ctx.putImageData(new ImageData(clamped, width, height), 0, 0);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((out) => (out ? resolve(out) : reject(new Error("PNG 编码失败"))), "image/png");
    });
    return new Uint8Array(await blob.arrayBuffer());
  };

  const inspectSelection = async (figma) => {
    const page = figma.currentPage;
    try {
      if (typeof page.loadAsync === "function") await page.loadAsync();
    } catch {}
    const selection = Array.isArray(page.selection) ? [...page.selection] : [];
    const items = [];
    const skipped = [];
    for (const node of selection) {
      const reason = structureReason(node);
      if (reason) {
        skipped.push({ name: node?.name || "未命名图层", reason, message: UNSUPPORTED_TEXT[reason] });
        continue;
      }
      const fill = visibleFills(node).find((entry) => entry.type === "IMAGE");
      if (!fill || !fill.imageHash) {
        skipped.push({ name: node.name || "未命名图层", reason: "unreadable", message: UNSUPPORTED_TEXT.unreadable });
        continue;
      }
      try {
        const image = figma.getImageByHash(fill.imageHash);
        if (!image) throw new Error("missing image");
        const size = await image.getSizeAsync();
        if (!size || !isPositiveInt(size.width) || !isPositiveInt(size.height)) {
          throw new Error("invalid size");
        }
        items.push({
          node,
          name: node.name || "图片",
          imageHash: fill.imageHash,
          layerWidth: node.width,
          layerHeight: node.height,
          imageWidth: size.width,
          imageHeight: size.height,
          bounds: pageBounds(node),
        });
      } catch {
        skipped.push({ name: node.name || "未命名图层", reason: "unreadable", message: UNSUPPORTED_TEXT.unreadable });
      }
    }
    return { page, total: selection.length, items, skipped };
  };

  const resultEffectLabel = (mode, resolvedBg) => {
    if (mode === "auto") {
      if (resolvedBg === "black") return "自动判断·黑底";
      if (resolvedBg === "white") return "自动判断·白底";
      return "自动判断";
    }
    return mode === "black" ? "黑底" : "白底";
  };

  const runNativeJob = async (kind, options = {}) => {
    const figma = api();
    if (!figma) return;
    if (busyJob) {
      notify(figma, "已有图片处理任务在运行，请稍候…");
      return;
    }
    const matting = core();
    if (!matting) {
      notify(figma, "图片算法模块未就绪，请刷新标签页后重试。", { error: true });
      return;
    }

    const startPage = figma.currentPage;
    const startEpoch = pageEpoch;
    const pageUnchanged = () => api() === figma && figma.currentPage === startPage && pageEpoch === startEpoch;

    busyJob = { kind };
    activeSubbar = null;
    renderPanel();

    let progressToast = null;
    const showProgress = (text) => {
      cancelToast(progressToast);
      progressToast = notify(figma, text, { timeout: Infinity });
    };

    try {
      const snapshot = await inspectSelection(figma);
      if (!pageUnchanged()) {
        notify(figma, "已切换页面，本次处理已停止；原图未修改。");
        return;
      }
      if (snapshot.total === 0) {
        notify(figma, "请先选中至少一张图片图层。", { error: true });
        return;
      }
      if (snapshot.items.length === 0) {
        const detail = snapshot.skipped.map((s) => `「${s.name}」${s.message}`).join("；");
        notify(figma, `选中的图层无法处理：${detail}`, { error: true });
        return;
      }

      const created = [];
      let succeeded = 0;
      let failed = 0;
      let iconTotal = 0;
      let tileTotal = 0;
      let singleBlockCount = 0;
      const issues = snapshot.skipped.map((s) => `跳过「${s.name}」：${s.message}`);

      // Compute shared right-hand result column for non-split tools.
      let columnX = 0;
      let slotY = 0;
      let occupiedBlocks = [];
      if (kind === "split") {
        occupiedBlocks = existingIconBlocks(startPage);
      } else {
        let minY = Infinity;
        let maxRight = -Infinity;
        let maxWidth = 0;
        for (const item of snapshot.items) {
          if (Number.isFinite(item.bounds.y)) minY = Math.min(minY, item.bounds.y);
          if (Number.isFinite(item.bounds.x + item.bounds.width)) {
            maxRight = Math.max(maxRight, item.bounds.x + item.bounds.width);
          }
          if (Number.isFinite(item.imageWidth)) maxWidth = Math.max(maxWidth, item.imageWidth);
          if (Number.isFinite(item.bounds.width)) maxWidth = Math.max(maxWidth, item.bounds.width);
        }
        if (!Number.isFinite(minY)) minY = 0;
        if (!Number.isFinite(maxRight)) maxRight = 0;
        columnX = maxRight + RESULT_GAP;
        const existingBottom = existingResultsBottom(startPage, columnX, maxWidth);
        slotY = Number.isFinite(existingBottom) ? Math.max(minY, existingBottom) : minY;
      }

      for (let idx = 0; idx < snapshot.items.length; idx += 1) {
        if (!pageUnchanged()) {
          cancelToast(progressToast);
          progressToast = null;
          notify(figma, `已切换页面，本次处理已停止（已完成 ${succeeded}/${snapshot.items.length}）；已生成结果保留在原页面，原图未修改。`);
          return;
        }
        const item = snapshot.items[idx];
        showProgress(`处理中 ${idx + 1}/${snapshot.items.length}：${item.name}`);

        if (item.node.removed || !isOnPage(item.node, startPage)) {
          failed += 1;
          issues.push(`「${item.name}」已被删除或移出当前页`);
          continue;
        }

        if (kind === "outline" && (item.imageWidth > OUTLINE_MAX_EDGE || item.imageHeight > OUTLINE_MAX_EDGE)) {
          failed += 1;
          issues.push(`「${item.name}」超过 ${OUTLINE_MAX_EDGE}×${OUTLINE_MAX_EDGE} 描边尺寸上限`);
          continue;
        }

        let decoded;
        try {
          const image = figma.getImageByHash(item.imageHash);
          if (!image) throw new Error("图层引用的图片不存在");
          const bytes = await image.getBytesAsync();
          if (!bytes || bytes.length === 0) throw new Error("图片字节为空");
          decoded = await decodePngToRgba(bytes);
        } catch (error) {
          failed += 1;
          issues.push(`「${item.name}」读取像素失败`);
          console.error("[pigma-image-tools] decode failed:", error);
          continue;
        }

        if (!pageUnchanged()) {
          cancelToast(progressToast);
          progressToast = null;
          notify(figma, `已切换页面，本次处理已停止（已完成 ${succeeded}/${snapshot.items.length}）；已生成结果保留在原页面，原图未修改。`);
          return;
        }

        if (kind === "split") {
          const splitMode = options.mode || "raw";
          const tileSize = Number(options.size) || 128;
          const tileShape = options.shape || "square";
          const cornerRatio = matting.clampIconCornerRatio((Number(options.radiusPercent) || 14) / 100);
          try {
            let matted = decoded.data;
            if (!matting.montageHasTransparency(decoded.data, decoded.width, decoded.height)) {
              if (matting.isUniformWhiteBackground(decoded.data, decoded.width, decoded.height)) {
                matted = matting.cutoutWhiteBackground(decoded.data, decoded.width, decoded.height);
              } else {
                failed += 1;
                issues.push(`「${item.name}」不是透明底或均匀白底，请先点工具栏「移除背景」再执行图标拆分`);
                continue;
              }
            }
            const boxes = matting.segmentIconMontage(matted, decoded.width, decoded.height);
            if (!boxes || boxes.length === 0) {
              failed += 1;
              issues.push(`「${item.name}」未拆出有效图标（疑似白缝不足）`);
              continue;
            }
            const encodedIcons = [];
            for (const box of boxes) {
              const iconPixels = matting.cropIcon(matted, decoded.width, decoded.height, box);
              const scatterBytes = await encodeRgbaToPng(iconPixels.data, iconPixels.width, iconPixels.height);
              let tileBytes = null;
              if (splitMode === "normalize" || splitMode === "fit") {
                const tilePixels = matting.sizeIconToCanvas(iconPixels, tileSize, splitMode);
                tileBytes = await encodeRgbaToPng(tilePixels.data, tilePixels.width, tilePixels.height);
              } else if (splitMode === "skill-crop") {
                const tilePixels = matting.cropIconToSize(iconPixels, tileSize, tileShape, cornerRatio);
                tileBytes = await encodeRgbaToPng(tilePixels.data, tilePixels.width, tilePixels.height);
              }
              encodedIcons.push({ box, scatterBytes, tileBytes });
            }

            if (!pageUnchanged()) {
              cancelToast(progressToast);
              progressToast = null;
              notify(figma, `已切换页面，本次处理已停止（已完成 ${succeeded}/${snapshot.items.length}）；原合图未修改。`);
              return;
            }
            if (item.node.removed || !isOnPage(item.node, startPage)) {
              failed += 1;
              issues.push(`「${item.name}」已被删除或移出当前页`);
              continue;
            }

            const scaleX = item.layerWidth / decoded.width;
            const scaleY = item.layerHeight / decoded.height;
            const wantTiles = splitMode !== "raw";
            const plan = matting.planSplitLayout(
              { bounds: item.bounds, icons: boxes },
              {
                gap: RESULT_GAP,
                occupied: occupiedBlocks,
                scaleX,
                scaleY,
                ...(wantTiles ? { tileSize } : {}),
              },
            );

            const itemLayers = [];
            try {
              for (let i = 0; i < encodedIcons.length; i += 1) {
                const placed = plan.scatter[i];
                const img = figma.createImage(encodedIcons[i].scatterBytes);
                const rect = figma.createRectangle();
                rect.resize(placed.width, placed.height);
                rect.fills = [{ type: "IMAGE", imageHash: img.hash, scaleMode: "FILL" }];
                rect.name = `${item.name} ${String(i + 1).padStart(3, "0")}`;
                writeResultMarker(rect, "icon");
                startPage.appendChild(rect);
                rect.x = placed.x;
                rect.y = placed.y;
                itemLayers.push(rect);
              }
              if (wantTiles && Array.isArray(plan.tiles)) {
                for (const tile of plan.tiles) {
                  const tileBytes = encodedIcons[tile.iconIndex].tileBytes;
                  const img = figma.createImage(tileBytes);
                  const rect = figma.createRectangle();
                  rect.resize(tile.size, tile.size);
                  rect.fills = [{ type: "IMAGE", imageHash: img.hash, scaleMode: "FILL" }];
                  rect.name = `${item.name} ${String(tile.iconIndex + 1).padStart(3, "0")} · ${tile.size}`;
                  writeResultMarker(rect, "icon-tile");
                  startPage.appendChild(rect);
                  rect.x = tile.x;
                  rect.y = tile.y;
                  itemLayers.push(rect);
                }
              }
            } catch (writeErr) {
              for (const layer of itemLayers) {
                if (!layer.removed) {
                  try {
                    layer.remove();
                  } catch {}
                }
              }
              throw writeErr;
            }

            occupiedBlocks.push(plan.block);
            if (plan.tileBlock) occupiedBlocks.push(plan.tileBlock);
            created.push(...itemLayers);
            iconTotal += encodedIcons.length;
            tileTotal += wantTiles && plan.tiles ? plan.tiles.length : 0;
            if (encodedIcons.length === 1) singleBlockCount += 1;
            succeeded += 1;
          } catch (error) {
            failed += 1;
            issues.push(`「${item.name}」${error?.message || "图标拆分失败"}`);
            console.error("[pigma-image-tools] split failed:", error);
          }
          continue;
        }

        // Single-output tools: white-bg, effect, invert, outline
        try {
          let outData;
          let outWidth = decoded.width;
          let outHeight = decoded.height;
          let offsetX = 0;
          let offsetY = 0;
          let layerName = item.name;

          if (kind === "white-bg") {
            const matted = matting.cutoutWhiteBackground(decoded.data, decoded.width, decoded.height);
            const trimmed = matting.cropToContent(matted, decoded.width, decoded.height);
            if (trimmed) {
              outData = trimmed.data;
              outWidth = trimmed.width;
              outHeight = trimmed.height;
              offsetX = trimmed.bounds.x;
              offsetY = trimmed.bounds.y;
            } else {
              outData = matted;
            }
            layerName = `${item.name} 白底抠图`;
          } else if (kind === "effect") {
            const mode = options.mode || "auto";
            let resolvedBg = mode;
            if (mode === "auto") {
              const est = matting.estimateBackground(decoded.data, decoded.width, decoded.height);
              if (est === "unknown") {
                failed += 1;
                issues.push(`「${item.name}」无法自动判底，请手动选择黑底或白底`);
                continue;
              }
              resolvedBg = est;
            }
            const matted = matting.unmultRGBA(decoded.data, decoded.width, decoded.height, { mode: resolvedBg });
            if (options.trim !== false) {
              const trimmed = matting.cropToContent(matted, decoded.width, decoded.height);
              if (trimmed) {
                outData = trimmed.data;
                outWidth = trimmed.width;
                outHeight = trimmed.height;
                offsetX = trimmed.bounds.x;
                offsetY = trimmed.bounds.y;
              } else {
                outData = matted;
              }
            } else {
              outData = matted;
            }
            layerName = `${item.name} 特效抠图（${resultEffectLabel(mode, resolvedBg)}）`;
          } else if (kind === "invert") {
            outData = matting.invertRGBA(decoded.data, decoded.width, decoded.height);
            layerName = `${item.name} 反相`;
          } else if (kind === "outline") {
            const parsed = matting.parseOutlineOptions({
              thickness: Math.round(Number(options.thickness)),
              color: String(options.color || "#000000"),
              opacity: Math.round(Number(options.opacity)),
            });
            if (!parsed) {
              failed += 1;
              issues.push(`「${item.name}」描边参数无效（线宽 1-64px，不透明度 0-100%）`);
              continue;
            }
            const outlined = matting.outlineRGBA(decoded.data, decoded.width, decoded.height, parsed);
            if (outlined.kind === "invisible") {
              failed += 1;
              issues.push(`「${item.name}」描边不透明度为 0%，未生成图层`);
              continue;
            }
            if (outlined.kind === "empty") {
              failed += 1;
              issues.push(`「${item.name}」原图全透明，未生成描边`);
              continue;
            }
            outData = outlined.data;
            outWidth = outlined.width;
            outHeight = outlined.height;
            layerName = `${item.name} 描边`;
          } else {
            throw new Error(`未知工具：${kind}`);
          }

          const pngBytes = await encodeRgbaToPng(outData, outWidth, outHeight);
          if (!pageUnchanged()) {
            cancelToast(progressToast);
            progressToast = null;
            notify(figma, `已切换页面，本次处理已停止（已完成 ${succeeded}/${snapshot.items.length}）；原图未修改。`);
            return;
          }
          if (item.node.removed || !isOnPage(item.node, startPage)) {
            failed += 1;
            issues.push(`「${item.name}」已被删除或移出当前页`);
            continue;
          }

          let rect = null;
          try {
            const img = figma.createImage(pngBytes);
            rect = figma.createRectangle();
            rect.resize(outWidth, outHeight);
            rect.fills = [{ type: "IMAGE", imageHash: img.hash, scaleMode: "FILL" }];
            rect.name = layerName;
            writeResultMarker(rect, "result");
            startPage.appendChild(rect);
            rect.x = columnX + offsetX;
            rect.y = slotY + offsetY;
            slotY += offsetY + outHeight + RESULT_GAP;
            created.push(rect);
            succeeded += 1;
          } catch (writeErr) {
            if (rect && !rect.removed) {
              try {
                rect.remove();
              } catch {}
            }
            throw writeErr;
          }
        } catch (error) {
          failed += 1;
          issues.push(`「${item.name}」${error?.message || "处理失败"}`);
          console.error(`[pigma-image-tools] ${kind} failed:`, error);
        }
      }

      cancelToast(progressToast);
      progressToast = null;

      if (created.length > 0 && pageUnchanged()) {
        try {
          figma.viewport?.scrollAndZoomIntoView?.([created[0]]);
        } catch {}
      }

      if (succeeded > 0) {
        let summary;
        if (kind === "split") {
          const tilePart = tileTotal > 0 ? `、${tileTotal} 个副本` : "";
          const singlePart = singleBlockCount > 0 ? "（含只拆出 1 个图标的合图，若粘连请先补白缝）" : "";
          summary = `已拆出 ${iconTotal} 个图标${tilePart}${singlePart}，原合图未修改。`;
        } else if (succeeded === 1 && snapshot.total === 1) {
          summary = `已生成「${created[0].name}」，位于原图右侧；原图未修改。`;
        } else {
          summary = `已完成 ${succeeded} 张图片，原图未修改。`;
        }
        if (issues.length > 0) {
          summary += ` 另有 ${issues.length} 项未处理：${issues[0]}`;
        }
        notify(figma, summary);
      } else {
        notify(figma, issues[0] || "未生成任何图层；原图未修改。", { error: true });
      }
    } finally {
      cancelToast(progressToast);
      busyJob = null;
      renderPanel();
    }
  };

  const launchBuiltinPlugin = (tool) => {
    const figma = api();
    if (!figma) return;
    if (busyJob) {
      notify(figma, "已有图片处理任务在运行，请稍候…");
      return;
    }
    if (tool === "hollow") {
      const sel = Array.isArray(figma.currentPage?.selection) ? figma.currentPage.selection : [];
      if (sel.length !== 1) {
        notify(figma, "点选去镂空一次只支持单张图片", { error: true });
        return;
      }
    }
    drawerOpen = false;
    activeSubbar = null;
    renderPanel();
    const url = `${SIGNAL_BASE}?tool=${encodeURIComponent(tool)}&token=${encodeURIComponent(TOKEN)}`;
    window.open(url, "_blank");
  };

  const findNativeImageBar = () => {
    for (const bar of document.querySelectorAll(BAR_SELECTOR)) {
      const crop = bar.querySelector(CROP_ICON_SELECTOR)?.closest("button");
      if (crop && crop.parentElement === bar) {
        return { bar, crop };
      }
    }
    return null;
  };

  const isLigmaModalToolActive = () => {
    const html = document.documentElement;
    return (
      html.hasAttribute("data-ligma-recoloring") ||
      html.hasAttribute("data-ligma-picking") ||
      html.hasAttribute("data-ligma-healing") ||
      html.hasAttribute("data-ligma-upscaling")
    );
  };

  const currentSelectionInfo = () => {
    const figma = api();
    if (!figma) return { editable: false, count: 0, allPureImages: false, singleValid: false };
    const sel = Array.isArray(figma.currentPage?.selection) ? figma.currentPage.selection : [];
    const count = sel.length;
    const allPureImages = count > 0 && sel.every((node) => structureReason(node) === undefined);
    const singleValid = count === 1 && structureReason(sel[0]) === undefined;
    return { editable: true, count, allPureImages, singleValid };
  };

  const isToolbeltMenuOpen = () => {
    const isVisibleEl = (el) => {
      if (!el || !el.isConnected) return false;
      if (el.hidden || el.getAttribute?.("aria-hidden") === "true") return false;
      if (el.closest?.(`[${PANEL_ATTR}], [${TRIGGER_ATTR}], [${BAR_ITEM_ATTR}]`)) return false;
      if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) return false;
      const style = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
      if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) {
        return false;
      }
      const r = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
      return !r || (r.width > 0 && r.height > 0);
    };

    const toolbelt = document.querySelector(TOOLBELT_SELECTOR);
    if (toolbelt) {
      for (const expanded of toolbelt.querySelectorAll('[aria-expanded="true"]')) {
        if (isVisibleEl(expanded)) return true;
      }
    }

    const vh = Number(window.innerHeight) || 0;
    const menuSelectors = '[role="menu"], [role="listbox"], [data-testid*="dropdown"], [data-testid*="menu-content"]';
    for (const menu of document.querySelectorAll(menuSelectors)) {
      if (!isVisibleEl(menu)) continue;
      if (menu.closest?.('[data-testid="paint-picker-v2-modal"]')) continue;
      const r = typeof menu.getBoundingClientRect === "function" ? menu.getBoundingClientRect() : null;
      if (!r) return true;
      if (r.width >= 40 && r.height >= 24 && (vh === 0 || r.bottom >= vh - 280)) {
        return true;
      }
    }
    return false;
  };

  const TRIGGER_ICON = `<svg width="24" height="24" fill="none" viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="7.5" width="15" height="11" rx="2" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2"/><path d="M9 7.5V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1.5M4.5 12h15M10.5 12v2h3v-2" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  const BAR_TOOL_ICONS = {
    "white-bg": `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4.5" y="4.5" width="15" height="15" rx="2.5" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2" stroke-dasharray="2.2 2.2"/><path d="M12 8l3.5 4-3.5 4-3.5-4L12 8z" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2" stroke-linejoin="round"/></svg>`,
    effect: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 4.5l1.6 4.9 4.9 1.6-4.9 1.6L12 17.5l-1.6-4.9-4.9-1.6 4.9-1.6L12 4.5z" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2" stroke-linejoin="round"/><path d="M18.5 5v2.5M17.25 6.25h2.5M5.5 16.5v2M4.5 17.5h2" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2" stroke-linecap="round"/></svg>`,
    split: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4.5" y="4.5" width="6" height="6" rx="1.4" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2"/><rect x="13.5" y="4.5" width="6" height="6" rx="1.4" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2"/><rect x="4.5" y="13.5" width="6" height="6" rx="1.4" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2"/><rect x="13.5" y="13.5" width="6" height="6" rx="1.4" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2"/></svg>`,
    invert: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="7" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2"/><path d="M12 5a7 7 0 0 1 0 14V5z" fill="var(--fpl-icon-color, var(--color-icon))"/></svg>`,
    outline: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4.5" y="4.5" width="15" height="15" rx="3" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2"/><rect x="8" y="8" width="8" height="8" rx="1.2" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1" stroke-dasharray="1.8 1.5"/></svg>`,
    hollow: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4.5" y="4.5" width="15" height="15" rx="2.5" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2"/><circle cx="12" cy="12" r="3.4" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2" stroke-dasharray="2 1.6"/><circle cx="12" cy="12" r="1" fill="var(--fpl-icon-color, var(--color-icon))"/></svg>`,
    "nine-slice": `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4.5" y="4.5" width="15" height="15" rx="2" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1.2"/><path d="M9.5 4.5v15M14.5 4.5v15M4.5 9.5h15M4.5 14.5h15" stroke="var(--fpl-icon-color, var(--color-icon))" stroke-width="1"/></svg>`,
  };

  // Match the native image action bar's 24x24 optical frame and stroke weight
  const TOOL_ICONS = {
    ...BAR_TOOL_ICONS,
    back: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M14.5 6.5L9 12l5.5 5.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  };

  const pigmaToolDefs = (sel) => {
    const hollowDisabled = !!busyJob || sel.count !== 1;
    return [
      {
        tool: "white-bg",
        label: "白底抠图",
        title: "泛洪保洞白底抠图（自动裁边，非破坏性输出到右侧）",
        onClick: () => void runNativeJob("white-bg"),
      },
      {
        tool: "effect",
        label: "特效抠图",
        title: "UnMult 特效抠图（自动/黑底/白底 + 裁边）",
        subbar: "effect",
        onClick: () => {
          drawerOpen = false;
          activeSubbar = activeSubbar === "effect" ? null : "effect";
          renderPanel();
        },
      },
      {
        tool: "split",
        label: "图标拆分",
        title: "拆分透明底或均匀白底图标合图（可选统一尺寸副本）",
        subbar: "split",
        onClick: () => {
          drawerOpen = false;
          activeSubbar = activeSubbar === "split" ? null : "split";
          renderPanel();
        },
      },
      {
        tool: "invert",
        label: "反相",
        title: "颜色通道反相（保留 Alpha 与原尺寸）",
        onClick: () => void runNativeJob("invert"),
      },
      {
        tool: "outline",
        label: "描边",
        title: "外描边（线宽/颜色/不透明度）",
        subbar: "outline",
        onClick: () => {
          drawerOpen = false;
          activeSubbar = activeSubbar === "outline" ? null : "outline";
          renderPanel();
        },
      },
      { divider: true },
      {
        tool: "hollow",
        label: "镂空",
        disabled: hollowDisabled,
        title: sel.count !== 1 ? "点选去镂空一次只支持单张图片" : "打开点选去镂空大图编辑器",
        onClick: () => launchBuiltinPlugin("hollow"),
      },
      {
        tool: "nine-slice",
        label: "九宫格",
        title: "打开 Power-Slice 九宫格插件",
        onClick: () => launchBuiltinPlugin("nine-slice"),
      },
    ];
  };

  const collectLigmaBarButtons = (bar) => {
    if (!bar) return [];
    const found = [];
    for (const selector of LIGMA_TOOL_SELECTORS) {
      const btn = bar.querySelector(`:scope > ${selector}`);
      if (btn && btn instanceof HTMLButtonElement) found.push(btn);
    }
    return found;
  };

  const syncNativeImageBar = (bar, crop, sel) => {
    bar.setAttribute(SWAPPED_BAR_ATTR, "");
    const ligmaButtons = collectLigmaBarButtons(bar);
    // Anchor after the hidden Ligma buttons (0px via display:none) so
    // adjustments.rs and ai_actions.rs keep their expected sibling positions
    let anchor = ligmaButtons[ligmaButtons.length - 1] ?? crop;
    for (const item of pigmaToolDefs(sel)) {
      if (item.divider) continue;
      let btn = bar.querySelector(`:scope > [${BAR_ITEM_ATTR}="${item.tool}"]`);
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = crop.className;
        btn.setAttribute(BAR_ITEM_ATTR, item.tool);
        btn.setAttribute("data-no-translate", "");
        btn.innerHTML = BAR_TOOL_ICONS[item.tool] || TOOL_ICONS[item.tool];
        const label = crop.querySelector("span")?.cloneNode(false) ?? document.createElement("span");
        label.textContent = item.label;
        btn.append(label);
        btn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopImmediatePropagation();
          item.onClick();
        });
      }
      btn.title = item.title;
      btn.disabled = item.disabled ?? !!busyJob;
      const isSubbarOpen = !!item.subbar && activeSubbar === item.subbar;
      btn.classList.toggle("pigma-it-trigger-open", isSubbarOpen);
      if (item.subbar) btn.setAttribute("aria-expanded", String(isSubbarOpen));
      if (anchor.nextElementSibling !== btn) anchor.after(btn);
      anchor = btn;
    }

    let trigger = bar.querySelector(`:scope > [${TRIGGER_ATTR}]`);
    if (ligmaButtons.length === 0) {
      trigger?.remove();
      drawerOpen = false;
      return ligmaButtons;
    }
    if (!trigger) {
      trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = crop.className;
      trigger.setAttribute(TRIGGER_ATTR, "");
      trigger.setAttribute("data-no-translate", "");
      trigger.setAttribute("aria-haspopup", "true");
      trigger.innerHTML = TRIGGER_ICON;
      const label = crop.querySelector("span")?.cloneNode(false) ?? document.createElement("span");
      label.textContent = "工具箱";
      trigger.append(label);
      trigger.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        drawerOpen = !drawerOpen;
        if (drawerOpen) activeSubbar = null;
        renderPanel();
      });
    }
    if (anchor.nextElementSibling !== trigger) anchor.after(trigger);
    trigger.setAttribute("aria-expanded", String(drawerOpen));
    trigger.classList.toggle("pigma-it-trigger-open", drawerOpen);
    trigger.disabled = !!busyJob;
    return ligmaButtons;
  };

  const ensurePanelElement = () => {
    if (panelEl && panelEl.isConnected) return panelEl;
    panelEl = document.createElement("div");
    panelEl.setAttribute(PANEL_ATTR, "panel");
    panelEl.setAttribute("data-no-translate", "");
    panelEl.hidden = true;
    panelEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    panelEl.addEventListener("mousedown", (e) => e.stopPropagation());
    (document.body || document.documentElement).append(panelEl);
    return panelEl;
  };

  const positionPanel = (panel, anchorEl) => {
    let bottomPx = 72;
    let centerX = window.innerWidth / 2;
    if (anchorEl && anchorEl.isConnected) {
      const rect = anchorEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        bottomPx = Math.max(12, Math.round(window.innerHeight - rect.top + 8));
        centerX = Math.round(rect.left + rect.width / 2);
      }
    } else {
      const toolbelt = document.querySelector(TOOLBELT_SELECTOR);
      if (toolbelt) {
        const rect = toolbelt.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          bottomPx = Math.max(12, Math.round(window.innerHeight - rect.top + 8));
          centerX = Math.round(rect.left + rect.width / 2);
        }
      }
    }
    bottomPx = Math.min(Math.max(12, bottomPx), Math.max(12, window.innerHeight - 56));
    panel.style.bottom = `${bottomPx}px`;
    panel.style.left = `${centerX}px`;
    // Clamp within viewport horizontally after layout.
    requestAnimationFrame(() => {
      if (!panel.isConnected || panel.hidden) return;
      const r = panel.getBoundingClientRect();
      const pad = 12;
      let shift = 0;
      if (r.left < pad) shift = pad - r.left;
      else if (r.right > window.innerWidth - pad) shift = window.innerWidth - pad - r.right;
      if (shift !== 0) {
        panel.style.left = `${Math.round(centerX + shift)}px`;
      }
    });
  };

  const makeBtn = (text, opts = {}) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `pigma-it-btn${opts.primary ? " primary" : ""}${opts.active ? " active" : ""}${opts.icon ? " has-icon" : ""}`;
    if (opts.icon) {
      btn.insertAdjacentHTML("beforeend", opts.icon);
    }
    const label = document.createElement("span");
    label.textContent = text;
    btn.append(label);
    if (opts.tool) btn.dataset.pigmaTool = opts.tool;
    if (opts.title) btn.title = opts.title;
    if (opts.disabled) btn.disabled = true;
    if (opts.onClick) {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        opts.onClick();
      });
    }
    return btn;
  };

  const renderSubbar = (container) => {
    const bar = document.createElement("div");
    bar.className = "pigma-it-row pigma-it-subbar";
    bar.dataset.pigmaSubbar = activeSubbar;

    const backBtn = makeBtn("返回", {
      icon: TOOL_ICONS.back,
      title: "返回工具条",
      onClick: () => {
        activeSubbar = null;
        renderPanel();
      },
    });
    backBtn.classList.add("subtle");
    bar.append(backBtn);

    const sep = () => {
      const d = document.createElement("span");
      d.className = "pigma-it-sep";
      return d;
    };
    bar.append(sep());

    if (activeSubbar === "effect") {
      const seg = document.createElement("div");
      seg.className = "pigma-it-seg";
      for (const [value, label] of [
        ["auto", "自动"],
        ["black", "黑底"],
        ["white", "白底"],
      ]) {
        const b = makeBtn(label, {
          active: sessionState.effect.mode === value,
          onClick: () => {
            sessionState.effect.mode = value;
            renderPanel();
          },
        });
        b.dataset.effectMode = value;
        seg.append(b);
      }
      bar.append(seg);

      const trimLabel = document.createElement("label");
      trimLabel.className = "pigma-it-check";
      const trimInput = document.createElement("input");
      trimInput.type = "checkbox";
      trimInput.checked = sessionState.effect.trim;
      trimInput.dataset.effectTrim = "true";
      trimInput.addEventListener("change", () => {
        sessionState.effect.trim = trimInput.checked;
      });
      trimLabel.append(trimInput, document.createTextNode("裁边"));
      bar.append(trimLabel);

      bar.append(
        makeBtn("应用", {
          primary: true,
          tool: "apply-effect",
          disabled: !!busyJob,
          onClick: () => void runNativeJob("effect", { ...sessionState.effect }),
        }),
      );
    } else if (activeSubbar === "split") {
      const seg = document.createElement("div");
      seg.className = "pigma-it-seg";
      for (const [value, label] of [
        ["raw", "仅散图"],
        ["normalize", "视觉对齐"],
        ["fit", "等比撑满"],
        ["skill-crop", "技能裁切"],
      ]) {
        const b = makeBtn(label, {
          active: sessionState.split.mode === value,
          onClick: () => {
            sessionState.split.mode = value;
            renderPanel();
          },
        });
        b.dataset.splitMode = value;
        seg.append(b);
      }
      bar.append(seg);

      if (sessionState.split.mode !== "raw") {
        const sizeWrap = document.createElement("label");
        sizeWrap.className = "pigma-it-field";
        sizeWrap.append(document.createTextNode("边长"));
        const sizeInput = document.createElement("input");
        sizeInput.type = "number";
        sizeInput.min = "16";
        sizeInput.max = "2048";
        sizeInput.step = "1";
        sizeInput.value = String(sessionState.split.size);
        sizeInput.dataset.splitSize = "true";
        sizeInput.addEventListener("input", () => {
          const v = Math.round(Number(sizeInput.value));
          if (Number.isFinite(v) && v >= 16 && v <= 2048) sessionState.split.size = v;
        });
        sizeWrap.append(sizeInput, document.createTextNode("px"));
        bar.append(sizeWrap);
      }

      if (sessionState.split.mode === "skill-crop") {
        const shapeSeg = document.createElement("div");
        shapeSeg.className = "pigma-it-seg";
        for (const [value, label] of [
          ["square", "方形"],
          ["circle", "圆形"],
          ["rounded", "圆角"],
        ]) {
          const b = makeBtn(label, {
            active: sessionState.split.shape === value,
            onClick: () => {
              sessionState.split.shape = value;
              renderPanel();
            },
          });
          b.dataset.splitShape = value;
          shapeSeg.append(b);
        }
        bar.append(shapeSeg);

        if (sessionState.split.shape === "rounded") {
          const radWrap = document.createElement("label");
          radWrap.className = "pigma-it-field";
          radWrap.append(document.createTextNode("圆角"));
          const radInput = document.createElement("input");
          radInput.type = "number";
          radInput.min = "1";
          radInput.max = "50";
          radInput.value = String(sessionState.split.radiusPercent);
          radInput.dataset.splitRadius = "true";
          radInput.addEventListener("input", () => {
            const v = Math.round(Number(radInput.value));
            if (Number.isFinite(v) && v >= 1 && v <= 50) sessionState.split.radiusPercent = v;
          });
          radWrap.append(radInput, document.createTextNode("%"));
          bar.append(radWrap);
        }
      }

      bar.append(
        makeBtn("应用", {
          primary: true,
          tool: "apply-split",
          disabled: !!busyJob,
          onClick: () => void runNativeJob("split", { ...sessionState.split }),
        }),
      );
    } else if (activeSubbar === "outline") {
      const widthWrap = document.createElement("label");
      widthWrap.className = "pigma-it-field";
      widthWrap.append(document.createTextNode("线宽"));
      const widthInput = document.createElement("input");
      widthInput.type = "number";
      widthInput.min = "1";
      widthInput.max = "64";
      widthInput.value = String(sessionState.outline.thickness);
      widthInput.dataset.outlineThickness = "true";
      widthInput.addEventListener("input", () => {
        const v = Math.round(Number(widthInput.value));
        if (Number.isFinite(v) && v >= 1 && v <= 64) sessionState.outline.thickness = v;
      });
      widthWrap.append(widthInput, document.createTextNode("px"));
      bar.append(widthWrap);

      const colorWrap = document.createElement("label");
      colorWrap.className = "pigma-it-field";
      const colorInput = document.createElement("input");
      colorInput.type = "color";
      colorInput.className = "pigma-it-color";
      colorInput.value = sessionState.outline.color;
      colorInput.dataset.outlineColor = "true";
      const hexSpan = document.createElement("span");
      hexSpan.className = "pigma-it-hex";
      hexSpan.textContent = sessionState.outline.color.toUpperCase();
      colorInput.addEventListener("input", () => {
        sessionState.outline.color = colorInput.value;
        hexSpan.textContent = colorInput.value.toUpperCase();
      });
      colorWrap.append(colorInput, hexSpan);
      bar.append(colorWrap);

      const opWrap = document.createElement("label");
      opWrap.className = "pigma-it-field";
      opWrap.append(document.createTextNode("不透明度"));
      const opInput = document.createElement("input");
      opInput.type = "number";
      opInput.min = "0";
      opInput.max = "100";
      opInput.value = String(sessionState.outline.opacity);
      opInput.dataset.outlineOpacity = "true";
      opInput.addEventListener("input", () => {
        const v = Math.round(Number(opInput.value));
        if (Number.isFinite(v) && v >= 0 && v <= 100) sessionState.outline.opacity = v;
      });
      opWrap.append(opInput, document.createTextNode("%"));
      bar.append(opWrap);

      bar.append(
        makeBtn("应用", {
          primary: true,
          tool: "apply-outline",
          disabled: !!busyJob,
          onClick: () => void runNativeJob("outline", { ...sessionState.outline }),
        }),
      );
    }

    container.append(bar);
  };

  const renderPanel = () => {
    const sel = currentSelectionInfo();
    const nativeFound = sel.editable ? findNativeImageBar() : null;
    const modalBusy = isLigmaModalToolActive();
    let ligmaButtons = [];

    // Mount Pigma's primary tools directly on the native image bar, and move
    // Ligma's less-frequent tools into the toolbox drawer
    if (sel.editable && nativeFound && !modalBusy) {
      lastNativeBar = nativeFound.bar;
      ligmaButtons = syncNativeImageBar(nativeFound.bar, nativeFound.crop, sel);
      isFallbackMode = false;
    } else {
      lastNativeBar = null;
      if (!sel.editable) {
        for (const el of document.querySelectorAll(`[${TRIGGER_ATTR}], [${BAR_ITEM_ATTR}]`)) el.remove();
        for (const el of document.querySelectorAll(`[${SWAPPED_BAR_ATTR}]`)) el.removeAttribute(SWAPPED_BAR_ATTR);
      }
      isFallbackMode = sel.editable && !modalBusy && sel.count >= 2 && sel.allPureImages;
      if (isFallbackMode) drawerOpen = false;
    }

    const panel = ensurePanelElement();
    const showSubbar = !modalBusy && sel.editable && !!activeSubbar && (!!nativeFound || isFallbackMode);
    const showLigmaDrawer = !modalBusy && sel.editable && !!nativeFound && drawerOpen && !activeSubbar && ligmaButtons.length > 0;
    const shouldShow = showSubbar || showLigmaDrawer || isFallbackMode;
    if (!shouldShow) {
      panel.hidden = true;
      isDucked = false;
      delete panel.dataset.pigmaDucked;
      lastRenderKey = "";
      if (!nativeFound && !isFallbackMode) {
        drawerOpen = false;
        activeSubbar = null;
      }
      return;
    }

    // Duck immediately when a bottom Figma toolbar menu or popover is open
    if (isFallbackMode && isToolbeltMenuOpen()) {
      panel.hidden = true;
      isDucked = true;
      panel.dataset.pigmaDucked = "true";
      return;
    }
    if (isDucked) {
      isDucked = false;
      delete panel.dataset.pigmaDucked;
    }

    const modeKey = showSubbar ? "subbar" : showLigmaDrawer ? "ligma-drawer" : "fallback";
    const ligmaKey = showLigmaDrawer
      ? ligmaButtons.map((b) => [
          b.dataset.ligmaAdjustmentsBar || [...b.attributes].find((a) => a.name.startsWith("data-ligma-"))?.name || "",
          b.querySelector("span")?.textContent?.trim() || b.textContent.trim(),
          b.disabled,
        ])
      : null;
    const renderKey = JSON.stringify({
      modeKey,
      activeSubbar,
      busy: !!busyJob,
      single: sel.count === 1,
      ligmaKey,
      effect: activeSubbar === "effect" ? sessionState.effect : null,
      split: activeSubbar === "split" ? { mode: sessionState.split.mode, shape: sessionState.split.shape } : null,
    });
    panel.hidden = false;
    panel.dataset.pigmaMode = modeKey;
    if (renderKey === lastRenderKey) {
      positionPanel(panel, lastNativeBar);
      return;
    }
    lastRenderKey = renderKey;
    panel.textContent = "";

    if (showSubbar) {
      renderSubbar(panel);
    } else if (showLigmaDrawer) {
      const strip = document.createElement("div");
      strip.className = "pigma-it-row";
      for (const sourceBtn of ligmaButtons) {
        const labelText = sourceBtn.querySelector("span")?.textContent?.trim() || sourceBtn.textContent.trim();
        const svg = sourceBtn.querySelector(":scope > svg");
        const proxyBtn = makeBtn(labelText, {
          disabled: sourceBtn.disabled || !!busyJob,
          title: sourceBtn.title || labelText,
          onClick: () => {
            drawerOpen = false;
            activeSubbar = null;
            renderPanel();
            sourceBtn.click();
          },
        });
        proxyBtn.addEventListener("pointerdown", () => {
          sourceBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
        });
        if (svg) {
          const clone = svg.cloneNode(true);
          clone.setAttribute("width", "24");
          clone.setAttribute("height", "24");
          proxyBtn.classList.add("has-icon");
          proxyBtn.prepend(clone);
        }
        strip.append(proxyBtn);
      }
      panel.append(strip);
    } else {
      const strip = document.createElement("div");
      strip.className = "pigma-it-row";
      for (const item of pigmaToolDefs(sel)) {
        if (item.divider) {
          const d = document.createElement("span");
          d.className = "pigma-it-sep";
          strip.append(d);
          continue;
        }
        strip.append(
          makeBtn(item.label, {
            tool: item.tool,
            icon: TOOL_ICONS[item.tool],
            title: item.title,
            disabled: item.disabled ?? !!busyJob,
            onClick: item.onClick,
          }),
        );
      }
      panel.append(strip);
    }

    positionPanel(panel, lastNativeBar);
  };

  let syncQueued = false;
  const scheduleSync = () => {
    if (syncQueued) return;
    syncQueued = true;
    requestAnimationFrame(() => {
      syncQueued = false;
      attachFigmaListeners();
      renderPanel();
    });
  };

  const onSelectionChange = () => {
    const sel = currentSelectionInfo();
    if (sel.count === 0) {
      drawerOpen = false;
      activeSubbar = null;
    }
    scheduleSync();
  };

  const onPageChange = () => {
    pageEpoch += 1;
    drawerOpen = false;
    activeSubbar = null;
    scheduleSync();
  };

  const attachFigmaListeners = () => {
    const figma = api();
    if (!figma || figma === attachedFigma) return;
    attachedFigma = figma;
    try {
      figma.on?.("selectionchange", onSelectionChange);
      figma.on?.("currentpagechange", onPageChange);
    } catch {}
  };

  // Close drawer on Escape or clicking outside the panel and trigger.
  addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      if (activeSubbar) {
        event.preventDefault();
        event.stopPropagation();
        activeSubbar = null;
        renderPanel();
      } else if (drawerOpen) {
        event.preventDefault();
        event.stopPropagation();
        drawerOpen = false;
        renderPanel();
      }
    },
    true,
  );

  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!drawerOpen && !activeSubbar) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(`[${PANEL_ATTR}]`) || target.closest(`[${TRIGGER_ATTR}]`) || target.closest(`[${BAR_ITEM_ATTR}]`)) return;
      if (isFallbackMode) {
        if (activeSubbar) {
          activeSubbar = null;
          renderPanel();
        }
        return;
      }
      drawerOpen = false;
      activeSubbar = null;
      renderPanel();
    },
    true,
  );

  addEventListener("resize", scheduleSync);

  const style = document.createElement("style");
  style.textContent = `
    [${SWAPPED_BAR_ATTR}] > :is([data-ligma-adjustments-bar], [data-ligma-select-object], [data-ligma-background], [data-ligma-vectorize], [data-ligma-heal-image], [data-ligma-upscale-image]) {
      display: none !important;
    }
    :is([${TRIGGER_ATTR}], [${BAR_ITEM_ATTR}]).pigma-it-trigger-open {
      background: var(--color-bg-selected, rgba(13, 153, 255, 0.16)) !important;
    }
    [${PANEL_ATTR}="panel"] {
      position: fixed;
      transform: translateX(-50%);
      z-index: 10002;
      pointer-events: auto;
    }
    [${PANEL_ATTR}="panel"][hidden] { display: none !important; }
    [${PANEL_ATTR}="panel"] .pigma-it-row {
      display: flex;
      align-items: center;
      gap: 2px;
      height: 40px;
      box-sizing: border-box;
      padding: 0 4px;
      border-radius: 13px;
      background: var(--color-bg, #ffffff);
      color: var(--color-text, rgba(0, 0, 0, 0.9));
      box-shadow: var(--elevation-200-canvas, 0 2px 14px rgba(0, 0, 0, 0.14), 0 0 0 0.5px rgba(0, 0, 0, 0.08));
      border: 1px solid var(--color-border, rgba(0, 0, 0, 0.08));
      font: var(--ligma-regular, 450) 11px/16px var(--ligma-font, Inter), system-ui, -apple-system, "Segoe UI", sans-serif;
      letter-spacing: 0.005em;
      white-space: nowrap;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 2px;
      height: 32px;
      padding: 0 8px;
      border: 0;
      border-radius: 5px;
      background: transparent;
      color: var(--color-text, rgba(0, 0, 0, 0.9));
      font: inherit;
      cursor: pointer;
      white-space: nowrap;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-btn.has-icon {
      padding: 0 8px 0 4px;
      gap: 0;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-btn svg {
      width: 24px;
      height: 24px;
      flex-shrink: 0;
      color: var(--fpl-icon-color, var(--color-icon, currentColor));
    }
    [${PANEL_ATTR}="panel"] .pigma-it-btn.subtle svg {
      width: 16px;
      height: 16px;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-btn:hover:not(:disabled) {
      background: var(--color-bg-hover, rgba(0, 0, 0, 0.06));
    }
    [${PANEL_ATTR}="panel"] .pigma-it-btn.active {
      background: var(--color-bg-selected, rgba(13, 153, 255, 0.14));
      color: var(--color-text, rgba(0, 0, 0, 0.9));
    }
    [${PANEL_ATTR}="panel"] .pigma-it-btn.primary {
      background: var(--color-bg-brand, #0d99ff);
      color: var(--color-text-onbrand, #ffffff);
      padding: 0 11px;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-btn.primary:hover:not(:disabled) {
      background: var(--color-bg-brand-hover, #0b87e3);
    }
    [${PANEL_ATTR}="panel"] .pigma-it-btn.subtle {
      color: var(--color-text-secondary, rgba(0, 0, 0, 0.55));
      padding: 0 7px 0 4px;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-btn:disabled {
      opacity: 0.38;
      cursor: not-allowed;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-sep {
      width: 1px;
      height: 18px;
      margin: 0 4px;
      background: var(--color-border, rgba(0, 0, 0, 0.12));
      flex-shrink: 0;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-seg {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 7px;
      background: var(--color-bg-secondary, rgba(0, 0, 0, 0.06));
    }
    [${PANEL_ATTR}="panel"] .pigma-it-seg .pigma-it-btn {
      height: 22px;
      padding: 0 8px;
      border-radius: 5px;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-seg .pigma-it-btn.active {
      background: var(--color-bg, #ffffff);
      box-shadow: 0 0 0 1px var(--color-border, rgba(0, 0, 0, 0.1)), 0 1px 2px rgba(0, 0, 0, 0.08);
    }
    [${PANEL_ATTR}="panel"] .pigma-it-check,
    [${PANEL_ATTR}="panel"] .pigma-it-field {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 0 4px;
      color: var(--color-text-secondary, rgba(0, 0, 0, 0.65));
      font: inherit;
      user-select: none;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-field input[type="number"] {
      width: 48px;
      height: 24px;
      box-sizing: border-box;
      padding: 0 5px;
      border: 1px solid var(--color-border, rgba(0, 0, 0, 0.15));
      border-radius: 5px;
      background: var(--color-bg-secondary, rgba(0, 0, 0, 0.05));
      color: var(--color-text, rgba(0, 0, 0, 0.9));
      font: inherit;
      outline: none;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-field input[type="number"]:focus {
      border-color: var(--color-border-selected, #0d99ff);
    }
    [${PANEL_ATTR}="panel"] .pigma-it-color {
      width: 22px;
      height: 22px;
      padding: 0;
      border: 1px solid var(--color-border, rgba(0, 0, 0, 0.15));
      border-radius: 4px;
      background: transparent;
      cursor: pointer;
    }
    [${PANEL_ATTR}="panel"] .pigma-it-hex {
      font-variant-numeric: tabular-nums;
      color: var(--color-text, rgba(0, 0, 0, 0.9));
    }
  `;
  const mountStyle = () => {
    if (style.isConnected) return true;
    const parent = document.head ?? document.documentElement;
    parent?.append(style);
    return !!parent;
  };
  if (!mountStyle()) {
    new MutationObserver((_, observer) => mountStyle() && observer.disconnect()).observe(document, { childList: true });
  }

  new MutationObserver((records) => {
    const relevant = records.some((record) => {
      const target = record.target;
      if (!(target instanceof Element)) return true;
      return !target.closest(`[${PANEL_ATTR}]`) && !target.closest(`[${TRIGGER_ATTR}]`) && !target.closest(`[${BAR_ITEM_ATTR}]`);
    });
    if (relevant) scheduleSync();
  }).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-expanded", "hidden", "style", "class", "data-state"],
  });
  // Poll briefly during early Figma boot until `window.figma` finishes attaching.
  const bootTimer = setInterval(() => {
    attachFigmaListeners();
    if (attachedFigma) {
      renderPanel();
      clearInterval(bootTimer);
    }
  }, 400);

  // Test hook for automated E2E verification without altering production UX.
  window.__pigmaImageTools = {
    sync: () => {
      attachFigmaListeners();
      renderPanel();
    },
    getState: () => ({
      drawerOpen,
      activeSubbar,
      busy: !!busyJob,
      fallback: isFallbackMode,
      ducked: isDucked,
      sessionState: JSON.parse(JSON.stringify(sessionState)),
    }),
  };

  scheduleSync();
})();
