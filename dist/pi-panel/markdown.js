// Safe DOM-only streaming Markdown renderer adapted from assistant-ui (MIT License).
// Upstream: https://github.com/assistant-ui/assistant-ui
// Commit: 4d93430197e23774607467338fd778818fc8e085
// Source: packages/ui/src/components/react/assistant-ui/elements/markdown-text.tsx
// Copyright (c) 2026 AgentbaseAI Inc. See THIRD_PARTY_NOTICES.txt.
//
// Zero external dependencies; pure DOM APIs (never uses innerHTML or remote fetches).

const MAX_QUOTE_DEPTH = 6;
const WORD_CHAR_RE = /[A-Za-z0-9]/;
const SAFE_SCHEME_RE = /^(?:https?:\/\/|mailto:)/i;
const HTTPS_SCHEME_RE = /^https:\/\//i;
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$|^\s*\|\s*:?-{3,}:?\s*\|?\s*$|^\s*:?-{3,}:?\s*\|\s*$/;
const HR_RE = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const UL_RE = /^ {0,3}[-*+]\s+(.*)$/;
const TASK_ITEM_RE = /^\[([ xX])\]\s+(.*)$/;
const OL_RE = /^ {0,3}(\d{1,9})[.)]\s+(.*)$/;
const QUOTE_RE = /^ {0,3}>\s?/;
const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i;
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_COLOR_RE = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i;
const RGBA_COLOR_RE = /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0(?:\.\d+)?|1(?:\.0+)?|\.\d+)\s*\)$/i;
const INLINE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/;
const INLINE_RGB_COLOR_RE = /^rgba?\([^)\n]{5,48}\)/i;
const COLLAPSE_CODE_MIN_LINES = 18;
const COLLAPSE_TABLE_MIN_COLS = 4;
const COLLAPSE_TABLE_MIN_ROWS = 6;
const MAX_HIGHLIGHT_CHARS = 40000;

const ALERT_LABELS = {
  note: '备注',
  tip: '提示',
  important: '重要',
  warning: '注意',
  caution: '警告',
};

const LANG_EXPORT_EXT = {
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

const JS_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally',
  'for', 'from', 'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
  'let', 'new', 'null', 'of', 'private', 'protected', 'public', 'readonly', 'return',
  'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof',
  'undefined', 'var', 'void', 'while', 'yield',
]);

const RUST_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
  'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod',
  'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super',
  'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while',
]);

const PY_KEYWORDS = new Set([
  'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
  'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
  'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
  'True', 'try', 'while', 'with', 'yield',
]);

const SH_KEYWORDS = new Set([
  'case', 'do', 'done', 'elif', 'else', 'esac', 'export', 'fi', 'for', 'function',
  'if', 'in', 'local', 'readonly', 'return', 'select', 'then', 'until', 'while',
]);

const PS_KEYWORDS = new Set([
  'begin', 'break', 'catch', 'class', 'continue', 'do', 'else', 'elseif', 'end', 'enum',
  'exit', 'filter', 'finally', 'for', 'foreach', 'function', 'if', 'in', 'param',
  'process', 'return', 'switch', 'throw', 'trap', 'try', 'until', 'while',
]);

const SQL_KEYWORDS = new Set([
  'ADD', 'ALL', 'ALTER', 'AND', 'AS', 'ASC', 'BETWEEN', 'BY', 'CASE', 'CREATE',
  'DEFAULT', 'DELETE', 'DESC', 'DISTINCT', 'DROP', 'ELSE', 'END', 'EXISTS', 'FALSE',
  'FOREIGN', 'FROM', 'GROUP', 'HAVING', 'IN', 'INDEX', 'INNER', 'INSERT', 'INTO', 'IS',
  'JOIN', 'KEY', 'LEFT', 'LIKE', 'LIMIT', 'NOT', 'NULL', 'OFFSET', 'ON', 'OR', 'ORDER',
  'OUTER', 'PRIMARY', 'REFERENCES', 'RIGHT', 'SELECT', 'SET', 'TABLE', 'THEN', 'TRUE',
  'UNION', 'UPDATE', 'VALUES', 'WHEN', 'WHERE',
]);

function isValidColorLiteral(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return false;
  if (HEX_COLOR_RE.test(value)) return true;
  const rgb = RGB_COLOR_RE.exec(value);
  if (rgb) {
    return Number(rgb[1]) <= 255 && Number(rgb[2]) <= 255 && Number(rgb[3]) <= 255;
  }
  const rgba = RGBA_COLOR_RE.exec(value);
  if (rgba) {
    const a = Number(rgba[4]);
    return Number(rgba[1]) <= 255 && Number(rgba[2]) <= 255 && Number(rgba[3]) <= 255 && Number.isFinite(a) && a >= 0 && a <= 1;
  }
  return false;
}

function createColorSwatchButton(color, options = {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'aui-md-color-swatch';
  btn.setAttribute('data-color', color);
  btn.setAttribute('title', `复制色值 ${color}`);
  btn.setAttribute('aria-label', `复制色值 ${color}`);
  btn.style.backgroundColor = color;
  let copiedTimer = null;
  btn.addEventListener('click', event => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    if (options.onCopy) {
      options.onCopy(color);
    } else {
      void defaultCopyText(color);
    }
    btn.setAttribute('data-copied', 'true');
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      btn.removeAttribute('data-copied');
      copiedTimer = null;
    }, 1200);
    copiedTimer?.unref?.();
  });
  return btn;
}

function isSafeDisplayUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  return SAFE_SCHEME_RE.test(trimmed);
}

export function normalizeFigmaNodeId(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const decoded = text.replace(/%3a/gi, ':');
  // Normalize hyphenated Figma node IDs (e.g. 12-34 or I12-34;56-78) to colon form
  return decoded.replace(/(\d+)-(\d+)/g, '$1:$2');
}

export function parseFigmaNodeUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  const nodeOnly = /^figma:\/\/node\/([^/?#\s]+)(?:[?#].*)?$/i.exec(trimmed);
  if (nodeOnly) {
    const nodeId = normalizeFigmaNodeId(nodeOnly[1]);
    return nodeId ? { nodeId, fileKey: null } : null;
  }
  const withFile = /^figma:\/\/file\/([^/?#\s]+)\/node\/([^/?#\s]+)(?:[?#].*)?$/i.exec(trimmed);
  if (withFile) {
    const fileKey = withFile[1].trim();
    const nodeId = normalizeFigmaNodeId(withFile[2]);
    return nodeId ? { nodeId, fileKey: fileKey || null } : null;
  }
  return null;
}

export function createNodePillNode(label, { nodeId, fileKey }, options = {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pi-node-pill';
  btn.setAttribute('data-node-id', nodeId);
  if (fileKey) {
    btn.setAttribute('data-file-key', fileKey);
  }
  const displayLabel = String(label ?? '').trim() || nodeId;
  btn.textContent = displayLabel;
  btn.setAttribute('title', `在画布中定位：${displayLabel} (${nodeId})`);
  btn.addEventListener('click', event => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    options.onRevealNode?.({ nodeId, fileKey: fileKey || null, label: displayLabel });
  });
  return btn;
}

function appendText(container, text) {
  if (!text) return;
  container.append(document.createTextNode(text));
}

function findClosingDelimiter(text, start, delim, requireWordBoundary) {
  const len = delim.length;
  let pos = start;
  while (pos < text.length) {
    const idx = text.indexOf(delim, pos);
    if (idx < 0) return -1;
    if (idx > start && text[idx - 1] === '\\') {
      pos = idx + 1;
      continue;
    }
    if (idx === start) {
      pos = idx + len;
      continue;
    }
    if (requireWordBoundary) {
      const after = text[idx + len] ?? '';
      if (WORD_CHAR_RE.test(after)) {
        pos = idx + 1;
        continue;
      }
    }
    return idx;
  }
  return -1;
}

function parseLinkTarget(text, openParenIdx) {
  let depth = 0;
  for (let i = openParenIdx + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i++;
      continue;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      if (depth === 0) {
        let raw = text.slice(openParenIdx + 1, i).trim();
        if (raw.startsWith('<') && raw.includes('>')) {
          raw = raw.slice(1, raw.indexOf('>')).trim();
        } else {
          // Strip optional title like `https://example.com "title"`
          const spaceIdx = raw.search(/\s+/);
          if (spaceIdx > 0) raw = raw.slice(0, spaceIdx);
        }
        return { url: raw, endIdx: i };
      }
      depth--;
    }
  }
  return null;
}

function createSafeLinkNode(label, url, renderLabelInline, options = {}) {
  const trimmedUrl = String(url ?? '').trim();
  if (typeof options.onOpenExternalUrl === 'function' && isSafeDisplayUrl(trimmedUrl) && HTTPS_SCHEME_RE.test(trimmedUrl)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aui-md-link aui-md-ext-link';
    btn.setAttribute('title', trimmedUrl);
    btn.setAttribute('data-href', trimmedUrl);
    if (renderLabelInline) {
      renderInlineSafe(btn, label, 0, options);
    } else {
      btn.textContent = label;
    }
    btn.addEventListener('click', event => {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      options.onOpenExternalUrl(trimmedUrl);
    });
    return btn;
  }
  const span = document.createElement('span');
  span.className = 'aui-md-link';
  span.setAttribute('role', 'note');
  span.setAttribute('title', trimmedUrl);
  span.setAttribute('data-href', trimmedUrl);
  if (renderLabelInline) {
    renderInlineSafe(span, label, 0, options);
  } else {
    span.textContent = label;
  }
  return span;
}

export function renderInlineSafe(container, input, depthOrOptions = 0, maybeOptions = {}) {
  const depth = typeof depthOrOptions === 'number' ? depthOrOptions : 0;
  const options = typeof depthOrOptions === 'object' && depthOrOptions !== null
    ? depthOrOptions
    : (maybeOptions || {});
  const text = String(input ?? '');
  if (!text) return;
  if (depth > 8) {
    appendText(container, text);
    return;
  }

  let buf = '';
  let i = 0;
  const flush = () => {
    if (buf) {
      appendText(container, buf);
      buf = '';
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // Backslash escapes
    if (ch === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~|<>]/.test(text[i + 1])) {
      buf += text[i + 1];
      i += 2;
      continue;
    }

    // Inline code (`code` or ``code``)
    if (ch === '`') {
      let tickEnd = i;
      while (tickEnd < text.length && text[tickEnd] === '`') tickEnd++;
      const ticks = text.slice(i, tickEnd);
      const closeIdx = text.indexOf(ticks, tickEnd);
      if (closeIdx > tickEnd) {
        flush();
        let codeStr = text.slice(tickEnd, closeIdx);
        if (codeStr.length >= 2 && codeStr.startsWith(' ') && codeStr.endsWith(' ') && /[^ ]/.test(codeStr)) {
          codeStr = codeStr.slice(1, -1);
        }
        const code = document.createElement('code');
        code.className = 'aui-md-inline-code';
        code.textContent = codeStr;
        const trimmedColor = codeStr.trim();
        if (isValidColorLiteral(trimmedColor)) {
          container.append(createColorSwatchButton(trimmedColor, options), code);
        } else {
          container.append(code);
        }
        i = closeIdx + ticks.length;
        continue;
      }
    }

    // Markdown image `![alt](url)` -> never fetch remote images; render as inert plain text
    if (ch === '!' && text[i + 1] === '[') {
      const closeBracket = text.indexOf(']', i + 2);
      if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
        const target = parseLinkTarget(text, closeBracket + 1);
        if (target) {
          flush();
          const alt = text.slice(i + 2, closeBracket).trim();
          appendText(container, alt ? `[图片：${alt}]` : '[图片]');
          i = target.endIdx + 1;
          continue;
        }
      }
    }

    // Markdown link `[label](url)` -> figma:// node pills or non-navigating safe display for http(s)/mailto
    if (ch === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
        const target = parseLinkTarget(text, closeBracket + 1);
        if (target) {
          const label = text.slice(i + 1, closeBracket);
          const figmaTarget = parseFigmaNodeUrl(target.url);
          if (figmaTarget) {
            flush();
            container.append(createNodePillNode(label, figmaTarget, options));
            i = target.endIdx + 1;
            continue;
          }
          if (isSafeDisplayUrl(target.url)) {
            flush();
            container.append(createSafeLinkNode(label, target.url, true, options));
            i = target.endIdx + 1;
            continue;
          }
          // Dangerous schemes (javascript:, data:, vbscript:, etc.) stay inert plain text
          buf += text.slice(i, target.endIdx + 1);
          i = target.endIdx + 1;
          continue;
        }
      }
    }

    // Bare http(s) URL -> non-navigating safe display
    if ((ch === 'h' || ch === 'H') && /^https?:\/\//i.test(text.slice(i))) {
      const match = /^https?:\/\/[^\s<>()[\]"'`]+/i.exec(text.slice(i));
      if (match) {
        let url = match[0];
        while (/[.,;:!?。，；：！？]$/.test(url)) url = url.slice(0, -1);
        if (isSafeDisplayUrl(url)) {
          flush();
          container.append(createSafeLinkNode(url, url, false, options));
          i += url.length;
          continue;
        }
      }
    }

    // Inline color literals (#RGB, #RRGGBB, #RRGGBBAA, rgb(...), rgba(...))
    if (ch === '#' && !/[0-9a-zA-Z_&#]/.test(text[i - 1] ?? '')) {
      const hexMatch = INLINE_HEX_COLOR_RE.exec(text.slice(i));
      if (hexMatch && isValidColorLiteral(hexMatch[0])) {
        flush();
        container.append(createColorSwatchButton(hexMatch[0], options));
        appendText(container, hexMatch[0]);
        i += hexMatch[0].length;
        continue;
      }
    }
    if ((ch === 'r' || ch === 'R') && !/[0-9a-zA-Z_-]/.test(text[i - 1] ?? '')) {
      const rgbMatch = INLINE_RGB_COLOR_RE.exec(text.slice(i));
      if (rgbMatch && isValidColorLiteral(rgbMatch[0])) {
        flush();
        container.append(createColorSwatchButton(rgbMatch[0], options));
        appendText(container, rgbMatch[0]);
        i += rgbMatch[0].length;
        continue;
      }
    }

    // Bold + italic `***text***`
    if (text.startsWith('***', i)) {
      const closeIdx = findClosingDelimiter(text, i + 3, '***', false);
      if (closeIdx > i + 3) {
        flush();
        const strong = document.createElement('strong');
        const em = document.createElement('em');
        renderInlineSafe(em, text.slice(i + 3, closeIdx), depth + 1, options);
        strong.append(em);
        container.append(strong);
        i = closeIdx + 3;
        continue;
      }
    }

    // Bold `**text**` or `__text__`
    if (text.startsWith('**', i) || (text.startsWith('__', i) && !WORD_CHAR_RE.test(text[i - 1] ?? ''))) {
      const delim = text.slice(i, i + 2);
      const closeIdx = findClosingDelimiter(text, i + 2, delim, delim === '__');
      if (closeIdx > i + 2) {
        flush();
        const strong = document.createElement('strong');
        renderInlineSafe(strong, text.slice(i + 2, closeIdx), depth + 1, options);
        container.append(strong);
        i = closeIdx + 2;
        continue;
      }
    }

    // Strikethrough `~~text~~`
    if (text.startsWith('~~', i)) {
      const closeIdx = findClosingDelimiter(text, i + 2, '~~', false);
      if (closeIdx > i + 2) {
        flush();
        const del = document.createElement('del');
        del.className = 'aui-md-del';
        renderInlineSafe(del, text.slice(i + 2, closeIdx), depth + 1, options);
        container.append(del);
        i = closeIdx + 2;
        continue;
      }
    }

    // Italic `*text*` or `_text_` (avoid breaking snake_case_identifiers)
    if (ch === '*' || (ch === '_' && !WORD_CHAR_RE.test(text[i - 1] ?? ''))) {
      if (text[i + 1] !== ch && text[i + 1] !== ' ') {
        const closeIdx = findClosingDelimiter(text, i + 1, ch, ch === '_');
        if (closeIdx > i + 1 && text[closeIdx - 1] !== ' ') {
          flush();
          const em = document.createElement('em');
          renderInlineSafe(em, text.slice(i + 1, closeIdx), depth + 1, options);
          container.append(em);
          i = closeIdx + 1;
          continue;
        }
      }
    }

    buf += ch;
    i++;
  }

  flush();
}

async function defaultCopyText(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  return false;
}

function appendTokenSpan(container, tokenClass, value) {
  if (!value) return;
  if (!tokenClass) {
    container.append(document.createTextNode(value));
    return;
  }
  const span = document.createElement('span');
  span.className = tokenClass;
  span.textContent = value;
  container.append(span);
}

function normalizeHighlightLang(language) {
  const raw = String(language ?? '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'javascript' || raw === 'js' || raw === 'jsx' || raw === 'typescript' || raw === 'ts' || raw === 'tsx') {
    return 'js';
  }
  if (raw === 'json') return 'json';
  if (raw === 'css') return 'css';
  if (raw === 'html' || raw === 'xml') return 'html';
  if (raw === 'rust' || raw === 'rs') return 'rust';
  if (raw === 'py' || raw === 'python') return 'py';
  if (raw === 'sh' || raw === 'bash') return 'sh';
  if (raw === 'powershell' || raw === 'pwsh') return 'powershell';
  if (raw === 'sql') return 'sql';
  return '';
}

function scanQuotedString(src, start, quote, allowMultiline = false) {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length) {
      i += 2;
      continue;
    }
    if (!allowMultiline && ch === '\n') return i;
    if (ch === quote) return i + 1;
    i++;
  }
  return src.length;
}

function tokenizeHtmlInto(codeEl, src) {
  let i = 0;
  let plainStart = 0;
  const flushPlain = end => {
    if (end > plainStart) {
      appendTokenSpan(codeEl, '', src.slice(plainStart, end));
    }
  };
  while (i < src.length) {
    if (src.startsWith('<!--', i)) {
      flushPlain(i);
      const end = src.indexOf('-->', i + 4);
      const next = end >= 0 ? end + 3 : src.length;
      appendTokenSpan(codeEl, 'aui-tok-comment', src.slice(i, next));
      i = next;
      plainStart = i;
      continue;
    }
    if (src[i] === '<' && (src[i + 1] === '/' || /[A-Za-z!?]/.test(src[i + 1] ?? ''))) {
      flushPlain(i);
      let j = i + 1;
      if (src[j] === '/') j++;
      appendTokenSpan(codeEl, '', src.slice(i, j));
      const tagStart = j;
      while (j < src.length && /[A-Za-z0-9:_-]/.test(src[j])) j++;
      if (j > tagStart) {
        appendTokenSpan(codeEl, 'aui-tok-keyword', src.slice(tagStart, j));
      }
      while (j < src.length && src[j] !== '>') {
        if (src[j] === '"' || src[j] === "'") {
          const end = scanQuotedString(src, j, src[j], true);
          appendTokenSpan(codeEl, 'aui-tok-string', src.slice(j, end));
          j = end;
          continue;
        }
        if (/[A-Za-z_:@-]/.test(src[j])) {
          const attrStart = j;
          while (j < src.length && /[A-Za-z0-9_.:@-]/.test(src[j])) j++;
          appendTokenSpan(codeEl, 'aui-tok-prop', src.slice(attrStart, j));
          continue;
        }
        const rawStart = j;
        while (j < src.length && src[j] !== '>' && src[j] !== '"' && src[j] !== "'" && !/[A-Za-z_:@-]/.test(src[j])) j++;
        appendTokenSpan(codeEl, '', src.slice(rawStart, j));
      }
      if (j < src.length && src[j] === '>') {
        appendTokenSpan(codeEl, '', '>');
        j++;
      }
      i = j;
      plainStart = i;
      continue;
    }
    i++;
  }
  flushPlain(src.length);
}

function tokenizeCssInto(codeEl, src) {
  let i = 0;
  let plainStart = 0;
  const flushPlain = end => {
    if (end > plainStart) {
      appendTokenSpan(codeEl, '', src.slice(plainStart, end));
    }
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '*') {
      flushPlain(i);
      const end = src.indexOf('*/', i + 2);
      const next = end >= 0 ? end + 2 : src.length;
      appendTokenSpan(codeEl, 'aui-tok-comment', src.slice(i, next));
      i = next;
      plainStart = i;
      continue;
    }
    if (ch === '"' || ch === "'") {
      flushPlain(i);
      const next = scanQuotedString(src, i, ch, false);
      appendTokenSpan(codeEl, 'aui-tok-string', src.slice(i, next));
      i = next;
      plainStart = i;
      continue;
    }
    if (ch === '@' && /[A-Za-z-]/.test(src[i + 1] ?? '')) {
      flushPlain(i);
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_-]/.test(src[j])) j++;
      appendTokenSpan(codeEl, 'aui-tok-keyword', src.slice(i, j));
      i = j;
      plainStart = i;
      continue;
    }
    if (ch === '#') {
      const hex = INLINE_HEX_COLOR_RE.exec(src.slice(i));
      if (hex) {
        flushPlain(i);
        appendTokenSpan(codeEl, 'aui-tok-number', hex[0]);
        i += hex[0].length;
        plainStart = i;
        continue;
      }
    }
    if (/[A-Za-z-]/.test(ch) && !/[A-Za-z0-9_-]/.test(src[i - 1] ?? '')) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_-]/.test(src[j])) j++;
      let k = j;
      while (k < src.length && (src[k] === ' ' || src[k] === '\t')) k++;
      if (src[k] === ':') {
        flushPlain(i);
        appendTokenSpan(codeEl, 'aui-tok-prop', src.slice(i, j));
        i = j;
        plainStart = i;
        continue;
      }
    }
    if (/[0-9]/.test(ch) && !/[A-Za-z0-9_-]/.test(src[i - 1] ?? '')) {
      const numMatch = /^\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s|deg|fr)?/i.exec(src.slice(i));
      if (numMatch) {
        flushPlain(i);
        appendTokenSpan(codeEl, 'aui-tok-number', numMatch[0]);
        i += numMatch[0].length;
        plainStart = i;
        continue;
      }
    }
    i++;
  }
  flushPlain(src.length);
}

function tokenizeGenericInto(codeEl, src, lang) {
  const isJson = lang === 'json';
  const isSql = lang === 'sql';
  const isPy = lang === 'py';
  const isSh = lang === 'sh';
  const isPs = lang === 'powershell';
  const isJs = lang === 'js';
  const isRust = lang === 'rust';
  const keywords = isJs
    ? JS_KEYWORDS
    : isRust
      ? RUST_KEYWORDS
      : isPy
        ? PY_KEYWORDS
        : isSh
          ? SH_KEYWORDS
          : isPs
            ? PS_KEYWORDS
            : isSql
              ? SQL_KEYWORDS
              : null;

  let i = 0;
  let plainStart = 0;
  const flushPlain = end => {
    if (end > plainStart) {
      appendTokenSpan(codeEl, '', src.slice(plainStart, end));
    }
  };

  while (i < src.length) {
    const ch = src[i];

    // Comments
    if ((isJs || isRust) && ch === '/' && src[i + 1] === '/') {
      flushPlain(i);
      const nl = src.indexOf('\n', i + 2);
      const next = nl >= 0 ? nl : src.length;
      appendTokenSpan(codeEl, 'aui-tok-comment', src.slice(i, next));
      i = next;
      plainStart = i;
      continue;
    }
    if ((isJs || isRust || isSql) && ch === '/' && src[i + 1] === '*') {
      flushPlain(i);
      const end = src.indexOf('*/', i + 2);
      const next = end >= 0 ? end + 2 : src.length;
      appendTokenSpan(codeEl, 'aui-tok-comment', src.slice(i, next));
      i = next;
      plainStart = i;
      continue;
    }
    if (isSql && ch === '-' && src[i + 1] === '-') {
      flushPlain(i);
      const nl = src.indexOf('\n', i + 2);
      const next = nl >= 0 ? nl : src.length;
      appendTokenSpan(codeEl, 'aui-tok-comment', src.slice(i, next));
      i = next;
      plainStart = i;
      continue;
    }
    if (isPs && ch === '<' && src[i + 1] === '#') {
      flushPlain(i);
      const end = src.indexOf('#>', i + 2);
      const next = end >= 0 ? end + 2 : src.length;
      appendTokenSpan(codeEl, 'aui-tok-comment', src.slice(i, next));
      i = next;
      plainStart = i;
      continue;
    }
    if ((isPy || isSh || isPs) && ch === '#') {
      flushPlain(i);
      const nl = src.indexOf('\n', i + 1);
      const next = nl >= 0 ? nl : src.length;
      appendTokenSpan(codeEl, 'aui-tok-comment', src.slice(i, next));
      i = next;
      plainStart = i;
      continue;
    }

    // Strings
    if (isPy && ((ch === '"' && src.startsWith('"""', i)) || (ch === "'" && src.startsWith("'''", i)))) {
      flushPlain(i);
      const triple = src.slice(i, i + 3);
      const end = src.indexOf(triple, i + 3);
      const next = end >= 0 ? end + 3 : src.length;
      appendTokenSpan(codeEl, 'aui-tok-string', src.slice(i, next));
      i = next;
      plainStart = i;
      continue;
    }
    if (ch === '"' || (ch === "'" && !isJson) || (ch === '`' && isJs)) {
      flushPlain(i);
      const next = scanQuotedString(src, i, ch, ch === '`');
      let tokenClass = 'aui-tok-string';
      if (isJson && ch === '"') {
        let k = next;
        while (k < src.length && (src[k] === ' ' || src[k] === '\t')) k++;
        if (src[k] === ':') tokenClass = 'aui-tok-prop';
      }
      appendTokenSpan(codeEl, tokenClass, src.slice(i, next));
      i = next;
      plainStart = i;
      continue;
    }

    // PowerShell variables and flags
    if (isPs && ch === '$' && /[A-Za-z_]/.test(src[i + 1] ?? '')) {
      flushPlain(i);
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_:]/.test(src[j])) j++;
      appendTokenSpan(codeEl, 'aui-tok-prop', src.slice(i, j));
      i = j;
      plainStart = i;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && !/[A-Za-z0-9_$]/.test(src[i - 1] ?? '')) {
      const numMatch = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/.exec(src.slice(i));
      if (numMatch) {
        flushPlain(i);
        appendTokenSpan(codeEl, 'aui-tok-number', numMatch[0]);
        i += numMatch[0].length;
        plainStart = i;
        continue;
      }
    }

    // Identifiers, keywords, and properties
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      const word = src.slice(i, j);
      let tokenClass = '';
      if (isJson) {
        if (word === 'true' || word === 'false' || word === 'null') tokenClass = 'aui-tok-keyword';
      } else if (keywords && (isSql ? keywords.has(word.toUpperCase()) : keywords.has(word))) {
        tokenClass = 'aui-tok-keyword';
      } else if ((isJs || isRust || isPy) && src[i - 1] === '.') {
        tokenClass = 'aui-tok-prop';
      } else if (isJs) {
        let k = j;
        while (k < src.length && (src[k] === ' ' || src[k] === '\t')) k++;
        if (src[k] === ':' && src[k + 1] !== ':') tokenClass = 'aui-tok-prop';
      }
      if (tokenClass) {
        flushPlain(i);
        appendTokenSpan(codeEl, tokenClass, word);
        i = j;
        plainStart = i;
        continue;
      }
      i = j;
      continue;
    }

    i++;
  }
  flushPlain(src.length);
}

function renderHighlightedCode(codeEl, language, codeText) {
  const lang = normalizeHighlightLang(language);
  if (!lang || !codeText || codeText.length > MAX_HIGHLIGHT_CHARS) {
    codeEl.textContent = codeText;
    return;
  }
  if (lang === 'html') {
    tokenizeHtmlInto(codeEl, codeText);
  } else if (lang === 'css') {
    tokenizeCssInto(codeEl, codeText);
  } else {
    tokenizeGenericInto(codeEl, codeText, lang);
  }
}

function defaultExportFilename(kind, language) {
  if (kind === 'table') return 'table.md';
  const ext = LANG_EXPORT_EXT[String(language ?? '').trim().toLowerCase()] || 'txt';
  return `snippet.${ext}`;
}

function createActionFullscreenButton({ title, kind, rawText, language = '' }, options = {}) {
  const fullscreenBtn = document.createElement('button');
  fullscreenBtn.type = 'button';
  fullscreenBtn.className = 'aui-md-collapsible-btn';
  fullscreenBtn.setAttribute('data-action', 'fullscreen');
  fullscreenBtn.textContent = '全屏查看';
  fullscreenBtn.addEventListener('click', () => {
    options.onOpenFullscreen?.({ title, kind, text: rawText, language });
  });
  return fullscreenBtn;
}

function createActionCopyButton(rawText, options = {}) {
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'aui-md-collapsible-btn';
  copyBtn.setAttribute('data-action', 'copy');
  copyBtn.textContent = '复制';
  let resetTimer = null;
  copyBtn.addEventListener('click', async () => {
    try {
      const ok = options.onCopy
        ? await options.onCopy(rawText)
        : await defaultCopyText(rawText);
      copyBtn.textContent = ok === false ? '复制失败' : '已复制';
      copyBtn.dataset.copied = ok === false ? 'false' : 'true';
    } catch {
      copyBtn.textContent = '复制失败';
      copyBtn.dataset.copied = 'false';
    }
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copyBtn.textContent = '复制';
      copyBtn.dataset.copied = 'false';
      resetTimer = null;
    }, 1500);
    resetTimer?.unref?.();
  });
  return copyBtn;
}

function wrapCollapsibleBlock(contentEl, { kind, title, metaLabel, rawText, language = '', extraActions = [] }, options = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'aui-md-collapsible';
  wrap.setAttribute('data-collapsed', 'true');
  wrap.setAttribute('data-kind', kind);

  const toolbar = document.createElement('div');
  toolbar.className = 'aui-md-collapsible-toolbar';

  const meta = document.createElement('span');
  meta.className = 'aui-md-collapsible-meta';
  meta.textContent = metaLabel;

  const actions = document.createElement('div');
  actions.className = 'aui-md-collapsible-actions';

  const fullscreenBtn = createActionFullscreenButton({ title, kind, rawText, language }, options);
  const copyBtn = createActionCopyButton(rawText, options);

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'aui-md-collapsible-btn';
  exportBtn.setAttribute('data-action', 'export');
  exportBtn.textContent = '导出';
  exportBtn.addEventListener('click', () => {
    options.onExportText?.({
      defaultName: defaultExportFilename(kind, language),
      content: rawText,
    });
  });

  actions.append(...extraActions, fullscreenBtn, copyBtn, exportBtn);
  toolbar.append(meta, actions);

  const body = document.createElement('div');
  body.className = 'aui-md-collapsible-body';
  body.append(contentEl);

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aui-md-collapsible-toggle';
  toggleBtn.setAttribute('data-action', 'toggle-collapse');
  toggleBtn.setAttribute('aria-expanded', 'false');
  toggleBtn.textContent = '展开全部';
  toggleBtn.addEventListener('click', () => {
    const isCollapsed = wrap.getAttribute('data-collapsed') !== 'false';
    const nextCollapsed = !isCollapsed;
    wrap.setAttribute('data-collapsed', nextCollapsed ? 'true' : 'false');
    toggleBtn.setAttribute('aria-expanded', nextCollapsed ? 'false' : 'true');
    toggleBtn.textContent = nextCollapsed ? '展开全部' : '收起';
  });

  wrap.append(toolbar, body, toggleBtn);
  return wrap;
}

function createCodeBlock(language, codeText, options = {}) {
  const wrapper = document.createElement('div');
  wrapper.className = 'aui-md-code-block';
  wrapper.setAttribute('data-wrap', 'true');

  const header = document.createElement('div');
  header.className = 'aui-code-header aui-md-code-header';

  const lang = document.createElement('span');
  lang.className = 'aui-code-lang aui-md-code-lang';
  lang.textContent = language || '代码';

  const codeActions = document.createElement('div');
  codeActions.className = 'aui-md-code-actions';

  const wrapBtn = document.createElement('button');
  wrapBtn.type = 'button';
  wrapBtn.className = 'aui-md-code-wrap';
  wrapBtn.setAttribute('data-action', 'toggle-wrap');
  wrapBtn.setAttribute('data-active', 'true');
  wrapBtn.setAttribute('aria-pressed', 'true');
  wrapBtn.textContent = '换行';
  wrapBtn.addEventListener('click', () => {
    const nextWrap = wrapper.getAttribute('data-wrap') !== 'true';
    wrapper.setAttribute('data-wrap', nextWrap ? 'true' : 'false');
    wrapBtn.setAttribute('data-active', nextWrap ? 'true' : 'false');
    wrapBtn.setAttribute('aria-pressed', nextWrap ? 'true' : 'false');
  });

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'aui-code-copy aui-md-code-copy';
  copyBtn.textContent = '复制';
  copyBtn.setAttribute('aria-label', '复制代码');
  let resetTimer = null;
  copyBtn.addEventListener('click', async () => {
    try {
      const ok = options.onCopy
        ? await options.onCopy(codeText)
        : await defaultCopyText(codeText);
      copyBtn.textContent = ok === false ? '复制失败' : '已复制';
      copyBtn.dataset.copied = ok === false ? 'false' : 'true';
    } catch {
      copyBtn.textContent = '复制失败';
      copyBtn.dataset.copied = 'false';
    }
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copyBtn.textContent = '复制';
      copyBtn.dataset.copied = 'false';
      resetTimer = null;
    }, 1500);
    resetTimer?.unref?.();
  });
  codeActions.append(wrapBtn, copyBtn);
  header.append(lang, codeActions);

  const pre = document.createElement('pre');
  pre.className = 'aui-md-pre';
  const code = document.createElement('code');
  if (language) code.setAttribute('data-language', language.toLowerCase());
  renderHighlightedCode(code, language, codeText);
  pre.append(code);

  wrapper.append(header, pre);

  const lineCount = codeText ? codeText.split('\n').length : 0;
  if (!options.disableCollapsible && lineCount > COLLAPSE_CODE_MIN_LINES) {
    return wrapCollapsibleBlock(wrapper, {
      kind: 'code',
      title: language ? `${language} 代码` : '代码预览',
      metaLabel: `${language || '代码'} · ${lineCount} 行`,
      rawText: codeText,
      language,
    }, options);
  }
  return wrapper;
}

function isNowrapTableCell(rawCell) {
  const trimmed = String(rawCell ?? '').trim().replace(/^`+|`+$/g, '').trim();
  if (!trimmed || trimmed.length > 14) return false;
  if (isValidColorLiteral(trimmed)) return true;
  if (/^[+-]?\d+(?:\.\d+)?(?:\s*(?:px|rem|em|%|vh|vw|ms|s|deg|pt|dp|sp|fr|x|×|:)\s*\d*(?:\.\d+)?(?:px|rem|em|%)?)?$/i.test(trimmed)) {
    return true;
  }
  return /^[A-Za-z0-9_.:/#@+-]+$/.test(trimmed);
}

function splitTableCells(row) {
  const trimmed = row.trim();
  const cells = [];
  let current = '';
  let inTicks = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      inTicks = !inTicks;
      current += ch;
      continue;
    }
    if (ch === '|' && !inTicks) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  if (trimmed.startsWith('|') && cells.length > 0 && cells[0] === '') cells.shift();
  if (trimmed.endsWith('|') && cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
  return cells;
}

function parseTableAlignments(separatorLine, count) {
  const raw = splitTableCells(separatorLine);
  const aligns = [];
  for (let i = 0; i < count; i++) {
    const spec = (raw[i] ?? '').trim();
    const left = spec.startsWith(':');
    const right = spec.endsWith(':');
    if (left && right) aligns.push('center');
    else if (right) aligns.push('right');
    else aligns.push('left');
  }
  return aligns;
}

function isTableStart(lines, idx) {
  if (idx + 1 >= lines.length) return false;
  const head = lines[idx];
  const sep = lines[idx + 1];
  if (!head.includes('|')) return false;
  if (!TABLE_SEP_RE.test(sep)) return false;
  return splitTableCells(head).length > 0;
}

function isBlockStart(lines, idx) {
  const line = lines[idx];
  return (
    FENCE_OPEN_RE.test(line) ||
    HEADING_RE.test(line) ||
    QUOTE_RE.test(line) ||
    isTableStart(lines, idx) ||
    HR_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line)
  );
}

/**
 * Safe DOM-only Markdown renderer (no innerHTML, no script/HTML execution, no remote fetches).
 * Handles streaming/partial blocks including unclosed fenced code blocks and partial GFM tables.
 */
export function renderSafeMarkdown(container, rawText, options = {}, depth = 0) {
  container.replaceChildren();
  const text = String(rawText ?? '').replace(/\r\n/g, '\n');
  if (!text) return;

  const lines = text.split('\n');
  let i = 0;
  let paragraphLines = [];

  const flushParagraph = () => {
    if (!paragraphLines.length) return;
    const p = document.createElement('p');
    p.className = 'aui-md-p';
    for (let idx = 0; idx < paragraphLines.length; idx++) {
      if (idx > 0) p.append(document.createElement('br'));
      renderInlineSafe(p, paragraphLines[idx], 0, options);
    }
    container.append(p);
    paragraphLines = [];
  };

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code blocks (``` or ~~~), including unclosed streaming fences
    const fence = line.match(FENCE_OPEN_RE);
    if (fence) {
      flushParagraph();
      const fenceChars = fence[1];
      const fenceChar = fenceChars[0];
      const fenceLen = fenceChars.length;
      const lang = (fence[2] || '').trim().split(/\s+/)[0]?.replace(/[^A-Za-z0-9_.+-]/g, '') || '';
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
      const codeLines = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      container.append(createCodeBlock(lang, codeLines.join('\n'), options));
      continue;
    }

    // Headings h1-h4 (h5/h6 mapped cleanly to h4 for narrow sidebar readability)
    const heading = line.match(HEADING_RE);
    if (heading) {
      flushParagraph();
      const level = Math.min(heading[1].length, 4);
      const h = document.createElement(`h${level}`);
      h.className = `aui-md-heading aui-md-h${level}`;
      renderInlineSafe(h, heading[2], 0, options);
      container.append(h);
      i++;
      continue;
    }

    // GFM Tables (including streaming partial rows), wrapped in horizontal scroll container
    if (isTableStart(lines, i)) {
      flushParagraph();
      const tableStartIdx = i;
      const headers = splitTableCells(lines[i]);
      const aligns = parseTableAlignments(lines[i + 1], headers.length);
      i += 2;
      const rows = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        lines[i].includes('|') &&
        !FENCE_OPEN_RE.test(lines[i]) &&
        !HEADING_RE.test(lines[i])
      ) {
        rows.push(splitTableCells(lines[i]));
        i++;
      }
      const rawTableText = lines.slice(tableStartIdx, i).join('\n');

      const tableContainer = document.createElement('div');
      tableContainer.className = 'aui-md-table-container';
      tableContainer.setAttribute('data-cols', String(headers.length));
      const defaultView = !options.disableCollapsible && headers.length >= 5 ? 'cards' : 'table';
      tableContainer.setAttribute('data-view', defaultView);

      const wrap = document.createElement('div');
      wrap.className = 'aui-md-table-wrapper';
      const table = document.createElement('table');
      table.className = 'aui-md-table';

      const thead = document.createElement('thead');
      const headTr = document.createElement('tr');
      for (let c = 0; c < headers.length; c++) {
        const th = document.createElement('th');
        if (aligns[c] && aligns[c] !== 'left') th.dataset.align = aligns[c];
        renderInlineSafe(th, headers[c], 0, options);
        headTr.append(th);
      }
      thead.append(headTr);
      table.append(thead);

      const cards = document.createElement('div');
      cards.className = 'aui-md-table-cards';

      if (rows.length > 0) {
        const tbody = document.createElement('tbody');
        for (const r of rows) {
          const tr = document.createElement('tr');
          for (let c = 0; c < headers.length; c++) {
            const cellRaw = r[c] ?? '';
            const td = document.createElement('td');
            if (aligns[c] && aligns[c] !== 'left') td.dataset.align = aligns[c];
            if (isNowrapTableCell(cellRaw)) td.setAttribute('data-nowrap', 'true');
            renderInlineSafe(td, cellRaw, 0, options);
            tr.append(td);
          }
          tbody.append(tr);

          const card = document.createElement('div');
          card.className = 'aui-md-table-card';

          const cardHead = document.createElement('div');
          cardHead.className = 'aui-md-table-card-head';
          const cardTitle = document.createElement('span');
          cardTitle.className = 'aui-md-table-card-title';
          renderInlineSafe(cardTitle, r[0] ?? '', 0, options);
          cardHead.append(cardTitle);

          const col1Raw = String(r[1] ?? '').trim();
          const col1Plain = col1Raw.replace(/^`+|`+$/g, '').trim();
          const hasBadge = headers.length >= 3 && col1Plain.length > 0 && col1Plain.length <= 18;
          if (hasBadge) {
            const badge = document.createElement('span');
            badge.className = 'aui-md-table-card-badge';
            renderInlineSafe(badge, col1Raw, 0, options);
            cardHead.append(badge);
          }

          const cardGrid = document.createElement('div');
          cardGrid.className = 'aui-md-table-card-grid';
          const startCol = hasBadge ? 2 : 1;
          for (let c = startCol; c < headers.length; c++) {
            const field = document.createElement('div');
            field.className = 'aui-md-table-card-field';
            const keyEl = document.createElement('span');
            keyEl.className = 'aui-md-table-card-key';
            renderInlineSafe(keyEl, headers[c] ?? '', 0, options);
            const valEl = document.createElement('span');
            valEl.className = 'aui-md-table-card-val';
            renderInlineSafe(valEl, r[c] ?? '', 0, options);
            field.append(keyEl, valEl);
            cardGrid.append(field);
          }

          card.append(cardHead, cardGrid);
          cards.append(card);
        }
        table.append(tbody);
      }

      wrap.append(table);
      const isCollapsible = !options.disableCollapsible
        && (headers.length >= COLLAPSE_TABLE_MIN_COLS || rows.length >= COLLAPSE_TABLE_MIN_ROWS);
      if (isCollapsible) {
        tableContainer.append(wrap, cards);
        const extraActions = [];
        if (headers.length >= 4) {
          const viewBtn = document.createElement('button');
          viewBtn.type = 'button';
          viewBtn.className = 'aui-md-collapsible-btn';
          viewBtn.setAttribute('data-action', 'toggle-view');
          viewBtn.textContent = defaultView === 'cards' ? '表格' : '卡片';
          viewBtn.addEventListener('click', () => {
            const currentView = tableContainer.getAttribute('data-view') === 'cards' ? 'cards' : 'table';
            const nextView = currentView === 'cards' ? 'table' : 'cards';
            tableContainer.setAttribute('data-view', nextView);
            viewBtn.textContent = nextView === 'cards' ? '表格' : '卡片';
          });
          extraActions.push(viewBtn);
        }
        container.append(wrapCollapsibleBlock(tableContainer, {
          kind: 'table',
          title: '表格预览',
          metaLabel: `表格 · ${rows.length} 行 × ${headers.length} 列`,
          rawText: rawTableText,
          extraActions,
        }, options));
      } else {
        if (!options.disableCollapsible) {
          const tableBar = document.createElement('div');
          tableBar.className = 'aui-md-table-bar';
          const barActions = document.createElement('div');
          barActions.className = 'aui-md-collapsible-actions';
          barActions.append(
            createActionFullscreenButton({ title: '表格预览', kind: 'table', rawText: rawTableText }, options),
            createActionCopyButton(rawTableText, options),
          );
          tableBar.append(barActions);
          tableContainer.append(tableBar, wrap, cards);
        } else {
          tableContainer.append(wrap, cards);
        }
        container.append(tableContainer);
      }
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      flushParagraph();
      const hr = document.createElement('hr');
      hr.className = 'aui-md-hr';
      container.append(hr);
      i++;
      continue;
    }

    // Blockquotes & GitHub Alerts
    if (QUOTE_RE.test(line)) {
      flushParagraph();
      const quoteLines = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        quoteLines.push(lines[i].replace(QUOTE_RE, ''));
        i++;
      }
      const alertMatch = quoteLines[0]?.trim().match(ALERT_RE);
      if (alertMatch) {
        const alertType = alertMatch[1].toLowerCase();
        const alert = document.createElement('div');
        alert.className = 'aui-md-alert';
        alert.setAttribute('data-alert-type', alertType);
        alert.setAttribute('role', 'note');

        const titleEl = document.createElement('div');
        titleEl.className = 'aui-md-alert-title';
        titleEl.textContent = ALERT_LABELS[alertType] || '备注';

        const bodyEl = document.createElement('div');
        bodyEl.className = 'aui-md-alert-body';
        const firstRest = (alertMatch[2] || '').trim();
        const bodyLines = firstRest ? [firstRest, ...quoteLines.slice(1)] : quoteLines.slice(1);
        const bodyText = bodyLines.join('\n').trim();
        if (bodyText) {
          if (depth < MAX_QUOTE_DEPTH) {
            renderSafeMarkdown(bodyEl, bodyText, options, depth + 1);
          } else {
            const qp = document.createElement('p');
            qp.className = 'aui-md-p';
            renderInlineSafe(qp, bodyText, 0, options);
            bodyEl.append(qp);
          }
        }
        alert.append(titleEl, bodyEl);
        container.append(alert);
        continue;
      }

      const quote = document.createElement('blockquote');
      quote.className = 'aui-md-blockquote';
      if (depth < MAX_QUOTE_DEPTH) {
        renderSafeMarkdown(quote, quoteLines.join('\n'), options, depth + 1);
      } else {
        const qp = document.createElement('p');
        qp.className = 'aui-md-p';
        renderInlineSafe(qp, quoteLines.join('\n'), 0, options);
        quote.append(qp);
      }
      container.append(quote);
      continue;
    }

    // Unordered list (including GFM task lists)
    if (UL_RE.test(line)) {
      flushParagraph();
      const ul = document.createElement('ul');
      ul.className = 'aui-md-list aui-md-ul';
      let hasTaskItems = false;
      while (i < lines.length && UL_RE.test(lines[i])) {
        const match = lines[i].match(UL_RE);
        const itemLines = [match[1]];
        i++;
        while (
          i < lines.length &&
          lines[i].trim() !== '' &&
          /^ {2,}\S/.test(lines[i]) &&
          !isBlockStart(lines, i)
        ) {
          itemLines.push(lines[i].trim());
          i++;
        }
        const li = document.createElement('li');
        const taskMatch = itemLines[0].match(TASK_ITEM_RE);
        if (taskMatch) {
          hasTaskItems = true;
          const checked = taskMatch[1].toLowerCase() === 'x';
          li.className = 'aui-md-task-item';
          li.setAttribute('data-checked', checked ? 'true' : 'false');
          const box = document.createElement('span');
          box.className = 'aui-md-task-box';
          box.setAttribute('data-checked', checked ? 'true' : 'false');
          box.setAttribute('aria-hidden', 'true');
          box.textContent = checked ? '✓' : '';
          li.append(box);
          itemLines[0] = taskMatch[2];
        }
        for (let idx = 0; idx < itemLines.length; idx++) {
          if (idx > 0) li.append(document.createElement('br'));
          renderInlineSafe(li, itemLines[idx], 0, options);
        }
        ul.append(li);
      }
      if (hasTaskItems) {
        ul.classList.add('aui-md-task-list');
      }
      container.append(ul);
      continue;
    }

    // Ordered list
    if (OL_RE.test(line)) {
      flushParagraph();
      const firstMatch = line.match(OL_RE);
      const startNum = Number.parseInt(firstMatch[1], 10);
      const ol = document.createElement('ol');
      ol.className = 'aui-md-list aui-md-ol';
      if (Number.isFinite(startNum) && startNum !== 1) {
        ol.setAttribute('start', String(startNum));
      }
      while (i < lines.length && OL_RE.test(lines[i])) {
        const match = lines[i].match(OL_RE);
        const itemLines = [match[2]];
        i++;
        while (
          i < lines.length &&
          lines[i].trim() !== '' &&
          /^ {2,}\S/.test(lines[i]) &&
          !isBlockStart(lines, i)
        ) {
          itemLines.push(lines[i].trim());
          i++;
        }
        const li = document.createElement('li');
        for (let idx = 0; idx < itemLines.length; idx++) {
          if (idx > 0) li.append(document.createElement('br'));
          renderInlineSafe(li, itemLines[idx], 0, options);
        }
        ol.append(li);
      }
      container.append(ol);
      continue;
    }

    // Blank line ends current paragraph
    if (line.trim() === '') {
      flushParagraph();
      i++;
      continue;
    }

    paragraphLines.push(line);
    i++;
  }

  flushParagraph();
}
