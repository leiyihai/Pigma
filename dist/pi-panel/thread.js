// Minimal message thread components adapted from assistant-ui (MIT License).
// Upstream: https://github.com/assistant-ui/assistant-ui
// Commit: 4d93430197e23774607467338fd778818fc8e085
// Sources: examples/with-pi/components/assistant-ui/elements/thread.tsx,
//          packages/ui/src/components/react/assistant-ui/elements/markdown-text.tsx
// Copyright (c) 2026 AgentbaseAI Inc. See THIRD_PARTY_NOTICES.txt.
//
// Zero external dependencies; DOM-only rendering (never uses innerHTML on model output).

import { ExecutionTimeline, isToolPending, mergeToolProgress, readRecordedSteps } from './execution-timeline.js';
import { createNodePillNode, normalizeFigmaNodeId, renderSafeMarkdown } from './markdown.js';
export { renderSafeMarkdown };

const BOTTOM_THRESHOLD_PX = 24;
const COPY_FEEDBACK_MS = 1500;
const MAX_TOOL_ARGS_CHARS = 800;
const MAX_TOOL_DETAIL_CHARS = 1800;
const MAX_REASONING_CHARS = 6000;
const MIN_PLACEHOLDER_RATIO = 0.5;
const MAX_PLACEHOLDER_RATIO = 2.5;

const TOOL_LABELS = new Map([
  ['generate_image', '原生生图'],
  ['publish_generated_image', '交付原图'],
  ['read', '查看文件'],
  ['write', '写入文件'],
  ['edit', '编辑文件'],
  ['bash', '执行命令'],
  ['grep', '搜索内容'],
  ['find', '查找文件'],
  ['ls', '浏览目录'],
  ['ping', '检测画布连接'],
  ['list_files', '查看已打开文件'],
  ['use_file', '切换目标文件'],
  ['get_selection', '读取当前选区'],
  ['get_document', '读取文档结构'],
  ['get_node', '读取节点信息'],
  ['get_nodes_info', '读取节点信息'],
  ['get_vector', '读取矢量路径'],
  ['get_pages', '读取页面列表'],
  ['get_metadata', '读取画布元数据'],
  ['get_styles', '读取样式'],
  ['get_variable_defs', '读取变量定义'],
  ['get_local_components', '读取组件信息'],
  ['get_component_api', '读取组件信息'],
  ['get_viewport', '读取画布视口'],
  ['get_fonts', '读取页面字体'],
  ['get_annotations', '读取标注信息'],
  ['get_reactions', '读取交互事件'],
  ['get_motion_styles', '读取动效预设'],
  ['get_node_motion', '读取节点动效'],
  ['get_motion_context', '读取动效上下文'],
  ['analyze_project', '分析项目配置'],
  ['scan_components', '扫描组件'],
  ['component_map', '映射代码组件'],
  ['token_map', '映射设计令牌'],
  ['icon_map', '映射图标资源'],
  ['get_design_context', '读取设计上下文'],
  ['get_screenshot', '画布截图'],
  ['save_screenshots', '导出截图'],
  ['save_image_fills', '导出图片填充'],
  ['export_pdf', '导出 PDF'],
  ['export_video', '导出视频'],
  ['search_nodes', '查找画布节点'],
  ['scan_text_nodes', '查找文本节点'],
  ['scan_nodes_by_types', '按类型查找节点'],
  ['create_frame', '创建画框'],
  ['create_text', '创建文本'],
  ['create_text_path', '创建路径文本'],
  ['create_rectangle', '创建矩形'],
  ['create_ellipse', '创建椭圆'],
  ['create_shape', '创建形状'],
  ['create_vector', '创建矢量图形'],
  ['create_component', '创建组件'],
  ['create_instance', '创建实例'],
  ['create_section', '创建分区'],
  ['create_connector', '创建连线'],
  ['set_text', '编辑文本'],
  ['set_text_properties', '编辑文本属性'],
  ['set_text_range', '编辑文本选区'],
  ['set_text_path', '编辑路径文本'],
  ['find_replace_text', '查找替换文本'],
  ['set_fills', '设置填充'],
  ['set_strokes', '设置描边'],
  ['set_complex_stroke', '设置高级描边'],
  ['outline_stroke', '轮廓化描边'],
  ['set_vector', '编辑矢量路径'],
  ['set_effects', '设置效果'],
  ['set_opacity', '设置透明度'],
  ['set_blend_mode', '设置混合模式'],
  ['set_mask', '设置蒙版'],
  ['set_arc', '设置弧形参数'],
  ['set_visible', '切换显示'],
  ['set_corner_radius', '设置圆角'],
  ['set_auto_layout', '调整自动布局'],
  ['set_layout_props', '调整布局属性'],
  ['set_layout_grids', '调整网格布局'],
  ['set_constraints', '设置约束'],
  ['set_position', '调整位置'],
  ['set_transform_3d', '设置 3D 变换'],
  ['move_nodes', '移动节点'],
  ['align_nodes', '对齐节点'],
  ['resize_nodes', '调整尺寸'],
  ['rotate_nodes', '旋转节点'],
  ['flip_nodes', '翻转节点'],
  ['lock_nodes', '锁定节点'],
  ['unlock_nodes', '解锁节点'],
  ['rename_node', '重命名节点'],
  ['batch_rename_nodes', '批量重命名'],
  ['delete_nodes', '删除节点'],
  ['clone_node', '复制节点'],
  ['boolean_nodes', '布尔运算'],
  ['flatten_nodes', '拼合矢量'],
  ['repeat_nodes', '重复排列节点'],
  ['set_repeat', '调整重复排列'],
  ['group_nodes', '编组节点'],
  ['ungroup_nodes', '取消编组'],
  ['reparent_nodes', '移动节点层级'],
  ['reorder_nodes', '调整图层顺序'],
  ['create_paint_style', '创建颜色样式'],
  ['create_text_style', '创建文本样式'],
  ['create_effect_style', '创建效果样式'],
  ['create_grid_style', '创建网格样式'],
  ['update_paint_style', '更新颜色样式'],
  ['update_text_style', '更新文本样式'],
  ['update_effect_style', '更新效果样式'],
  ['update_grid_style', '更新网格样式'],
  ['apply_style_to_node', '应用样式'],
  ['import_style', '导入共享样式'],
  ['delete_style', '删除样式'],
  ['create_variable_collection', '创建变量集合'],
  ['update_variable_collection', '更新变量集合'],
  ['delete_variable_collection', '删除变量集合'],
  ['add_variable_mode', '添加变量模式'],
  ['delete_variable_mode', '删除变量模式'],
  ['create_variable', '创建变量'],
  ['update_variable', '更新变量'],
  ['rename_variable', '重命名变量'],
  ['delete_variable', '删除变量'],
  ['set_variable_value', '设置变量值'],
  ['set_variable_code_syntax', '设置变量代码语法'],
  ['bind_variable_to_node', '绑定节点变量'],
  ['bind_variable_to_paint', '绑定填充变量'],
  ['import_variable', '导入共享变量'],
  ['set_node_variable_mode', '设置节点变量模式'],
  ['set_annotations', '设置标注'],
  ['create_annotation_category', '创建标注分类'],
  ['update_annotation_category', '更新标注分类'],
  ['delete_annotation_category', '删除标注分类'],
  ['add_measurement', '添加尺寸标注'],
  ['update_measurement', '更新尺寸标注'],
  ['delete_measurement', '删除尺寸标注'],
  ['add_page', '新建页面'],
  ['delete_page', '删除页面'],
  ['rename_page', '重命名页面'],
  ['navigate_to_page', '切换页面'],
  ['set_reactions', '设置交互事件'],
  ['remove_reactions', '移除交互事件'],
  ['update_flows', '更新原型流程'],
  ['swap_component', '替换组件'],
  ['set_instance_properties', '设置实例属性'],
  ['add_component_property', '添加组件属性'],
  ['bind_component_property', '绑定组件属性'],
  ['edit_component_property', '编辑组件属性'],
  ['delete_component_property', '删除组件属性'],
  ['detach_instance', '分离组件实例'],
  ['combine_as_variants', '合并为变体集'],
  ['set_component_documentation', '设置组件文档'],
  ['apply_animation_style', '应用动效预设'],
  ['remove_animation_style', '移除动效预设'],
  ['apply_manual_keyframe_track', '应用关键帧轨道'],
  ['remove_manual_keyframe_track', '移除关键帧轨道'],
  ['set_timeline_duration', '设置时间轴时长'],
  ['import_image', '导入图片'],
  ['set_image_fill', '设置图片填充'],
  ['import_svg', '导入 SVG'],
  ['nine_slice', '九宫格组件'],
  ['batch', '批量画布操作'],
  ['design_diff', '对比设计差异'],
  ['update_steps', '更新步骤进度'],
  ['ask_question', '发起澄清提问'],
]);

const IMAGE_STAGE_LABELS = new Map([
  ['connecting', '连接 Codex…'],
  ['generating', 'GPT Image 2 绘制中…'],
  ['saving', '保存原图…'],
  ['inspecting', '视觉自检…'],
  ['publishing', '正在交付原图…'],
]);

function stripTrailingPeriod(text) {
  return String(text ?? '').trim().replace(/[。]+$/, '');
}

function normalizeToolKey(name) {
  return String(name ?? '')
    .trim()
    .replace(/^(?:mcp__figwright__|figwright[:_])/i, '');
}

const FILE_OPS_TOOLS = new Set(['read', 'write', 'edit', 'grep', 'find', 'ls']);
const CANVAS_READ_TOOLS = new Set([
  'ping', 'list_files', 'use_file', 'search_nodes', 'scan_text_nodes', 'scan_nodes_by_types',
  'scan_components', 'analyze_project', 'component_map', 'token_map', 'icon_map', 'design_diff',
]);
const IMAGE_GEN_TOOLS = new Set(['generate_image', 'publish_generated_image']);

export function classifyToolCategory(name) {
  const key = normalizeToolKey(name);
  if (!key) return { key: 'other', label: '工具调用' };
  if (FILE_OPS_TOOLS.has(key)) return { key: 'file_ops', label: '文件操作' };
  if (key === 'bash') return { key: 'shell', label: '命令执行' };
  if (IMAGE_GEN_TOOLS.has(key)) return { key: 'image_gen', label: '图像生成' };
  if (key.startsWith('get_') || CANVAS_READ_TOOLS.has(key)) return { key: 'canvas_read', label: '画布读取' };
  if (TOOL_LABELS.has(key)) return { key: 'canvas_edit', label: '画布编辑' };
  return { key: 'other', label: '工具调用' };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const el = typeof document !== 'undefined' && typeof document.createElementNS === 'function'
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function createCopyIcon() {
  const svg = svgEl('svg', {
    class: 'aui-action-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl('rect', {
      x: 5.5,
      y: 5.5,
      width: 7.5,
      height: 8,
      rx: 1.5,
      stroke: 'currentColor',
      'stroke-width': '1.35',
    }),
    svgEl('path', {
      d: 'M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4.5A1.5 1.5 0 0 0 3 4v6a1.5 1.5 0 0 0 1.5 1.5h1',
      stroke: 'currentColor',
      'stroke-width': '1.35',
      'stroke-linecap': 'round',
    }),
  );
  return svg;
}

function createCheckIcon() {
  const svg = svgEl('svg', {
    class: 'aui-action-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl('path', {
    d: 'M3.5 8.4L6.6 11.4L12.6 4.8',
    stroke: 'currentColor',
    'stroke-width': '1.6',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

function createRegenerateIcon() {
  const svg = svgEl('svg', {
    class: 'aui-action-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl('path', {
      d: 'M12.5 8a4.5 4.5 0 1 1-1.32-3.18L12.8 6.4',
      stroke: 'currentColor',
      'stroke-width': '1.35',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
    svgEl('path', {
      d: 'M12.8 3.3v3.1H9.7',
      stroke: 'currentColor',
      'stroke-width': '1.35',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createForkSessionIcon() {
  const svg = svgEl('svg', {
    class: 'aui-action-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl('circle', { cx: 5, cy: 3.75, r: 1.5, stroke: 'currentColor', 'stroke-width': '1.3' }),
    svgEl('circle', { cx: 11, cy: 3.75, r: 1.5, stroke: 'currentColor', 'stroke-width': '1.3' }),
    svgEl('circle', { cx: 8, cy: 12.25, r: 1.5, stroke: 'currentColor', 'stroke-width': '1.3' }),
    svgEl('path', {
      d: 'M5 5.25v1.6c0 1.1.9 2 2 2h2c1.1 0 2-.9 2-2v-1.6M8 8.85v1.9',
      stroke: 'currentColor',
      'stroke-width': '1.3',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createEditIcon() {
  const svg = svgEl('svg', {
    class: 'aui-action-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl('path', {
      d: 'M10.9 3.1a1.5 1.5 0 0 1 2.12 2.12l-6.6 6.6-2.92.78.78-2.92 6.62-6.58Z',
      stroke: 'currentColor',
      'stroke-width': '1.35',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createChevronLeftIcon() {
  const svg = svgEl('svg', {
    class: 'aui-branch-icon',
    width: 12,
    height: 12,
    viewBox: '0 0 12 12',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl('path', {
    d: 'M7.5 2.75L4.25 6l3.25 3.25',
    stroke: 'currentColor',
    'stroke-width': '1.5',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

function createChevronRightIcon() {
  const svg = svgEl('svg', {
    class: 'aui-branch-icon',
    width: 12,
    height: 12,
    viewBox: '0 0 12 12',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl('path', {
    d: 'M4.5 2.75L7.75 6 4.5 9.25',
    stroke: 'currentColor',
    'stroke-width': '1.5',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

function createScrollDownIcon() {
  const svg = svgEl('svg', {
    class: 'aui-scroll-down-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl('path', {
    d: 'M8 3.5v9M4.4 9.1L8 12.7l3.6-3.6',
    stroke: 'currentColor',
    'stroke-width': '1.65',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

function createStepStatusIcon(status) {
  const svg = svgEl('svg', {
    class: 'pi-step-svg',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  if (status === 'done') {
    svg.append(
      svgEl('circle', { cx: 8, cy: 8, r: 5.5, stroke: 'currentColor', 'stroke-width': '1.35' }),
      svgEl('path', {
        d: 'M5.6 8.1L7.3 9.8L10.6 6.4',
        stroke: 'currentColor',
        'stroke-width': '1.4',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }),
    );
  } else if (status === 'in_progress') {
    svg.append(
      svgEl('circle', { cx: 8, cy: 8, r: 5.5, stroke: 'currentColor', 'stroke-opacity': '0.25', 'stroke-width': '1.6' }),
      svgEl('path', {
        d: 'M8 2.5A5.5 5.5 0 0 1 13.5 8',
        stroke: 'currentColor',
        'stroke-width': '1.6',
        'stroke-linecap': 'round',
      }),
    );
  } else if (status === 'failed') {
    svg.append(
      svgEl('circle', { cx: 8, cy: 8, r: 5.5, stroke: 'currentColor', 'stroke-width': '1.35' }),
      svgEl('path', {
        d: 'M6 6l4 4M10 6l-4 4',
        stroke: 'currentColor',
        'stroke-width': '1.4',
        'stroke-linecap': 'round',
      }),
    );
  } else if (status === 'skipped') {
    svg.append(
      svgEl('circle', { cx: 8, cy: 8, r: 5.5, stroke: 'currentColor', 'stroke-width': '1.35' }),
      svgEl('path', {
        d: 'M5.6 8h4.8',
        stroke: 'currentColor',
        'stroke-width': '1.4',
        'stroke-linecap': 'round',
      }),
    );
  } else {
    svg.append(svgEl('circle', { cx: 8, cy: 8, r: 5.5, stroke: 'currentColor', 'stroke-width': '1.35' }));
  }
  return svg;
}

function formatCompactTokens(tokens) {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) return null;
  if (tokens >= 1000) {
    const k = tokens / 1000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
  }
  return String(Math.round(tokens));
}

export function formatToolLabel(name) {
  const key = normalizeToolKey(name);
  if (!key) return '工具';
  return TOOL_LABELS.get(key) || key;
}

export function parseAspectRatio(raw) {
  const text = String(raw ?? '').trim().toLowerCase();
  const match = text.match(/^(\d+(?:\.\d+)?)\s*[:x×*\/]\s*(\d+(?:\.\d+)?)$/);
  if (!match) {
    return { width: 1, height: 1, ratio: 1, label: '1:1', cssAspectRatio: '1 / 1' };
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 1, height: 1, ratio: 1, label: '1:1', cssAspectRatio: '1 / 1' };
  }
  const rawRatio = width / height;
  let ratio = rawRatio;
  let cssAspectRatio = `${width} / ${height}`;
  if (rawRatio < MIN_PLACEHOLDER_RATIO) {
    ratio = MIN_PLACEHOLDER_RATIO;
    cssAspectRatio = '1 / 2';
  } else if (rawRatio > MAX_PLACEHOLDER_RATIO) {
    ratio = MAX_PLACEHOLDER_RATIO;
    cssAspectRatio = '5 / 2';
  }
  const sep = text.includes('x') || text.includes('×') || text.includes('*') ? '×' : ':';
  return { width, height, ratio, label: `${width}${sep}${height}`, cssAspectRatio };
}

function formatImageStageText(stage, status) {
  const explicit = stripTrailingPeriod(status);
  if (explicit) return explicit;
  const key = String(stage ?? '').trim().toLowerCase();
  return IMAGE_STAGE_LABELS.get(key) || '连接 Codex…';
}

function formatToolFocusAction(name, stageStatus, stage) {
  const key = normalizeToolKey(name);
  if (key === 'generate_image') {
    const explicit = stripTrailingPeriod(stageStatus);
    if (explicit) return explicit;
    if (stage) return formatImageStageText(stage, '');
    return '正在使用 GPT Image 2 绘制图片…';
  }
  if (key === 'publish_generated_image') return '正在交付生成图原件…';
  if (key === 'read') return '正在查看文件…';
  if (key === 'write') return '正在写入文件…';
  if (key === 'edit') return '正在编辑文件…';
  if (key === 'bash') return '正在执行命令…';
  if (key === 'get_screenshot') return '正在截取画布预览…';
  if (key === 'batch') return '正在批量操作 Figma 画布…';
  const label = TOOL_LABELS.get(key);
  return label ? `正在${label}…` : '正在执行操作…';
}

function formatElapsed(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '0s';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = String(totalSec % 60).padStart(2, '0');
  return `${min}m ${sec}s`;
}

function base64ToBlobUrl(base64, mimeType = 'image/png') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function truncateSafeText(raw, maxChars) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n…（已截断，共 ${text.length} 字符）`;
}

function extractToolNodeIds(args) {
  let parsed = null;
  if (args && typeof args === 'object') {
    parsed = args;
  } else if (typeof args === 'string' && args.trim().startsWith('{')) {
    try {
      parsed = JSON.parse(args);
    } catch {
      return [];
    }
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const seen = new Set();
  const out = [];
  const addId = raw => {
    if (typeof raw !== 'string') return;
    const id = normalizeFigmaNodeId(raw);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  addId(parsed.nodeId);
  if (Array.isArray(parsed.nodeIds)) {
    for (const item of parsed.nodeIds) addId(item);
  }
  return out.slice(0, 8);
}

const CONTENT_EXPORT_EXT = {
  js: 'js',
  javascript: 'js',
  jsx: 'jsx',
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  json: 'json',
  css: 'css',
  html: 'html',
  xml: 'xml',
  rust: 'rs',
  rs: 'rs',
  py: 'py',
  python: 'py',
  sh: 'sh',
  bash: 'sh',
  powershell: 'ps1',
  pwsh: 'ps1',
  sql: 'sql',
};

function defaultContentExportName(kind, language) {
  if (kind === 'table') return 'table.md';
  const ext = CONTENT_EXPORT_EXT[String(language ?? '').trim().toLowerCase()] || 'txt';
  return `snippet.${ext}`;
}

function buildSafeCodeFence(text, language = '') {
  let maxTicks = 2;
  const matches = String(text ?? '').match(/`+/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > maxTicks) maxTicks = m.length;
    }
  }
  const fence = '`'.repeat(maxTicks + 1);
  const lang = String(language ?? '').trim().replace(/[^A-Za-z0-9_.+-]/g, '');
  return `${fence}${lang}\n${String(text ?? '')}\n${fence}`;
}

function findClosestClass(node, className) {
  let cur = node;
  while (cur) {
    if (cur.nodeType === 1) {
      if (cur.classList?.contains?.(className)) return cur;
      if (String(cur.className || '').split(/\s+/).includes(className)) return cur;
    }
    cur = cur.parentNode || cur.parentElement || null;
  }
  return null;
}

function isDescendantOf(node, ancestor) {
  let cur = node;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parentNode || cur.parentElement || null;
  }
  return false;
}

function getElementText(node) {
  if (!node) return '';
  if (node.nodeType === 3) return String(node.textContent ?? '');
  if (node.textContent) return String(node.textContent);
  const list = node.childNodes || node.children;
  if (list && list.length > 0) {
    let out = '';
    for (const child of list) out += getElementText(child);
    return out;
  }
  return '';
}

const USER_NODE_MENTION_RE = /@图层:([^()\r\n]+?)\(([A-Za-z0-9:;%-]+)\)/g;

function collectSearchTextRanges(rootEl, needleLower) {
  if (!rootEl || !needleLower) return [];
  if (typeof document === 'undefined' || typeof document.createRange !== 'function' || typeof document.createTreeWalker !== 'function') {
    return [];
  }
  const showText = typeof NodeFilter !== 'undefined' && NodeFilter.SHOW_TEXT ? NodeFilter.SHOW_TEXT : 4;
  const ranges = [];
  const walker = document.createTreeWalker(rootEl, showText);
  let node = walker.nextNode();
  while (node) {
    const text = String(node.nodeValue ?? node.textContent ?? '');
    if (text) {
      const lower = text.toLowerCase();
      let pos = 0;
      while (pos < lower.length) {
        const idx = lower.indexOf(needleLower, pos);
        if (idx < 0) break;
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needleLower.length);
        ranges.push(range);
        pos = idx + needleLower.length;
      }
    }
    node = walker.nextNode();
  }
  return ranges;
}

export class ThreadViewport {
  constructor(rootEl, options = {}) {
    this.root = rootEl;
    this.viewport = rootEl.querySelector('.aui-thread-viewport');
    this.scrollButton = rootEl.querySelector('.aui-thread-scroll-to-bottom');
    this.onCopy = typeof options.onCopy === 'function' ? options.onCopy : null;
    this.onCopyImage = typeof options.onCopyImage === 'function' ? options.onCopyImage : null;
    this.onImageDragStart = typeof options.onImageDragStart === 'function' ? options.onImageDragStart : null;
    this.onImageContextMenu = typeof options.onImageContextMenu === 'function' ? options.onImageContextMenu : null;
    this.onRegenerateMessage = typeof options.onRegenerateMessage === 'function' ? options.onRegenerateMessage : null;
    this.onEditAndResend = typeof options.onEditAndResend === 'function' ? options.onEditAndResend : null;
    this.onRevealNode = typeof options.onRevealNode === 'function' ? options.onRevealNode : null;
    this.onAnswerQuestion = typeof options.onAnswerQuestion === 'function' ? options.onAnswerQuestion : null;
    this.onSwitchBranch = typeof options.onSwitchBranch === 'function' ? options.onSwitchBranch : null;
    this.onForkToNewSession = typeof options.onForkToNewSession === 'function' ? options.onForkToNewSession : null;
    this.onOpenExternalUrl = typeof options.onOpenExternalUrl === 'function' ? options.onOpenExternalUrl : null;
    this.onExportText = typeof options.onExportText === 'function' ? options.onExportText : null;
    this.onQuoteSelection = typeof options.onQuoteSelection === 'function' ? options.onQuoteSelection : null;
    this.pinnedToBottom = true;
    this.disclosurePaused = false;
    this.batchDepth = 0;
    this.actionsDisabled = false;
    this.assistantEntries = new Map();
    this.turnAssistants = new Map();
    this.lastAssistantEntry = null;
    this.historicalExecution = null;
    this.executions = new Map();
    this.toolExecutions = new Map();
    this.activeExecution = null;
    this.pendingExecutionSteps = null;
    this.dirtyExecutions = new Set();
    this.nextExecutionId = 0;
    this.userEntries = new Set();
    this.questionCards = new Map();
    this.feedbackTimers = new Set();
    this.placeholders = new Map();
    this.pendingMarkdownEntries = new Set();
    this.markdownRafId = null;
    this.blobUrls = new Set();
    this.lastLightboxCopyAt = 0;
    this.searchMatches = [];
    this.searchMatchRanges = new Map();
    this.searchActiveIndex = -1;
    this.searchQuery = '';
    this.quoteSelectionText = '';
    this.lightbox = this.createLightbox();
    this.contentLightbox = this.createContentLightbox();
    this.quotePopover = this.createQuotePopover();

    this.viewport.addEventListener('scroll', () => {
      const distance = this.viewport.scrollHeight - this.viewport.scrollTop - this.viewport.clientHeight;
      if (distance > BOTTOM_THRESHOLD_PX) {
        this.pinnedToBottom = false;
      } else {
        // Reaching the bottom manually re-enables follow even after a tool/reasoning disclosure paused it
        this.pinnedToBottom = true;
      }
      this.disclosurePaused = false;
      this.hideQuotePopover();
      this.updateScrollButton();
    });

    this.viewport.addEventListener('mouseup', () => {
      this.updateQuoteSelectionPopover();
    });
    this.viewport.addEventListener('selectionchange', () => {
      this.updateQuoteSelectionPopover();
    });

    this.viewport.addEventListener('click', event => {
      const summary = event?.target?.closest?.('summary');
      if (summary && summary.parentElement?.tagName === 'DETAILS') {
        // Pause immediately before the browser's async `toggle` task fires
        this.pinnedToBottom = false;
        this.disclosurePaused = true;
      }
    }, true);

    this.viewport.addEventListener('toggle', event => {
      // Pausing auto-scroll when the user toggles a tool/reasoning <details> keeps reading rock-solid
      const target = event?.target;
      if (target && target.tagName && target.tagName !== 'DETAILS') return;
      this.pinnedToBottom = false;
      this.disclosurePaused = target ? Boolean(target.open) : true;
      this.updateScrollButton();
    }, true);

    if (this.scrollButton) {
      this.scrollButton.setAttribute('aria-label', '回到最新');
      this.scrollButton.setAttribute('title', '回到最新');
      this.scrollButton.replaceChildren(createScrollDownIcon());
      this.scrollButton.addEventListener('click', () => {
        this.scrollToBottom(true);
      });
    }

    const keyTarget = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
      ? window
      : (typeof document !== 'undefined' && typeof document.addEventListener === 'function' ? document : null);
    if (keyTarget) {
      keyTarget.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          if (this.isContentPreviewOpen()) {
            event.preventDefault?.();
            event.stopPropagation?.();
            event.stopImmediatePropagation?.();
            this.closeContentPreview();
            return;
          }
          if (!this.lightbox.overlay.hidden) {
            event.preventDefault?.();
            event.stopPropagation?.();
            event.stopImmediatePropagation?.();
            this.closeImagePreview();
            return;
          }
          return;
        }
        if (this.lightbox.overlay.hidden) return;
        const key = String(event.key || '').toLowerCase();
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === 'c') {
          const selected = typeof window !== 'undefined' ? window.getSelection?.()?.toString?.() : '';
          if (selected) return;
          event.preventDefault?.();
          event.stopPropagation?.();
          void this.copyLightboxImage();
        }
      }, true);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('copy', event => {
        if (this.lightbox.overlay.hidden) return;
        const selected = typeof window !== 'undefined' ? window.getSelection?.()?.toString?.() : '';
        if (selected) return;
        event.preventDefault?.();
        void this.copyLightboxImage();
      });
      document.addEventListener('selectionchange', () => {
        this.updateQuoteSelectionPopover();
      });
    }
  }

  createLightbox() {
    const overlay = document.createElement('div');
    overlay.className = 'aui-image-lightbox';
    overlay.hidden = true;
    overlay.tabIndex = -1;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '图片预览');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aui-image-lightbox-close';
    closeBtn.textContent = '关闭';
    closeBtn.setAttribute('aria-label', '关闭预览');
    closeBtn.addEventListener('click', () => this.closeImagePreview());

    const zoom = document.createElement('button');
    zoom.type = 'button';
    zoom.className = 'aui-image-lightbox-close';
    zoom.textContent = '实际大小';
    zoom.setAttribute('aria-pressed', 'false');
    zoom.addEventListener('click', () => this.setPreviewZoom(overlay.dataset.zoom !== 'actual'));
    const actions = document.createElement('div');
    actions.className = 'aui-image-lightbox-actions';
    actions.append(zoom, closeBtn);

    const region = document.createElement('div');
    region.className = 'aui-image-lightbox-region';
    const img = document.createElement('img');
    img.className = 'aui-image-lightbox-img';
    img.alt = '图片放大预览';
    img.draggable = false;

    const hint = document.createElement('div');
    hint.className = 'aui-image-lightbox-hint';
    hint.textContent = 'Ctrl+C 复制图片 · Esc 关闭';

    const toast = document.createElement('div');
    toast.className = 'aui-image-lightbox-toast';
    toast.setAttribute('aria-live', 'polite');
    toast.hidden = true;

    overlay.addEventListener('click', event => {
      if (event.target === overlay) this.closeImagePreview();
    });

    region.append(img);
    overlay.append(actions, region, hint, toast);
    this.root.append(overlay);
    return { overlay, img, zoom, region, closeBtn, hint, toast, meta: null, originalUrl: null, toastTimer: null };
  }

  showLightboxToast(text, isError = false) {
    if (!this.lightbox?.toast) return;
    if (this.lightbox.toastTimer) {
      clearTimeout(this.lightbox.toastTimer);
      this.lightbox.toastTimer = null;
    }
    this.lightbox.toast.textContent = text;
    this.lightbox.toast.dataset.error = isError ? 'true' : 'false';
    this.lightbox.toast.hidden = !text;
    if (text) {
      this.lightbox.toastTimer = setTimeout(() => {
        this.lightbox.toast.hidden = true;
        this.lightbox.toastTimer = null;
      }, 2400);
    }
  }

  async copyLightboxImage() {
    if (this.lightbox.overlay.hidden || !this.onCopyImage || !this.lightbox.meta) return;
    const now = Date.now();
    if (now - this.lastLightboxCopyAt < 120) return;
    this.lastLightboxCopyAt = now;
    try {
      const res = await this.onCopyImage(this.lightbox.meta);
      if (this.lightbox.overlay.hidden) return;
      if (res && res.ok) {
        this.showLightboxToast(res.original && res.text ? res.text : '已复制图片，可在画布按 Ctrl+V 粘贴', false);
      } else {
        this.showLightboxToast(res?.text || '复制图片失败。', true);
      }
    } catch {
      if (!this.lightbox.overlay.hidden) {
        this.showLightboxToast('复制图片失败。', true);
      }
    }
  }

  setPreviewZoom(actual) {
    const { overlay, zoom, region } = this.lightbox;
    overlay.dataset.zoom = actual ? 'actual' : 'fit';
    zoom.textContent = actual ? '适应窗口' : '实际大小';
    zoom.setAttribute('aria-pressed', String(actual));
    region.scrollLeft = 0;
    region.scrollTop = 0;
  }

  setOriginalPreview(data) {
    if (this.lightbox.overlay.hidden || this.lightbox.meta?.requestId !== data.requestId) return;
    if (!data.image?.data) {
      this.showLightboxToast('原图不可用，仅有预览。', true);
      return;
    }
    try {
      const nextUrl = base64ToBlobUrl(data.image.data, data.image.mimeType);
      if (this.lightbox.originalUrl) URL.revokeObjectURL(this.lightbox.originalUrl);
      this.lightbox.originalUrl = nextUrl;
      this.lightbox.img.src = nextUrl;
      this.lightbox.hint.textContent = '原图 · Ctrl+C 复制图片 · Esc 关闭';
    } catch {
      this.showLightboxToast('原图无法显示，仅有预览。', true);
    }
  }

  isImagePreviewOpen() {
    return Boolean(this.lightbox?.overlay && !this.lightbox.overlay.hidden);
  }

  openImagePreview(src, alt = '图片放大预览', meta = null) {
    this.closeImagePreview();
    this.setPreviewZoom(false);
    this.lightbox.hint.textContent = 'Ctrl+C 复制图片 · Esc 关闭';
    this.lightbox.img.src = src;
    this.lightbox.img.alt = alt;
    this.lightbox.meta = meta;
    this.lastLightboxCopyAt = 0;
    this.showLightboxToast('', false);
    this.lightbox.overlay.hidden = false;
    this.lightbox.closeBtn.focus?.();
  }

  closeImagePreview() {
    if (this.lightbox.toastTimer) {
      clearTimeout(this.lightbox.toastTimer);
      this.lightbox.toastTimer = null;
    }
    this.lightbox.toast.hidden = true;
    this.lightbox.toast.textContent = '';
    this.lightbox.meta = null;
    this.lastLightboxCopyAt = 0;
    this.lightbox.overlay.hidden = true;
    this.lightbox.img.src = '';
    if (this.lightbox.originalUrl) URL.revokeObjectURL(this.lightbox.originalUrl);
    this.lightbox.originalUrl = null;
  }

  createContentLightbox() {
    const overlay = document.createElement('div');
    overlay.className = 'aui-content-lightbox';
    overlay.hidden = true;
    overlay.tabIndex = -1;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '内容全屏预览');

    const panel = document.createElement('div');
    panel.className = 'aui-content-lightbox-panel';

    const header = document.createElement('div');
    header.className = 'aui-content-lightbox-header';

    const titleEl = document.createElement('span');
    titleEl.className = 'aui-content-lightbox-title';

    const actions = document.createElement('div');
    actions.className = 'aui-content-lightbox-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'aui-content-lightbox-btn';
    copyBtn.setAttribute('data-action', 'copy');
    copyBtn.textContent = '复制';

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'aui-content-lightbox-btn';
    exportBtn.setAttribute('data-action', 'export');
    exportBtn.textContent = '导出';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aui-content-lightbox-close';
    closeBtn.setAttribute('data-action', 'close');
    closeBtn.textContent = '关闭';
    closeBtn.setAttribute('aria-label', '关闭预览');

    const body = document.createElement('div');
    body.className = 'aui-content-lightbox-body';

    const state = { overlay, panel, titleEl, copyBtn, exportBtn, closeBtn, body, payload: null };

    this.bindCopyFeedback(copyBtn, () => state.payload?.text ?? '', '复制');
    exportBtn.addEventListener('click', () => {
      if (!state.payload) return;
      this.onExportText?.({
        defaultName: defaultContentExportName(state.payload.kind, state.payload.language),
        content: state.payload.text,
      });
    });
    closeBtn.addEventListener('click', () => this.closeContentPreview());
    overlay.addEventListener('click', event => {
      if (event.target === overlay) this.closeContentPreview();
    });

    actions.append(copyBtn, exportBtn, closeBtn);
    header.append(titleEl, actions);
    panel.append(header, body);
    overlay.append(panel);
    this.root.append(overlay);
    return state;
  }

  isContentPreviewOpen() {
    return Boolean(this.contentLightbox?.overlay && !this.contentLightbox.overlay.hidden);
  }

  openContentPreview({ title = '', kind = 'code', text = '', language = '' } = {}) {
    const normalizedKind = kind === 'table' ? 'table' : 'code';
    const rawText = String(text ?? '');
    const lang = String(language ?? '');
    const displayTitle = stripTrailingPeriod(title)
      || (normalizedKind === 'table' ? '表格预览' : (lang ? `${lang} 代码` : '代码预览'));

    this.contentLightbox.payload = {
      title: displayTitle,
      kind: normalizedKind,
      text: rawText,
      language: lang,
    };
    this.contentLightbox.titleEl.textContent = displayTitle;
    this.contentLightbox.overlay.setAttribute('data-kind', normalizedKind);
    const mdSource = normalizedKind === 'table'
      ? rawText
      : buildSafeCodeFence(rawText, lang);
    this.renderMarkdownInto(this.contentLightbox.body, mdSource, { disableCollapsible: true });
    this.contentLightbox.overlay.hidden = false;
    this.contentLightbox.closeBtn.focus?.();
  }

  closeContentPreview() {
    if (!this.contentLightbox) return;
    this.contentLightbox.payload = null;
    this.contentLightbox.overlay.hidden = true;
    this.contentLightbox.body.replaceChildren();
  }

  createQuotePopover() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aui-quote-popover';
    btn.setAttribute('data-action', 'quote-selection');
    btn.textContent = '引用追问';
    btn.hidden = true;
    btn.addEventListener('mousedown', event => {
      event?.preventDefault?.();
    });
    btn.addEventListener('click', event => {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      const selected = this.quoteSelectionText;
      this.hideQuotePopover();
      if (selected) {
        this.onQuoteSelection?.(selected);
      }
    });
    this.root.append(btn);
    return btn;
  }

  hideQuotePopover() {
    this.quoteSelectionText = '';
    if (this.quotePopover) {
      this.quotePopover.hidden = true;
    }
  }

  updateQuoteSelectionPopover() {
    if (!this.quotePopover) return;
    const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
    if (!sel) {
      this.hideQuotePopover();
      return;
    }
    const selectedText = String(sel.toString?.() ?? '').trim();
    if (!selectedText) {
      this.hideQuotePopover();
      return;
    }
    const anchor = sel.anchorNode ?? null;
    const focus = sel.focusNode ?? null;
    let range = null;
    if (typeof sel.getRangeAt === 'function' && (sel.rangeCount ?? 0) > 0) {
      try {
        range = sel.getRangeAt(0);
      } catch {
        range = null;
      }
    }
    const anchorContent = anchor ? findClosestClass(anchor, 'aui-assistant-content') : null;
    const focusContent = focus ? findClosestClass(focus, 'aui-assistant-content') : null;
    const rangeContent = range?.commonAncestorContainer
      ? findClosestClass(range.commonAncestorContainer, 'aui-assistant-content')
      : null;

    let valid = false;
    if (anchor || focus) {
      const aOk = !anchor || (Boolean(anchorContent) && isDescendantOf(anchorContent, this.viewport));
      const fOk = !focus || (Boolean(focusContent) && isDescendantOf(focusContent, this.viewport));
      valid = aOk && fOk && Boolean(anchorContent || focusContent);
    } else if (rangeContent) {
      valid = isDescendantOf(rangeContent, this.viewport);
    }

    if (!valid) {
      this.hideQuotePopover();
      return;
    }

    this.quoteSelectionText = selectedText;
    const rect = range?.getBoundingClientRect?.();
    const rootRect = this.root.getBoundingClientRect?.();
    if (rect && rootRect && (rect.width > 0 || rect.height > 0)) {
      const rawLeft = Math.round(rect.left - rootRect.left);
      const maxLeft = Math.max(8, Math.round((rootRect.width || 0) - 88));
      const left = Math.min(Math.max(8, rawLeft), maxLeft);
      const top = Math.max(8, Math.round(rect.top - rootRect.top - 34));
      this.quotePopover.style.left = `${left}px`;
      this.quotePopover.style.top = `${top}px`;
    }
    this.quotePopover.hidden = false;
  }

  syncSearchHighlights() {
    const registry = globalThis.CSS?.highlights;
    const HighlightCtor = globalThis.Highlight;
    if (!registry || typeof HighlightCtor !== 'function') return;
    try {
      const allRanges = [];
      for (const article of this.searchMatches) {
        const list = this.searchMatchRanges.get(article);
        if (list?.length) allRanges.push(...list);
      }
      if (allRanges.length > 0) {
        registry.set('pi-search-match', new HighlightCtor(...allRanges));
      } else {
        registry.delete('pi-search-match');
      }
      const activeArticle = this.searchMatches[this.searchActiveIndex] ?? null;
      const activeRanges = activeArticle ? (this.searchMatchRanges.get(activeArticle) || []) : [];
      if (activeRanges.length > 0) {
        registry.set('pi-search-active', new HighlightCtor(...activeRanges));
      } else {
        registry.delete('pi-search-active');
      }
    } catch {
      // Ignore unsupported highlight registry errors
    }
  }

  clearSearch() {
    for (const article of this.searchMatches) {
      article.removeAttribute?.('data-search-match');
      article.removeAttribute?.('data-search-active');
      if (article.dataset) {
        delete article.dataset.searchMatch;
        delete article.dataset.searchActive;
      }
    }
    for (const child of this.viewport.children || []) {
      if (child.nodeType !== 1) continue;
      if (child.dataset?.searchMatch !== undefined || child.dataset?.searchActive !== undefined) {
        child.removeAttribute?.('data-search-match');
        child.removeAttribute?.('data-search-active');
        delete child.dataset.searchMatch;
        delete child.dataset.searchActive;
      }
    }
    this.searchMatches = [];
    this.searchMatchRanges.clear();
    this.searchActiveIndex = -1;
    this.searchQuery = '';
    const registry = globalThis.CSS?.highlights;
    if (registry) {
      try {
        registry.delete('pi-search-match');
        registry.delete('pi-search-active');
      } catch {
        // Ignore highlight cleanup errors
      }
    }
  }

  searchMessages(query) {
    this.clearSearch();
    const needle = String(query ?? '').trim().toLowerCase();
    if (!needle) {
      return { total: 0, current: 0 };
    }
    this.searchQuery = needle;
    const canHighlight = Boolean(globalThis.CSS?.highlights && typeof document?.createRange === 'function');
    for (const child of this.viewport.children || []) {
      if (child.nodeType !== 1) continue;
      const classes = String(child.className || '').split(/\s+/);
      if (!classes.includes('aui-user-message') && !classes.includes('aui-assistant-message')) continue;
      const contentEl = child.querySelector('.aui-user-message-content') || child.querySelector('.aui-assistant-content');
      if (!contentEl) continue;
      if (getElementText(contentEl).toLowerCase().includes(needle)) {
        child.setAttribute('data-search-match', 'true');
        this.searchMatches.push(child);
        if (canHighlight) {
          this.searchMatchRanges.set(child, collectSearchTextRanges(contentEl, needle));
        }
      }
    }
    if (this.searchMatches.length === 0) {
      return { total: 0, current: 0 };
    }
    this.searchActiveIndex = 0;
    const active = this.searchMatches[0];
    active.setAttribute('data-search-active', 'true');
    this.syncSearchHighlights();
    active.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    return { total: this.searchMatches.length, current: 1 };
  }

  stepSearchMatch(delta = 1) {
    const len = this.searchMatches.length;
    if (len === 0) {
      return { total: 0, current: 0 };
    }
    const prev = this.searchMatches[this.searchActiveIndex];
    if (prev) {
      prev.removeAttribute?.('data-search-active');
      if (prev.dataset) delete prev.dataset.searchActive;
    }
    const step = Number(delta) || 0;
    this.searchActiveIndex = ((this.searchActiveIndex + step) % len + len) % len;
    const next = this.searchMatches[this.searchActiveIndex];
    next.setAttribute('data-search-active', 'true');
    this.syncSearchHighlights();
    next.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    return { total: len, current: this.searchActiveIndex + 1 };
  }

  createPreviewableImage(src, alt, buttonLabel, meta = null) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aui-message-image-btn';
    btn.setAttribute('aria-label', buttonLabel);
    btn.setAttribute('title', '点击查看大图 · 拖拽到画布 · 右键更多操作');

    const el = document.createElement('img');
    el.alt = alt;
    el.className = 'aui-message-image';
    el.src = src;
    el.draggable = false;

    const preventNativeDrag = event => event.preventDefault?.();
    btn.addEventListener('dragstart', preventNativeDrag);
    el.addEventListener('dragstart', preventNativeDrag);

    let dragState = null;
    let suppressNextClick = false;
    const clearDrag = () => { dragState = null; };
    btn.addEventListener('pointerdown', event => {
      if (!event?.isTrusted || event.button !== 0) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX ?? 0,
        startY: event.clientY ?? 0,
      };
    });
    btn.addEventListener('pointermove', event => {
      if (!dragState) return;
      if (event.pointerId !== undefined && dragState.pointerId !== undefined && event.pointerId !== dragState.pointerId) {
        return;
      }
      if (event.buttons !== undefined && (event.buttons & 1) === 0) {
        clearDrag();
        return;
      }
      const dx = (event.clientX ?? 0) - dragState.startX;
      const dy = (event.clientY ?? 0) - dragState.startY;
      if (Math.hypot(dx, dy) >= 6) {
        clearDrag();
        suppressNextClick = true;
        if (meta && this.onImageDragStart) {
          this.onImageDragStart(meta);
        }
      }
    });
    btn.addEventListener('pointerup', clearDrag);
    btn.addEventListener('pointercancel', clearDrag);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', clearDrag);
    }

    btn.append(el);
    btn.addEventListener('click', () => {
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      this.openImagePreview(src, alt, meta);
    });
    btn.addEventListener('contextmenu', event => {
      if (this.onImageContextMenu) {
        this.onImageContextMenu(event, { src, alt, ...(meta || {}) });
      }
    });
    return btn;
  }

  beginBatch() {
    this.batchDepth += 1;
  }

  endBatch() {
    if (this.batchDepth <= 0) return;
    this.batchDepth -= 1;
    if (this.batchDepth === 0) {
      for (const execution of this.dirtyExecutions) this.refreshExecution(execution);
      this.dirtyExecutions.clear();
      this.scrollToBottom(true);
    }
  }

  updateScrollButton() {
    if (this.batchDepth > 0) return;
    if (!this.scrollButton) return;
    const hasOverflow = this.viewport.scrollHeight - this.viewport.clientHeight > BOTTOM_THRESHOLD_PX;
    this.scrollButton.hidden = !hasOverflow || this.pinnedToBottom;
  }

  scrollToBottom(force = false) {
    if (force) {
      this.pinnedToBottom = true;
      this.disclosurePaused = false;
    }
    if (this.batchDepth > 0) return;
    if (this.pinnedToBottom) {
      this.viewport.scrollTop = this.viewport.scrollHeight;
    }
    this.updateScrollButton();
  }

  createBlobUrlFromBase64(base64, mimeType = 'image/png') {
    const url = base64ToBlobUrl(base64, mimeType);
    this.blobUrls.add(url);
    return url;
  }

  renderMarkdownInto(container, text, extraOptions = {}) {
    const mdOptions = {
      onOpenFullscreen: payload => this.openContentPreview(payload),
      ...extraOptions,
    };
    if (this.onCopy) mdOptions.onCopy = this.onCopy;
    if (this.onRevealNode) mdOptions.onRevealNode = this.onRevealNode;
    if (this.onOpenExternalUrl) mdOptions.onOpenExternalUrl = this.onOpenExternalUrl;
    if (this.onExportText) mdOptions.onExportText = this.onExportText;
    renderSafeMarkdown(container, text, mdOptions);
  }

  scheduleMarkdownRender(entry) {
    if (!entry) return;
    this.pendingMarkdownEntries.add(entry);
    if (typeof requestAnimationFrame !== 'function') {
      this.flushMarkdown();
      return;
    }
    if (this.markdownRafId !== null) return;
    this.markdownRafId = requestAnimationFrame(() => {
      this.markdownRafId = null;
      this.flushMarkdown();
    });
  }

  flushMarkdown() {
    if (this.markdownRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.markdownRafId);
      }
      this.markdownRafId = null;
    }
    if (this.pendingMarkdownEntries.size === 0) return;
    const entries = [...this.pendingMarkdownEntries];
    this.pendingMarkdownEntries.clear();
    for (const entry of entries) {
      if (!this.assistantEntries.has(entry.key)) continue;
      this.renderMarkdownInto(entry.content, entry.text);
    }
    this.scrollToBottom();
  }

  executionKey(userTurnIndex, turnId) {
    if (this.hasForkTarget(userTurnIndex)) return `user:${userTurnIndex}`;
    if (turnId !== null && turnId !== undefined) return `turn:${turnId}`;
    return null;
  }

  getExecution(key, historical = false) {
    let execution = key ? this.executions.get(key) : null;
    if (!execution) {
      const id = `pi-execution-${++this.nextExecutionId}`;
      execution = new ExecutionTimeline(document, {
        id, historical, createStepIcon: createStepStatusIcon,
        onToggle: change => {
          this.pinnedToBottom = false;
          this.disclosurePaused = true;
          change();
          this.updateScrollButton();
        },
      });
      this.executions.set(key ?? id, execution);
    }
    return execution;
  }

  beginExecutionRequest(userTurnIndex) {
    this.activateExecution(this.getExecution(this.executionKey(userTurnIndex)));
  }

  activateExecution(execution) {
    const prior = this.activeExecution;
    if (prior && prior !== execution && prior.phase === 'running') {
      prior.suspended = true;
      this.refreshExecution(prior);
    }
    this.activeExecution = execution;
    execution.suspended = false;
    if (this.pendingExecutionSteps !== null) {
      execution.setSteps(this.pendingExecutionSteps);
      this.pendingExecutionSteps = null;
    }
  }

  discardPendingExecutionSteps() {
    this.pendingExecutionSteps = null;
  }

  setExecutionSteps(steps, allowPending = false) {
    const execution = this.activeExecution;
    if (!execution || execution.phase !== 'running') {
      if (allowPending) this.pendingExecutionSteps = steps;
      return;
    }
    execution.setSteps(steps);
    this.withViewportAnchor(() => {
      if (steps.length && execution.latestEntry) this.anchorExecution(execution, execution.latestEntry, true);
      this.refreshExecution(execution);
    });
    this.scrollToBottom();
  }

  bindAssistantExecution(entry, { turnId = null, execution: mode } = entry.executionOptions) {
    const historical = mode === 'history';
    const key = this.executionKey(entry.userTurnIndex, turnId);
    const active = historical ? this.historicalExecution
      : this.activeExecution?.phase === 'running' ? this.activeExecution : null;
    const execution = entry.execution ?? (key || !active ? this.getExecution(key, historical) : active);
    entry.execution = execution;
    execution.latestEntry = entry;
    if (historical) this.historicalExecution = execution;
    if (mode === 'live' && execution.phase === 'running' && !execution.suspended) {
      this.activateExecution(execution);
      execution.waiting = true;
      const solid = execution.steps.length > 0 || [...execution.tools.values()].some(tool => !tool.li.hidden);
      this.anchorExecution(execution, entry, solid);
      this.refreshExecution(execution);
    }
    return execution;
  }

  anchorExecution(execution, entry, solid) {
    if (execution.anchor && (execution.solidAnchor || (!solid && execution.anchor === entry))) return;
    const old = execution.anchor;
    execution.anchor = entry;
    execution.solidAnchor = solid;
    if (old !== entry) {
      if (old) old.anchoredExecution = null;
      entry.anchoredExecution = execution;
      const before = entry.text.trim() ? entry.questionSlot : entry.content;
      if (entry.article.insertBefore) entry.article.insertBefore(execution.root, before);
      else entry.article.append(execution.root);
      if (old) this.syncAssistantVisibility(old);
    } else if (solid && entry.text.trim()) {
      entry.article.insertBefore?.(execution.root, entry.questionSlot);
    }
  }

  syncAssistantVisibility(entry) {
    entry.content.hidden = !entry.text.trim();
    const hasReply = !entry.content.hidden || !entry.imagesWrap.hidden || !entry.resultsSlot.hidden || !entry.questionSlot.hidden;
    const execution = entry.anchoredExecution;
    entry.article.hidden = !hasReply && (!execution || execution.root.hidden);
    const hasRetry = execution && ['failed', 'interrupted', 'aborted'].includes(execution.phase);
    entry.actionsBar.hidden = (!hasReply && !hasRetry) || entry.isIntermediate || entry.article.dataset.streaming === 'true';
  }

  refreshExecution(execution) {
    if (this.batchDepth > 0) {
      this.dirtyExecutions.add(execution);
      return;
    }
    execution.render();
    if (execution.anchor) this.syncAssistantVisibility(execution.anchor);
  }

  withViewportAnchor(change) {
    if (this.pinnedToBottom || this.batchDepth > 0 || !this.viewport.getBoundingClientRect) return change();
    const top = this.viewport.getBoundingClientRect().top;
    const anchor = [...this.viewport.children].find(el => !el.hidden && el.getBoundingClientRect().bottom > top);
    const before = anchor?.getBoundingClientRect().top;
    const result = change();
    if (anchor && !anchor.hidden) this.viewport.scrollTop += anchor.getBoundingClientRect().top - before;
    return result;
  }

  finishHistoricalExecutions() {
    for (const execution of this.executions.values()) {
      if (execution.historical) this.finishExecution(execution);
    }
    this.historicalExecution = null;
  }

  recordReasoning(entry, execution) {
    const text = truncateSafeText(entry.thinking, MAX_REASONING_CHARS);
    if (!text) return;
    if (!entry.reasoningRecord) {
      entry.reasoningRecord = document.createElement('pre');
      entry.reasoningRecord.className = 'aui-execution-thought';
      execution.reasoning.append(entry.reasoningRecord);
      execution.hasRecords = true;
    }
    entry.reasoningRecord.textContent = text;
  }

  recordExecutionError(execution, message) {
    if (!message) return;
    if (!execution.errorRecord) {
      execution.errorRecord = document.createElement('pre');
      execution.errorRecord.className = 'aui-execution-error-detail';
      execution.reasoning.append(execution.errorRecord);
      execution.hasRecords = true;
    }
    execution.errorRecord.textContent = truncateSafeText(message, MAX_TOOL_DETAIL_CHARS);
  }

  createActionButton(action, { title, ariaLabel, icon }) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aui-message-action-btn';
    btn.setAttribute('data-action', action);
    btn.setAttribute('aria-label', ariaLabel || title);
    btn.setAttribute('title', title);
    if (icon) btn.replaceChildren(icon);
    return btn;
  }

  bindCopyFeedback(btn, getText, idleSpec) {
    let timer = null;
    const isIconMode = typeof idleSpec === 'object' && idleSpec !== null;
    btn.addEventListener('click', () => {
      if (!this.onCopy) return;
      const text = String(getText() ?? '');
      if (!text) return;
      Promise.resolve(this.onCopy(text))
        .then(ok => {
          if (!ok) return;
          if (timer !== null) {
            clearTimeout(timer);
            this.feedbackTimers.delete(timer);
          }
          if (isIconMode) {
            btn.replaceChildren(idleSpec.createCopiedIcon());
            btn.setAttribute('title', idleSpec.copiedTitle || '已复制');
          } else {
            btn.textContent = '已复制';
          }
          btn.dataset.copied = 'true';
          timer = setTimeout(() => {
            this.feedbackTimers.delete(timer);
            timer = null;
            if (isIconMode) {
              btn.replaceChildren(idleSpec.createIdleIcon());
              btn.setAttribute('title', idleSpec.idleTitle);
            } else {
              btn.textContent = idleSpec;
            }
            btn.dataset.copied = 'false';
          }, COPY_FEEDBACK_MS);
          this.feedbackTimers.add(timer);
        })
        .catch(() => {});
    });
  }

  registerAssistantForTurn(entry) {
    if (!entry || !this.hasForkTarget(entry.userTurnIndex)) return;
    let list = this.turnAssistants.get(entry.userTurnIndex);
    if (!list) {
      list = [];
      this.turnAssistants.set(entry.userTurnIndex, list);
    }
    if (!list.includes(entry)) {
      list.push(entry);
    }
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const intermediate = i < list.length - 1;
      item.isIntermediate = intermediate;
      item.article.dataset.intermediate = intermediate ? 'true' : 'false';
      if (intermediate) {
        item.actionsBar.hidden = true;
      } else {
        this.syncAssistantVisibility(item);
      }
    }
  }

  markLastAssistant(entry) {
    if (this.lastAssistantEntry) this.lastAssistantEntry.article.dataset.lastAssistant = 'false';
    this.lastAssistantEntry = entry;
    entry.article.dataset.lastAssistant = 'true';
  }

  hasForkTarget(userTurnIndex) {
    return typeof userTurnIndex === 'number' && Number.isInteger(userTurnIndex) && userTurnIndex >= 0;
  }

  setActionsDisabled(disabled) {
    this.actionsDisabled = Boolean(disabled);
    for (const entry of this.assistantEntries.values()) {
      const noTarget = !this.hasForkTarget(entry.userTurnIndex);
      if (entry.regenBtn) {
        entry.regenBtn.disabled = this.actionsDisabled || noTarget;
      }
      if (entry.forkSessionBtn) {
        entry.forkSessionBtn.disabled = this.actionsDisabled || noTarget;
      }
    }
    for (const rec of this.userEntries) {
      if (rec.editBtn) {
        rec.editBtn.disabled = this.actionsDisabled || !this.hasForkTarget(rec.userTurnIndex);
      }
      if (rec.branchPager) {
        rec.branchPager.syncDisabled();
      }
      if (rec.editor) {
        const hasText = Boolean(rec.editor.textarea.value.trim());
        rec.editor.saveBtn.disabled = this.actionsDisabled || rec.editor.submitting || !hasText;
      }
    }
  }

  openUserEditor(record) {
    if (this.actionsDisabled || !this.hasForkTarget(record.userTurnIndex) || record.editor) return;
    record.article.dataset.editing = 'true';
    if (record.bubble) record.bubble.hidden = true;
    if (record.footerRow) record.footerRow.hidden = true;
    record.actionsBar.hidden = true;

    const box = document.createElement('div');
    box.className = 'aui-user-edit-box';

    const textarea = document.createElement('textarea');
    textarea.className = 'aui-user-edit-input';
    textarea.value = record.text;
    textarea.rows = 2;
    textarea.setAttribute('aria-label', '编辑消息内容');

    const controls = document.createElement('div');
    controls.className = 'aui-user-edit-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'aui-user-edit-cancel';
    cancelBtn.textContent = '取消';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'aui-user-edit-save';
    saveBtn.textContent = '保存并重发';

    const editor = { box, textarea, saveBtn, cancelBtn, submitting: false };
    record.editor = editor;

    const syncSaveState = () => {
      saveBtn.disabled = this.actionsDisabled || editor.submitting || !textarea.value.trim();
    };
    const closeEditor = () => {
      if (record.editor !== editor) return;
      record.editor = null;
      box.remove();
      record.article.dataset.editing = 'false';
      if (record.bubble) record.bubble.hidden = false;
      if (record.footerRow) record.footerRow.hidden = false;
      record.actionsBar.hidden = false;
    };
    const setSubmitting = active => {
      editor.submitting = Boolean(active);
      textarea.disabled = editor.submitting;
      cancelBtn.disabled = editor.submitting;
      syncSaveState();
    };
    const submitEdit = () => {
      const newText = textarea.value.trim();
      if (!newText || this.actionsDisabled || editor.submitting) return;
      setSubmitting(true);
      if (this.onEditAndResend) {
        this.onEditAndResend({
          userTurnIndex: record.userTurnIndex,
          originalText: record.text,
          newText,
          closeEditor,
          setSubmitting,
        });
      }
    };

    textarea.addEventListener('input', syncSaveState);
    textarea.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault?.();
        closeEditor();
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
        event.preventDefault?.();
        submitEdit();
      }
    });
    cancelBtn.addEventListener('click', closeEditor);
    saveBtn.addEventListener('click', submitEdit);

    syncSaveState();
    controls.append(cancelBtn, saveBtn);
    box.append(textarea, controls);
    record.article.append(box);
    textarea.focus?.();
    textarea.setSelectionRange?.(textarea.value.length, textarea.value.length);
  }

  renderUserBubbleContent(bubble, rawText) {
    USER_NODE_MENTION_RE.lastIndex = 0;
    const nodes = [];
    let lastIndex = 0;
    let matched = false;
    let match;
    while ((match = USER_NODE_MENTION_RE.exec(rawText)) !== null) {
      const label = String(match[1] ?? '').trim();
      const nodeId = normalizeFigmaNodeId(match[2]);
      if (!nodeId) continue;
      matched = true;
      if (match.index > lastIndex) {
        nodes.push(document.createTextNode(rawText.slice(lastIndex, match.index)));
      }
      nodes.push(createNodePillNode(label, { nodeId }, { onRevealNode: this.onRevealNode }));
      lastIndex = match.index + match[0].length;
    }
    if (!matched) {
      bubble.textContent = rawText;
      return;
    }
    if (lastIndex < rawText.length) {
      nodes.push(document.createTextNode(rawText.slice(lastIndex)));
    }
    bubble.append(...nodes);
  }

  appendUserMessage({ text = '', images = [], files = [], nodePills = [], userTurnIndex = null, branch = null }) {
    const rawText = String(text ?? '');
    const article = document.createElement('article');
    article.className = 'aui-user-message';
    article.dataset.editing = 'false';
    article.setAttribute('aria-label', '用户消息');

    if (images.length > 0) {
      const gallery = document.createElement('div');
      gallery.className = 'aui-user-attachments';
      for (const img of images) {
        const url = this.createBlobUrlFromBase64(img.data, img.mimeType || 'image/png');
        gallery.append(this.createPreviewableImage(url, '已发送参考图', '放大预览参考图', { base64: img.data }));
      }
      article.append(gallery);
    }

    if (files.length > 0) {
      const list = document.createElement('div');
      list.className = 'aui-user-files';
      for (const file of files) {
        const pill = document.createElement('span');
        pill.className = 'aui-user-file-pill';
        const badge = document.createElement('span');
        badge.className = 'aui-user-file-badge';
        const ext = (file.ext || String(file.name || '').split('.').pop() || '文件').toUpperCase().slice(0, 6);
        badge.textContent = ext;
        const meta = document.createElement('span');
        meta.className = 'aui-user-file-meta';
        const nameEl = document.createElement('span');
        nameEl.className = 'aui-user-file-name';
        nameEl.textContent = String(file.name || '附件');
        nameEl.title = nameEl.textContent;
        meta.append(nameEl);
        if (Number.isFinite(file.size) && file.size > 0) {
          const sizeEl = document.createElement('span');
          sizeEl.className = 'aui-user-file-size';
          sizeEl.textContent = file.size < 1024
            ? `${file.size} B`
            : file.size < 1024 * 1024
              ? `${(file.size / 1024).toFixed(file.size >= 100 * 1024 ? 0 : 1)} KB`
              : `${(file.size / (1024 * 1024)).toFixed(1)} MB`;
          meta.append(sizeEl);
        }
        pill.append(badge, meta);
        list.append(pill);
      }
      article.append(list);
    }

    let bubble = null;
    const pills = [];
    for (const node of nodePills) {
      const nodeId = normalizeFigmaNodeId(node?.nodeId);
      if (nodeId) pills.push(createNodePillNode(node.label, { nodeId, fileKey: node.fileKey }, { onRevealNode: this.onRevealNode }));
    }
    if (rawText.length > 0 || pills.length > 0) {
      bubble = document.createElement('div');
      bubble.className = 'aui-user-message-content';
      this.renderUserBubbleContent(bubble, rawText);
      if (pills.length > 0) {
        const list = document.createElement('div');
        list.className = 'aui-user-node-pills';
        list.setAttribute('aria-label', '随消息发送的图层');
        list.append(...pills);
        bubble.append(list);
      }
      article.append(bubble);
    }

    const footerRow = document.createElement('div');
    footerRow.className = 'aui-user-footer';

    let branchPager = null;
    if (branch && typeof branch.total === 'number' && branch.total > 1 && Array.isArray(branch.siblingLeafIds)) {
      const total = Math.max(2, Math.floor(branch.total));
      const zeroIdx = Math.max(0, Math.min(total - 1, (Number(branch.index) || 1) - 1));
      const siblingLeafIds = branch.siblingLeafIds;
      const pagerEl = document.createElement('div');
      pagerEl.className = 'aui-branch-pager';
      pagerEl.setAttribute('aria-label', '对话分支切换');

      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'aui-branch-btn aui-branch-prev';
      prevBtn.setAttribute('data-action', 'branch-prev');
      prevBtn.setAttribute('aria-label', '上一分支');
      prevBtn.setAttribute('title', '上一分支');
      prevBtn.replaceChildren(createChevronLeftIcon());

      const labelEl = document.createElement('span');
      labelEl.className = 'aui-branch-indicator';
      labelEl.textContent = `${zeroIdx + 1} / ${total}`;

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'aui-branch-btn aui-branch-next';
      nextBtn.setAttribute('data-action', 'branch-next');
      nextBtn.setAttribute('aria-label', '下一分支');
      nextBtn.setAttribute('title', '下一分支');
      nextBtn.replaceChildren(createChevronRightIcon());

      const syncDisabled = () => {
        prevBtn.disabled = this.actionsDisabled || zeroIdx <= 0 || !siblingLeafIds[zeroIdx - 1];
        nextBtn.disabled = this.actionsDisabled || zeroIdx >= total - 1 || !siblingLeafIds[zeroIdx + 1];
      };
      syncDisabled();

      prevBtn.addEventListener('click', () => {
        const targetIdx = zeroIdx - 1;
        const targetLeafId = siblingLeafIds[targetIdx];
        if (this.actionsDisabled || targetIdx < 0 || !targetLeafId) return;
        this.onSwitchBranch?.({ userTurnIndex, targetLeafId, nextIndex: targetIdx + 1, direction: 'prev' });
      });
      nextBtn.addEventListener('click', () => {
        const targetIdx = zeroIdx + 1;
        const targetLeafId = siblingLeafIds[targetIdx];
        if (this.actionsDisabled || targetIdx >= total || !targetLeafId) return;
        this.onSwitchBranch?.({ userTurnIndex, targetLeafId, nextIndex: targetIdx + 1, direction: 'next' });
      });

      pagerEl.append(prevBtn, labelEl, nextBtn);
      footerRow.append(pagerEl);
      article.dataset.hasBranches = 'true';
      branchPager = { el: pagerEl, prevBtn, nextBtn, labelEl, syncDisabled };
    }

    const actionsBar = document.createElement('div');
    actionsBar.className = 'aui-message-actions aui-user-actions';
    actionsBar.setAttribute('aria-label', '用户消息操作');

    const copyBtn = this.createActionButton('copy-user', {
      title: '复制',
      ariaLabel: '复制',
      icon: createCopyIcon(),
    });
    copyBtn.disabled = !rawText;
    const editBtn = this.createActionButton('edit-user', {
      title: '编辑并重发',
      ariaLabel: '编辑并重发',
      icon: createEditIcon(),
    });
    editBtn.disabled = this.actionsDisabled || !this.hasForkTarget(userTurnIndex);
    actionsBar.append(copyBtn, editBtn);
    footerRow.append(actionsBar);
    article.append(footerRow);

    const record = {
      article,
      bubble,
      footerRow,
      actionsBar,
      branchPager,
      copyBtn,
      editBtn,
      text: rawText,
      userTurnIndex,
      editor: null,
    };
    this.bindCopyFeedback(copyBtn, () => record.text, {
      createIdleIcon: createCopyIcon,
      createCopiedIcon: createCheckIcon,
      idleTitle: '复制',
      copiedTitle: '已复制',
    });
    editBtn.addEventListener('click', () => this.openUserEditor(record));
    this.userEntries.add(record);

    this.viewport.append(article);
    this.scrollToBottom(true);
    return article;
  }

  ensureAssistantMessage(messageId, options = {}) {
    const key = String(messageId);
    const existing = this.assistantEntries.get(key);
    if (existing) {
      if (this.hasForkTarget(options.userTurnIndex)) {
        existing.userTurnIndex = options.userTurnIndex;
        if (existing.regenBtn) {
          existing.regenBtn.disabled = this.actionsDisabled;
        }
        if (existing.forkSessionBtn) {
          existing.forkSessionBtn.disabled = this.actionsDisabled;
        }
        this.registerAssistantForTurn(existing);
      }
      if (options.execution) existing.executionOptions = options;
      if (options.execution === 'live') this.bindAssistantExecution(existing);
      return existing;
    }

    const article = document.createElement('article');
    article.className = 'aui-assistant-message';
    article.dataset.messageId = key;
    article.dataset.streaming = 'true';
    article.setAttribute('aria-label', 'Pi 回复');

    const content = document.createElement('div');
    content.className = 'aui-assistant-content';

    const questionSlot = document.createElement('div');
    questionSlot.className = 'aui-assistant-questions';
    questionSlot.hidden = true;

    const imagesWrap = document.createElement('div');
    imagesWrap.className = 'aui-assistant-images';
    imagesWrap.hidden = true;

    const resultsSlot = document.createElement('div');
    resultsSlot.className = 'aui-assistant-results';
    resultsSlot.hidden = true;

    const streamingIndicator = document.createElement('span');
    streamingIndicator.className = 'aui-streaming-indicator';
    streamingIndicator.textContent = '●';
    streamingIndicator.setAttribute('aria-label', '正在生成');
    streamingIndicator.hidden = true;

    const actionsBar = document.createElement('div');
    actionsBar.className = 'aui-message-actions aui-assistant-actions';
    actionsBar.setAttribute('aria-label', '回复操作');
    actionsBar.hidden = true;
    const copyFullBtn = this.createActionButton('copy-assistant', {
      title: '复制全文',
      ariaLabel: '复制全文',
      icon: createCopyIcon(),
    });
    const regenBtn = this.createActionButton('regenerate', {
      title: '重新生成',
      ariaLabel: '重新生成',
      icon: createRegenerateIcon(),
    });
    const forkSessionBtn = this.createActionButton('fork-session', {
      title: '另存为新会话',
      ariaLabel: '另存为新会话',
      icon: createForkSessionIcon(),
    });
    const userTurnIndex = this.hasForkTarget(options.userTurnIndex) ? options.userTurnIndex : null;
    regenBtn.disabled = this.actionsDisabled || !this.hasForkTarget(userTurnIndex);
    forkSessionBtn.disabled = this.actionsDisabled || !this.hasForkTarget(userTurnIndex);
    actionsBar.append(copyFullBtn, regenBtn, forkSessionBtn);

    article.hidden = true;
    article.append(content, questionSlot, imagesWrap, resultsSlot, streamingIndicator, actionsBar);
    this.viewport.append(article);

    const entry = {
      key,
      article,
      questionSlot,
      execution: null,
      executionOptions: options,
      anchoredExecution: null,
      reasoningRecord: null,
      content,
      imagesWrap,
      resultsSlot,
      streamingIndicator,
      actionsBar,
      copyFullBtn,
      regenBtn,
      forkSessionBtn,
      userTurnIndex,
      isIntermediate: false,
      text: '',
      thinking: '',
    };
    this.bindCopyFeedback(copyFullBtn, () => entry.text, {
      createIdleIcon: createCopyIcon,
      createCopiedIcon: createCheckIcon,
      idleTitle: '复制全文',
      copiedTitle: '已复制',
    });
    regenBtn.addEventListener('click', () => {
      if (this.actionsDisabled || !this.hasForkTarget(entry.userTurnIndex)) return;
      this.onRegenerateMessage?.({
        userTurnIndex: entry.userTurnIndex,
        messageId: entry.key,
      });
    });
    forkSessionBtn.addEventListener('click', () => {
      if (this.actionsDisabled || !this.hasForkTarget(entry.userTurnIndex)) return;
      this.onForkToNewSession?.({
        userTurnIndex: entry.userTurnIndex,
        messageId: entry.key,
      });
    });
    this.assistantEntries.set(key, entry);
    if (options.execution === 'live') this.bindAssistantExecution(entry);
    this.registerAssistantForTurn(entry);
    this.markLastAssistant(entry);
    this.scrollToBottom();
    return entry;
  }

  appendAssistantTextDelta(messageId, delta) {
    const entry = this.ensureAssistantMessage(messageId);
    entry.text += delta;
    entry.streamingIndicator.hidden = !entry.text.trim();
    const execution = entry.execution;
    if (execution && !execution.solidAnchor && execution.anchor === entry) {
      execution.waiting = false;
      this.refreshExecution(execution);
    }
    this.syncAssistantVisibility(entry);
    this.scheduleMarkdownRender(entry);
  }

  appendAssistantThinkingDelta(messageId, delta) {
    const entry = this.ensureAssistantMessage(messageId);
    const execution = entry.execution ?? this.bindAssistantExecution(entry);
    entry.thinking += delta;
    this.recordReasoning(entry, execution);
    if (!execution.solidAnchor && !entry.text.trim()) {
      execution.waiting = true;
      this.anchorExecution(execution, entry, false);
      this.refreshExecution(execution);
      this.scrollToBottom();
    }
  }

  syncToolDisclosure(tool) {
    const hasPayload = tool.hasArgs || tool.hasDetail;
    tool.detailToggle.hidden = !hasPayload;
    tool.detailToggle.setAttribute('aria-expanded', String(tool.detailExpanded));
    tool.detailToggle.textContent = tool.detailExpanded ? '收起明细' : '明细';
    tool.argsBox.hidden = !(tool.detailExpanded && tool.hasArgs);
    tool.output.hidden = !(tool.detailExpanded && tool.hasDetail);
  }

  upsertToolEvent(messageId, { id, name, status, args, detail, durationMs, isError, stage, stageStatus, newCall = false }) {
    const toolKey = id == null || String(id).trim() === '' ? null : String(id);
    const entry = messageId == null ? null : this.ensureAssistantMessage(messageId);
    const prior = toolKey === null ? null : this.toolExecutions.get(toolKey);
    // Pi can attribute a late tool result to the latest assistant message
    const receipt = status === '完成' || status === '失败';
    const historical = entry?.executionOptions.execution === 'history';
    const execution = (!historical && !newCall && !prior?.historical ? prior : null) ?? entry?.execution
      ?? (entry ? this.bindAssistantExecution(entry) : this.activeExecution);
    if (!execution) return;
    if (!this.activeExecution && !execution.historical && execution.phase === 'running') this.activateExecution(execution);
    if (toolKey !== null) this.toolExecutions.set(toolKey, execution);
    let tool = toolKey === null ? null : execution.tools.get(toolKey);
    if (!tool) {
      const li = document.createElement('li');
      li.className = 'aui-tool-item';
      const title = document.createElement('div');
      title.className = 'aui-tool-title';
      const titleText = document.createElement('span');
      titleText.className = 'aui-tool-title-text';
      const nodePills = document.createElement('span');
      nodePills.className = 'aui-tool-node-pills';
      nodePills.hidden = true;
      const detailToggle = document.createElement('button');
      detailToggle.type = 'button';
      detailToggle.className = 'aui-tool-detail-toggle';
      detailToggle.setAttribute('aria-expanded', 'false');
      detailToggle.textContent = '明细';
      detailToggle.hidden = true;
      title.append(titleText, nodePills, detailToggle);
      const argsBox = document.createElement('pre');
      argsBox.className = 'aui-tool-args';
      argsBox.hidden = true;
      const output = document.createElement('pre');
      output.className = 'aui-tool-detail';
      output.hidden = true;
      li.append(title, argsBox, output);
      tool = {
        li,
        title,
        titleText,
        nodePills,
        nodeIdsKey: '',
        detailToggle,
        argsBox,
        output,
        name: name || '工具',
        category: classifyToolCategory(name || '工具'),
        status: status || '运行中',
        isError: false,
        hasArgs: false,
        hasDetail: false,
        detailExpanded: false,
        terminal: false,
        control: false,
        durationMs: null,
      };
      detailToggle.addEventListener('click', event => {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        tool.detailExpanded = !tool.detailExpanded;
        this.syncToolDisclosure(tool);
      });
      execution.tools.set(toolKey ?? Symbol(), tool);
    }

    const acceptPayload = mergeToolProgress(tool, { name, status, isError, durationMs });
    tool.category = classifyToolCategory(tool.name);
    tool.control = normalizeToolKey(tool.name) === 'update_steps';
    tool.li.hidden = tool.control && !tool.isError;
    if (!tool.li.hidden) {
      if (!tool.li.parentNode) execution.toolList.append(tool.li);
      execution.hasRecords = true;
    }
    if (!tool.control || tool.isError) {
      execution.markActivity();
      const anchor = entry?.execution === execution ? entry : execution.latestEntry;
      if (anchor) this.anchorExecution(execution, anchor, true);
    }
    if (tool.control && execution.historical && !tool.isError && receipt) {
      const steps = readRecordedSteps(args);
      if (steps !== null) {
        execution.setSteps(steps);
        if (steps.length && entry) this.anchorExecution(execution, entry, true);
      }
    }
    if (acceptPayload && isToolPending(tool)) tool.action = formatToolFocusAction(tool.name, stageStatus, stage);
    this.renderToolTitle(tool, execution);

    const extractedNodeIds = acceptPayload || !tool.hasArgs ? extractToolNodeIds(args) : [];
    if (extractedNodeIds.length > 0) {
      const nextKey = extractedNodeIds.join(',');
      if (nextKey !== tool.nodeIdsKey) {
        tool.nodeIdsKey = nextKey;
        const buttons = extractedNodeIds.map(nodeId => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'pi-node-pill';
          btn.setAttribute('data-node-id', nodeId);
          btn.textContent = nodeId;
          btn.setAttribute('title', `在画布中定位：${nodeId}`);
          btn.addEventListener('click', event => {
            event?.preventDefault?.();
            event?.stopPropagation?.();
            this.onRevealNode?.({ nodeId, fileKey: null, label: nodeId });
          });
          return btn;
        });
        tool.nodePills.replaceChildren(...buttons);
        tool.nodePills.hidden = false;
      }
    }

    if ((acceptPayload || !tool.hasArgs) && typeof args === 'string' && args.trim()) {
      tool.argsBox.textContent = `参数：${truncateSafeText(args, MAX_TOOL_ARGS_CHARS)}`;
      tool.hasArgs = true;
    }
    if (acceptPayload && typeof detail === 'string' && detail.trim()) {
      tool.output.textContent = truncateSafeText(detail, MAX_TOOL_DETAIL_CHARS);
      tool.hasDetail = true;
    }

    this.syncToolDisclosure(tool);
    this.refreshExecution(execution);
    this.scrollToBottom();
  }

  renderToolTitle(tool, execution) {
    const duration = formatDuration(tool.durationMs);
    const status = execution.phase !== 'running' && isToolPending(tool) ? '未完成' : tool.status;
    tool.titleText.textContent = [formatToolLabel(tool.name), status, duration].filter(Boolean).join(' · ');
    tool.li.dataset.error = String(tool.isError);
  }

  renderQuestionCard(dialogId, payload = {}, { messageId = null } = {}) {
    const id = String(dialogId ?? '').trim();
    if (!id) return null;
    if (this.questionCards.has(id)) {
      return this.questionCards.get(id).card;
    }

    const kind = payload?.kind === 'confirm_destructive' ? 'confirm_destructive' : 'ask_question';
    const card = document.createElement('section');
    card.className = 'pi-question-card';
    card.setAttribute('data-dialog-id', id);
    card.setAttribute('data-kind', kind);
    card.setAttribute('data-state', 'open');
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', kind === 'confirm_destructive' ? '危险操作确认' : '需要你确认');

    const header = document.createElement('div');
    header.className = 'pi-question-header';
    const titleEl = document.createElement('span');
    titleEl.className = 'pi-question-title';
    if (kind === 'confirm_destructive') {
      const fallbackTitle = payload?.tool
        ? `危险操作确认 · ${formatToolLabel(payload.tool)}`
        : '危险操作确认';
      titleEl.textContent = stripTrailingPeriod(payload?.title) || fallbackTitle;
    } else {
      titleEl.textContent = stripTrailingPeriod(payload?.title) || '请确认以下问题';
    }
    header.append(titleEl);

    const body = document.createElement('div');
    body.className = 'pi-question-body';
    const actions = document.createElement('div');
    actions.className = 'pi-question-actions';
    const resultEl = document.createElement('div');
    resultEl.className = 'pi-question-result';
    resultEl.hidden = true;

    const record = { id, kind, card, body, actions, resultEl, resolved: false };
    const optionPillActions = [];
    let primarySubmit = null;
    let cancelBtnRef = null;

    const lockCard = (cancelled, summaryText) => {
      if (record.resolved) return;
      record.resolved = true;
      card.setAttribute('data-state', cancelled ? 'cancelled' : 'answered');
      for (const el of card.querySelectorAll('button, input, textarea')) {
        el.disabled = true;
      }
      body.hidden = true;
      actions.hidden = true;
      resultEl.textContent = stripTrailingPeriod(summaryText) || (cancelled ? '已取消' : '已提交回答');
      resultEl.hidden = false;
    };
    record.lock = lockCard;

    if (kind === 'confirm_destructive') {
      const summaryText = String(payload?.summary || payload?.message || '').trim();
      if (summaryText) {
        const summaryEl = document.createElement('p');
        summaryEl.className = 'pi-question-summary';
        summaryEl.textContent = summaryText;
        body.append(summaryEl);
      }

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'pi-question-btn pi-question-confirm';
      confirmBtn.setAttribute('data-action', 'confirm');
      confirmBtn.textContent = '确认执行';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'pi-question-btn pi-question-cancel';
      cancelBtn.setAttribute('data-action', 'cancel');
      cancelBtn.textContent = '取消';
      cancelBtnRef = cancelBtn;

      const doConfirm = () => {
        if (record.resolved || confirmBtn.disabled) return;
        const value = JSON.stringify({ confirmed: true, answer: '确认执行' });
        lockCard(false, '已确认执行');
        this.onAnswerQuestion?.({ dialogId: id, value, cancelled: false });
      };
      primarySubmit = { button: confirmBtn, run: doConfirm };
      confirmBtn.addEventListener('click', doConfirm);
      cancelBtn.addEventListener('click', () => {
        if (record.resolved) return;
        lockCard(true, '已取消操作');
        this.onAnswerQuestion?.({ dialogId: id, cancelled: true });
      });

      actions.append(cancelBtn, confirmBtn);
    } else {
      const rawQuestions = Array.isArray(payload?.questions) && payload.questions.length > 0
        ? payload.questions
        : [{
            question: String(payload?.message || payload?.summary || payload?.title || '请选择一项'),
            options: Array.isArray(payload?.options) ? payload.options : [],
            isMultiSelect: Boolean(payload?.isMultiSelect),
          }];

      const questionStates = [];
      const submitBtn = document.createElement('button');
      submitBtn.type = 'button';
      submitBtn.className = 'pi-question-btn pi-question-submit';
      submitBtn.setAttribute('data-action', 'submit');
      submitBtn.textContent = '提交回答';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'pi-question-btn pi-question-cancel';
      cancelBtn.setAttribute('data-action', 'cancel');
      cancelBtn.textContent = '取消';
      cancelBtnRef = cancelBtn;

      const syncSubmitDisabled = () => {
        const hasAnyInput = questionStates.some(st => st.selected.size > 0 || st.noteInput.value.trim().length > 0);
        submitBtn.disabled = !hasAnyInput;
      };

      for (const q of rawQuestions) {
        const block = document.createElement('div');
        block.className = 'pi-question-block';
        const promptEl = document.createElement('div');
        promptEl.className = 'pi-question-prompt';
        promptEl.textContent = String(q?.question || '');
        if (promptEl.textContent) block.append(promptEl);

        const isMulti = Boolean(q?.isMultiSelect);
        const selected = new Set();
        const buttons = [];
        const options = Array.isArray(q?.options) ? q.options : [];
        if (options.length > 0) {
          const optWrap = document.createElement('div');
          optWrap.className = 'pi-question-options';
          optWrap.dataset.multi = isMulti ? 'true' : 'false';
          for (const opt of options) {
            const optLabel = typeof opt === 'string' ? opt : String(opt?.label ?? opt?.value ?? '');
            const optValue = typeof opt === 'string' ? opt : String(opt?.value ?? opt?.label ?? '');
            if (!optLabel && !optValue) continue;
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'pi-question-pill';
            pill.setAttribute('aria-pressed', 'false');
            pill.setAttribute('data-value', optValue);
            pill.textContent = optLabel || optValue;
            const togglePill = () => {
              if (record.resolved || pill.disabled) return;
              if (isMulti) {
                if (selected.has(optValue)) {
                  selected.delete(optValue);
                  pill.setAttribute('aria-pressed', 'false');
                } else {
                  selected.add(optValue);
                  pill.setAttribute('aria-pressed', 'true');
                }
              } else {
                const already = selected.has(optValue);
                selected.clear();
                for (const b of buttons) b.setAttribute('aria-pressed', 'false');
                if (!already) {
                  selected.add(optValue);
                  pill.setAttribute('aria-pressed', 'true');
                }
              }
              syncSubmitDisabled();
            };
            pill.addEventListener('click', togglePill);
            optionPillActions.push({ pill, toggle: togglePill });
            buttons.push(pill);
            optWrap.append(pill);
          }
          block.append(optWrap);
        }

        const noteInput = document.createElement('input');
        noteInput.type = 'text';
        noteInput.className = 'pi-question-note';
        noteInput.placeholder = '补充说明（可选）';
        noteInput.setAttribute('aria-label', '补充说明');
        noteInput.addEventListener('input', syncSubmitDisabled);
        block.append(noteInput);

        questionStates.push({
          question: String(q?.question || ''),
          isMultiSelect: isMulti,
          selected,
          noteInput,
        });
        body.append(block);
      }

      syncSubmitDisabled();

      const doSubmit = () => {
        if (record.resolved || submitBtn.disabled) return;
        const answers = questionStates.map(st => {
          const picked = [...st.selected];
          const note = st.noteInput.value.trim();
          return {
            question: st.question,
            selected: picked,
            ...(note ? { note } : {}),
          };
        });
        const summaryParts = answers
          .map(a => [...a.selected, ...(a.note ? [a.note] : [])].join('、'))
          .filter(Boolean);
        const summaryText = summaryParts.length > 0 ? `已回答：${summaryParts.join('；')}` : '已提交回答';
        lockCard(false, summaryText);
        this.onAnswerQuestion?.({
          dialogId: id,
          value: JSON.stringify({ answers }),
          cancelled: false,
        });
      };
      primarySubmit = { button: submitBtn, run: doSubmit };
      submitBtn.addEventListener('click', doSubmit);

      cancelBtn.addEventListener('click', () => {
        if (record.resolved) return;
        lockCard(true, '已取消回答');
        this.onAnswerQuestion?.({ dialogId: id, cancelled: true });
      });

      actions.append(cancelBtn, submitBtn);
    }

    card.addEventListener('keydown', event => {
      if (record.resolved) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = String(event.key ?? '');
      const targetTag = String(event.target?.tagName ?? '').toUpperCase();
      const isEditable = targetTag === 'INPUT' || targetTag === 'TEXTAREA';
      if (!isEditable && /^[1-9]$/.test(key)) {
        const idx = Number(key) - 1;
        const item = optionPillActions[idx];
        if (item && !item.pill.disabled) {
          event.preventDefault?.();
          item.toggle();
        }
        return;
      }
      if (key === 'Enter' && !event.shiftKey) {
        if (event.target && event.target === cancelBtnRef) return;
        if (primarySubmit && !primarySubmit.button.disabled) {
          event.preventDefault?.();
          primarySubmit.run();
        }
      }
    });

    card.append(header, body, actions, resultEl);
    this.questionCards.set(id, record);

    const targetId = messageId ?? this.lastAssistantId();
    const entry = targetId ? this.assistantEntries.get(String(targetId)) : null;
    if (entry) {
      entry.questionSlot.append(card);
      entry.questionSlot.hidden = false;
      this.syncAssistantVisibility(entry);
    } else {
      this.viewport.append(card);
    }
    this.scrollToBottom();
    return card;
  }

  resolveQuestionCard(dialogId, { cancelled = false, summaryText = '' } = {}) {
    const record = this.questionCards.get(String(dialogId ?? '').trim());
    if (!record) return false;
    record.lock(Boolean(cancelled), summaryText);
    return true;
  }

  appendCompactionDivider({ tokensBefore = null, estimatedTokensAfter = null, summary = '', auto = false } = {}) {
    const details = document.createElement('details');
    details.className = 'aui-compaction-divider';
    details.dataset.auto = auto ? 'true' : 'false';

    const summaryEl = document.createElement('summary');
    summaryEl.className = 'aui-compaction-summary';
    const beforeStr = formatCompactTokens(tokensBefore);
    const afterStr = formatCompactTokens(estimatedTokensAfter);
    if (beforeStr && afterStr) {
      summaryEl.textContent = `上下文已压缩 · ${beforeStr} → ${afterStr} tokens`;
    } else if (beforeStr) {
      summaryEl.textContent = `上下文已压缩 · ${beforeStr} tokens`;
    } else {
      summaryEl.textContent = '上下文已压缩';
    }

    const body = document.createElement('div');
    body.className = 'aui-compaction-body';
    body.textContent = String(summary ?? '').trim() || '历史对话已压缩为摘要';

    details.append(summaryEl, body);
    this.viewport.append(details);
    this.scrollToBottom();
    return details;
  }

  startImagePlaceholder(messageId, { id, turnId = null, aspectRatio = '1:1', stage = 'connecting', status = '', container = null } = {}) {
    const entry = this.ensureAssistantMessage(messageId ?? this.lastAssistantId() ?? 'gen');
    const phId = String(id || `gen-${entry.key}-${this.placeholders.size + 1}`);
    const existing = this.placeholders.get(phId);
    if (existing) {
      this.updateImagePlaceholder(messageId, { id: phId, aspectRatio, stage, status });
      return existing;
    }

    const ratio = parseAspectRatio(aspectRatio);
    const card = document.createElement('div');
    card.className = 'pi-gen-placeholder';
    card.dataset.state = 'generating';
    card.dataset.toolCallId = phId;
    card.dataset.aspectRatio = ratio.label;
    card.style.aspectRatio = ratio.cssAspectRatio;
    card.setAttribute('role', 'status');
    card.setAttribute('aria-live', 'polite');

    const shimmer = document.createElement('div');
    shimmer.className = 'pi-gen-placeholder-shimmer';
    shimmer.setAttribute('aria-hidden', 'true');

    const body = document.createElement('div');
    body.className = 'pi-gen-placeholder-body';

    const stageEl = document.createElement('div');
    stageEl.className = 'pi-gen-placeholder-stage';
    stageEl.textContent = formatImageStageText(stage, status);

    const meta = document.createElement('div');
    meta.className = 'pi-gen-placeholder-meta';

    const ratioEl = document.createElement('span');
    ratioEl.className = 'pi-gen-placeholder-ratio';
    ratioEl.textContent = ratio.label;

    const timerEl = document.createElement('span');
    timerEl.className = 'pi-gen-placeholder-timer';
    timerEl.textContent = '0s';

    meta.append(ratioEl, timerEl);
    body.append(stageEl, meta);
    card.append(shimmer, body);

    const target = container || entry.resultsSlot;
    target.append(card);
    entry.resultsSlot.hidden = false;
    this.syncAssistantVisibility(entry);

    const startedAt = Date.now();
    const timer = setInterval(() => {
      timerEl.textContent = formatElapsed(Date.now() - startedAt);
    }, 1000);

    const record = {
      id: phId,
      el: card,
      stageEl,
      ratioEl,
      timerEl,
      startedAt,
      timer,
      state: 'generating',
      turnSettled: false,
      messageId: entry.key,
      turnId,
    };
    this.placeholders.set(phId, record);
    this.scrollToBottom();
    return record;
  }

  updateImagePlaceholder(messageId, { id, turnId = null, aspectRatio, stage, status, container = null } = {}) {
    const phId = id ? String(id) : null;
    let record = phId ? this.placeholders.get(phId) : null;
    if (!record) {
      return this.startImagePlaceholder(messageId, { id: phId, turnId, aspectRatio, stage, status, container });
    }
    if (record.state !== 'generating') return record;
    if (aspectRatio) {
      const ratio = parseAspectRatio(aspectRatio);
      record.el.dataset.aspectRatio = ratio.label;
      record.el.style.aspectRatio = ratio.cssAspectRatio;
      record.ratioEl.textContent = ratio.label;
    }
    if (stage || status) {
      record.stageEl.textContent = formatImageStageText(stage, status);
    }
    return record;
  }

  stopPlaceholderTimer(record) {
    if (record?.timer !== null && record?.timer !== undefined) {
      clearInterval(record.timer);
      record.timer = null;
    }
  }

  findActiveImagePlaceholder({ messageId = null, turnId = null } = {}) {
    for (const rec of this.placeholders.values()) {
      if (rec.state !== 'generating') continue;
      if (turnId !== null && turnId !== undefined && rec.turnId === turnId) return rec;
      if (messageId !== null && messageId !== undefined && rec.messageId === String(messageId)) return rec;
    }
    return null;
  }

  resolveImagePlaceholder({ messageId = null, turnId = null, id = null } = {}) {
    let target = null;
    if (id && this.placeholders.has(String(id))) {
      target = this.placeholders.get(String(id));
    } else {
      target = this.findActiveImagePlaceholder({ messageId, turnId });
      if (!target) {
        for (const rec of this.placeholders.values()) {
          if (rec.state === 'generating') {
            target = rec;
            break;
          }
        }
      }
    }
    if (!target) return false;
    this.stopPlaceholderTimer(target);
    target.state = 'resolved';
    target.el.remove?.();
    this.placeholders.delete(target.id);
    return true;
  }

  settleImagePlaceholder({ id = null, state = 'error', text = '' } = {}) {
    const records = id
      ? (this.placeholders.has(String(id)) ? [this.placeholders.get(String(id))] : [])
      : [...this.placeholders.values()];
    let changed = false;
    for (const rec of records) {
      if (rec.state === 'resolved') continue;
      const canSupersedeError = state === 'aborted' && rec.state === 'error' && !rec.turnSettled;
      if (rec.state !== 'generating' && !canSupersedeError) continue;
      this.stopPlaceholderTimer(rec);
      rec.state = state;
      rec.el.dataset.state = state;
      rec.timerEl.textContent = formatElapsed(Date.now() - rec.startedAt);
      const fallback = state === 'aborted' ? '已取消生图' : '生图失败';
      rec.stageEl.textContent = stripTrailingPeriod(text) || fallback;
      changed = true;
    }
    return changed;
  }

  finishAssistantMessage(messageId, { text, thinking, stopReason, errorMessage, images = [] }) {
    const entry = this.ensureAssistantMessage(messageId);
    this.pendingMarkdownEntries.delete(entry);
    if (typeof text === 'string' && text.length > 0) {
      entry.text = text;
      this.renderMarkdownInto(entry.content, entry.text);
    } else if (entry.text.length > 0) {
      this.renderMarkdownInto(entry.content, entry.text);
    }
    this.flushMarkdown();
    if (typeof thinking === 'string' && thinking.length > 0) {
      entry.thinking = thinking;
      this.recordReasoning(entry, entry.execution ?? this.bindAssistantExecution(entry));
    }
    if (Array.isArray(images) && images.length > 0) {
      entry.imagesWrap.replaceChildren();
      for (const img of images) {
        if (!img?.data) continue;
        const url = this.createBlobUrlFromBase64(img.data, img.mimeType || 'image/png');
        entry.imagesWrap.append(this.createPreviewableImage(url, 'Pi 返回图片', '放大预览生成图片', { base64: img.data }));
      }
      entry.imagesWrap.hidden = false;
    }
    let execution = entry.execution;
    if (stopReason === 'aborted' || stopReason === 'error' || errorMessage) {
      execution ??= this.bindAssistantExecution(entry);
      if (stopReason === 'aborted') {
        execution.stopped = true;
        entry.article.dataset.aborted = 'true';
        this.settleImagePlaceholder({ state: 'aborted', text: '已取消生图' });
      } else {
        execution.failed = true;
        this.recordExecutionError(execution, errorMessage);
      }
      this.anchorExecution(execution, entry, true);
    }
    if (execution && execution.anchor === entry) {
      execution.waiting = false;
      this.refreshExecution(execution);
    }
    entry.article.dataset.streaming = 'false';
    entry.streamingIndicator.hidden = true;
    entry.copyFullBtn.disabled = !entry.text;
    entry.regenBtn.disabled = this.actionsDisabled || !this.hasForkTarget(entry.userTurnIndex);
    if (entry.forkSessionBtn) {
      entry.forkSessionBtn.disabled = this.actionsDisabled || !this.hasForkTarget(entry.userTurnIndex);
    }
    this.syncAssistantVisibility(entry);
    this.scrollToBottom();
  }

  finishExecution(execution, result = null) {
    if (execution.phase !== 'running') return false;
    execution.finish(result);
    if (!execution.anchor && execution.latestEntry && (result || execution.steps.length)) {
      this.anchorExecution(execution, execution.latestEntry, true);
    }
    for (const tool of execution.tools.values()) {
      if (isToolPending(tool)) this.renderToolTitle(tool, execution);
    }
    this.refreshExecution(execution);
    return Boolean(execution.anchor && !execution.root.hidden);
  }

  settleAll({ aborted = false, interrupted = false, error = null } = {}) {
    this.flushMarkdown();
    let showedInterruption = false;
    this.withViewportAnchor(() => {
      for (const execution of this.executions.values()) {
        if (execution.historical || execution.phase !== 'running') continue;
        const isActive = execution === this.activeExecution;
        const result = isActive && interrupted ? 'interrupted'
          : (isActive && aborted) || execution.stopped ? 'aborted' : null;
        if (result === 'interrupted') this.recordExecutionError(execution, error);
        const visible = this.finishExecution(execution, result);
        if (result === 'interrupted' && visible) showedInterruption = true;
      }
      for (const entry of this.assistantEntries.values()) {
        if (entry.article.dataset.streaming !== 'true') continue;
        entry.article.dataset.streaming = 'false';
        entry.streamingIndicator.hidden = true;
        entry.copyFullBtn.disabled = !entry.text;
        entry.regenBtn.disabled = this.actionsDisabled || !this.hasForkTarget(entry.userTurnIndex);
        if (entry.forkSessionBtn) {
          entry.forkSessionBtn.disabled = this.actionsDisabled || !this.hasForkTarget(entry.userTurnIndex);
        }
        this.syncAssistantVisibility(entry);
      }
    });
    this.activeExecution = null;
    this.pendingExecutionSteps = null;
    if (aborted) {
      for (const rec of this.questionCards.values()) {
        if (!rec.resolved) {
          rec.lock(true, '已取消（任务已停止）');
        }
      }
    }
    this.settleImagePlaceholder({
      state: aborted ? 'aborted' : 'error',
      text: aborted ? '已取消生图' : '生图未完成',
    });
    for (const rec of this.placeholders.values()) {
      rec.turnSettled = true;
    }
    this.scrollToBottom();
    return showedInterruption;
  }

  clear() {
    this.closeImagePreview();
    this.closeContentPreview();
    this.hideQuotePopover();
    this.clearSearch();
    if (this.markdownRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.markdownRafId);
      }
      this.markdownRafId = null;
    }
    this.pendingMarkdownEntries.clear();
    for (const execution of this.executions.values()) execution.stopTimer();
    this.executions.clear();
    this.toolExecutions.clear();
    this.dirtyExecutions.clear();
    this.activeExecution = null;
    this.pendingExecutionSteps = null;
    for (const rec of this.placeholders.values()) {
      this.stopPlaceholderTimer(rec);
    }
    this.placeholders.clear();
    this.questionCards.clear();
    for (const timer of this.feedbackTimers) {
      clearTimeout(timer);
    }
    this.feedbackTimers.clear();
    for (const url of this.blobUrls) {
      URL.revokeObjectURL?.(url);
    }
    this.blobUrls.clear();
    this.assistantEntries.clear();
    this.lastAssistantEntry = null;
    this.historicalExecution = null;
    this.turnAssistants.clear();
    this.userEntries.clear();
    this.viewport.replaceChildren();
    this.pinnedToBottom = true;
    this.viewport.scrollTop = 0;
    this.updateScrollButton();
  }

  attachResultElement(messageId, element) {
    if (!element) return;
    const entry = this.ensureAssistantMessage(messageId ?? this.lastAssistantId() ?? 'result');
    const prevParent = element.parentNode ?? element.parentElement ?? null;
    if (prevParent && prevParent !== entry.resultsSlot) {
      element.remove?.();
      if (prevParent.className?.split(/\s+/).includes('aui-assistant-results') && prevParent.children.length === 0) {
        prevParent.hidden = true;
        const article = prevParent.parentElement ?? prevParent.parentNode;
        const previous = this.assistantEntries.get(article?.dataset.messageId);
        if (previous) this.syncAssistantVisibility(previous);
      }
    }
    if (element.parentNode !== entry.resultsSlot) {
      entry.resultsSlot.append(element);
    }
    entry.resultsSlot.hidden = false;
    this.syncAssistantVisibility(entry);
    this.scrollToBottom();
  }

  lastAssistantId() {
    return this.lastAssistantEntry?.key ?? null;
  }
}
