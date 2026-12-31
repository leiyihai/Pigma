import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Type } from 'typebox';

const FIGWRIGHT_DIALOG = 'pigma:figwright:1';
const IMAGE_PATH_TOOLS = new Set(['import_image', 'set_image_fill']);
const MAX_IMAGE_FILE_BYTES = 8 * 1024 * 1024;
const INLINE_IMAGE_BUDGET_BYTES = 4 * 1024 * 1024;
const RASTER_MIME = { PNG: 'image/png', JPG: 'image/jpeg', JPEG: 'image/jpeg' };

function loadCatalog() {
  const url = new URL('./panel-figwright-tools.json', import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8'));
}

function isSupportedImageBytes(buf) {
  if (buf.length < 4) return false;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isGif = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38;
  return isPng || isJpg || isGif;
}

function detectImageExt(buf) {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { format: 'PNG', ext: 'png' };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { format: 'JPG', ext: 'jpg' };
  if (buf.length >= 4 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return { format: 'GIF', ext: 'gif' };
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { format: 'WEBP', ext: 'webp' };
  return { format: 'BIN', ext: 'bin' };
}

function resolveImagePathArgs(args, toolName) {
  if (!args || typeof args !== 'object' || args.path === undefined) return args;
  const { path: rawPath, ...rest } = args;
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error(`${toolName}: path must be a non-empty string`);
  }
  if (rest.data !== undefined || rest.url !== undefined) {
    throw new Error(`${toolName}: provide exactly one of path, data or url`);
  }
  const filePath = resolve(rawPath);
  const bytes = readFileSync(filePath);
  if (!isSupportedImageBytes(bytes)) {
    throw new Error(`${toolName}: ${filePath} is not a PNG, JPEG or GIF image`);
  }
  if (bytes.length > MAX_IMAGE_FILE_BYTES) {
    throw new Error(`${toolName}: ${filePath} exceeds the 8MB image import limit`);
  }
  return { ...rest, data: bytes.toString('base64') };
}

function resolveBatchImagePaths(args) {
  if (!args || typeof args !== 'object' || !Array.isArray(args.ops)) return args;
  let changed = false;
  const ops = args.ops.map(op => {
    if (!op || typeof op !== 'object' || !IMAGE_PATH_TOOLS.has(op.tool)) return op;
    if (!op.params || typeof op.params !== 'object' || op.params.path === undefined) return op;
    changed = true;
    return { ...op, params: resolveImagePathArgs(op.params, op.tool) };
  });
  return changed ? { ...args, ops } : args;
}

function sanitizeFileSegment(value) {
  return String(value ?? 'file').replace(/[^a-zA-Z0-9._-]+/g, '_');
}

function formatScreenshotContent(result) {
  const images = Array.isArray(result?.images) ? result.images : [];
  const blocks = [];
  const deferred = [];
  const oversized = [];
  let spent = 0;

  for (const img of images) {
    if (!img || img.base64 === null || img.base64 === undefined) {
      blocks.push({ type: 'text', text: `${img?.nodeId ?? 'unknown'}: not exportable` });
      continue;
    }
    const emptyNote = img.empty
      ? ' — empty (node renders nothing)'
      : img.recovered
        ? ' — recovered (clipped/off-canvas; rendered at intrinsic bounds)'
        : '';
    const dims = img.width !== undefined && img.height !== undefined
      ? ` ${img.width}x${img.height}px${img.scale !== undefined ? ` @${img.scale}x` : ''}`
      : '';
    const mimeType = RASTER_MIME[img.format];
    const payload = mimeType
      ? { type: 'image', data: img.base64, mimeType }
      : {
          type: 'text',
          text: `${img.nodeId} (${img.format})${emptyNote}:\n${Buffer.from(img.base64, 'base64').toString('utf8')}`,
        };
    const size = mimeType ? img.base64.length : payload.text.length;
    if (spent + size > INLINE_IMAGE_BUDGET_BYTES) {
      if (size > INLINE_IMAGE_BUDGET_BYTES) oversized.push(img.nodeId);
      else deferred.push(img.nodeId);
      continue;
    }
    spent += size;
    if (mimeType) {
      blocks.push({ type: 'text', text: `${img.nodeId} (${img.format}${dims})${emptyNote}` });
    }
    blocks.push(payload);
  }

  if (deferred.length) {
    blocks.push({ type: 'text', text: `Deferred due to size budget (call get_screenshot separately): ${deferred.join(', ')}` });
  }
  if (oversized.length) {
    blocks.push({ type: 'text', text: `Too large to inline (use save_screenshots or lower scale): ${oversized.join(', ')}` });
  }
  if (!blocks.length) {
    blocks.push({ type: 'text', text: JSON.stringify(result) });
  }
  return blocks;
}

async function callHost(ctx, signal, tool, params) {
  const payload = JSON.stringify({ tool, params: params ?? {} });
  const raw = await ctx.ui.input(FIGWRIGHT_DIALOG, payload, { signal });
  if (raw === undefined || raw === null) {
    throw new Error('Figwright 调用已取消');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('无法解析 Figwright 返回结果');
  }
  if (!parsed || parsed.ok !== true) {
    throw new Error(parsed?.error || 'Figwright 工具调用失败');
  }
  return parsed.result;
}

function writeScreenshotsToDisk(outDir, images) {
  const dir = resolve(outDir);
  mkdirSync(dir, { recursive: true });
  const files = [];
  for (const img of Array.isArray(images) ? images : []) {
    if (!img || !img.base64) {
      files.push({ nodeId: img?.nodeId ?? null, path: null });
      continue;
    }
    const ext = String(img.format ?? 'PNG').toLowerCase();
    const outPath = join(dir, `${sanitizeFileSegment(img.nodeId)}.${ext}`);
    writeFileSync(outPath, Buffer.from(img.base64, 'base64'));
    files.push({
      nodeId: img.nodeId,
      format: img.format,
      width: img.width,
      height: img.height,
      path: outPath,
    });
  }
  return { files };
}

function writeImageFillsToDisk(outDir, nodes) {
  const dir = resolve(outDir);
  mkdirSync(dir, { recursive: true });
  const written = new Set();
  const outNodes = (Array.isArray(nodes) ? nodes : []).map(node => {
    const images = (Array.isArray(node.images) ? node.images : []).map(img => {
      if (!img?.base64 || !img.imageHash) {
        return { imageHash: img?.imageHash ?? null, path: null };
      }
      const buf = Buffer.from(img.base64, 'base64');
      const { format, ext } = detectImageExt(buf);
      const outPath = join(dir, `${sanitizeFileSegment(img.imageHash)}.${ext}`);
      if (!written.has(outPath)) {
        writeFileSync(outPath, buf);
        written.add(outPath);
      }
      return {
        imageHash: img.imageHash,
        scaleMode: img.scaleMode,
        visible: img.visible,
        format,
        path: outPath,
      };
    });
    return {
      nodeId: node.nodeId,
      images,
      ...(node.mixed === true ? { mixed: true } : {}),
    };
  });
  return { nodes: outNodes };
}

function writeExportFile(outPath, payload) {
  if (!payload?.base64) {
    return { nodeId: payload?.nodeId ?? null, path: null, ...(payload?.empty ? { empty: true } : {}) };
  }
  const dest = resolve(outPath);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, Buffer.from(payload.base64, 'base64'));
  return { nodeId: payload.nodeId, path: dest, ...(payload.empty ? { empty: true } : {}) };
}

export default function (pi) {
  const catalog = loadCatalog();
  const tools = Array.isArray(catalog?.tools) ? catalog.tools : [];

  for (const spec of tools) {
    const isFileTool = spec.name === 'list_files' || spec.name === 'use_file' || spec.name === 'ping';
    pi.registerTool({
      name: spec.name,
      label: spec.name,
      description: spec.description,
      ...(isFileTool ? {
        promptGuidelines: [
          'Pigma 已内置 Figwright 插件环境，直接调用 Figwright 工具操作 Figma，无需提示用户手动启动插件。',
          '默认操作当前屏幕上的 Figma 文件；涉及多个已打开文件时用 list_files 和 use_file 切换目标。',
        ],
      } : {}),
      parameters: spec.parameters,
      async execute(_id, rawParams, signal, _onUpdate, ctx) {
        let params = rawParams && typeof rawParams === 'object' ? { ...rawParams } : {};

        if (spec.name === 'save_screenshots') {
          const { outDir, ...pluginParams } = params;
          if (typeof outDir !== 'string' || !outDir.trim()) {
            throw new Error('save_screenshots: outDir must be a non-empty string');
          }
          pluginParams.scale = pluginParams.scale ?? 1;
          const result = await callHost(ctx, signal, 'get_screenshot', pluginParams);
          return {
            content: [{ type: 'text', text: JSON.stringify(writeScreenshotsToDisk(outDir, result?.images)) }],
            details: {},
          };
        }

        if (spec.name === 'save_image_fills') {
          const { outDir, ...pluginParams } = params;
          if (typeof outDir !== 'string' || !outDir.trim()) {
            throw new Error('save_image_fills: outDir must be a non-empty string');
          }
          const result = await callHost(ctx, signal, 'save_image_fills', pluginParams);
          return {
            content: [{ type: 'text', text: JSON.stringify(writeImageFillsToDisk(outDir, result?.nodes)) }],
            details: {},
          };
        }

        if (spec.name === 'export_pdf' || spec.name === 'export_video') {
          const { outPath, ...pluginParams } = params;
          if (typeof outPath !== 'string' || !outPath.trim()) {
            throw new Error(`${spec.name}: outPath must be a non-empty string`);
          }
          const result = await callHost(ctx, signal, spec.name, pluginParams);
          return {
            content: [{ type: 'text', text: JSON.stringify(writeExportFile(outPath, result)) }],
            details: {},
          };
        }

        if (spec.name === 'get_screenshot') {
          const result = await callHost(ctx, signal, 'get_screenshot', { ...params, forVision: true });
          return {
            content: formatScreenshotContent(result),
            details: {},
          };
        }

        if (IMAGE_PATH_TOOLS.has(spec.name)) {
          params = resolveImagePathArgs(params, spec.name);
        } else if (spec.name === 'batch') {
          params = resolveBatchImagePaths(params);
        }

        const result = await callHost(ctx, signal, spec.name, params);
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          details: {},
        };
      },
    });
  }

  pi.registerTool({
    name: 'nine_slice',
    label: '九宫格组件',
    description: '零弹窗 Headless Nine-Slice 九宫格组件工具（create / upgrade / update）。复用 @myfigma/nine-slice 单源核心并写入与 Power-Slice 兼容的 myfigma.nineSlice.v1 共享记录。action="create" 默认使用 mode="compact"，将可拉伸区域压缩为紧凑可复用基础组件；仅在明确要求保留原始像素尺寸时使用 mode="direct"。设置 margins 时不要卡在圆角、描边、斜切或外发光的极限边缘，建议外扩 +4 到 +8 px 安全冗余边距（同时保持 left + right < width、top + bottom < height）。',
    promptSnippet: '无弹窗创建、原位升级或更新 Figma 九宫格主组件（create 默认 compact 模式，边距留少量安全冗余）',
    promptGuidelines: [
      '需要对图片图层或主组件做九宫格切片时，直接调用 nine_slice 工具，无需让用户打开 Power-Slice 插件窗口',
      '普通图片用 action="create"；普通单图主组件用 action="upgrade"；已有九宫格主组件用 action="update"',
      '使用 action="create" 时默认就是 mode="compact"，会自动将可拉伸区域压缩成紧凑可复用的九宫格基础组件；仅当明确需要保留原始像素尺寸时才显式传 mode="direct"',
      '设置 margins 时不要紧贴圆角弧度、边框描边、斜切或外发光的极限边界，建议在最紧视觉安全线外多留 +4 到 +8 px 的安全冗余边距，同时确保 left + right < width 且 top + bottom < height',
    ],
    parameters: Type.Object(
      {
        action: Type.Union([
          Type.Literal('create'),
          Type.Literal('upgrade'),
          Type.Literal('update'),
        ], { description: 'create 创建新九宫格组件；upgrade 原位升级单图主组件；update 更新已有九宫格主组件' }),
        nodeId: Type.String({ description: '目标图层或主组件 ID（支持 123:456 或 123-456）' }),
        margins: Type.Object(
          {
            left: Type.Number({ minimum: 0 }),
            top: Type.Number({ minimum: 0 }),
            right: Type.Number({ minimum: 0 }),
            bottom: Type.Number({ minimum: 0 }),
          },
          { additionalProperties: false, description: '四边固定像素边距（非负数，保持 left + right < width、top + bottom < height；建议在最紧圆角、描边、斜切或外发光外多留 +4 到 +8 px 安全冗余，避免卡在极限边缘）' },
        ),
        mode: Type.Optional(Type.Union([
          Type.Literal('compact'),
          Type.Literal('direct'),
        ], { default: 'compact', description: '仅 create 有效，默认 "compact"：compact 将可拉伸区域压缩为紧凑可复用基础组件；仅在明确要求保留原始像素尺寸时使用 direct' })),
        overlap: Type.Optional(Type.Boolean({ description: '是否启用接缝微重叠（compact 模式下自动为 false）' })),
        name: Type.Optional(Type.String({ description: '仅 create 有效：新九宫格主组件名称' })),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal, _onUpdate, ctx) {
      const result = await callHost(ctx, signal, 'nine_slice', params);
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        details: {},
      };
    },
  });

  pi.registerTool({
    name: 'publish_generated_image',
    label: '交付生成图原件',
    description: '交付本轮生成、已落盘且位于项目工作区的 PNG/JPEG/WebP/GIF 原图。Pigma 只保存局部预览与原件引用。不要交付输入参考图、旧素材或 URL。',
    promptSnippet: '为本轮已写入项目的生成图登记原件，供用户按原分辨率浏览、复制或保存。',
    promptGuidelines: [
      '每张本轮最终生成的图片落盘后，用 publish_generated_image 交付原件；不要再为同一张图单独输出缩略图或只贴 Markdown 路径。',
    ],
    parameters: Type.Object(
      {
        path: Type.String({ description: '本轮原图片文件的项目相对路径' }),
        threadId: Type.Optional(Type.String({ description: '可选，来源生图线程标识' })),
      },
      { additionalProperties: false },
    ),
    executionMode: 'sequential',
    async execute(_id, params, signal, _onUpdate, ctx) {
      const input = params.threadId
        ? JSON.stringify({ path: params.path, threadId: params.threadId })
        : params.path;
      const payload = await ctx.ui.input('pigma:image:1', input, { signal });
      const result = JSON.parse(payload ?? '{"ok":false,"error":"原件登记已取消。"}');
      const text = result.ok ? `原图已交付：${result.width} × ${result.height}。请勿重复发送缩略图。` : result.error;
      return {
        content: [{ type: 'text', text }],
        details: result.ok ? { pigmaOriginal: result.token } : {},
      };
    },
  });
}
