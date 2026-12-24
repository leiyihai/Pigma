"use strict";
var PigmaImageMatting = (() => {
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

  // tools/figma-tools/packages/image-matting/src/index.ts
  var index_exports = {};
  __export(index_exports, {
    AUTO_BLACK_THRESHOLD: () => AUTO_BLACK_THRESHOLD,
    AUTO_WHITE_THRESHOLD: () => AUTO_WHITE_THRESHOLD,
    CONTENT_ALPHA_THRESHOLD: () => CONTENT_ALPHA_THRESHOLD,
    DEFRINGE_EDGE_MAX: () => DEFRINGE_EDGE_MAX,
    DEFRINGE_EDGE_MIN: () => DEFRINGE_EDGE_MIN,
    ICON_ALPHA_THRESHOLD: () => ICON_ALPHA_THRESHOLD,
    ICON_GAP_MIN_WIDTH: () => ICON_GAP_MIN_WIDTH,
    ICON_GAP_PEAK_RATIO: () => ICON_GAP_PEAK_RATIO,
    ICON_GAP_PROMINENCE_RATIO: () => ICON_GAP_PROMINENCE_RATIO,
    ICON_LAYOUT_GAP: () => ICON_LAYOUT_GAP,
    ICON_MIN_MAX_RATIO: () => ICON_MIN_MAX_RATIO,
    ICON_MIN_PIXELS: () => ICON_MIN_PIXELS,
    ICON_SPLIT_MIN_EDGE: () => ICON_SPLIT_MIN_EDGE,
    ICON_TILE_DEFAULT_CORNER_RATIO: () => ICON_TILE_DEFAULT_CORNER_RATIO,
    ICON_TILE_DEFAULT_SIZE: () => ICON_TILE_DEFAULT_SIZE,
    ICON_TILE_FIT_SCALE: () => ICON_TILE_FIT_SCALE,
    ICON_TILE_GAP: () => ICON_TILE_GAP,
    ICON_TILE_MAX_CORNER_RATIO: () => ICON_TILE_MAX_CORNER_RATIO,
    ICON_TILE_MAX_SIZE: () => ICON_TILE_MAX_SIZE,
    ICON_TILE_MIN_CORNER_RATIO: () => ICON_TILE_MIN_CORNER_RATIO,
    ICON_TILE_MIN_SIZE: () => ICON_TILE_MIN_SIZE,
    ICON_TILE_SUPERSAMPLE: () => ICON_TILE_SUPERSAMPLE,
    ICON_TRANSPARENT_RATIO: () => ICON_TRANSPARENT_RATIO,
    OUTLINE_CLEAR_MARGIN: () => OUTLINE_CLEAR_MARGIN,
    UNMULT_EPSILON: () => UNMULT_EPSILON,
    WHITE_BG_ALPHA_FLOOR: () => WHITE_BG_ALPHA_FLOOR,
    WHITE_BG_ERODE: () => WHITE_BG_ERODE,
    WHITE_BG_RING_WIDTH: () => WHITE_BG_RING_WIDTH,
    WHITE_BG_SOFTNESS: () => WHITE_BG_SOFTNESS,
    WHITE_BG_TOLERANCE: () => WHITE_BG_TOLERANCE,
    clampIconCornerRatio: () => clampIconCornerRatio,
    contentBounds: () => contentBounds,
    cropIcon: () => cropIcon,
    cropIconToSize: () => cropIconToSize,
    cropToContent: () => cropToContent,
    cropToMargins: () => cropToMargins,
    cutoutWhiteBackground: () => cutoutWhiteBackground,
    cutoutWhiteBackgroundWithHoles: () => cutoutWhiteBackgroundWithHoles,
    estimateBackground: () => estimateBackground,
    estimateWhiteBackground: () => estimateWhiteBackground,
    invertRGBA: () => invertRGBA,
    isUniformWhiteBackground: () => isUniformWhiteBackground,
    montageHasTransparency: () => montageHasTransparency,
    outlineRGBA: () => outlineRGBA,
    parseOutlineOptions: () => parseOutlineOptions,
    planSplitLayout: () => planSplitLayout,
    segmentIconMontage: () => segmentIconMontage,
    sizeIconToCanvas: () => sizeIconToCanvas,
    unmultRGBA: () => unmultRGBA,
    validateCropMargins: () => validateCropMargins
  });

  // tools/figma-tools/packages/image-matting/src/validate.ts
  function validateImageSize(width, height) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new RangeError("\u56FE\u7247\u5C3A\u5BF8\u5FC5\u987B\u4E3A\u6B63\u6574\u6570\u3002");
    }
  }
  function validateRgbaLength(data, width, height) {
    if (data.length !== width * height * 4) {
      throw new RangeError("RGBA \u6570\u636E\u957F\u5EA6\u4E0E\u56FE\u7247\u5C3A\u5BF8\u4E0D\u5339\u914D\u3002");
    }
  }

  // tools/figma-tools/packages/image-matting/src/white-background.ts
  var WHITE_BG_RING_WIDTH = 3;
  var WHITE_BG_TOLERANCE = 24;
  var WHITE_BG_ERODE = 1;
  var WHITE_BG_SOFTNESS = 1.2;
  var WHITE_BG_ALPHA_FLOOR = 0.15;
  var DARK_TRIM_RATIO = 0.25;
  var WHITE_MEAN_MIN = 223;
  var WHITE_BG_ARTIFACT_RING = 1;
  var WHITE_BG_UNIFORM_SHARE = 0.6;
  var WHITE_BG_NOISE_DEADZONE = 10;
  var WHITE_BG_NOISE_RAMP = 10;
  var WHITE_BG_MIN_FG_CONTRAST = 16;
  var WHITE_BG_SMOOTH_SIGMA = 0.16;
  function ringPixelIndices(width, height, ringWidth) {
    const ring = Math.max(1, Math.min(ringWidth, Math.ceil(Math.min(width, height) / 2)));
    const indices = [];
    for (let y = 0; y < height; y += 1) {
      const onRow = y < ring || y >= height - ring;
      if (onRow) {
        for (let x = 0; x < width; x += 1) indices.push(y * width + x);
      } else {
        for (let x = 0; x < ring; x += 1) indices.push(y * width + x);
        for (let x = width - ring; x < width; x += 1) indices.push(y * width + x);
      }
    }
    return indices;
  }
  function luminance(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }
  function colorDistance(data, byteOffset, background) {
    return Math.max(
      Math.abs(data[byteOffset] - background.r),
      Math.abs(data[byteOffset + 1] - background.g),
      Math.abs(data[byteOffset + 2] - background.b)
    );
  }
  function trimmedRingSamples(data, width, height) {
    const samples = ringPixelIndices(width, height, WHITE_BG_RING_WIDTH).map((pixel) => {
      const offset = pixel * 4;
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];
      return { r, g, b, luma: luminance(r, g, b) };
    });
    const sorted = [...samples].sort((a, b) => a.luma - b.luma);
    return sorted.slice(Math.floor(sorted.length * DARK_TRIM_RATIO));
  }
  function ringMean(samples) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (const sample of samples) {
      r += sample.r;
      g += sample.g;
      b += sample.b;
    }
    return { r: r / samples.length, g: g / samples.length, b: b / samples.length };
  }
  function robustRingMean(samples) {
    let mean = ringMean(samples);
    for (let pass = 0; pass < 2; pass += 1) {
      const inliers = samples.filter((sample) => colorDistanceFromMean(sample, mean) <= WHITE_BG_TOLERANCE);
      if (inliers.length === 0 || inliers.length === samples.length) break;
      mean = ringMean(inliers);
    }
    return mean;
  }
  function estimateWhiteBackground(data, width, height) {
    validateImageSize(width, height);
    validateRgbaLength(data, width, height);
    const mean = robustRingMean(trimmedRingSamples(data, width, height));
    return {
      r: Math.round(mean.r),
      g: Math.round(mean.g),
      b: Math.round(mean.b)
    };
  }
  function isUniformWhiteBackground(data, width, height) {
    validateImageSize(width, height);
    validateRgbaLength(data, width, height);
    const keep = trimmedRingSamples(data, width, height);
    const mean = robustRingMean(keep);
    if (mean.r < WHITE_MEAN_MIN || mean.g < WHITE_MEAN_MIN || mean.b < WHITE_MEAN_MIN) return false;
    const inliers = keep.filter((sample) => colorDistanceFromMean(sample, mean) <= WHITE_BG_TOLERANCE);
    return inliers.length / keep.length >= WHITE_BG_UNIFORM_SHARE;
  }
  function colorDistanceFromMean(sample, mean) {
    return Math.max(
      Math.abs(sample.r - mean.r),
      Math.abs(sample.g - mean.g),
      Math.abs(sample.b - mean.b)
    );
  }
  function clampByte(value) {
    const rounded = Math.round(value);
    return rounded <= 0 ? 0 : rounded >= 255 ? 255 : rounded;
  }
  function smoothstep(edge0, edge1, x) {
    if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }
  function matteWhiteBackground(data, width, height, holes) {
    validateImageSize(width, height);
    validateRgbaLength(data, width, height);
    const background = estimateWhiteBackground(data, width, height);
    const bgR = background.r;
    const bgG = background.g;
    const bgB = background.b;
    const total = width * height;
    const isBackground = new Uint8Array(total);
    const isArtifactRing = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    const markBackground = (pixel) => {
      isBackground[pixel] = 1;
      queue[tail] = pixel;
      tail += 1;
    };
    const trySeed = (x, y) => {
      const pixel = y * width + x;
      if (isBackground[pixel] === 1) return;
      if (colorDistance(data, pixel * 4, background) > WHITE_BG_TOLERANCE) return;
      markBackground(pixel);
    };
    for (const pixel of ringPixelIndices(width, height, WHITE_BG_ARTIFACT_RING)) {
      isArtifactRing[pixel] = 1;
      if (isBackground[pixel] !== 1) markBackground(pixel);
    }
    for (const pixel of ringPixelIndices(width, height, WHITE_BG_RING_WIDTH)) {
      trySeed(pixel % width, (pixel - pixel % width) / width);
    }
    const drain = () => {
      while (head < tail) {
        const pixel = queue[head];
        head += 1;
        const x = pixel % width;
        const y = (pixel - x) / width;
        if (x > 0) trySeed(x - 1, y);
        if (x < width - 1) trySeed(x + 1, y);
        if (y > 0) trySeed(x, y - 1);
        if (y < height - 1) trySeed(x, y + 1);
      }
    };
    drain();
    const outcomes = [];
    for (const hole of holes) {
      const x = hole.x;
      const y = hole.y;
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
        outcomes.push("outside");
        continue;
      }
      const pixel = y * width + x;
      if (isBackground[pixel] === 1) {
        outcomes.push("transparent");
        continue;
      }
      if (colorDistance(data, pixel * 4, background) > WHITE_BG_TOLERANCE) {
        outcomes.push("not-background");
        continue;
      }
      trySeed(x, y);
      drain();
      outcomes.push("filled");
    }
    // Trimap: 0 = definite background, 1 = narrow edge transition band, 2 = definite foreground
    const trimap = new Uint8Array(total);
    for (let pixel = 0; pixel < total; pixel += 1) {
      trimap[pixel] = isBackground[pixel] === 1 ? 0 : 2;
    }
    const ring1 = [];
    const unknownList = [];
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        const pixel = row + x;
        if (isBackground[pixel] !== 0) continue;
        let touchesBg = false;
        const y0 = y > 0 ? y - 1 : 0;
        const y1 = y < height - 1 ? y + 1 : height - 1;
        const x0 = x > 0 ? x - 1 : 0;
        const x1 = x < width - 1 ? x + 1 : width - 1;
        for (let ny = y0; ny <= y1 && !touchesBg; ny += 1) {
          const nrow = ny * width;
          for (let nx = x0; nx <= x1; nx += 1) {
            if (isBackground[nrow + nx] === 1) {
              touchesBg = true;
              break;
            }
          }
        }
        if (!touchesBg) continue;
        trimap[pixel] = 1;
        ring1.push(pixel);
        unknownList.push(pixel);
        // Include 4-adjacent non-artifact background neighbors to recover soft outer anti-aliasing
        if (x > 0 && isBackground[pixel - 1] === 1 && isArtifactRing[pixel - 1] === 0 && trimap[pixel - 1] === 0) {
          trimap[pixel - 1] = 1;
          unknownList.push(pixel - 1);
        }
        if (x < width - 1 && isBackground[pixel + 1] === 1 && isArtifactRing[pixel + 1] === 0 && trimap[pixel + 1] === 0) {
          trimap[pixel + 1] = 1;
          unknownList.push(pixel + 1);
        }
        if (y > 0 && isBackground[pixel - width] === 1 && isArtifactRing[pixel - width] === 0 && trimap[pixel - width] === 0) {
          trimap[pixel - width] = 1;
          unknownList.push(pixel - width);
        }
        if (y < height - 1 && isBackground[pixel + width] === 1 && isArtifactRing[pixel + width] === 0 && trimap[pixel + width] === 0) {
          trimap[pixel + width] = 1;
          unknownList.push(pixel + width);
        }
      }
    }
    // Expand one pixel inward only along increasing contrast from background so thin outlines protect white interiors
    for (let i = 0; i < ring1.length; i += 1) {
      const pixel = ring1[i];
      const d1 = colorDistance(data, pixel * 4, background);
      const x = pixel % width;
      const y = (pixel - x) / width;
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y < height - 1 ? y + 1 : height - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x < width - 1 ? x + 1 : width - 1;
      for (let ny = y0; ny <= y1; ny += 1) {
        const nrow = ny * width;
        for (let nx = x0; nx <= x1; nx += 1) {
          const np = nrow + nx;
          if (trimap[np] !== 2) continue;
          if (colorDistance(data, np * 4, background) > d1 + 2) {
            trimap[np] = 1;
            unknownList.push(np);
          }
        }
      }
    }
    // Propagate clean foreground colors outward from definite foreground across the unknown band
    const fgKnown = new Uint8Array(total);
    const fgR = new Float32Array(total);
    const fgG = new Float32Array(total);
    const fgB = new Float32Array(total);
    let pending = unknownList.slice();
    for (let pass = 0; pass < 5 && pending.length > 0; pass += 1) {
      const nextPending = [];
      const resolved = [];
      for (let i = 0; i < pending.length; i += 1) {
        const pixel = pending[i];
        const x = pixel % width;
        const y = (pixel - x) / width;
        const y0 = y > 0 ? y - 1 : 0;
        const y1 = y < height - 1 ? y + 1 : height - 1;
        const x0 = x > 0 ? x - 1 : 0;
        const x1 = x < width - 1 ? x + 1 : width - 1;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumW = 0;
        for (let ny = y0; ny <= y1; ny += 1) {
          const nrow = ny * width;
          for (let nx = x0; nx <= x1; nx += 1) {
            if (nx === x && ny === y) continue;
            const np = nrow + nx;
            if (trimap[np] === 2) {
              const w = nx === x || ny === y ? 1 : 0.7071;
              const nOff = np * 4;
              sumR += data[nOff] * w;
              sumG += data[nOff + 1] * w;
              sumB += data[nOff + 2] * w;
              sumW += w;
            } else if (fgKnown[np] === 1) {
              const w = nx === x || ny === y ? 1 : 0.7071;
              sumR += fgR[np] * w;
              sumG += fgG[np] * w;
              sumB += fgB[np] * w;
              sumW += w;
            }
          }
        }
        if (sumW > 0) {
          resolved.push(pixel, sumR / sumW, sumG / sumW, sumB / sumW);
        } else {
          nextPending.push(pixel);
        }
      }
      if (resolved.length === 0) break;
      for (let i = 0; i < resolved.length; i += 4) {
        const p = resolved[i];
        fgR[p] = resolved[i + 1];
        fgG[p] = resolved[i + 2];
        fgB[p] = resolved[i + 3];
        fgKnown[p] = 1;
      }
      pending = nextPending;
    }
    // Fallback for ultra-thin features with no definite foreground pixels nearby
    for (let i = 0; i < pending.length; i += 1) {
      const pixel = pending[i];
      const x = pixel % width;
      const y = (pixel - x) / width;
      const y0 = Math.max(0, y - 2);
      const y1 = Math.min(height - 1, y + 2);
      const x0 = Math.max(0, x - 2);
      const x1 = Math.min(width - 1, x + 2);
      let bestDist = -1;
      let bestPixel = pixel;
      for (let ny = y0; ny <= y1; ny += 1) {
        const nrow = ny * width;
        for (let nx = x0; nx <= x1; nx += 1) {
          const np = nrow + nx;
          if (trimap[np] === 0) continue;
          const d = colorDistance(data, np * 4, background);
          if (d > bestDist) {
            bestDist = d;
            bestPixel = np;
          }
        }
      }
      const bOff = bestPixel * 4;
      fgR[pixel] = data[bOff];
      fgG[pixel] = data[bOff + 1];
      fgB[pixel] = data[bOff + 2];
      fgKnown[pixel] = 1;
    }
    const alpha = new Float32Array(total);
    for (let pixel = 0; pixel < total; pixel += 1) {
      alpha[pixel] = trimap[pixel] === 2 ? 1 : 0;
    }
    for (let i = 0; i < unknownList.length; i += 1) {
      const pixel = unknownList[i];
      const offset = pixel * 4;
      const cr = data[offset];
      const cg = data[offset + 1];
      const cb = data[offset + 2];
      const dr = cr - bgR;
      const dg = cg - bgG;
      const db = cb - bgB;
      const distInf = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db));
      const fr = fgR[pixel];
      const fg = fgG[pixel];
      const fb = fgB[pixel];
      const vr = fr - bgR;
      const vg = fg - bgG;
      const vb = fb - bgB;
      const fgDistInf = Math.max(Math.abs(vr), Math.abs(vg), Math.abs(vb));
      const vLenSq = vr * vr + vg * vg + vb * vb;
      const deadzone = Math.min(WHITE_BG_NOISE_DEADZONE, fgDistInf * 0.25);
      if (distInf <= deadzone) {
        alpha[pixel] = 0;
        continue;
      }
      let aMin = 0;
      if (bgR > 0 && cr < bgR) aMin = Math.max(aMin, (bgR - cr) / bgR);
      if (bgG > 0 && cg < bgG) aMin = Math.max(aMin, (bgG - cg) / bgG);
      if (bgB > 0 && cb < bgB) aMin = Math.max(aMin, (bgB - cb) / bgB);
      let a;
      if (vLenSq < WHITE_BG_MIN_FG_CONTRAST * WHITE_BG_MIN_FG_CONTRAST) {
        a = isBackground[pixel] === 1 ? 0 : 1;
      } else {
        const proj = (dr * vr + dg * vg + db * vb) / vLenSq;
        a = Math.max(0, Math.min(1, proj));
        const resR = dr - a * vr;
        const resG = dg - a * vg;
        const resB = db - a * vb;
        const resLen = Math.sqrt(resR * resR + resG * resG + resB * resB);
        if (resLen > 24 && aMin > a) {
          const blend = smoothstep(24, 64, resLen);
          a = a * (1 - blend) + Math.max(a, aMin) * blend;
        }
      }
      const rampEnd = Math.min(deadzone + WHITE_BG_NOISE_RAMP, fgDistInf * 0.65);
      if (rampEnd > deadzone && distInf < rampEnd) {
        a *= smoothstep(deadzone, rampEnd, distInf);
      }
      alpha[pixel] = a;
    }
    // Edge-preserving bilateral pass strictly on semi-transparent edge pixels
    const nextAlpha = new Float32Array(unknownList.length);
    const invTwoSigmaSq = 1 / (2 * WHITE_BG_SMOOTH_SIGMA * WHITE_BG_SMOOTH_SIGMA);
    for (let i = 0; i < unknownList.length; i += 1) {
      const pixel = unknownList[i];
      const a0 = alpha[pixel];
      if (a0 <= 2e-3 || a0 >= 0.995) {
        nextAlpha[i] = a0;
        continue;
      }
      const x = pixel % width;
      const y = (pixel - x) / width;
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y < height - 1 ? y + 1 : height - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x < width - 1 ? x + 1 : width - 1;
      let sumA = a0 * 2;
      let sumW = 2;
      for (let ny = y0; ny <= y1; ny += 1) {
        const nrow = ny * width;
        for (let nx = x0; nx <= x1; nx += 1) {
          if (nx === x && ny === y) continue;
          const an = alpha[nrow + nx];
          const diff = an - a0;
          const rangeW = Math.exp(-(diff * diff) * invTwoSigmaSq);
          const spatialW = nx === x || ny === y ? 1 : 0.6;
          const w = spatialW * rangeW;
          sumA += an * w;
          sumW += w;
        }
      }
      nextAlpha[i] = sumA / sumW;
    }
    for (let i = 0; i < unknownList.length; i += 1) {
      alpha[unknownList[i]] = nextAlpha[i];
    }
    const output = new Uint8ClampedArray(total * 4);
    for (let pixel = 0; pixel < total; pixel += 1) {
      const offset = pixel * 4;
      const state = trimap[pixel];
      if (state === 0) {
        output[offset] = data[offset];
        output[offset + 1] = data[offset + 1];
        output[offset + 2] = data[offset + 2];
        output[offset + 3] = 0;
        continue;
      }
      if (state === 2) {
        output[offset] = data[offset];
        output[offset + 1] = data[offset + 1];
        output[offset + 2] = data[offset + 2];
        output[offset + 3] = 255;
        continue;
      }
      const aByte = Math.round(alpha[pixel] * 255);
      if (aByte <= 2) {
        output[offset] = data[offset];
        output[offset + 1] = data[offset + 1];
        output[offset + 2] = data[offset + 2];
        output[offset + 3] = 0;
        continue;
      }
      if (aByte >= 255) {
        output[offset] = data[offset];
        output[offset + 1] = data[offset + 1];
        output[offset + 2] = data[offset + 2];
        output[offset + 3] = 255;
        continue;
      }
      const cov = aByte / 255;
      const inv = 1 - cov;
      const uR = Math.max(0, Math.min(255, (data[offset] - inv * bgR) / cov));
      const uG = Math.max(0, Math.min(255, (data[offset + 1] - inv * bgG) / cov));
      const uB = Math.max(0, Math.min(255, (data[offset + 2] - inv * bgB) / cov));
      const unmixWeight = smoothstep(0.25, 0.75, cov);
      output[offset] = clampByte(uR * unmixWeight + fgR[pixel] * (1 - unmixWeight));
      output[offset + 1] = clampByte(uG * unmixWeight + fgG[pixel] * (1 - unmixWeight));
      output[offset + 2] = clampByte(uB * unmixWeight + fgB[pixel] * (1 - unmixWeight));
      output[offset + 3] = aByte;
    }
    return { data: output, outcomes };
  }
  function cutoutWhiteBackground(data, width, height) {
    return matteWhiteBackground(data, width, height, []).data;
  }
  function cutoutWhiteBackgroundWithHoles(data, width, height, holes) {
    return matteWhiteBackground(data, width, height, holes);
  }

  // tools/figma-tools/packages/image-matting/src/content-bounds.ts
  var CONTENT_ALPHA_THRESHOLD = 10;
  function contentBounds(data, width, height, threshold = CONTENT_ALPHA_THRESHOLD) {
    validateImageSize(width, height);
    validateRgbaLength(data, width, height);
    const cut = threshold;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y += 1) {
      const row = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        if (data[row + x * 4 + 3] > cut) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }
  function cropToContent(data, width, height, threshold = CONTENT_ALPHA_THRESHOLD) {
    const bounds = contentBounds(data, width, height, threshold);
    if (!bounds) return null;
    const out = new Uint8Array(bounds.width * bounds.height * 4);
    for (let y = 0; y < bounds.height; y += 1) {
      const from = ((bounds.y + y) * width + bounds.x) * 4;
      out.set(data.subarray(from, from + bounds.width * 4), y * bounds.width * 4);
    }
    return { bounds, data: out, width: bounds.width, height: bounds.height };
  }

  // tools/figma-tools/packages/image-matting/src/crop.ts
  function validMargin(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
  }
  function validateCropMargins(margins, width, height) {
    validateImageSize(width, height);
    if (!margins || typeof margins !== "object" || !validMargin(margins.left) || !validMargin(margins.right) || !validMargin(margins.top) || !validMargin(margins.bottom)) {
      throw new RangeError("\u88C1\u5207\u8FB9\u8DDD\u5FC5\u987B\u662F\u539F\u56FE\u5185\u7684\u975E\u8D1F\u6574\u6570");
    }
    if (margins.left + margins.right >= width || margins.top + margins.bottom >= height) {
      throw new RangeError("\u88C1\u5207\u4FDD\u7559\u533A\u81F3\u5C11\u9700\u8981 1 \xD7 1 \u50CF\u7D20");
    }
  }
  function copyBand(data, width, left, top, bandWidth, bandHeight) {
    const out = new Uint8Array(bandWidth * bandHeight * 4);
    for (let y = 0; y < bandHeight; y += 1) {
      const from = ((top + y) * width + left) * 4;
      out.set(data.subarray(from, from + bandWidth * 4), y * bandWidth * 4);
    }
    return out;
  }
  function cropToMargins(data, width, height, margins, keepFullSize = false) {
    validateCropMargins(margins, width, height);
    validateRgbaLength(data, width, height);
    const keptWidth = width - margins.left - margins.right;
    const keptHeight = height - margins.top - margins.bottom;
    if (!keepFullSize) {
      return {
        data: copyBand(data, width, margins.left, margins.top, keptWidth, keptHeight),
        width: keptWidth,
        height: keptHeight,
        offsetX: margins.left,
        offsetY: margins.top
      };
    }
    const out = new Uint8Array(width * height * 4);
    out.set(data);
    for (let y = 0; y < height; y += 1) {
      const insideRow = y >= margins.top && y < margins.top + keptHeight;
      for (let x = 0; x < width; x += 1) {
        if (insideRow && x >= margins.left && x < margins.left + keptWidth) continue;
        out[(y * width + x) * 4 + 3] = 0;
      }
    }
    return { data: out, width, height, offsetX: 0, offsetY: 0 };
  }

  // tools/figma-tools/packages/image-matting/src/icon-cluster.ts
  function clusterTolerance(sizes) {
    if (sizes.length === 0) return 4;
    const values = sizes.map((size) => Math.max(1, size - 1)).sort((a, b) => a - b);
    const median = values[Math.floor(values.length / 2)];
    return Math.max(4, median * 0.5);
  }

  // tools/figma-tools/packages/image-matting/src/icon-split.ts
  var ICON_ALPHA_THRESHOLD = 10;
  var ICON_MIN_PIXELS = 500;
  var ICON_MIN_MAX_RATIO = 0.02;
  var ICON_SPLIT_MIN_EDGE = 300;
  var ICON_GAP_PEAK_RATIO = 0.02;
  var ICON_GAP_PROMINENCE_RATIO = 0.1;
  var ICON_GAP_MIN_WIDTH = 2;
  var ICON_TRANSPARENT_RATIO = 0.05;
  function labelComponents(foreground, width, height) {
    const total = width * height;
    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    const components = [];
    for (let start = 0; start < total; start += 1) {
      if (foreground[start] === 0 || visited[start] === 1) continue;
      let head = 0;
      let tail = 0;
      queue[tail] = start;
      tail += 1;
      visited[start] = 1;
      let size = 0;
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      while (head < tail) {
        const pixel = queue[head];
        head += 1;
        const x = pixel % width;
        const y = (pixel - x) / width;
        size += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x > 0) {
          const next = pixel - 1;
          if (foreground[next] === 1 && visited[next] === 0) {
            visited[next] = 1;
            queue[tail] = next;
            tail += 1;
          }
        }
        if (x < width - 1) {
          const next = pixel + 1;
          if (foreground[next] === 1 && visited[next] === 0) {
            visited[next] = 1;
            queue[tail] = next;
            tail += 1;
          }
        }
        if (y > 0) {
          const next = pixel - width;
          if (foreground[next] === 1 && visited[next] === 0) {
            visited[next] = 1;
            queue[tail] = next;
            tail += 1;
          }
        }
        if (y < height - 1) {
          const next = pixel + width;
          if (foreground[next] === 1 && visited[next] === 0) {
            visited[next] = 1;
            queue[tail] = next;
            tail += 1;
          }
        }
      }
      components.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, size });
    }
    return components;
  }
  function filterComponents(components) {
    if (components.length === 0) return [];
    let maxSize = 0;
    for (const component of components) if (component.size > maxSize) maxSize = component.size;
    const ratioFloor = maxSize * ICON_MIN_MAX_RATIO;
    return components.filter((component) => component.size >= ICON_MIN_PIXELS && component.size >= ratioFloor);
  }
  function boxCenterY(box) {
    return box.y + box.height / 2;
  }
  function boxCenterX(box) {
    return box.x + box.width / 2;
  }
  function sortRowMajor(boxes) {
    if (boxes.length === 0) return [];
    const rowTolerance = clusterTolerance(boxes.map((box) => box.height));
    const rows = [];
    const ordered = [...boxes].sort((a, b) => boxCenterY(a) - boxCenterY(b) || a.x - b.x || a.y - b.y);
    for (const box of ordered) {
      const centerY = boxCenterY(box);
      const row = rows.find((entry) => Math.abs(centerY - entry.centerY) <= rowTolerance);
      if (row) {
        row.boxes.push(box);
        row.centerY = row.boxes.reduce((sum, entry) => sum + boxCenterY(entry), 0) / row.boxes.length;
      } else {
        rows.push({ centerY, boxes: [box] });
      }
    }
    rows.sort((a, b) => a.centerY - b.centerY);
    return rows.flatMap((row) => row.boxes.sort((a, b) => boxCenterX(a) - boxCenterX(b) || a.y - b.y));
  }
  function boxesOverlap(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  }
  function mergeOverlappingBoxes(boxes) {
    const merged = boxes.map((entry) => ({ ...entry }));
    let changed = true;
    while (changed) {
      changed = false;
      for (let left = 0; left < merged.length && !changed; left += 1) {
        for (let right = left + 1; right < merged.length; right += 1) {
          if (!boxesOverlap(merged[left], merged[right])) continue;
          const a = merged[left];
          const b = merged[right];
          const minX = Math.min(a.x, b.x);
          const minY = Math.min(a.y, b.y);
          merged[left] = {
            x: minX,
            y: minY,
            width: Math.max(a.x + a.width, b.x + b.width) - minX,
            height: Math.max(a.y + a.height, b.y + b.height) - minY
          };
          merged.splice(right, 1);
          changed = true;
          break;
        }
      }
    }
    return merged;
  }
  function findValleys(profile) {
    const valleys = [];
    let start = 0;
    while (start < profile.length) {
      let end = start;
      while (end + 1 < profile.length && profile[end + 1] === profile[start]) end += 1;
      const value = profile[start];
      const deeperOnLeft = start > 0 && profile[start - 1] > value;
      const deeperOnRight = end < profile.length - 1 && profile[end + 1] > value;
      if (deeperOnLeft && deeperOnRight) {
        let leftPeak = -Infinity;
        for (let index = start - 1; index >= 0 && profile[index] >= value; index -= 1) {
          if (profile[index] > leftPeak) leftPeak = profile[index];
        }
        let rightPeak = -Infinity;
        for (let index = end + 1; index < profile.length && profile[index] >= value; index += 1) {
          if (profile[index] > rightPeak) rightPeak = profile[index];
        }
        const prominence = Math.min(leftPeak, rightPeak) - value;
        if (Number.isFinite(prominence) && prominence > 0) {
          const halfLevel = value + prominence / 2;
          let left = start;
          while (left > 0 && profile[left - 1] <= halfLevel) left -= 1;
          let right = end;
          while (right < profile.length - 1 && profile[right + 1] <= halfLevel) right += 1;
          valleys.push({
            index: Math.floor((start + end) / 2),
            value,
            prominence,
            width: right - left + 1
          });
        }
      }
      start = end + 1;
    }
    return valleys;
  }
  function splitByGaps(foreground, imageWidth, component) {
    const width = component.width;
    const height = component.height;
    const mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
      const sourceRow = (component.y + y) * imageWidth + component.x;
      const targetRow = y * width;
      for (let x = 0; x < width; x += 1) {
        mask[targetRow + x] = foreground[sourceRow + x];
      }
    }
    const rowCounts = new Array(height).fill(0);
    const columnCounts = new Array(width).fill(0);
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        if (mask[row + x] === 0) continue;
        rowCounts[y] += 1;
        columnCounts[x] += 1;
      }
    }
    let rowPeak = 0;
    for (const count of rowCounts) if (count > rowPeak) rowPeak = count;
    let columnPeak = 0;
    for (const count of columnCounts) if (count > columnPeak) columnPeak = count;
    if (rowPeak === 0 && columnPeak === 0) return [];
    const gapLimit = Math.max(1, ICON_GAP_PEAK_RATIO * Math.max(rowPeak, columnPeak));
    const rowCuts = findValleys(rowCounts).filter((valley) => valley.value <= gapLimit && valley.prominence >= rowPeak * ICON_GAP_PROMINENCE_RATIO && valley.width >= ICON_GAP_MIN_WIDTH).map((valley) => valley.index);
    const columnCuts = findValleys(columnCounts).filter((valley) => valley.value <= gapLimit && valley.prominence >= columnPeak * ICON_GAP_PROMINENCE_RATIO && valley.width >= ICON_GAP_MIN_WIDTH).map((valley) => valley.index);
    const rows = [0, ...rowCuts, height];
    const columns = [0, ...columnCuts, width];
    const blocks = [];
    for (let rowIndex = 0; rowIndex < rows.length - 1; rowIndex += 1) {
      const y1 = rows[rowIndex];
      const y2 = rows[rowIndex + 1];
      if (y2 <= y1) continue;
      for (let columnIndex = 0; columnIndex < columns.length - 1; columnIndex += 1) {
        const x1 = columns[columnIndex];
        const x2 = columns[columnIndex + 1];
        if (x2 <= x1) continue;
        let pixels = 0;
        let minX = x2;
        let maxX = -1;
        let minY = y2;
        let maxY = -1;
        for (let y = y1; y < y2; y += 1) {
          const row = y * width;
          for (let x = x1; x < x2; x += 1) {
            if (mask[row + x] === 0) continue;
            pixels += 1;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
        if (pixels < ICON_MIN_PIXELS || maxX < minX || maxY < minY) continue;
        blocks.push({
          x: component.x + minX,
          y: component.y + minY,
          width: maxX - minX + 1,
          height: maxY - minY + 1
        });
      }
    }
    return blocks;
  }
  function montageHasTransparency(data, width, height) {
    validateImageSize(width, height);
    validateRgbaLength(data, width, height);
    const total = width * height;
    let transparent = 0;
    for (let pixel = 0; pixel < total; pixel += 1) {
      if (data[pixel * 4 + 3] < ICON_ALPHA_THRESHOLD) transparent += 1;
    }
    return transparent / total >= ICON_TRANSPARENT_RATIO;
  }
  function segmentIconMontage(data, width, height) {
    validateImageSize(width, height);
    validateRgbaLength(data, width, height);
    const foreground = new Uint8Array(width * height);
    for (let pixel = 0; pixel < foreground.length; pixel += 1) {
      if (data[pixel * 4 + 3] > ICON_ALPHA_THRESHOLD) foreground[pixel] = 1;
    }
    const components = filterComponents(labelComponents(foreground, width, height));
    const boxes = [];
    for (const component of components) {
      if (component.width > ICON_SPLIT_MIN_EDGE || component.height > ICON_SPLIT_MIN_EDGE) {
        boxes.push(...splitByGaps(foreground, width, component));
      } else {
        boxes.push({
          x: component.x,
          y: component.y,
          width: component.width,
          height: component.height
        });
      }
    }
    return sortRowMajor(mergeOverlappingBoxes(boxes));
  }
  function cropIcon(data, width, height, region) {
    validateImageSize(width, height);
    validateRgbaLength(data, width, height);
    const values = [region.x, region.y, region.width, region.height];
    if (!values.every((value) => Number.isInteger(value)) || region.width <= 0 || region.height <= 0 || region.x < 0 || region.y < 0 || region.x + region.width > width || region.y + region.height > height) {
      throw new RangeError("\u56FE\u6807\u5916\u63A5\u6846\u5FC5\u987B\u662F\u56FE\u7247\u8303\u56F4\u5185\u7684\u6B63\u6574\u6570\u533A\u57DF\u3002");
    }
    const output = new Uint8ClampedArray(region.width * region.height * 4);
    for (let row = 0; row < region.height; row += 1) {
      const sourceStart = ((region.y + row) * width + region.x) * 4;
      output.set(data.subarray(sourceStart, sourceStart + region.width * 4), row * region.width * 4);
    }
    return { width: region.width, height: region.height, data: output };
  }

  // tools/figma-tools/packages/image-matting/src/icon-layout.ts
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

  // tools/figma-tools/packages/image-matting/src/icon-tile.ts
  var ICON_TILE_DEFAULT_SIZE = 128;
  var ICON_TILE_DEFAULT_CORNER_RATIO = 0.14;
  var ICON_TILE_MIN_CORNER_RATIO = 0.01;
  var ICON_TILE_MAX_CORNER_RATIO = 0.5;
  var ICON_TILE_MIN_SIZE = 16;
  var ICON_TILE_MAX_SIZE = 2048;
  var ICON_TILE_FIT_SCALE = 1.08;
  var ICON_TILE_SUPERSAMPLE = 4;
  var SHAPES = ["square", "circle", "rounded"];
  function validateSize(value, label, maximum) {
    if (!Number.isInteger(value) || value <= 0 || value > maximum) {
      throw new RangeError(`${label}\u5FC5\u987B\u662F 1 \u5230 ${maximum} \u7684\u6574\u6570\u3002`);
    }
  }
  function validateIcon(icon) {
    if (!icon || typeof icon !== "object") throw new RangeError("\u56FE\u6807\u50CF\u7D20\u6570\u636E\u65E0\u6548\u3002");
    validateSize(icon.width, "\u56FE\u7247\u5BBD", 1e6);
    validateSize(icon.height, "\u56FE\u7247\u9AD8", 1e6);
    if (!icon.data || icon.data.length !== icon.width * icon.height * 4) {
      throw new RangeError("RGBA \u6570\u636E\u957F\u5EA6\u4E0E\u56FE\u7247\u5C3A\u5BF8\u4E0D\u5339\u914D\u3002");
    }
  }
  function clampIconCornerRatio(value) {
    const numeric = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(numeric)) return ICON_TILE_DEFAULT_CORNER_RATIO;
    return Math.min(ICON_TILE_MAX_CORNER_RATIO, Math.max(ICON_TILE_MIN_CORNER_RATIO, numeric));
  }
  function lanczos3(x) {
    if (x === 0) return 1;
    const absolute = Math.abs(x);
    if (absolute >= 3) return 0;
    const pix = Math.PI * x;
    return 3 * Math.sin(pix) * Math.sin(pix / 3) / (pix * pix);
  }
  function axisWeights(sourceSize, targetSize) {
    const scale = sourceSize / targetSize;
    const filterScale = Math.max(1, scale);
    const support = 3 * filterScale;
    const result = new Array(targetSize);
    for (let target = 0; target < targetSize; target += 1) {
      const center = (target + 0.5) * scale - 0.5;
      const left = Math.ceil(center - support);
      const right = Math.floor(center + support);
      const indices = [];
      const weights = [];
      let total = 0;
      for (let source = left; source <= right; source += 1) {
        const weight = lanczos3((source - center) / filterScale);
        if (weight === 0) continue;
        indices.push(Math.min(sourceSize - 1, Math.max(0, source)));
        weights.push(weight);
        total += weight;
      }
      if (total === 0) {
        indices.push(Math.min(sourceSize - 1, Math.max(0, Math.round(center))));
        weights.push(1);
        total = 1;
      }
      result[target] = {
        indices: Int32Array.from(indices),
        weights: Float64Array.from(weights, (weight) => weight / total)
      };
    }
    return result;
  }
  function resizeLanczos(data, sourceWidth, sourceHeight, targetWidth, targetHeight) {
    const horizontal = new Float64Array(targetWidth * sourceHeight * 4);
    const xWeights = axisWeights(sourceWidth, targetWidth);
    for (let y = 0; y < sourceHeight; y += 1) {
      const sourceRow = y * sourceWidth * 4;
      const targetRow = y * targetWidth * 4;
      for (let x = 0; x < targetWidth; x += 1) {
        const { indices, weights } = xWeights[x];
        let red = 0;
        let green = 0;
        let blue = 0;
        let alpha = 0;
        for (let index = 0; index < indices.length; index += 1) {
          const offset = sourceRow + indices[index] * 4;
          const weight = weights[index];
          red += data[offset] * weight;
          green += data[offset + 1] * weight;
          blue += data[offset + 2] * weight;
          alpha += data[offset + 3] * weight;
        }
        const target = targetRow + x * 4;
        horizontal[target] = red;
        horizontal[target + 1] = green;
        horizontal[target + 2] = blue;
        horizontal[target + 3] = alpha;
      }
    }
    const output = new Uint8ClampedArray(targetWidth * targetHeight * 4);
    const yWeights = axisWeights(sourceHeight, targetHeight);
    for (let y = 0; y < targetHeight; y += 1) {
      const { indices, weights } = yWeights[y];
      for (let x = 0; x < targetWidth; x += 1) {
        let red = 0;
        let green = 0;
        let blue = 0;
        let alpha = 0;
        for (let index = 0; index < indices.length; index += 1) {
          const offset = (indices[index] * targetWidth + x) * 4;
          const weight = weights[index];
          red += horizontal[offset] * weight;
          green += horizontal[offset + 1] * weight;
          blue += horizontal[offset + 2] * weight;
          alpha += horizontal[offset + 3] * weight;
        }
        const target = (y * targetWidth + x) * 4;
        output[target] = red;
        output[target + 1] = green;
        output[target + 2] = blue;
        output[target + 3] = alpha;
      }
    }
    return output;
  }
  function cropRegion(data, sourceWidth, x, y, width, height) {
    const output = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row += 1) {
      const start = ((y + row) * sourceWidth + x) * 4;
      output.set(data.subarray(start, start + width * 4), row * width * 4);
    }
    return { width, height, data: output };
  }
  function sizeIconToCanvas(icon, size, mode) {
    validateIcon(icon);
    validateSize(size, "\u526F\u672C\u8FB9\u957F", ICON_TILE_MAX_SIZE);
    const bounds = contentBounds(icon.data, icon.width, icon.height);
    const output = { width: size, height: size, data: new Uint8ClampedArray(size * size * 4) };
    if (!bounds) return output;
    const { x, y, width, height } = bounds;
    let scale = size / Math.max(width, height);
    if (mode === "normalize") {
      let area = 0;
      for (let row = y; row < y + height; row += 1) {
        for (let col = x; col < x + width; col += 1) {
          if (icon.data[(row * icon.width + col) * 4 + 3] > CONTENT_ALPHA_THRESHOLD) area += 1;
        }
      }
      scale = Math.min(scale, Math.sqrt(size * size * 0.5 / area));
    }
    const targetWidth = Math.min(size, Math.max(1, Math.round(width * scale)));
    const targetHeight = Math.min(size, Math.max(1, Math.round(height * scale)));
    const cropped = cropRegion(icon.data, icon.width, x, y, width, height);
    const resized = resizeLanczos(cropped.data, width, height, targetWidth, targetHeight);
    const left = Math.floor((size - targetWidth) / 2);
    const top = Math.floor((size - targetHeight) / 2);
    for (let row = 0; row < targetHeight; row += 1) {
      const offset = row * targetWidth * 4;
      output.data.set(resized.subarray(offset, offset + targetWidth * 4), ((top + row) * size + left) * 4);
    }
    return output;
  }
  function insideShape(x, y, size, shape, radius) {
    if (shape === "circle") {
      const half = size / 2;
      const dx2 = (x - half) / half;
      const dy2 = (y - half) / half;
      return dx2 * dx2 + dy2 * dy2 <= 1;
    }
    const cornerX = x < radius ? radius : x > size - radius ? size - radius : x;
    const cornerY = y < radius ? radius : y > size - radius ? size - radius : y;
    if (cornerX === x && cornerY === y) return true;
    const dx = x - cornerX;
    const dy = y - cornerY;
    return dx * dx + dy * dy <= radius * radius;
  }
  function shapeCoverage(size, shape, radius) {
    const coverage = new Uint8ClampedArray(size * size);
    const up = ICON_TILE_SUPERSAMPLE;
    const samples = up * up;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        let inside = 0;
        for (let sampleY = 0; sampleY < up; sampleY += 1) {
          for (let sampleX = 0; sampleX < up; sampleX += 1) {
            if (insideShape(
              x + (sampleX + 0.5) / up,
              y + (sampleY + 0.5) / up,
              size,
              shape,
              radius
            )) inside += 1;
          }
        }
        coverage[y * size + x] = Math.round(inside / samples * 255);
      }
    }
    return coverage;
  }
  function applyShapeMask(icon, shape, cornerRatio) {
    const radius = Math.min(icon.width / 2, icon.width * cornerRatio);
    const coverage = shapeCoverage(icon.width, shape, radius);
    const data = new Uint8ClampedArray(icon.data);
    for (let pixel = 0; pixel < coverage.length; pixel += 1) {
      const alpha = data[pixel * 4 + 3];
      data[pixel * 4 + 3] = Math.round(alpha * coverage[pixel] / 255);
    }
    return { width: icon.width, height: icon.height, data };
  }
  function fitSquare(icon, size) {
    const scale = size / Math.min(icon.width, icon.height) * ICON_TILE_FIT_SCALE;
    const width = Math.max(Math.trunc(icon.width * scale), size);
    const height = Math.max(Math.trunc(icon.height * scale), size);
    const resized = resizeLanczos(icon.data, icon.width, icon.height, width, height);
    return cropRegion(resized, width, Math.floor((width - size) / 2), Math.floor((height - size) / 2), size, size);
  }
  function cropIconToSize(icon, size, shape = "square", cornerRatio = ICON_TILE_DEFAULT_CORNER_RATIO) {
    validateIcon(icon);
    validateSize(size, "\u7EDF\u4E00\u5C3A\u5BF8\u8FB9\u957F", 1e6);
    if (!SHAPES.includes(shape)) {
      throw new RangeError("\u7EDF\u4E00\u5C3A\u5BF8\u5F62\u72B6\u5FC5\u987B\u662F square\u3001circle \u6216 rounded\u3002");
    }
    const square = fitSquare(icon, size);
    if (shape === "square") return square;
    return applyShapeMask(square, shape, clampIconCornerRatio(cornerRatio));
  }

  // tools/figma-tools/packages/image-matting/src/invert.ts
  function invertRGBA(data, width, height) {
    validateImageSize(width, height);
    validateRgbaLength(data, width, height);
    const output = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i += 4) {
      output[i] = 255 - data[i];
      output[i + 1] = 255 - data[i + 1];
      output[i + 2] = 255 - data[i + 2];
      output[i + 3] = data[i + 3];
    }
    return output;
  }

  // tools/figma-tools/packages/image-matting/src/outline.ts
  var OUTLINE_CLEAR_MARGIN = 1;
  function parseOutlineOptions(value) {
    if (!value || typeof value !== "object") return null;
    const { thickness, color, opacity } = value;
    if (typeof thickness !== "number" || !Number.isInteger(thickness) || thickness < 1 || thickness > 64 || typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color) || typeof opacity !== "number" || !Number.isInteger(opacity) || opacity < 0 || opacity > 100) {
      return null;
    }
    return { thickness, color, opacity };
  }
  function rowEnvelope(distances, start, width, sites, cuts) {
    let last = 0;
    sites[0] = 0;
    cuts[0] = -Infinity;
    cuts[1] = Infinity;
    for (let x = 1; x < width; x++) {
      let site = sites[last];
      let cut = (distances[start + x] - distances[start + site]) / (2 * (x - site)) + (x + site) / 2;
      while (cut <= cuts[last]) {
        site = sites[--last];
        cut = (distances[start + x] - distances[start + site]) / (2 * (x - site)) + (x + site) / 2;
      }
      sites[++last] = x;
      cuts[last] = cut;
      cuts[last + 1] = Infinity;
    }
    return last;
  }
  function outlineRGBA(source, sourceWidth, sourceHeight, options) {
    validateImageSize(sourceWidth, sourceHeight);
    validateRgbaLength(source, sourceWidth, sourceHeight);
    const validated = parseOutlineOptions(options);
    if (!validated) throw new RangeError("\u63CF\u8FB9\u53C2\u6570\u65E0\u6548");
    const { thickness, color, opacity } = validated;
    if (opacity === 0) return { kind: "invisible" };
    let minX = sourceWidth, minY = sourceHeight, maxX = -1, maxY = -1;
    let hasTransparency = false;
    for (let y = 0; y < sourceHeight; y++) {
      for (let x = 0; x < sourceWidth; x++) {
        const alpha = source[(y * sourceWidth + x) * 4 + 3];
        if (alpha < 255) hasTransparency = true;
        if (alpha === 0) continue;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    if (maxX < 0) return { kind: "empty" };
    const clearPadding = thickness + OUTLINE_CLEAR_MARGIN;
    const nearestEdge = Math.min(minX, minY, sourceWidth - 1 - maxX, sourceHeight - 1 - maxY);
    const padding = hasTransparency ? nearestEdge < clearPadding ? clearPadding : 0 : thickness;
    const width = sourceWidth + padding * 2;
    const height = sourceHeight + padding * 2;
    const data = new Uint8Array(width * height * 4);
    for (let y = 0; y < sourceHeight; y++) {
      data.set(source.subarray(y * sourceWidth * 4, (y + 1) * sourceWidth * 4), ((y + padding) * width + padding) * 4);
    }
    const far = thickness + 1;
    const vertical = new Uint16Array(width * height);
    for (let x = 0; x < width; x++) {
      let distance = far;
      for (let y = 0, i = x; y < height; y++, i += width) {
        distance = data[i * 4 + 3] ? 0 : Math.min(far, distance + 1);
        vertical[i] = distance * distance;
      }
      distance = far;
      for (let y = height - 1, i = y * width + x; y >= 0; y--, i -= width) {
        distance = vertical[i] === 0 ? 0 : Math.min(far, distance + 1);
        vertical[i] = Math.min(vertical[i], distance * distance);
      }
    }
    const sites = new Int32Array(width);
    const cuts = new Float64Array(width + 1);
    const rgb = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16));
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const last = rowEnvelope(vertical, row, width, sites, cuts);
      let k = 0;
      for (let x = 0; x < width; x++) {
        const i = row + x;
        const offset = i * 4;
        const alpha = data[offset + 3];
        if (alpha === 255) continue;
        if (alpha && vertical[i - 1] === 0 && vertical[i + 1] === 0 && vertical[i - width] === 0 && vertical[i + width] === 0) continue;
        while (k < last && cuts[k + 1] < x) k++;
        const site = sites[k];
        const distance = Math.sqrt((x - site) ** 2 + vertical[row + site]);
        const coverage = Math.max(0, Math.min(1, thickness + 1 - distance));
        const behind = coverage * opacity / 100 * (255 - alpha);
        const combined = alpha + behind;
        if (Math.round(combined) === alpha) continue;
        for (let c = 0; c < 3; c++) {
          data[offset + c] = Math.round((data[offset + c] * alpha + rgb[c] * behind) / combined);
        }
        data[offset + 3] = Math.round(combined);
      }
    }
    return { kind: "image", data, width, height };
  }

  // tools/figma-tools/packages/image-matting/src/unmult.ts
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
  function clamp01(value) {
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
  }
  function roundTiesEven(value) {
    const floor = Math.floor(value);
    const fraction = value - floor;
    if (fraction > 0.5) return floor + 1;
    if (fraction < 0.5) return floor;
    return floor % 2 === 0 ? floor : floor + 1;
  }
  function quantize(value) {
    const scaled = Math.fround(Math.fround(value) * 255);
    const rounded = roundTiesEven(scaled);
    return rounded < 0 ? 0 : rounded > 255 ? 255 : rounded;
  }
  function validateOptions(options) {
    const mode = options?.mode;
    if (mode !== "black" && mode !== "white") throw new RangeError("\u672A\u77E5\u6A21\u5F0F\uFF1A\u53EA\u652F\u6301\u9ED1\u5E95\uFF08black\uFF09\u6216\u767D\u5E95\uFF08white\uFF09\u3002");
    const defringe = options.defringeStrength ?? 0;
    if (!Number.isFinite(defringe)) throw new RangeError("\u53BB\u8FB9\u5F3A\u5EA6\u5FC5\u987B\u4E3A\u6709\u9650\u6570\u3002");
  }
  function estimateBackground(data, width, height) {
    validateImageSize(width, height);
    validateRgbaLength(data, width, height);
    const rowBand = Math.min(5, height);
    const columnBand = Math.min(5, width);
    let sum = 0;
    let count = 0;
    const sample = (x, y) => {
      const offset = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        sum = Math.fround(sum + Math.fround(data[offset + channel] / 255));
        count += 1;
      }
    };
    for (let y = 0; y < rowBand; y += 1) {
      for (let x = 0; x < width; x += 1) sample(x, y);
    }
    for (let y = Math.max(0, height - rowBand); y < height; y += 1) {
      for (let x = 0; x < width; x += 1) sample(x, y);
    }
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < columnBand; x += 1) sample(x, y);
    }
    for (let y = 0; y < height; y += 1) {
      for (let x = Math.max(0, width - columnBand); x < width; x += 1) sample(x, y);
    }
    const mean = Math.fround(sum / count);
    if (mean < AUTO_BLACK_THRESHOLD) return "black";
    if (mean > AUTO_WHITE_THRESHOLD) return "white";
    return "unknown";
  }
  function applyDefringe(rgb, alpha, width, height, strength) {
    const clamped = Math.fround(Math.min(Math.max(strength, 0), 1));
    const source = rgb.slice();
    const edgeMin = EDGE_MIN;
    const edgeMax = EDGE_MAX;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const pixel = y * width + x;
        const pixelAlpha = alpha[pixel];
        if (pixelAlpha <= edgeMin || pixelAlpha >= edgeMax) continue;
        let red = 0;
        let green = 0;
        let blue = 0;
        let weightSum = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          const neighbourY = Math.min(Math.max(y + dy, 0), height - 1);
          for (let dx = -1; dx <= 1; dx += 1) {
            const neighbourX = Math.min(Math.max(x + dx, 0), width - 1);
            const neighbour = neighbourY * width + neighbourX;
            const weight = alpha[neighbour];
            const offset2 = neighbour * 3;
            red = Math.fround(red + Math.fround(source[offset2] * weight));
            green = Math.fround(green + Math.fround(source[offset2 + 1] * weight));
            blue = Math.fround(blue + Math.fround(source[offset2 + 2] * weight));
            weightSum = Math.fround(weightSum + weight);
          }
        }
        const denominator = Math.max(weightSum, WEIGHT_FLOOR);
        const neighbourRed = Math.fround(red / denominator);
        const neighbourGreen = Math.fround(green / denominator);
        const neighbourBlue = Math.fround(blue / denominator);
        const offset = pixel * 3;
        rgb[offset] = Math.fround(source[offset] + Math.fround(clamped * Math.fround(neighbourRed - source[offset])));
        rgb[offset + 1] = Math.fround(source[offset + 1] + Math.fround(clamped * Math.fround(neighbourGreen - source[offset + 1])));
        rgb[offset + 2] = Math.fround(source[offset + 2] + Math.fround(clamped * Math.fround(neighbourBlue - source[offset + 2])));
      }
    }
  }
  function unmultRGBA(data, width, height, options) {
    validateOptions(options);
    validateImageSize(width, height);
    validateRgbaLength(data, width, height);
    const black = options.mode === "black";
    const defringe = options.defringeStrength ?? 0;
    const rebuildAlpha = options.rebuildAlpha === true;
    const count = width * height;
    const alpha = new Float32Array(count);
    let alphaMin = 1;
    for (let index = 0; index < count; index += 1) {
      const value = Math.fround(data[index * 4 + 3] / 255);
      alpha[index] = value;
      if (value < alphaMin) alphaMin = value;
    }
    const useInputAlpha = !rebuildAlpha && alphaMin < OPAQUE_ALPHA_LIMIT;
    const rgb = new Float32Array(count * 3);
    for (let index = 0; index < count; index += 1) {
      const sourceOffset = index * 4;
      const red = Math.fround(data[sourceOffset] / 255);
      const green = Math.fround(data[sourceOffset + 1] / 255);
      const blue = Math.fround(data[sourceOffset + 2] / 255);
      let currentAlpha;
      if (useInputAlpha) {
        currentAlpha = alpha[index];
      } else if (black) {
        currentAlpha = clamp01(Math.max(red, green, blue));
      } else {
        currentAlpha = clamp01(Math.fround(1 - Math.min(red, green, blue)));
      }
      alpha[index] = currentAlpha;
      const target = index * 3;
      if (currentAlpha > EPSILON) {
        if (black) {
          rgb[target] = clamp01(Math.fround(red / currentAlpha));
          rgb[target + 1] = clamp01(Math.fround(green / currentAlpha));
          rgb[target + 2] = clamp01(Math.fround(blue / currentAlpha));
        } else {
          const opaque = Math.fround(1 - currentAlpha);
          rgb[target] = clamp01(Math.fround(Math.fround(red - opaque) / currentAlpha));
          rgb[target + 1] = clamp01(Math.fround(Math.fround(green - opaque) / currentAlpha));
          rgb[target + 2] = clamp01(Math.fround(Math.fround(blue - opaque) / currentAlpha));
        }
      }
    }
    if (defringe > 0) applyDefringe(rgb, alpha, width, height, defringe);
    const output = new Uint8ClampedArray(count * 4);
    for (let index = 0; index < count; index += 1) {
      const sourceOffset = index * 3;
      const target = index * 4;
      output[target] = quantize(clamp01(rgb[sourceOffset]));
      output[target + 1] = quantize(clamp01(rgb[sourceOffset + 1]));
      output[target + 2] = quantize(clamp01(rgb[sourceOffset + 2]));
      output[target + 3] = quantize(clamp01(alpha[index]));
    }
    return output;
  }
  return __toCommonJS(index_exports);
})();
