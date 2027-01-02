import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';

const FIGWRIGHT_DIALOG = 'pigma:figwright:1';
const ASK_DIALOG = 'pigma:ask:1';
const STEPS_STATUS_KEY = 'pigma-steps';
const NAV_TREE_STATUS_KEY = 'pigma-nav-tree';
const NAV_TREE_COMMAND = 'pigma-nav-tree';
const VALID_STEP_STATUSES = new Set(['pending', 'in_progress', 'done', 'skipped', 'failed']);
const IMAGE_PATH_TOOLS = new Set(['import_image', 'set_image_fill']);
const MAX_IMAGE_FILE_BYTES = 8 * 1024 * 1024;
const INLINE_IMAGE_BUDGET_BYTES = 4 * 1024 * 1024;
const RASTER_MIME = { PNG: 'image/png', JPG: 'image/jpeg', JPEG: 'image/jpeg' };

export const COMPOSITE_TOOLS = new Set([
  'analyze_project',
  'scan_components',
  'component_map',
  'token_map',
  'icon_map',
  'design_diff',
]);

const DEFAULT_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  'target',
  'coverage',
  '.figwright',
  '.turbo',
  '.cache',
  '.vite',
  'out',
]);

const KNOWN_ICON_LIBRARIES = [
  { pkg: 'lucide-react', name: 'lucide' },
  { pkg: 'lucide-vue-next', name: 'lucide' },
  { pkg: 'lucide-svelte', name: 'lucide' },
  { pkg: 'lucide', name: 'lucide' },
  { pkg: '@heroicons/react', name: 'heroicons' },
  { pkg: '@heroicons/vue', name: 'heroicons' },
  { pkg: '@iconify/react', name: 'iconify' },
  { pkg: '@iconify/vue', name: 'iconify' },
  { pkg: '@iconify/svelte', name: 'iconify' },
  { pkg: '@iconify/icons-lucide', name: 'iconify' },
  { pkg: 'react-icons', name: 'react-icons' },
  { pkg: '@tabler/icons-react', name: 'tabler-icons' },
  { pkg: '@tabler/icons-vue', name: 'tabler-icons' },
  { pkg: 'phosphor-react', name: 'phosphor' },
  { pkg: '@phosphor-icons/react', name: 'phosphor' },
  { pkg: '@phosphor-icons/vue', name: 'phosphor' },
];

const FONT_WEIGHT_BUILTIN = new Map([
  [100, 'thin'],
  [200, 'extralight'],
  [300, 'light'],
  [400, 'normal'],
  [500, 'medium'],
  [600, 'semibold'],
  [700, 'bold'],
  [800, 'extrabold'],
  [900, 'black'],
]);

function loadCatalog() {
  const url = new URL('./panel-figwright-tools.json', import.meta.url);
  if (existsSync(url)) {
    return JSON.parse(readFileSync(url, 'utf8'));
  }
  const vendorUrl = new URL('../vendor/figwright/tools.json', import.meta.url);
  if (existsSync(vendorUrl)) {
    return JSON.parse(readFileSync(vendorUrl, 'utf8'));
  }
  return { tools: [] };
}

export function normalizeSteps(rawSteps) {
  if (!Array.isArray(rawSteps)) return [];
  const steps = [];
  for (const item of rawSteps) {
    if (!item || typeof item !== 'object') continue;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!title) continue;
    const status = VALID_STEP_STATUSES.has(item.status) ? item.status : 'pending';
    steps.push({ title, status });
  }
  return steps;
}

export function parseAskResponse(raw) {
  if (raw === undefined || raw === null) {
    return { cancelled: true };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { cancelled: true };
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && parsed.cancelled === true) {
        return { cancelled: true };
      }
      return {
        cancelled: false,
        data: parsed && typeof parsed === 'object' ? parsed : { answer: parsed },
      };
    } catch {
      return { cancelled: false, data: { answer: trimmed } };
    }
  }
  if (typeof raw === 'object') {
    if (raw.cancelled === true) return { cancelled: true };
    return { cancelled: false, data: raw };
  }
  return { cancelled: false, data: { answer: raw } };
}

export function describeDestructiveCanvasCall(toolName, params = {}) {
  if (toolName === 'delete_page') {
    const pageId = typeof params?.pageId === 'string' && params.pageId.trim() ? params.pageId.trim() : '';
    return {
      tool: 'delete_page',
      title: '确认删除页面',
      summary: pageId ? `删除页面 ${pageId}` : '删除当前页面',
      message: '此操作将删除整个 Figma 页面及其中的所有图层，确认继续执行吗？',
    };
  }

  if (toolName === 'delete_nodes') {
    const count = Array.isArray(params?.nodeIds) ? params.nodeIds.length : 0;
    if (count > 1) {
      return {
        tool: 'delete_nodes',
        title: '确认批量删除节点',
        summary: `批量删除 ${count} 个节点`,
        message: `此操作将从 Figma 画布中删除 ${count} 个节点，确认继续执行吗？`,
      };
    }
    return null;
  }

  if (toolName === 'batch') {
    const ops = Array.isArray(params?.ops) ? params.ops : [];
    let deletePageCount = 0;
    let totalDeletedNodes = 0;
    for (const op of ops) {
      if (!op || typeof op !== 'object') continue;
      if (op.tool === 'delete_page') {
        deletePageCount += 1;
      } else if (op.tool === 'delete_nodes' && Array.isArray(op.params?.nodeIds)) {
        totalDeletedNodes += op.params.nodeIds.length;
      }
    }
    if (deletePageCount > 0 || totalDeletedNodes > 1) {
      const parts = [];
      if (deletePageCount > 0) parts.push(`删除 ${deletePageCount} 个页面`);
      if (totalDeletedNodes > 0) parts.push(`删除 ${totalDeletedNodes} 个节点`);
      return {
        tool: 'batch',
        title: '确认批量高危操作',
        summary: `批量操作包含：${parts.join('、')}`,
        message: `该批量操作将${parts.join('并')}，确认继续执行吗？`,
      };
    }
  }

  return null;
}

export function isDestructiveCanvasCall(toolName, params = {}) {
  return describeDestructiveCanvasCall(toolName, params) !== null;
}

export function isDestructiveConfirmed(raw) {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    if (trimmed === '确认执行') return true;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed === '确认执行') return true;
      if (!parsed || typeof parsed !== 'object' || parsed.cancelled === true) return false;
      return parsed.confirmed === true || parsed.answer === '确认执行';
    } catch {
      return false;
    }
  }
  if (typeof raw === 'object') {
    if (raw.cancelled === true) return false;
    return raw.confirmed === true || raw.answer === '确认执行';
  }
  return false;
}

export function parseNavTreeArgs(rawArgs) {
  if (rawArgs && typeof rawArgs === 'object') {
    return {
      requestId: rawArgs.requestId !== undefined ? String(rawArgs.requestId) : '',
      targetId: rawArgs.targetId !== undefined ? String(rawArgs.targetId) : '',
    };
  }
  const text = typeof rawArgs === 'string' ? rawArgs.trim() : '';
  if (!text) return { requestId: '', targetId: '' };
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        return {
          requestId: parsed.requestId !== undefined ? String(parsed.requestId) : '',
          targetId: parsed.targetId !== undefined ? String(parsed.targetId) : '',
        };
      }
    } catch {
      // Fall through to whitespace parsing
    }
  }
  const parts = text.split(/\s+/);
  return {
    requestId: parts[0] ?? '',
    targetId: parts[1] ?? '',
  };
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

function toPosixPath(value) {
  return String(value ?? '').replace(/\\/g, '/');
}

export function parseFigmaNodeId(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const param = url.searchParams.get('node-id');
      if (param) return decodeURIComponent(param).replace(/-/g, ':');
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function readTextSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function parseGitignoreDirs(rootDir) {
  const ignored = new Set(DEFAULT_IGNORED_DIRS);
  const raw = readTextSafe(join(rootDir, '.gitignore'));
  if (!raw) return ignored;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    const cleaned = trimmed.replace(/^\/+/, '').replace(/\/+$/, '');
    if (cleaned && !cleaned.includes('*') && !cleaned.includes('/')) {
      ignored.add(cleaned);
    }
  }
  return ignored;
}

function walkFiles(rootDir, { extensions = null, maxFiles = 2000, maxDepth = 10 } = {}) {
  const root = resolve(rootDir);
  if (!existsSync(root)) return [];
  const extSet = Array.isArray(extensions) && extensions.length
    ? new Set(extensions.map(e => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`)))
    : null;
  const ignoredDirs = parseGitignoreDirs(root);
  const results = [];

  function visit(dir, depth) {
    if (depth > maxDepth || results.length >= maxFiles) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      const name = entry.name;
      if (entry.isDirectory()) {
        if (ignoredDirs.has(name) || name.startsWith('.')) continue;
        visit(join(dir, name), depth + 1);
      } else if (entry.isFile()) {
        const ext = extname(name).toLowerCase();
        if (extSet && !extSet.has(ext)) continue;
        const absPath = join(dir, name);
        const relPath = toPosixPath(relative(root, absPath));
        results.push({ absPath, relPath, name, ext });
      }
    }
  }

  visit(root, 0);
  return results;
}

function tokenizeName(raw) {
  return String(raw ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function stripNoiseTokens(tokens, noiseSet) {
  const filtered = tokens.filter(t => !noiseSet.has(t));
  return filtered.length ? filtered : tokens;
}

function computeDice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigrams = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigrams.get(bg) || 0;
    if (count > 0) {
      bigrams.set(bg, count - 1);
      overlap++;
    }
  }
  return (2 * overlap) / (a.length - 1 + b.length - 1);
}

function nameSimilarity(a, b, noiseSet = null) {
  let tokA = tokenizeName(a);
  let tokB = tokenizeName(b);
  if (noiseSet) {
    tokA = stripNoiseTokens(tokA, noiseSet);
    tokB = stripNoiseTokens(tokB, noiseSet);
  }
  if (!tokA.length || !tokB.length) return 0;
  const joinedA = tokA.join('');
  const joinedB = tokB.join('');
  if (joinedA === joinedB) return 1;

  const setA = new Set(tokA);
  const setB = new Set(tokB);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const jaccard = intersection / (setA.size + setB.size - intersection);
  const dice = computeDice(joinedA, joinedB);
  const suffixBonus = (tokA[tokA.length - 1] === tokB[tokB.length - 1] && intersection > 0) ? 0.1 : 0;
  return Math.min(0.99, Math.round((jaccard * 0.55 + dice * 0.45 + suffixBonus) * 1000) / 1000);
}

function toPascalCase(raw) {
  return tokenizeName(raw)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

function rgbaToHex(color) {
  if (!color || typeof color !== 'object') return null;
  const toByte = v => Math.max(0, Math.min(255, Math.round(Number(v ?? 0) * 255)));
  const r = toByte(color.r).toString(16).padStart(2, '0');
  const g = toByte(color.g).toString(16).padStart(2, '0');
  const b = toByte(color.b).toString(16).padStart(2, '0');
  if (typeof color.a === 'number' && color.a < 0.999) {
    const a = toByte(color.a).toString(16).padStart(2, '0');
    return `#${r}${g}${b}${a}`;
  }
  return `#${r}${g}${b}`;
}

function normalizeColorHex(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  const hex3 = /^#([0-9a-f]{3})$/.exec(s);
  if (hex3) {
    const [r, g, b] = hex3[1];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const hex6or8 = /^#([0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (hex6or8) return `#${hex6or8[1]}`;
  const rgbMatch = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d+(?:\.\d+)?%?))?\s*\)$/.exec(s);
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1])))).toString(16).padStart(2, '0');
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2])))).toString(16).padStart(2, '0');
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3])))).toString(16).padStart(2, '0');
    if (rgbMatch[4] !== undefined) {
      const alphaNum = rgbMatch[4].endsWith('%') ? Number(rgbMatch[4].slice(0, -1)) / 100 : Number(rgbMatch[4]);
      if (Number.isFinite(alphaNum) && alphaNum < 0.999) {
        const a = Math.max(0, Math.min(255, Math.round(alphaNum * 255))).toString(16).padStart(2, '0');
        return `#${r}${g}${b}${a}`;
      }
    }
    return `#${r}${g}${b}`;
  }
  return null;
}

function parseMarkdownMapFile(filePath) {
  const raw = readTextSafe(filePath);
  const rows = [];
  if (!raw) return rows;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes('|')) continue;
    const cleaned = trimmed.replace(/^\|/, '').replace(/\|$/, '');
    const cols = cleaned.split('|').map(c => c.trim());
    if (cols.length < 2) continue;
    const [left, right] = cols;
    if (!left || !right) continue;
    if (/^[-:\s]+$/.test(left) && /^[-:\s]+$/.test(right)) continue;
    if (/^figma/i.test(left) && /^(?:code|path|ref|token|target)/i.test(right)) continue;
    rows.push({ figmaName: left.replace(/^`|`$/g, ''), target: right.replace(/^`|`$/g, '') });
  }
  return rows;
}

function findFirstExisting(rootDir, candidates) {
  for (const rel of candidates) {
    const full = join(rootDir, rel);
    if (existsSync(full)) return toPosixPath(rel);
  }
  return null;
}

function detectClassNaming(rootDir) {
  const styleFiles = walkFiles(rootDir, {
    extensions: ['.scss', '.sass', '.less', '.styl', '.pcss', '.vue', '.svelte'],
    maxFiles: 200,
    maxDepth: 6,
  });
  let ampersandCount = 0;
  let flatCount = 0;
  const ampRe = /&(?:__|--)[\w-]+/g;
  const flatRe = /\.[a-zA-Z][\w-]*(?:__|--)[\w-]+/g;

  for (const file of styleFiles) {
    const content = readTextSafe(file.absPath);
    if (!content) continue;
    let body = content;
    if (file.ext === '.vue' || file.ext === '.svelte') {
      const styleBlocks = [...content.matchAll(/<style[^>]*lang=["'](?:scss|sass|less|styl|stylus)["'][^>]*>([\s\S]*?)<\/style>/gi)];
      if (!styleBlocks.length) continue;
      body = styleBlocks.map(m => m[1]).join('\n');
    }
    const ampMatches = body.match(ampRe);
    const flatMatches = body.match(flatRe);
    if (ampMatches) ampersandCount += ampMatches.length;
    if (flatMatches) flatCount += flatMatches.length;
  }

  if (ampersandCount === 0 && flatCount === 0) return undefined;
  return ampersandCount >= flatCount ? 'ampersand' : 'flat';
}

export function analyzeProject(params = {}) {
  const rootDir = resolve(params?.rootDir || process.cwd());
  const pkg = readJsonSafe(join(rootDir, 'package.json')) || {};
  const deps = {
    ...(pkg.dependencies || {}),
    ...(pkg.devDependencies || {}),
    ...(pkg.peerDependencies || {}),
  };
  const hasDep = name => Object.prototype.hasOwnProperty.call(deps, name);
  const hasDepPrefix = prefix => Object.keys(deps).some(k => k.startsWith(prefix));

  let framework = 'unknown';
  if (hasDep('next')) framework = 'next';
  else if (hasDep('nuxt') || hasDep('nuxt3')) framework = 'nuxt';
  else if (hasDep('vue')) framework = 'vue';
  else if (hasDep('svelte')) framework = 'svelte';
  else if (hasDep('@angular/core')) framework = 'angular';
  else if (hasDep('solid-js')) framework = 'solid';
  else if (hasDep('astro')) framework = 'astro';
  else if (hasDep('react') || hasDep('react-dom') || hasDep('preact')) framework = 'react';

  const language = existsSync(join(rootDir, 'tsconfig.json')) || hasDep('typescript')
    ? 'typescript'
    : 'javascript';

  let extensions;
  if (framework === 'vue' || framework === 'nuxt') extensions = ['.vue'];
  else if (framework === 'svelte') extensions = ['.svelte'];
  else if (framework === 'astro') extensions = ['.astro'];
  else if (framework === 'angular') extensions = ['.ts'];
  else if (framework === 'react' || framework === 'next' || framework === 'solid') {
    extensions = language === 'typescript' ? ['.tsx', '.jsx'] : ['.jsx', '.js'];
  } else {
    extensions = ['.tsx', '.jsx', '.vue', '.svelte'];
  }

  const unoConfig = findFirstExisting(rootDir, [
    'uno.config.ts',
    'uno.config.js',
    'uno.config.mjs',
    'uno.config.cjs',
    'unocss.config.ts',
    'unocss.config.js',
  ]);
  const twConfig = findFirstExisting(rootDir, [
    'tailwind.config.ts',
    'tailwind.config.js',
    'tailwind.config.mjs',
    'tailwind.config.cjs',
  ]);

  const cssFiles = walkFiles(rootDir, { extensions: ['.css'], maxFiles: 120, maxDepth: 5 });
  let tailwindV4Css = null;
  let hasCssModules = false;
  for (const f of cssFiles) {
    if (f.name.endsWith('.module.css')) hasCssModules = true;
    if (!tailwindV4Css) {
      const content = readTextSafe(f.absPath);
      if (content && (/@import\s+['"]tailwindcss['"]/.test(content) || /@theme\s*\{/.test(content))) {
        tailwindV4Css = f.relPath;
      }
    }
  }

  const styling = { system: 'css' };
  const twPkgVersion = String(deps.tailwindcss || '');
  if (unoConfig || hasDep('unocss') || hasDepPrefix('@unocss/')) {
    styling.system = 'unocss';
    if (unoConfig) styling.configPath = unoConfig;
  } else if (tailwindV4Css || /(?:^|[^0-9])4\./.test(twPkgVersion)) {
    styling.system = 'tailwind';
    styling.tailwindVersion = 4;
    if (tailwindV4Css) styling.configPath = tailwindV4Css;
  } else if (twConfig || hasDep('tailwindcss')) {
    styling.system = 'tailwind';
    styling.tailwindVersion = 3;
    if (twConfig) styling.configPath = twConfig;
  } else if (hasDep('sass') || hasDep('sass-embedded') || hasDep('node-sass') || walkFiles(rootDir, { extensions: ['.scss', '.sass'], maxFiles: 1, maxDepth: 5 }).length > 0) {
    styling.system = 'scss';
  } else if (hasDep('less') || walkFiles(rootDir, { extensions: ['.less'], maxFiles: 1, maxDepth: 5 }).length > 0) {
    styling.system = 'less';
  } else if (hasDep('stylus') || walkFiles(rootDir, { extensions: ['.styl'], maxFiles: 1, maxDepth: 5 }).length > 0) {
    styling.system = 'stylus';
  } else if (hasCssModules) {
    styling.system = 'css-modules';
  }

  const classNaming = detectClassNaming(rootDir);
  if (classNaming) styling.classNaming = classNaming;

  let svg = { mode: 'url', importHint: "import iconUrl from './icon.svg'" };
  if (hasDep('vite-plugin-svgr')) {
    svg = { mode: 'component', loader: 'vite-plugin-svgr', importHint: "import Icon from './icon.svg?react'" };
  } else if (hasDep('vite-svg-loader')) {
    svg = { mode: 'component', loader: 'vite-svg-loader', importHint: "import Icon from './icon.svg?component'" };
  } else if (hasDep('@svgr/webpack') || hasDep('@svgr/rollup') || hasDep('@svgr/core')) {
    svg = { mode: 'component', loader: 'svgr', importHint: "import Icon from './icon.svg'" };
  } else if (hasDep('react-scripts')) {
    svg = { mode: 'component', loader: 'cra-svgr', importHint: "import { ReactComponent as Icon } from './icon.svg'" };
  } else {
    const viteCfg = findFirstExisting(rootDir, ['vite.config.ts', 'vite.config.js', 'vite.config.mjs']);
    const viteText = viteCfg ? readTextSafe(join(rootDir, viteCfg)) : '';
    if (viteText && /svgr/i.test(viteText)) {
      svg = { mode: 'component', loader: 'vite-plugin-svgr', importHint: "import Icon from './icon.svg?react'" };
    } else if (viteText && /svgLoader|vite-svg-loader/i.test(viteText)) {
      svg = { mode: 'component', loader: 'vite-svg-loader', importHint: "import Icon from './icon.svg?component'" };
    }
  }

  return {
    rootDir: toPosixPath(rootDir),
    framework,
    language,
    extensions,
    styling,
    svg,
  };
}

function extractPropsFromBlock(block) {
  const props = new Set();
  if (!block) return [];
  for (const m of block.matchAll(/(?:^|[,;\n])\s*(?:readonly\s+)?([a-zA-Z_$][\w$]*)\s*(?:\?|:|=|,|;|$)/g)) {
    const name = m[1];
    if (name && !['type', 'interface', 'extends', 'return', 'const', 'let', 'var', 'function', 'export', 'default'].includes(name)) {
      props.add(name);
    }
  }
  return [...props];
}

function extractReactProps(source, componentName) {
  const props = new Set();
  const ifaceRe = new RegExp(`(?:interface|type)\\s+${componentName}Props\\s*(?:=\\s*)?\\{([\\s\\S]*?)\\}`, 'm');
  const ifaceMatch = ifaceRe.exec(source);
  if (ifaceMatch) {
    for (const p of extractPropsFromBlock(ifaceMatch[1])) props.add(p);
  }
  const fnDestructureRe = new RegExp(
    `(?:function\\s+${componentName}|(?:const|let|var)\\s+${componentName}\\s*(?::[^=]+)?=\\s*(?:React\\.)?(?:memo|forwardRef)?\\s*\\(?)\\s*\\(\\s*\\{([^}]*)\\}`,
    'm',
  );
  const fnMatch = fnDestructureRe.exec(source);
  if (fnMatch) {
    for (const rawPart of fnMatch[1].split(',')) {
      const cleaned = rawPart.trim().replace(/^\.\.\./, '').split(/[=:]/)[0].trim();
      if (/^[a-zA-Z_$][\w$]*$/.test(cleaned)) props.add(cleaned);
    }
  }
  return [...props];
}

function extractVueProps(source) {
  const scriptMatch = /<script[^>]*>([\s\S]*?)<\/script>/i.exec(source);
  if (!scriptMatch) return [];
  const script = scriptMatch[1];
  const props = new Set();

  const genericMatch = /defineProps\s*<\s*\{([\s\S]*?)\}\s*>/m.exec(script);
  if (genericMatch) {
    for (const p of extractPropsFromBlock(genericMatch[1])) props.add(p);
  }
  const arrayMatch = /defineProps\s*\(\s*\[([\s\S]*?)\]\s*\)/m.exec(script);
  if (arrayMatch) {
    for (const m of arrayMatch[1].matchAll(/['"]([a-zA-Z_$][\w$]*)['"]/g)) props.add(m[1]);
  }
  const objMatch = /(?:defineProps\s*\(\s*\{|props\s*:\s*\{)([\s\S]*?)\}/m.exec(script);
  if (objMatch) {
    for (const m of objMatch[1].matchAll(/(?:^|[,\n])\s*([a-zA-Z_$][\w$]*)\s*:/g)) props.add(m[1]);
  }
  return [...props];
}

function extractSvelteProps(source) {
  const scriptMatch = /<script[^>]*>([\s\S]*?)<\/script>/i.exec(source);
  if (!scriptMatch) return [];
  const script = scriptMatch[1];
  const props = new Set();

  for (const m of script.matchAll(/export\s+let\s+([a-zA-Z_$][\w$]*)/g)) {
    props.add(m[1]);
  }
  const runesMatch = /(?:let|const)\s*\{([^}]*)\}\s*(?::[^=]+)?=\s*\$props\s*\(\s*\)/m.exec(script);
  if (runesMatch) {
    for (const rawPart of runesMatch[1].split(',')) {
      const cleaned = rawPart.trim().replace(/^\.\.\./, '').split(/[=:]/)[0].trim();
      if (/^[a-zA-Z_$][\w$]*$/.test(cleaned)) props.add(cleaned);
    }
  }
  return [...props];
}

function isSkippableComponentFile(name) {
  return /\.(?:test|spec|stories|story|d)\.[a-z]+$/i.test(name);
}

export function scanComponents(params = {}) {
  const profile = analyzeProject({ rootDir: params?.rootDir });
  const rootDir = resolve(params?.rootDir || process.cwd());
  const extensions = Array.isArray(params?.extensions) && params.extensions.length
    ? params.extensions.map(e => (e.startsWith('.') ? e : `.${e}`))
    : profile.extensions;

  const files = walkFiles(rootDir, { extensions, maxFiles: 1500, maxDepth: 8 });
  const components = [];
  const seen = new Set();

  const pushComponent = (name, filePath, exportType, props) => {
    const key = `${name}::${filePath}`;
    if (!name || seen.has(key)) return;
    seen.add(key);
    components.push({ name, filePath, exportType, props });
  };

  for (const file of files) {
    if (isSkippableComponentFile(file.name)) continue;
    const source = readTextSafe(file.absPath);
    if (!source) continue;

    if (file.ext === '.vue' || file.ext === '.svelte') {
      const base = basename(file.name, file.ext);
      const rawName = base.toLowerCase() === 'index' ? basename(dirname(file.absPath)) : base;
      const compName = toPascalCase(rawName);
      const props = file.ext === '.vue' ? extractVueProps(source) : extractSvelteProps(source);
      pushComponent(compName, file.relPath, 'default', props);
      continue;
    }

    for (const m of source.matchAll(/export\s+(default\s+)?function\s+([A-Z][A-Za-z0-9_]*)\s*\(/g)) {
      const exportType = m[1] ? 'default' : 'named';
      const name = m[2];
      pushComponent(name, file.relPath, exportType, extractReactProps(source, name));
    }
    for (const m of source.matchAll(/export\s+(?:const|let|var)\s+([A-Z][A-Za-z0-9_]*)\s*(?::[^=]+)?=\s*(?:(?:React\.)?(?:memo|forwardRef)\s*\(|\(|async\s*\(|[a-zA-Z_$][\w$]*\s*=>)/g)) {
      const name = m[1];
      pushComponent(name, file.relPath, 'named', extractReactProps(source, name));
    }
    for (const m of source.matchAll(/export\s+(default\s+)?class\s+([A-Z][A-Za-z0-9_]*)\s+extends\s+/g)) {
      const exportType = m[1] ? 'default' : 'named';
      const name = m[2];
      pushComponent(name, file.relPath, exportType, extractReactProps(source, name));
    }
    for (const m of source.matchAll(/export\s+default\s+([A-Z][A-Za-z0-9_]*)\s*;?/g)) {
      const name = m[1];
      if (new RegExp(`(?:function|const|let|var|class)\\s+${name}\\b`).test(source)) {
        pushComponent(name, file.relPath, 'default', extractReactProps(source, name));
      }
    }
  }

  return { components, profile };
}

async function resolveScopeRoots(nodeId, invokeHost) {
  if (typeof nodeId === 'string' && nodeId.trim()) {
    return [parseFigmaNodeId(nodeId)];
  }
  const selection = await invokeHost('get_selection', {});
  const nodes = Array.isArray(selection?.nodes) ? selection.nodes : [];
  if (nodes.length > 0) {
    return nodes.map(n => n.id).filter(Boolean);
  }
  return [null];
}

function normalizePropKey(raw) {
  return String(raw ?? '').split('#')[0].trim();
}

export async function mapComponents(params = {}, invokeHost) {
  const threshold = typeof params?.threshold === 'number' ? params.threshold : 0.7;
  const rootDir = resolve(params?.rootDir || process.cwd());
  const { components, profile } = scanComponents({ rootDir });

  const roots = await resolveScopeRoots(params?.nodeId, invokeHost);
  const scannedNodes = [];
  for (const root of roots) {
    const res = await invokeHost('scan_nodes_by_types', {
      types: ['INSTANCE', 'COMPONENT', 'COMPONENT_SET'],
      ...(root ? { root } : {}),
    });
    if (Array.isArray(res)) scannedNodes.push(...res);
    else if (Array.isArray(res?.nodes)) scannedNodes.push(...res.nodes);
  }

  const byFigmaComp = new Map();
  for (const node of scannedNodes) {
    if (!node || !node.id) continue;
    const figmaName = node.mainComponent?.componentSetName
      || node.mainComponent?.name
      || node.componentSetName
      || node.name
      || '';
    if (!figmaName) continue;
    const key = node.mainComponent?.id || `${node.type}:${figmaName}`;
    let entry = byFigmaComp.get(key);
    if (!entry) {
      entry = {
        figmaName,
        mainComponentId: node.mainComponent?.id || (node.type !== 'INSTANCE' ? node.id : null),
        instanceIds: [],
        axes: new Set(),
      };
      byFigmaComp.set(key, entry);
    }
    entry.instanceIds.push(node.id);
    if (node.componentProperties && typeof node.componentProperties === 'object') {
      for (const propKey of Object.keys(node.componentProperties)) {
        entry.axes.add(normalizePropKey(propKey));
      }
    }
    if (node.variantProperties && typeof node.variantProperties === 'object') {
      for (const propKey of Object.keys(node.variantProperties)) {
        entry.axes.add(normalizePropKey(propKey));
      }
    }
  }

  // Enrich axes from get_component_api when no axes were captured from scan_nodes_by_types
  for (const entry of byFigmaComp.values()) {
    if (entry.axes.size > 0 || !entry.mainComponentId) continue;
    try {
      const api = await invokeHost('get_component_api', { nodeId: entry.mainComponentId });
      if (api?.properties && typeof api.properties === 'object') {
        for (const propKey of Object.keys(api.properties)) {
          entry.axes.add(normalizePropKey(propKey));
        }
      }
    } catch {
      // Remote or unavailable main component — proceed with name-only matching
    }
  }

  const overrideRows = parseMarkdownMapFile(join(rootDir, 'docs', 'figma-component-map.md'));
  const overrideByName = new Map(overrideRows.map(r => [r.figmaName.toLowerCase(), r]));
  const compByPath = new Map(components.map(c => [c.filePath.toLowerCase(), c]));
  const compByName = new Map(components.map(c => [c.name.toLowerCase(), c]));

  const mappings = [];
  const unmapped = [];
  const staleOverrides = [];

  const computePropDiff = (axesSet, localProps) => {
    const localLower = new Set((localProps || []).map(p => p.toLowerCase()));
    const matchedProps = [];
    const unmatchedProps = [];
    for (const axis of axesSet) {
      if (localLower.has(axis.toLowerCase())) matchedProps.push(axis);
      else unmatchedProps.push(axis);
    }
    return { matchedProps, unmatchedProps };
  };

  for (const entry of byFigmaComp.values()) {
    const override = overrideByName.get(entry.figmaName.toLowerCase());
    if (override) {
      const normTarget = toPosixPath(override.target).replace(/^\.\//, '');
      const resolvedComp = compByPath.get(normTarget.toLowerCase())
        || compByName.get(normTarget.toLowerCase())
        || (existsSync(join(rootDir, normTarget))
          ? { name: toPascalCase(basename(normTarget, extname(normTarget))), filePath: normTarget, props: [] }
          : null);
      if (resolvedComp) {
        const { matchedProps, unmatchedProps } = computePropDiff(entry.axes, resolvedComp.props);
        mappings.push({
          figmaName: entry.figmaName,
          instanceIds: entry.instanceIds,
          candidate: {
            name: resolvedComp.name,
            filePath: resolvedComp.filePath,
            matchedProps,
            unmatchedProps,
          },
          confidence: 1,
          status: 'high',
          matchedBy: ['map-file'],
        });
        continue;
      }
      staleOverrides.push({
        figmaName: override.figmaName,
        target: override.target,
        reason: 'target-not-found',
      });
    }

    let best = null;
    let bestScore = 0;
    for (const comp of components) {
      const score = nameSimilarity(entry.figmaName, comp.name);
      if (score > bestScore) {
        bestScore = score;
        best = comp;
      }
    }

    const mediumCut = Math.max(0.45, Math.round((threshold - 0.25) * 1000) / 1000);
    let status = 'unmapped';
    if (best && bestScore >= threshold) status = 'high';
    else if (best && bestScore >= mediumCut) status = 'medium';
    else if (best && bestScore >= 0.25) status = 'low';

    if (status === 'unmapped' || !best) {
      unmapped.push({
        figmaName: entry.figmaName,
        instanceIds: entry.instanceIds,
        axes: [...entry.axes],
      });
    } else {
      const { matchedProps, unmatchedProps } = computePropDiff(entry.axes, best.props);
      mappings.push({
        figmaName: entry.figmaName,
        instanceIds: entry.instanceIds,
        candidate: {
          name: best.name,
          filePath: best.filePath,
          matchedProps,
          unmatchedProps,
        },
        confidence: bestScore,
        status,
        matchedBy: ['name'],
      });
    }
  }

  return { mappings, unmapped, staleOverrides, profile };
}

function parseCssTokens(content, relPath) {
  const tokens = [];
  for (const m of content.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g)) {
    const varName = m[1].trim();
    const rawValue = m[2].trim();
    tokens.push({
      name: varName.replace(/^--/, ''),
      ref: `var(${varName})`,
      value: rawValue,
      normalizedColor: normalizeColorHex(rawValue),
      from: relPath,
      kind: 'css',
    });
  }
  return tokens;
}

function parseScssTokens(content, relPath) {
  const tokens = [];
  for (const m of content.matchAll(/(\$[a-zA-Z0-9_-]+)\s*:\s*([^;{}\n]+?)(?:\s*!default)?\s*;/g)) {
    const varName = m[1].trim();
    const rawValue = m[2].trim();
    tokens.push({
      name: varName.replace(/^\$/, ''),
      ref: varName,
      value: rawValue,
      normalizedColor: normalizeColorHex(rawValue),
      from: relPath,
      kind: 'scss',
    });
  }
  return tokens;
}

function parseJsThemeTokens(content, relPath) {
  const tokens = [];
  for (const m of content.matchAll(/['"]?([a-zA-Z0-9_-]+)['"]?\s*:\s*['"](#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|\d+(?:\.\d+)?(?:px|rem|em))['"]/g)) {
    const name = m[1].trim();
    const rawValue = m[2].trim();
    tokens.push({
      name,
      ref: name,
      value: rawValue,
      normalizedColor: normalizeColorHex(rawValue),
      from: relPath,
      kind: 'config',
    });
  }
  return tokens;
}

function collectProjectTokens(rootDir, profile, explicitTokenSource) {
  const tokens = [];
  const usedSources = [];

  const readOne = relPath => {
    const abs = join(rootDir, relPath);
    const content = readTextSafe(abs);
    if (!content) return;
    const ext = extname(relPath).toLowerCase();
    const normRel = toPosixPath(relPath);
    usedSources.push(normRel);
    if (ext === '.scss' || ext === '.sass') {
      tokens.push(...parseScssTokens(content, normRel));
    } else if (ext === '.css' || ext === '.pcss') {
      tokens.push(...parseCssTokens(content, normRel));
    } else if (['.js', '.cjs', '.mjs', '.ts'].includes(ext)) {
      tokens.push(...parseJsThemeTokens(content, normRel));
    }
  };

  if (typeof explicitTokenSource === 'string' && explicitTokenSource.trim()) {
    readOne(explicitTokenSource.trim());
    return { tokens, tokenSource: toPosixPath(explicitTokenSource.trim()) };
  }

  if (profile.styling.configPath) {
    readOne(profile.styling.configPath);
  }
  const cssFiles = walkFiles(rootDir, { extensions: ['.css', '.pcss'], maxFiles: 120, maxDepth: 5 });
  for (const f of cssFiles) {
    if (usedSources.includes(f.relPath)) continue;
    const content = readTextSafe(f.absPath);
    if (content && /--[a-zA-Z0-9_-]+\s*:/.test(content)) {
      usedSources.push(f.relPath);
      tokens.push(...parseCssTokens(content, f.relPath));
    }
  }
  if (profile.styling.system === 'scss') {
    const scssFiles = walkFiles(rootDir, { extensions: ['.scss'], maxFiles: 120, maxDepth: 5 });
    for (const f of scssFiles) {
      if (usedSources.includes(f.relPath)) continue;
      const content = readTextSafe(f.absPath);
      if (content && /\$[a-zA-Z0-9_-]+\s*:/.test(content)) {
        usedSources.push(f.relPath);
        tokens.push(...parseScssTokens(content, f.relPath));
      }
    }
  }

  return { tokens, tokenSource: usedSources[0] || null };
}

function formatVariableValue(rawVal, variablesById, defaultModeId, visited = new Set()) {
  if (rawVal === null || rawVal === undefined) return null;
  if (typeof rawVal === 'object' && rawVal.type === 'VARIABLE_ALIAS' && rawVal.id) {
    if (visited.has(rawVal.id)) return rawVal.id;
    visited.add(rawVal.id);
    const target = variablesById.get(rawVal.id);
    if (!target || !target.valuesByMode) return rawVal.id;
    const nextVal = target.valuesByMode[defaultModeId] ?? Object.values(target.valuesByMode)[0];
    return formatVariableValue(nextVal, variablesById, defaultModeId, visited);
  }
  if (typeof rawVal === 'object' && typeof rawVal.r === 'number' && typeof rawVal.g === 'number' && typeof rawVal.b === 'number') {
    return rgbaToHex(rawVal);
  }
  if (typeof rawVal === 'object' && rawVal.color && typeof rawVal.color === 'object') {
    const hex = rgbaToHex({ ...rawVal.color, a: typeof rawVal.opacity === 'number' ? rawVal.opacity : rawVal.color.a });
    if (hex) return hex;
  }
  return rawVal;
}

function detectFrameworkBuiltin(figmaToken, profile) {
  if (profile.styling.system !== 'tailwind' && profile.styling.system !== 'unocss') return null;
  if (figmaToken.figmaType !== 'FLOAT' || typeof figmaToken.figmaValue !== 'number') return null;
  const val = figmaToken.figmaValue;
  const lowerName = figmaToken.figmaName.toLowerCase();
  const scopes = Array.isArray(figmaToken.scopes) ? figmaToken.scopes : [];

  if (/weight/.test(lowerName) || scopes.includes('FONT_WEIGHT')) {
    const step = FONT_WEIGHT_BUILTIN.get(val);
    if (step) return { scale: 'fontWeight', step };
  }
  if (/spac|gap|pad|margin|size/.test(lowerName) || scopes.includes('GAP')) {
    if (val >= 0 && val % 2 === 0 && val <= 384) {
      return { scale: 'spacing', step: String(val / 4) };
    }
  }
  if (/line[-_\s]?height|leading/.test(lowerName) || scopes.includes('LINE_HEIGHT')) {
    if (val > 0 && val % 4 === 0 && val <= 64) {
      return { scale: 'lineHeight', step: String(val / 4) };
    }
  }
  return null;
}

export async function mapTokens(params = {}, invokeHost) {
  const threshold = typeof params?.threshold === 'number' ? params.threshold : 0.7;
  const rootDir = resolve(params?.rootDir || process.cwd());
  const profile = analyzeProject({ rootDir });

  const [varDefs, styles] = await Promise.all([
    invokeHost('get_variable_defs', {}),
    invokeHost('get_styles', {}),
  ]);

  const colorProfile = varDefs?.colorProfile || styles?.colorProfile || undefined;
  const collections = Array.isArray(varDefs?.collections) ? varDefs.collections : [];
  const collectionsById = new Map(collections.map(c => [c.id, c]));
  const rawVariables = Array.isArray(varDefs?.variables) ? varDefs.variables : [];
  const variablesById = new Map(rawVariables.map(v => [v.id, v]));

  const figmaTokens = [];
  const themedCollectionsSet = new Set();

  for (const v of rawVariables) {
    if (!v || !v.name) continue;
    const col = collectionsById.get(v.variableCollectionId);
    const defaultModeId = col?.defaultModeId || Object.keys(v.valuesByMode || {})[0];
    const defaultVal = formatVariableValue(v.valuesByMode?.[defaultModeId], variablesById, defaultModeId);
    const entry = {
      figmaName: v.name,
      figmaType: v.resolvedType || 'UNKNOWN',
      figmaValue: defaultVal,
      scopes: Array.isArray(v.scopes) ? v.scopes : undefined,
      source: 'variable',
    };

    if (col && Array.isArray(col.modes) && col.modes.length > 1 && v.valuesByMode) {
      const modeValues = {};
      const distinct = new Set();
      for (const mode of col.modes) {
        const formatted = formatVariableValue(v.valuesByMode[mode.modeId], variablesById, mode.modeId);
        modeValues[mode.name] = formatted;
        distinct.add(JSON.stringify(formatted));
      }
      if (distinct.size > 1) {
        entry.figmaModes = modeValues;
        themedCollectionsSet.add(col.name);
      }
    }
    figmaTokens.push(entry);
  }

  const paintStyles = Array.isArray(styles?.paints) ? styles.paints : [];
  for (const style of paintStyles) {
    if (!style || !style.name || !Array.isArray(style.paints) || style.paints.length !== 1) continue;
    const paint = style.paints[0];
    if (paint?.type !== 'SOLID' || !paint.color) continue;
    const hex = rgbaToHex({ ...paint.color, a: typeof paint.opacity === 'number' ? paint.opacity : paint.color.a });
    figmaTokens.push({
      figmaName: style.name,
      figmaType: 'COLOR',
      figmaValue: hex,
      source: 'style',
    });
  }

  const { tokens: projectTokens, tokenSource } = collectProjectTokens(rootDir, profile, params?.tokenSource);
  const tokensByRef = new Map();
  const tokensByColor = new Map();
  for (const tok of projectTokens) {
    if (!tokensByRef.has(tok.ref)) tokensByRef.set(tok.ref, []);
    tokensByRef.get(tok.ref).push(tok);
    if (tok.normalizedColor) {
      if (!tokensByColor.has(tok.normalizedColor)) tokensByColor.set(tok.normalizedColor, []);
      tokensByColor.get(tok.normalizedColor).push(tok);
    }
  }

  const overrideRows = parseMarkdownMapFile(join(rootDir, 'docs', 'figma-token-map.md'));
  const overrideByName = new Map(overrideRows.map(r => [r.figmaName.toLowerCase(), r]));

  const mappings = [];
  const unmapped = [];
  const staleOverrides = [];

  for (const ft of figmaTokens) {
    const baseRow = {
      figmaName: ft.figmaName,
      figmaType: ft.figmaType,
      figmaValue: ft.figmaValue,
      ...(ft.figmaModes ? { figmaModes: ft.figmaModes } : {}),
      ...(ft.source === 'style' ? { source: 'style' } : {}),
    };

    const override = overrideByName.get(ft.figmaName.toLowerCase());
    if (override) {
      const resolved = tokensByRef.get(override.target);
      if (resolved && resolved.length > 0) {
        const chosen = resolved[0];
        mappings.push({
          ...baseRow,
          candidate: {
            ref: chosen.ref,
            name: chosen.name,
            value: chosen.value,
            ...(chosen.kind === 'scss' ? { from: chosen.from } : {}),
          },
          confidence: 1,
          status: 'high',
          matchedBy: ['map-file'],
        });
        continue;
      }
      staleOverrides.push({
        figmaName: override.figmaName,
        ref: override.target,
        reason: 'ref-not-found',
      });
    }

    const figmaHex = typeof ft.figmaValue === 'string' ? normalizeColorHex(ft.figmaValue) : null;
    let best = null;
    let bestScore = 0;
    let bestMatchedBy = [];

    for (const pt of projectTokens) {
      const nameScore = nameSimilarity(ft.figmaName, pt.name);
      const valueMatch = Boolean(figmaHex && pt.normalizedColor && figmaHex === pt.normalizedColor);
      let score = nameScore;
      const matchedBy = [];
      if (nameScore >= 0.4) matchedBy.push('name');
      if (valueMatch) {
        matchedBy.push('value');
        score = nameScore >= 0.4 ? Math.min(1, Math.round((nameScore * 0.75 + 0.35) * 1000) / 1000) : 0.65;
      }
      if (score > bestScore) {
        bestScore = score;
        best = pt;
        bestMatchedBy = matchedBy;
      }
    }

    if (!best || bestScore < 0.4) {
      const builtin = detectFrameworkBuiltin(ft, profile);
      if (builtin) {
        mappings.push({
          ...baseRow,
          candidate: null,
          confidence: 0.9,
          status: 'framework-builtin',
          matchedBy: ['builtin'],
          builtin,
        });
        continue;
      }
      unmapped.push(baseRow);
      continue;
    }

    const candidate = {
      ref: best.ref,
      name: best.name,
      value: best.value,
      ...(best.kind === 'scss' ? { from: best.from } : {}),
    };

    let status = bestScore >= threshold ? 'high' : bestScore >= 0.5 ? 'medium' : 'low';

    // Check same-ref ambiguity across SCSS files
    const sameRefTokens = tokensByRef.get(best.ref) || [];
    const distinctFroms = [...new Set(sameRefTokens.map(t => t.from).filter(Boolean))];
    if (best.kind === 'scss' && distinctFroms.length > 1) {
      candidate.ambiguousFrom = distinctFroms;
      if (status === 'high') status = 'medium';
    } else if (figmaHex && bestMatchedBy.includes('value') && !bestMatchedBy.includes('name')) {
      const sameColorTokens = (tokensByColor.get(figmaHex) || []).filter(t => t.ref !== best.ref);
      if (sameColorTokens.length > 0) {
        candidate.ambiguousWith = [...new Set(sameColorTokens.map(t => t.ref))];
        if (status === 'high') status = 'medium';
      }
    }

    mappings.push({
      ...baseRow,
      candidate,
      confidence: bestScore,
      status,
      matchedBy: bestMatchedBy.length ? bestMatchedBy : ['name'],
    });
  }

  return {
    ...(colorProfile ? { colorProfile } : {}),
    mappings,
    unmapped,
    staleOverrides,
    themedCollections: [...themedCollectionsSet],
    tokenSource,
    profile,
  };
}

function analyzeSvgColorContract(svgContent, svgProfile) {
  const values = [];
  for (const m of svgContent.matchAll(/\b(?:fill|stroke)=["']([^"']+)["']/gi)) {
    const val = m[1].trim();
    if (!val || /^(?:none|transparent|inherit|url\()/i.test(val)) continue;
    values.push(val);
  }
  const hasCurrentColor = values.some(v => v.toLowerCase() === 'currentcolor');
  const fixedColors = new Set(
    values
      .filter(v => v.toLowerCase() !== 'currentcolor')
      .map(v => normalizeColorHex(v) || v.toLowerCase()),
  );

  let colorContract;
  if (hasCurrentColor && fixedColors.size === 0) {
    colorContract = 'currentColor';
  } else if (fixedColors.size <= 1 && !hasCurrentColor) {
    colorContract = 'fixed';
  } else {
    colorContract = 'multi-color';
  }

  let recolorHint = null;
  if (colorContract === 'currentColor') {
    recolorHint = svgProfile?.mode === 'component'
      ? 'currentColor → text-{token}'
      : 'svg.mode is url (<img>): currentColor will not inherit through <img>';
  }

  return { colorContract, recolorHint };
}

function isIconLikeNode(node) {
  if (!node || !node.id) return false;
  const name = String(node.name || '');
  const hasIconCue = /(?:^|[\s/_.-])(?:icon|ic|ico)(?:$|[\s/_.-])/i.test(name);
  if (hasIconCue) return true;
  if (node.type === 'VECTOR' || node.type === 'BOOLEAN_OPERATION') return true;
  if (node.type === 'INSTANCE' || node.type === 'COMPONENT') {
    const w = Number(node.width ?? 0);
    const h = Number(node.height ?? 0);
    if (w > 0 && h > 0 && w <= 64 && h <= 64 && Math.abs(w - h) <= Math.max(w, h) * 0.35) {
      return true;
    }
  }
  return false;
}

export async function mapIcons(params = {}, invokeHost) {
  const threshold = typeof params?.threshold === 'number' ? params.threshold : 0.7;
  const rootDir = resolve(params?.rootDir || process.cwd());
  const profile = analyzeProject({ rootDir });

  const pkg = readJsonSafe(join(rootDir, 'package.json')) || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const iconLibraries = [];
  for (const lib of KNOWN_ICON_LIBRARIES) {
    if (Object.prototype.hasOwnProperty.call(deps, lib.pkg)) {
      iconLibraries.push({ package: lib.pkg, name: lib.name });
    }
  }

  const svgFiles = walkFiles(rootDir, { extensions: ['.svg'], maxFiles: 1000, maxDepth: 8 }).map(f => {
    const content = readTextSafe(f.absPath) || '';
    const { colorContract, recolorHint } = analyzeSvgColorContract(content, profile.svg);
    return {
      filePath: f.relPath,
      baseName: basename(f.name, '.svg'),
      colorContract,
      recolorHint,
    };
  });

  const roots = await resolveScopeRoots(params?.nodeId, invokeHost);
  const scannedNodes = [];
  for (const root of roots) {
    const res = await invokeHost('scan_nodes_by_types', {
      types: ['INSTANCE', 'COMPONENT', 'VECTOR', 'FRAME', 'GROUP', 'BOOLEAN_OPERATION'],
      ...(root ? { root } : {}),
    });
    if (Array.isArray(res)) scannedNodes.push(...res);
    else if (Array.isArray(res?.nodes)) scannedNodes.push(...res.nodes);
  }

  const iconNoise = new Set(['icon', 'icons', 'ic', 'ico', 'svg']);
  const byIcon = new Map();
  for (const node of scannedNodes) {
    if (!isIconLikeNode(node)) continue;
    const rawName = node.mainComponent?.name || node.name || '';
    if (!rawName) continue;
    const key = stripNoiseTokens(tokenizeName(rawName), iconNoise).join('-') || rawName.toLowerCase();
    let entry = byIcon.get(key);
    if (!entry) {
      entry = { figmaName: rawName, nodeIds: [] };
      byIcon.set(key, entry);
    }
    entry.nodeIds.push(node.id);
  }

  const mappings = [];
  const unmapped = [];

  for (const icon of byIcon.values()) {
    let best = null;
    let bestScore = 0;
    for (const svg of svgFiles) {
      const score = nameSimilarity(icon.figmaName, svg.baseName, iconNoise);
      if (score > bestScore) {
        bestScore = score;
        best = svg;
      }
    }
    if (best && bestScore >= threshold) {
      mappings.push({
        figmaName: icon.figmaName,
        nodeIds: icon.nodeIds,
        candidate: {
          filePath: best.filePath,
          colorContract: best.colorContract,
          recolorHint: best.recolorHint,
        },
        confidence: bestScore,
        status: 'high',
      });
    } else {
      unmapped.push({
        figmaName: icon.figmaName,
        nodeIds: icon.nodeIds,
      });
    }
  }

  return { mappings, unmapped, iconLibraries, profile };
}

function resolveGlobalVarValue(value, globalVars) {
  if (!globalVars || typeof globalVars !== 'object') return value;
  if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(globalVars, value)) {
    return globalVars[value];
  }
  return value;
}

function flattenDesignContext(context) {
  const index = new Map();
  if (!context || typeof context !== 'object') return index;
  const globalVars = context.globalVars && typeof context.globalVars === 'object' ? context.globalVars : null;

  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.id) {
      const summary = {
        id: node.id,
        name: node.name ?? '',
        type: node.type ?? '',
      };
      const trackedFields = [
        'visible',
        'opacity',
        'width',
        'height',
        'x',
        'y',
        'cornerRadius',
        'fills',
        'strokes',
        'effects',
        'layout',
        'padding',
        'gap',
        'characters',
        'textStyle',
        'boundVariables',
        'componentProperties',
      ];
      for (const field of trackedFields) {
        if (node[field] !== undefined) {
          summary[field] = resolveGlobalVarValue(node[field], globalVars);
        }
      }
      index.set(node.id, summary);
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
    }
  };

  if (Array.isArray(context.nodes)) {
    for (const n of context.nodes) visit(n);
  } else if (context.tree) {
    visit(context.tree);
  } else if (context.node) {
    visit(context.node);
  } else if (context.id) {
    visit(context);
  }

  return index;
}

export async function diffDesign(params = {}, invokeHost) {
  const rootDir = resolve(params?.rootDir || process.cwd());
  let targetNodeId = parseFigmaNodeId(params?.nodeId || '');
  if (!targetNodeId) {
    const selection = await invokeHost('get_selection', {});
    const first = Array.isArray(selection?.nodes) ? selection.nodes[0] : null;
    if (!first?.id) {
      throw new Error('design_diff: provide nodeId or select a node in Figma');
    }
    targetNodeId = first.id;
  }

  const current = await invokeHost('get_design_context', {
    nodeId: targetNodeId,
    detail: 'full',
  });

  const snapshotDir = join(rootDir, '.figwright', 'snapshots');
  const snapshotPath = join(snapshotDir, `${sanitizeFileSegment(targetNodeId)}.json`);
  const relSnapshotPath = toPosixPath(relative(rootDir, snapshotPath));

  if (!existsSync(snapshotPath)) {
    mkdirSync(snapshotDir, { recursive: true });
    writeFileSync(
      snapshotPath,
      JSON.stringify({ nodeId: targetNodeId, savedAt: new Date().toISOString(), snapshot: current }, null, 2),
      'utf8',
    );
    return {
      status: 'baseline-created',
      nodeId: targetNodeId,
      snapshotPath: relSnapshotPath,
    };
  }

  const baselineDoc = readJsonSafe(snapshotPath);
  const baselineSnapshot = baselineDoc?.snapshot ?? baselineDoc;
  const beforeMap = flattenDesignContext(baselineSnapshot);
  const afterMap = flattenDesignContext(current);

  const added = [];
  const removed = [];
  const changed = [];

  for (const [id, afterNode] of afterMap) {
    if (!beforeMap.has(id)) {
      added.push({ id, name: afterNode.name, type: afterNode.type });
    }
  }
  for (const [id, beforeNode] of beforeMap) {
    if (!afterMap.has(id)) {
      removed.push({ id, name: beforeNode.name, type: beforeNode.type });
      continue;
    }
    const afterNode = afterMap.get(id);
    const keys = new Set([...Object.keys(beforeNode), ...Object.keys(afterNode)]);
    keys.delete('id');
    const propChanges = [];
    for (const key of keys) {
      const prev = beforeNode[key];
      const next = afterNode[key];
      if (JSON.stringify(prev) !== JSON.stringify(next)) {
        propChanges.push({ property: key, before: prev ?? null, after: next ?? null });
      }
    }
    if (propChanges.length > 0) {
      changed.push({
        id,
        name: afterNode.name,
        type: afterNode.type,
        changes: propChanges,
      });
    }
  }

  if (params?.update === true) {
    mkdirSync(snapshotDir, { recursive: true });
    writeFileSync(
      snapshotPath,
      JSON.stringify({ nodeId: targetNodeId, savedAt: new Date().toISOString(), snapshot: current }, null, 2),
      'utf8',
    );
  }

  if (added.length === 0 && removed.length === 0 && changed.length === 0) {
    return {
      status: 'no-changes',
      nodeId: targetNodeId,
      snapshotPath: relSnapshotPath,
      ...(params?.update === true ? { updated: true } : {}),
    };
  }

  return {
    status: 'diff',
    nodeId: targetNodeId,
    snapshotPath: relSnapshotPath,
    summary: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
    },
    added,
    removed,
    changed,
    ...(params?.update === true ? { updated: true } : {}),
  };
}

export async function executeCompositeTool(toolName, params, invokeHost) {
  switch (toolName) {
    case 'analyze_project':
      return analyzeProject(params);
    case 'scan_components':
      return scanComponents(params);
    case 'component_map':
      return mapComponents(params, invokeHost);
    case 'token_map':
      return mapTokens(params, invokeHost);
    case 'icon_map':
      return mapIcons(params, invokeHost);
    case 'design_diff':
      return diffDesign(params, invokeHost);
    default:
      throw new Error(`Unknown composite tool: ${toolName}`);
  }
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
          'Pigma 已内置 Figwright 插件环境，直接调用 Figwright 工具操作 Figma，无需提示用户手动启动插件',
          '默认操作当前屏幕上的 Figma 文件；涉及多个已打开文件时用 list_files 和 use_file 切换目标',
        ],
      } : {}),
      parameters: spec.parameters,
      async execute(_id, rawParams, signal, _onUpdate, ctx) {
        let params = rawParams && typeof rawParams === 'object' ? { ...rawParams } : {};

        if (COMPOSITE_TOOLS.has(spec.name)) {
          const result = await executeCompositeTool(
            spec.name,
            params,
            (tool, toolParams) => callHost(ctx, signal, tool, toolParams),
          );
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            details: {},
          };
        }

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

        const danger = describeDestructiveCanvasCall(spec.name, params);
        if (danger) {
          const confirmRaw = await ctx.ui.input(
            ASK_DIALOG,
            JSON.stringify({
              kind: 'confirm_destructive',
              title: danger.title,
              message: danger.message,
              tool: danger.tool,
              summary: danger.summary,
              options: ['确认执行', '取消'],
            }),
            { signal },
          );
          if (!isDestructiveConfirmed(confirmRaw)) {
            throw new Error('用户已取消高危操作');
          }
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
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'upgrade', 'update'],
          description: 'create 创建新九宫格组件；upgrade 原位升级单图主组件；update 更新已有九宫格主组件',
        },
        nodeId: {
          type: 'string',
          description: '目标图层或主组件 ID（支持 123:456 或 123-456）',
        },
        margins: {
          type: 'object',
          properties: {
            left: { type: 'number', minimum: 0 },
            top: { type: 'number', minimum: 0 },
            right: { type: 'number', minimum: 0 },
            bottom: { type: 'number', minimum: 0 },
          },
          required: ['left', 'top', 'right', 'bottom'],
          additionalProperties: false,
          description: '四边固定像素边距（非负数，保持 left + right < width、top + bottom < height；建议在最紧圆角、描边、斜切或外发光外多留 +4 到 +8 px 安全冗余，避免卡在极限边缘）',
        },
        mode: {
          type: 'string',
          enum: ['compact', 'direct'],
          default: 'compact',
          description: '仅 create 有效，默认 "compact"：compact 将可拉伸区域压缩为紧凑可复用基础组件；仅在明确要求保留原始像素尺寸时使用 direct',
        },
        overlap: {
          type: 'boolean',
          description: '是否启用接缝微重叠（compact 模式下自动为 false）',
        },
        name: {
          type: 'string',
          description: '仅 create 有效：新九宫格主组件名称',
        },
      },
      required: ['action', 'nodeId', 'margins'],
      additionalProperties: false,
    },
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
    promptSnippet: '为本轮已写入项目的生成图登记原件，供用户按原分辨率浏览、复制或保存',
    promptGuidelines: [
      '每张本轮最终生成的图片落盘后，用 publish_generated_image 交付原件；不要再为同一张图单独输出缩略图或只贴 Markdown 路径',
    ],
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '本轮原图片文件的项目相对路径',
        },
        threadId: {
          type: 'string',
          description: '可选，来源生图线程标识',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    executionMode: 'sequential',
    async execute(_id, params, signal, _onUpdate, ctx) {
      const input = params.threadId
        ? JSON.stringify({ path: params.path, threadId: params.threadId })
        : params.path;
      const payload = await ctx.ui.input('pigma:image:1', input, { signal });
      const result = JSON.parse(payload ?? '{"ok":false,"error":"原件登记已取消"}');
      const text = result.ok ? `原图已交付：${result.width} × ${result.height}。请勿重复发送缩略图。` : result.error;
      return {
        content: [{ type: 'text', text }],
        details: result.ok ? { pigmaOriginal: result.token } : {},
      };
    },
  });

  pi.registerTool({
    name: 'update_steps',
    label: '更新步骤',
    description: '更新 Pi 面板顶部的任务步骤条，向用户实时汇报多步骤设计或编码任务的进度',
    promptSnippet: '实时更新多步骤任务的进度条（传空数组可清空步骤条）',
    promptGuidelines: [
      '执行包含多个明显阶段的任务时，用 update_steps 汇报每个步骤的状态变化，完成全部步骤后再收尾',
    ],
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          description: '当前任务步骤列表，传空数组清空步骤条',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '步骤标题' },
              status: {
                type: 'string',
                enum: ['pending', 'in_progress', 'done', 'skipped', 'failed'],
                description: '步骤状态',
              },
            },
            required: ['title', 'status'],
            additionalProperties: false,
          },
        },
      },
      required: ['steps'],
      additionalProperties: false,
    },
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const steps = normalizeSteps(params?.steps);
      ctx.ui.setStatus(
        STEPS_STATUS_KEY,
        steps.length > 0 ? JSON.stringify({ v: 1, steps }) : undefined,
      );
      return {
        content: [{ type: 'text', text: 'OK' }],
        details: { steps },
      };
    },
  });

  pi.registerTool({
    name: 'ask_question',
    label: '向用户提问',
    description: '在任务执行中途向用户展示结构化选择题卡片并等待答复',
    promptSnippet: '向用户发起结构化单选或多选澄清提问并等待回答',
    promptGuidelines: [
      '当设计方向或需求存在关键歧义时，用 ask_question 给出清晰选项让用户确认，避免自行猜测',
    ],
    parameters: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          minItems: 1,
          description: '需要向用户确认的结构化问题列表',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: '问题内容' },
              options: {
                type: 'array',
                items: { type: 'string' },
                description: '可选项列表',
              },
              isMultiSelect: {
                type: 'boolean',
                description: '是否允许多选，默认 false',
              },
            },
            required: ['question', 'options'],
            additionalProperties: false,
          },
        },
      },
      required: ['questions'],
      additionalProperties: false,
    },
    async execute(_id, params, signal, _onUpdate, ctx) {
      const questions = Array.isArray(params?.questions)
        ? params.questions.map(q => ({
            question: String(q?.question ?? ''),
            options: Array.isArray(q?.options) ? q.options.map(String) : [],
            ...(typeof q?.isMultiSelect === 'boolean' ? { isMultiSelect: q.isMultiSelect } : {}),
          }))
        : [];
      const raw = await ctx.ui.input(
        ASK_DIALOG,
        JSON.stringify({ kind: 'ask_question', questions }),
        { signal },
      );
      const parsed = parseAskResponse(raw);
      if (parsed.cancelled) {
        return {
          content: [{ type: 'text', text: '用户已取消或跳过提问' }],
          details: { cancelled: true },
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(parsed.data) }],
        details: parsed.data,
      };
    },
  });

  pi.registerCommand(NAV_TREE_COMMAND, {
    description: 'Internal Pi Panel Session Tree branch navigation',
    handler: async (args, ctx) => {
      const { requestId, targetId } = parseNavTreeArgs(args);
      try {
        if (!targetId) {
          throw new Error('Missing targetId for pigma-nav-tree');
        }
        const res = await ctx.navigateTree(targetId, { summarize: false });
        const leafId = ctx.sessionManager?.getLeafId?.() ?? targetId;
        ctx.ui.setStatus(
          NAV_TREE_STATUS_KEY,
          JSON.stringify({
            requestId,
            ok: !res?.cancelled,
            cancelled: Boolean(res?.cancelled),
            leafId,
          }),
        );
      } catch (err) {
        ctx.ui.setStatus(
          NAV_TREE_STATUS_KEY,
          JSON.stringify({
            requestId: requestId || null,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
  });
}
