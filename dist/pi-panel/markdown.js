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
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$|^\s*\|\s*:?-{3,}:?\s*\|?\s*$|^\s*:?-{3,}:?\s*\|\s*$/;
const HR_RE = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const UL_RE = /^ {0,3}[-*+]\s+(.*)$/;
const OL_RE = /^ {0,3}(\d{1,9})[.)]\s+(.*)$/;
const QUOTE_RE = /^ {0,3}>\s?/;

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

function createNodePillNode(label, { nodeId, fileKey }, options = {}) {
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
  const span = document.createElement('span');
  span.className = 'aui-md-link';
  span.setAttribute('role', 'note');
  span.setAttribute('title', url);
  span.setAttribute('data-href', url);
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
        container.append(code);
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

function createCodeBlock(language, codeText, options = {}) {
  const wrapper = document.createElement('div');
  wrapper.className = 'aui-md-code-block';

  const header = document.createElement('div');
  header.className = 'aui-code-header aui-md-code-header';

  const lang = document.createElement('span');
  lang.className = 'aui-code-lang aui-md-code-lang';
  lang.textContent = language || '代码';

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
  });
  header.append(lang, copyBtn);

  const pre = document.createElement('pre');
  pre.className = 'aui-md-pre';
  const code = document.createElement('code');
  code.textContent = codeText;
  pre.append(code);

  wrapper.append(header, pre);
  return wrapper;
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

      if (rows.length > 0) {
        const tbody = document.createElement('tbody');
        for (const r of rows) {
          const tr = document.createElement('tr');
          for (let c = 0; c < headers.length; c++) {
            const td = document.createElement('td');
            if (aligns[c] && aligns[c] !== 'left') td.dataset.align = aligns[c];
            renderInlineSafe(td, r[c] ?? '', 0, options);
            tr.append(td);
          }
          tbody.append(tr);
        }
        table.append(tbody);
      }

      wrap.append(table);
      container.append(wrap);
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

    // Blockquotes
    if (QUOTE_RE.test(line)) {
      flushParagraph();
      const quote = document.createElement('blockquote');
      quote.className = 'aui-md-blockquote';
      const quoteLines = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        quoteLines.push(lines[i].replace(QUOTE_RE, ''));
        i++;
      }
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

    // Unordered list
    if (UL_RE.test(line)) {
      flushParagraph();
      const ul = document.createElement('ul');
      ul.className = 'aui-md-list aui-md-ul';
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
        for (let idx = 0; idx < itemLines.length; idx++) {
          if (idx > 0) li.append(document.createElement('br'));
          renderInlineSafe(li, itemLines[idx], 0, options);
        }
        ul.append(li);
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
