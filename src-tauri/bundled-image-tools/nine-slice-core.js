var PigmaNineSliceCore = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // pigma-nine-slice-entry.ts
  var pigma_nine_slice_entry_exports = {};
  __export(pigma_nine_slice_entry_exports, {
    COMPACT_COLOR_TOLERANCE: () => COMPACT_COLOR_TOLERANCE,
    COMPACT_GRADIENT_RATIO: () => COMPACT_GRADIENT_RATIO,
    analyzeCompactUniformity: () => analyzeCompactUniformity,
    applyNineSliceComponent: () => applyNineSliceComponent,
    compactImage: () => compactImage,
    compactPixelMargins: () => compactPixelMargins,
    compactTarget: () => compactTarget,
    createCompactPlan: () => createCompactPlan,
    createNineSliceComponent: () => createNineSliceComponent,
    createNineSlicePlan: () => createNineSlicePlan,
    nineSliceImageSize: () => nineSliceImageSize,
    parseSliceGeometry: () => parseSliceGeometry,
    scaleMargins: () => scaleMargins,
    validMargins: () => validMargins
  });

  // E:/MyFigma/tools/figma-tools/packages/nine-slice/src/index.ts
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

  // E:/MyFigma/tools/figma-tools/packages/nine-slice/src/compact.ts
  var COMPACT_COLOR_TOLERANCE = 6;
  var COMPACT_GRADIENT_RATIO = 0.25;
  var MAX_SIZE = 1e6;
  function compactTarget(original, uniform) {
    if (!Number.isFinite(original) || original <= 0) {
      throw new RangeError("\u53EF\u62C9\u4F38\u533A\u57DF\u7684\u539F\u59CB\u5C3A\u5BF8\u5FC5\u987B\u4E3A\u6709\u9650\u6B63\u6570\u3002");
    }
    return uniform ? 1 : Math.max(1, Math.round(original * COMPACT_GRADIENT_RATIO));
  }
  function quantizedSize(size) {
    const width = Math.round(size.width);
    const height = Math.round(size.height);
    if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || width <= 0 || height <= 0 || width > MAX_SIZE || height > MAX_SIZE) {
      throw new RangeError("\u56FE\u7247\u5C3A\u5BF8\u5FC5\u987B\u4E3A\u6709\u9650\u6B63\u6570\u3002");
    }
    return { width, height };
  }
  function quantizedMargins(margins) {
    const values = [margins.left, margins.top, margins.right, margins.bottom];
    if (!values.every((value) => Number.isFinite(value) && value >= 0)) {
      throw new RangeError("\u8FB9\u8DDD\u5FC5\u987B\u4E3A\u6709\u9650\u975E\u8D1F\u6570\u3002");
    }
    return {
      left: Math.round(margins.left),
      top: Math.round(margins.top),
      right: Math.round(margins.right),
      bottom: Math.round(margins.bottom)
    };
  }
  function pixelMargins(size, margins) {
    const source = quantizedSize(size);
    const px = quantizedMargins(margins);
    const center = { width: source.width - px.left - px.right, height: source.height - px.top - px.bottom };
    if (center.width <= 0 || center.height <= 0) {
      throw new RangeError("\u8FB9\u8DDD\u5FC5\u987B\u4E3A\u975E\u8D1F\u6570\uFF0C\u4E14\u5DE6\u53F3\u4E4B\u548C\u5C0F\u4E8E\u5BBD\u5EA6\u3001\u4E0A\u4E0B\u4E4B\u548C\u5C0F\u4E8E\u9AD8\u5EA6\u3002");
    }
    return { source, pixelMargins: px, center };
  }
  function compactPixelMargins(size, margins) {
    return pixelMargins(size, margins).pixelMargins;
  }
  function createCompactPlan(size, margins, uniform) {
    const { source, pixelMargins: px, center } = pixelMargins(size, margins);
    const targets = {
      width: px.left === 0 && px.right === 0 ? center.width : compactTarget(center.width, uniform.horizontal),
      height: px.top === 0 && px.bottom === 0 ? center.height : compactTarget(center.height, uniform.vertical)
    };
    return {
      width: px.left + targets.width + px.right,
      height: px.top + targets.height + px.bottom,
      source,
      pixelMargins: px,
      targets,
      uniform: { horizontal: uniform.horizontal, vertical: uniform.vertical }
    };
  }
  function validateImage(image) {
    if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width <= 0 || image.height <= 0) {
      throw new RangeError("\u56FE\u7247\u5C3A\u5BF8\u5FC5\u987B\u4E3A\u6B63\u6574\u6570\u50CF\u7D20\u3002");
    }
    if (!image.data || image.data.length !== image.width * image.height * 4) {
      throw new RangeError("\u50CF\u7D20\u6570\u636E\u957F\u5EA6\u4E0E\u56FE\u7247\u5C3A\u5BF8\u4E0D\u5339\u914D\u3002");
    }
  }
  function horizontalUniform(image, px, center) {
    const { width, height, data } = image;
    const columns = center.width;
    const bands = [[0, px.top], [px.top, px.top + center.height], [px.top + center.height, height]];
    for (const [y0, y1] of bands) {
      if (y1 <= y0) continue;
      const sums = new Float64Array(columns * 4);
      for (let y = y0; y < y1; y++) {
        let index = (y * width + px.left) * 4;
        for (let x = 0; x < columns; x++, index += 4) {
          const alpha = data[index + 3];
          const offset = x * 4;
          sums[offset] += data[index] * alpha / 255;
          sums[offset + 1] += data[index + 1] * alpha / 255;
          sums[offset + 2] += data[index + 2] * alpha / 255;
          sums[offset + 3] += alpha;
        }
      }
      const count = y1 - y0;
      const mean = [0, 0, 0, 0];
      for (let x = 0; x < columns; x++)
        for (let channel = 0; channel < 4; channel++) mean[channel] += sums[x * 4 + channel] / count;
      for (let channel = 0; channel < 4; channel++) mean[channel] /= columns;
      for (let x = 0; x < columns; x++)
        for (let channel = 0; channel < 4; channel++)
          if (Math.abs(sums[x * 4 + channel] / count - mean[channel]) > COMPACT_COLOR_TOLERANCE) return false;
    }
    return true;
  }
  function verticalUniform(image, px, center) {
    const { width, height, data } = image;
    const rows = center.height;
    const bands = [[0, px.left], [px.left, px.left + center.width], [px.left + center.width, width]];
    for (const [x0, x1] of bands) {
      if (x1 <= x0) continue;
      const sums = new Float64Array(rows * 4);
      for (let y = 0; y < rows; y++) {
        let index = ((px.top + y) * width + x0) * 4;
        for (let x = x0; x < x1; x++, index += 4) {
          const alpha = data[index + 3];
          const offset = y * 4;
          sums[offset] += data[index] * alpha / 255;
          sums[offset + 1] += data[index + 1] * alpha / 255;
          sums[offset + 2] += data[index + 2] * alpha / 255;
          sums[offset + 3] += alpha;
        }
      }
      const count = x1 - x0;
      const mean = [0, 0, 0, 0];
      for (let y = 0; y < rows; y++)
        for (let channel = 0; channel < 4; channel++) mean[channel] += sums[y * 4 + channel] / count;
      for (let channel = 0; channel < 4; channel++) mean[channel] /= rows;
      for (let y = 0; y < rows; y++)
        for (let channel = 0; channel < 4; channel++)
          if (Math.abs(sums[y * 4 + channel] / count - mean[channel]) > COMPACT_COLOR_TOLERANCE) return false;
    }
    return true;
  }
  function analyzeCompactUniformity(image, margins) {
    validateImage(image);
    const { pixelMargins: px, center } = pixelMargins(image, margins);
    return { horizontal: horizontalUniform(image, px, center), vertical: verticalUniform(image, px, center) };
  }
  function sourceWeights(start, end, sourceSize) {
    const total = end - start;
    if (!(total > 0)) {
      const index = Math.min(sourceSize - 1, Math.max(0, Math.floor(start)));
      return [{ index, weight: 1 }];
    }
    const weights = [];
    const first = Math.max(0, Math.floor(start));
    const last = Math.min(sourceSize, Math.ceil(end));
    let sum = 0;
    for (let index = first; index < last; index++) {
      const weight = Math.min(end, index + 1) - Math.max(start, index);
      if (weight > 1e-9) {
        weights.push({ index, weight });
        sum += weight;
      }
    }
    if (weights.length === 0) {
      const index = Math.min(sourceSize - 1, Math.max(0, Math.floor(start)));
      return [{ index, weight: 1 }];
    }
    for (const entry of weights) entry.weight /= sum;
    return weights;
  }
  function axisWeights(sourceSize, before, centerSource, target, after) {
    const weights = new Array(before + target + after);
    const segments = [
      { sourceStart: 0, sourceEnd: before, targetStart: 0, targetEnd: before },
      {
        sourceStart: before,
        sourceEnd: before + centerSource,
        targetStart: before,
        targetEnd: before + target
      },
      {
        sourceStart: before + centerSource,
        sourceEnd: sourceSize,
        targetStart: before + target,
        targetEnd: before + target + after
      }
    ];
    for (const segment of segments) {
      const targetSpan = segment.targetEnd - segment.targetStart;
      if (targetSpan <= 0) continue;
      const scale = (segment.sourceEnd - segment.sourceStart) / targetSpan;
      for (let position = segment.targetStart; position < segment.targetEnd; position++) {
        const start = segment.sourceStart + (position - segment.targetStart) * scale;
        weights[position] = sourceWeights(start, start + scale, sourceSize);
      }
    }
    return weights;
  }
  function resampleHorizontal(image, weights, outWidth) {
    const { width, height, data } = image;
    const out = new Float32Array(outWidth * height * 4);
    for (let y = 0; y < height; y++) {
      const row = y * width * 4;
      const outRow = y * outWidth * 4;
      for (let x = 0; x < outWidth; x++) {
        let red = 0, green = 0, blue = 0, alpha = 0;
        for (const { index, weight } of weights[x]) {
          const source = row + index * 4;
          const sourceAlpha = data[source + 3];
          red += data[source] * sourceAlpha * weight;
          green += data[source + 1] * sourceAlpha * weight;
          blue += data[source + 2] * sourceAlpha * weight;
          alpha += sourceAlpha * weight;
        }
        const target = outRow + x * 4;
        out[target] = red / 255;
        out[target + 1] = green / 255;
        out[target + 2] = blue / 255;
        out[target + 3] = alpha;
      }
    }
    return out;
  }
  function resampleVertical(premultiplied, width, weights, outHeight) {
    const out = new Uint8ClampedArray(width * outHeight * 4);
    for (let y = 0; y < outHeight; y++) {
      for (let x = 0; x < width; x++) {
        let red = 0, green = 0, blue = 0, alpha = 0;
        for (const { index, weight } of weights[y]) {
          const source = (index * width + x) * 4;
          red += premultiplied[source] * weight;
          green += premultiplied[source + 1] * weight;
          blue += premultiplied[source + 2] * weight;
          alpha += premultiplied[source + 3] * weight;
        }
        const target = (y * width + x) * 4;
        if (alpha > 0) {
          out[target] = red * 255 / alpha;
          out[target + 1] = green * 255 / alpha;
          out[target + 2] = blue * 255 / alpha;
        }
        out[target + 3] = alpha;
      }
    }
    return out;
  }
  function copyBlock(source, target, { fromX, fromY, toX, toY, width, height }) {
    if (width <= 0 || height <= 0) return;
    for (let y = 0; y < height; y++) {
      const sourceRow = ((fromY + y) * source.width + fromX) * 4;
      const targetRow = ((toY + y) * target.width + toX) * 4;
      target.data.set(source.data.subarray(sourceRow, sourceRow + width * 4), targetRow);
    }
  }
  function compactImage(image, margins) {
    validateImage(image);
    const uniform = analyzeCompactUniformity(image, margins);
    const plan = createCompactPlan(image, margins, uniform);
    const px = plan.pixelMargins;
    const center = { width: image.width - px.left - px.right, height: image.height - px.top - px.bottom };
    const weightsX = axisWeights(image.width, px.left, center.width, plan.targets.width, px.right);
    const weightsY = axisWeights(image.height, px.top, center.height, plan.targets.height, px.bottom);
    const premultiplied = resampleHorizontal(image, weightsX, plan.width);
    const data = resampleVertical(premultiplied, plan.width, weightsY, plan.height);
    const rightTarget = px.left + plan.targets.width;
    const bottomTarget = px.top + plan.targets.height;
    const target = { width: plan.width, height: plan.height, data };
    copyBlock(image, target, { fromX: 0, fromY: 0, toX: 0, toY: 0, width: px.left, height: px.top });
    copyBlock(image, target, {
      fromX: image.width - px.right,
      fromY: 0,
      toX: rightTarget,
      toY: 0,
      width: px.right,
      height: px.top
    });
    copyBlock(image, target, {
      fromX: 0,
      fromY: image.height - px.bottom,
      toX: 0,
      toY: bottomTarget,
      width: px.left,
      height: px.bottom
    });
    copyBlock(image, target, {
      fromX: image.width - px.right,
      fromY: image.height - px.bottom,
      toX: rightTarget,
      toY: bottomTarget,
      width: px.right,
      height: px.bottom
    });
    return { plan, data };
  }

  // E:/MyFigma/tools/figma-tools/packages/nine-slice/src/figma.ts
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

  // E:/MyFigma/tools/figma-tools/packages/nine-slice/src/record.ts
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
  return __toCommonJS(pigma_nine_slice_entry_exports);
})();
