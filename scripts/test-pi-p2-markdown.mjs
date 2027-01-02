import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

class FakeClassList {
  constructor(el) { this.el = el; }
  _set() { return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean)); }
  _write(set) { this.el.className = [...set].join(' '); }
  add(...names) { const s = this._set(); for (const n of names) if (n) s.add(n); this._write(s); }
  remove(...names) { const s = this._set(); for (const n of names) s.delete(n); this._write(s); }
  contains(name) { return this._set().has(name); }
  toggle(name, force) {
    const s = this._set();
    const shouldAdd = force === undefined ? !s.has(name) : Boolean(force);
    if (shouldAdd) s.add(name);
    else s.delete(name);
    this._write(s);
    return shouldAdd;
  }
}

class FakeElement {
  constructor(tagName, doc = null, nodeType = 1) {
    this.nodeType = nodeType;
    this.tagName = String(tagName || 'div').toUpperCase();
    this.ownerDocument = doc;
    this.className = '';
    this.classList = new FakeClassList(this);
    this.id = '';
    this.textContent = '';
    this.title = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.type = '';
    this.tabIndex = 0;
    this.dataset = {};
    this.attributes = new Map();
    this.children = [];
    this.parentElement = null;
    this.listeners = new Map();
    this.style = {};
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 200;
    this.clientHeight = 200;
    this.focused = false;
    this.scrolledIntoViewCount = 0;
  }
  get parentNode() { return this.parentElement; }
  get firstChild() { return this.children[0] ?? null; }
  setAttribute(name, value) {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'class') this.className = str;
    if (name === 'title') this.title = str;
    if (name === 'hidden') this.hidden = true;
    if (name === 'disabled') this.disabled = true;
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[key] = str;
    }
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'hidden') this.hidden = false;
    if (name === 'disabled') this.disabled = false;
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      delete this.dataset[key];
    }
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      const child = typeof node === 'string' ? new FakeElement('#text', this.ownerDocument, 3) : node;
      if (typeof node === 'string') child.textContent = node;
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.push(child);
    }
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  _matchesSimple(raw) {
    let sel = raw.trim();
    if (!sel) return false;
    const attrRe = /\[([^=\]]+)(?:="([^"]*)")?\]/g;
    let m;
    while ((m = attrRe.exec(sel)) !== null) {
      const [, attr, expected] = m;
      if (expected === undefined) {
        if (!this.hasAttribute(attr)) return false;
      } else if (this.getAttribute(attr) !== expected) {
        return false;
      }
    }
    sel = sel.replace(attrRe, '');
    for (const cls of [...sel.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map(x => x[1])) {
      if (!this.classList.contains(cls)) return false;
    }
    sel = sel.replace(/\.[a-zA-Z0-9_-]+/g, '');
    for (const id of [...sel.matchAll(/#([a-zA-Z0-9_-]+)/g)].map(x => x[1])) {
      if (this.id !== id) return false;
    }
    sel = sel.replace(/#[a-zA-Z0-9_-]+/g, '');
    if (sel && this.tagName !== sel.toUpperCase()) return false;
    return true;
  }
  matches(selector) {
    const parts = selector.trim().split(/\s+/);
    if (parts.length === 1) return this._matchesSimple(parts[0]);
    const last = parts.pop();
    if (!this._matchesSimple(last)) return false;
    let cur = this.parentElement;
    for (let i = parts.length - 1; i >= 0; i--) {
      while (cur && !cur._matchesSimple(parts[i])) cur = cur.parentElement;
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  }
  querySelectorAll(selector) {
    const list = selector.split(',').map(s => s.trim()).filter(Boolean);
    const out = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.nodeType !== 1) continue;
        if (list.some(sel => child.matches(sel))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  addEventListener(type, fn, capture = false) {
    const key = `${type}:${capture ? 'c' : 'b'}`;
    if (!this.listeners.has(key)) this.listeners.set(key, []);
    this.listeners.get(key).push(fn);
  }
  dispatchEvent(event) {
    const ev = event || { type: '' };
    ev.target ??= this;
    ev.currentTarget = this;
    ev.defaultPrevented ??= false;
    ev.propagationStopped ??= false;
    ev.preventDefault ??= () => { ev.defaultPrevented = true; };
    ev.stopPropagation ??= () => { ev.propagationStopped = true; };
    ev.stopImmediatePropagation ??= () => { ev.propagationStopped = true; };
    for (const key of [`${ev.type}:c`, `${ev.type}:b`]) {
      for (const fn of [...(this.listeners.get(key) || [])]) {
        fn.call(this, ev);
        if (ev.propagationStopped) return !ev.defaultPrevented;
      }
    }
    return !ev.defaultPrevented;
  }
  focus() { this.focused = true; }
  scrollIntoView() { this.scrolledIntoViewCount += 1; }
  getBoundingClientRect() { return { left: 20, top: 40, right: 340, bottom: 280, width: 320, height: 240 }; }
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.defaultPrevented = false;
    this.propagationStopped = false;
    Object.assign(this, init);
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
  stopImmediatePropagation() { this.propagationStopped = true; }
}

function collectText(node) {
  if (!node) return '';
  if (node.nodeType === 3) return node.textContent || '';
  if (node.children && node.children.length > 0) {
    return node.children.map(collectText).join('');
  }
  return node.textContent || '';
}

function installDomEnv() {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    Event: globalThis.Event,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  const docListeners = new Map();
  const winListeners = new Map();
  let currentSelection = { toString: () => '' };

  const doc = {
    hidden: false,
    createElement(tag) { return new FakeElement(tag, doc); },
    createTextNode(text) {
      const n = new FakeElement('#text', doc, 3);
      n.textContent = String(text ?? '');
      return n;
    },
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'c' : 'b'}`;
      if (!docListeners.has(key)) docListeners.set(key, []);
      docListeners.get(key).push(fn);
    },
    dispatchEvent(event) {
      const ev = event || { type: '' };
      ev.preventDefault ??= () => {};
      ev.stopPropagation ??= () => {};
      ev.stopImmediatePropagation ??= () => {};
      for (const key of [`${ev.type}:c`, `${ev.type}:b`]) {
        for (const fn of [...(docListeners.get(key) || [])]) fn(ev);
      }
    },
  };
  doc.body = new FakeElement('body', doc);

  const win = {
    innerWidth: 420,
    innerHeight: 800,
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'c' : 'b'}`;
      if (!winListeners.has(key)) winListeners.set(key, []);
      winListeners.get(key).push(fn);
    },
    dispatchEvent(event) {
      const ev = event || { type: '' };
      ev.preventDefault ??= () => {};
      ev.stopPropagation ??= () => {};
      ev.stopImmediatePropagation ??= () => {};
      for (const key of [`${ev.type}:c`, `${ev.type}:b`]) {
        for (const fn of [...(winListeners.get(key) || [])]) fn(ev);
      }
    },
    getSelection() { return currentSelection; },
  };

  globalThis.document = doc;
  globalThis.window = win;
  globalThis.Event = FakeEvent;
  globalThis.requestAnimationFrame = fn => { fn(); return 0; };
  globalThis.cancelAnimationFrame = () => {};

  const createThreadRoot = () => {
    const root = doc.createElement('section');
    root.className = 'aui-thread-root';
    const viewport = doc.createElement('div');
    viewport.className = 'aui-thread-viewport';
    const scrollBtn = doc.createElement('button');
    scrollBtn.className = 'aui-thread-scroll-to-bottom';
    scrollBtn.hidden = true;
    root.append(viewport, scrollBtn);
    doc.body.append(root);
    return { root, viewport };
  };

  return {
    doc,
    win,
    createThreadRoot,
    setSelection(sel) { currentSelection = sel; },
    restore() {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    },
  };
}

test('inline color swatches render for hex/rgb/rgba in prose and inline code and copy on click', async () => {
  const env = installDomEnv();
  try {
    const { renderSafeMarkdown } = await import(`../dist/pi-panel/markdown.js?t=${Date.now()}-colors`);
    const container = env.doc.createElement('div');
    const copied = [];
    const md = '主色 #f0a，背景 #3B82F6，透明 #3B82F680，阴影 rgb(15, 23, 42) 与 rgba(59, 130, 246, 0.5)，令牌 `#10B981`，无效 #12345 和 rgb(300, 0, 0) 与 `const x = 1`';
    renderSafeMarkdown(container, md, { onCopy: c => { copied.push(c); return true; } });

    const swatches = container.querySelectorAll('.aui-md-color-swatch');
    assert.equal(swatches.length, 6);
    assert.deepEqual(
      swatches.map(s => s.getAttribute('data-color')),
      ['#f0a', '#3B82F6', '#3B82F680', 'rgb(15, 23, 42)', 'rgba(59, 130, 246, 0.5)', '#10B981'],
    );
    assert.equal(swatches[1].tagName, 'BUTTON');
    assert.equal(swatches[1].type, 'button');
    assert.equal(swatches[1].style.backgroundColor, '#3B82F6');
    assert.equal(swatches[1].getAttribute('title'), '复制色值 #3B82F6');

    swatches[1].dispatchEvent(new FakeEvent('click'));
    swatches[5].dispatchEvent(new FakeEvent('click'));
    assert.deepEqual(copied, ['#3B82F6', '#10B981']);
  } finally {
    env.restore();
  }
});

test('GFM task lists render .aui-md-task-item with non-editable .aui-md-task-box indicators', async () => {
  const env = installDomEnv();
  try {
    const { renderSafeMarkdown } = await import(`../dist/pi-panel/markdown.js?t=${Date.now()}-tasks`);
    const container = env.doc.createElement('div');
    renderSafeMarkdown(container, [
      '- [x] 已完成设计稿',
      '- [X] 确认色值 #2563EB',
      '- [ ] 待导出切图',
      '- 普通列表项',
    ].join('\n'));

    const items = container.querySelectorAll('li');
    assert.equal(items.length, 4);
    assert.equal(items[0].className, 'aui-md-task-item');
    assert.equal(items[1].className, 'aui-md-task-item');
    assert.equal(items[2].className, 'aui-md-task-item');
    assert.equal(items[3].className, '');

    const boxes = container.querySelectorAll('.aui-md-task-box');
    assert.equal(boxes.length, 3);
    assert.equal(boxes[0].tagName, 'SPAN');
    assert.equal(boxes[0].getAttribute('data-checked'), 'true');
    assert.equal(boxes[0].getAttribute('aria-hidden'), 'true');
    assert.equal(boxes[1].getAttribute('data-checked'), 'true');
    assert.equal(boxes[2].getAttribute('data-checked'), 'false');
    assert.equal(container.querySelectorAll('input').length, 0);
  } finally {
    env.restore();
  }
});

test('GitHub Alerts render localized .aui-md-alert cards while standard blockquotes stay intact', async () => {
  const env = installDomEnv();
  try {
    const { renderSafeMarkdown } = await import(`../dist/pi-panel/markdown.js?t=${Date.now()}-alerts`);
    const container = env.doc.createElement('div');
    renderSafeMarkdown(container, [
      '> [!NOTE]',
      '> 这是备注内容',
      '',
      '> [!tip] 单行提示 **加粗**',
      '',
      '> [!IMPORTANT]',
      '> 重要说明',
      '',
      '> [!WARNING]',
      '> 注意事项',
      '',
      '> [!CAUTION]',
      '> 危险操作',
      '',
      '> 普通引用',
    ].join('\n'));

    const alerts = container.querySelectorAll('.aui-md-alert');
    assert.equal(alerts.length, 5);
    assert.deepEqual(
      alerts.map(a => a.getAttribute('data-alert-type')),
      ['note', 'tip', 'important', 'warning', 'caution'],
    );
    assert.deepEqual(
      alerts.map(a => a.querySelector('.aui-md-alert-title').textContent),
      ['备注', '提示', '重要', '注意', '警告'],
    );
    assert.match(collectText(alerts[1].querySelector('.aui-md-alert-body')), /单行提示 加粗/);
    assert.ok(alerts[1].querySelector('strong'));

    const quotes = container.querySelectorAll('blockquote');
    assert.equal(quotes.length, 1);
    assert.match(collectText(quotes[0]), /普通引用/);
  } finally {
    env.restore();
  }
});

test('syntax highlighting tokenizes supported languages safely and preserves exact code text', async () => {
  const env = installDomEnv();
  try {
    const { renderSafeMarkdown } = await import(`../dist/pi-panel/markdown.js?t=${Date.now()}-hl`);
    const samples = [
      { lang: 'ts', code: '// comment\nconst count = 42;\nconst obj = { label: "hi" };\nobj.label' },
      { lang: 'json', code: '{\n  "color": "#fff",\n  "count": 3,\n  "enabled": true\n}' },
      { lang: 'css', code: '/* card */\n@media (min-width: 768px) {\n  .card { padding: 12px; color: #333; }\n}' },
      { lang: 'html', code: '<!-- hero -->\n<div class="box">Hello</div>' },
      { lang: 'rust', code: '// rs\npub fn add(a: i32) -> i32 { a + 1 }' },
      { lang: 'python', code: '# py\ndef run():\n  return "ok"' },
      { lang: 'bash', code: '# sh\nif [ -f a ]; then echo "hi"; fi' },
      { lang: 'powershell', code: '# ps\n$name = "pigma"\nif ($name) { return 1 }' },
      { lang: 'sql', code: '-- query\nSELECT id FROM users WHERE active = 1' },
    ];

    for (const sample of samples) {
      const container = env.doc.createElement('div');
      const copied = [];
      renderSafeMarkdown(container, `\`\`\`${sample.lang}\n${sample.code}\n\`\`\``, {
        onCopy: txt => { copied.push(txt); return true; },
      });
      const codeEl = container.querySelector('pre code');
      assert.ok(codeEl, `code element missing for ${sample.lang}`);
      assert.equal(collectText(codeEl), sample.code, `exact text preserved for ${sample.lang}`);
      assert.ok(codeEl.querySelectorAll('span').length > 0, `expected highlight spans for ${sample.lang}`);

      container.querySelector('.aui-md-code-copy').dispatchEvent(new FakeEvent('click'));
      assert.deepEqual(copied, [sample.code]);
    }
  } finally {
    env.restore();
  }
});

test('safe external https:// links render clickable buttons while dangerous schemes stay inert text', async () => {
  const env = installDomEnv();
  try {
    const { renderSafeMarkdown } = await import(`../dist/pi-panel/markdown.js?t=${Date.now()}-links`);
    const container = env.doc.createElement('div');
    const opened = [];
    const md = '查看 [文档](https://example.com/docs) 与 https://figma.com/file/abc 以及 [危险](javascript:alert(1)) 和 [数据](data:text/html,hi) 与 [非加密](http://example.com)';
    renderSafeMarkdown(container, md, { onOpenExternalUrl: url => opened.push(url) });

    const extButtons = container.querySelectorAll('button.aui-md-ext-link');
    assert.equal(extButtons.length, 2);
    assert.equal(extButtons[0].getAttribute('data-href'), 'https://example.com/docs');
    assert.equal(extButtons[1].getAttribute('data-href'), 'https://figma.com/file/abc');
    extButtons[0].dispatchEvent(new FakeEvent('click'));
    extButtons[1].dispatchEvent(new FakeEvent('click'));
    assert.deepEqual(opened, ['https://example.com/docs', 'https://figma.com/file/abc']);

    // http:// stays inert span, javascript: and data: remain plain text
    const spans = container.querySelectorAll('span.aui-md-link');
    assert.equal(spans.length, 1);
    assert.equal(spans[0].getAttribute('data-href'), 'http://example.com');
    const fullText = collectText(container);
    assert.match(fullText, /\[危险\]\(javascript:alert\(1\)\)/);
    assert.match(fullText, /\[数据\]\(data:text\/html,hi\)/);
  } finally {
    env.restore();
  }
});

test('collapsible wrapper applies to >30-line code blocks and wide/tall tables with toolbar actions', async () => {
  const env = installDomEnv();
  try {
    const { renderSafeMarkdown } = await import(`../dist/pi-panel/markdown.js?t=${Date.now()}-collapse`);
    const container = env.doc.createElement('div');
    const fullscreens = [];
    const copied = [];
    const exported = [];
    const longCode = Array.from({ length: 32 }, (_, idx) => `const line${idx + 1} = ${idx + 1};`).join('\n');
    const wideTable = [
      '| Token | Light | Dark | Usage |',
      '| --- | --- | --- | --- |',
      '| bg | #fff | #111 | surface |',
      '| fg | #111 | #eee | text |',
    ].join('\n');
    const shortCode = 'const a = 1;\nconst b = 2;';
    const smallTable = '| A | B |\n| --- | --- |\n| 1 | 2 |';

    renderSafeMarkdown(
      container,
      `\`\`\`ts\n${shortCode}\n\`\`\`\n\n${smallTable}\n\n\`\`\`ts\n${longCode}\n\`\`\`\n\n${wideTable}`,
      {
        onOpenFullscreen: payload => fullscreens.push(payload),
        onCopy: text => { copied.push(text); return true; },
        onExportText: payload => exported.push(payload),
      },
    );

    const collapsibles = container.querySelectorAll('.aui-md-collapsible');
    assert.equal(collapsibles.length, 2, 'only long code block and wide table should be collapsible');
    assert.equal(collapsibles[0].getAttribute('data-collapsed'), 'true');
    assert.equal(collapsibles[1].getAttribute('data-collapsed'), 'true');

    // Toggle expand/collapse on code block
    const toggleBtn = collapsibles[0].querySelector('[data-action="toggle-collapse"]');
    assert.equal(toggleBtn.textContent, '展开全部');
    toggleBtn.dispatchEvent(new FakeEvent('click'));
    assert.equal(collapsibles[0].getAttribute('data-collapsed'), 'false');
    assert.equal(toggleBtn.textContent, '收起');
    toggleBtn.dispatchEvent(new FakeEvent('click'));
    assert.equal(collapsibles[0].getAttribute('data-collapsed'), 'true');

    // Toolbar actions on code block and table
    collapsibles[0].querySelector('[data-action="fullscreen"]').dispatchEvent(new FakeEvent('click'));
    collapsibles[0].querySelector('[data-action="copy"]').dispatchEvent(new FakeEvent('click'));
    collapsibles[0].querySelector('[data-action="export"]').dispatchEvent(new FakeEvent('click'));
    collapsibles[1].querySelector('[data-action="fullscreen"]').dispatchEvent(new FakeEvent('click'));
    collapsibles[1].querySelector('[data-action="export"]').dispatchEvent(new FakeEvent('click'));

    assert.equal(fullscreens.length, 2);
    assert.equal(fullscreens[0].kind, 'code');
    assert.equal(fullscreens[0].language, 'ts');
    assert.equal(fullscreens[0].text, longCode);
    assert.equal(fullscreens[1].kind, 'table');
    assert.equal(fullscreens[1].text, wideTable);
    assert.deepEqual(copied, [longCode]);
    assert.deepEqual(exported, [
      { defaultName: 'snippet.ts', content: longCode },
      { defaultName: 'table.md', content: wideTable },
    ]);
  } finally {
    env.restore();
  }
});

test('ThreadViewport content lightbox opens from markdown fullscreen action and closes via Esc/backdrop', async () => {
  const env = installDomEnv();
  try {
    const { ThreadViewport } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-lightbox`);
    const { root } = env.createThreadRoot();
    const copied = [];
    const exported = [];
    const openedUrls = [];
    const thread = new ThreadViewport(root, {
      onCopy: async text => { copied.push(text); return true; },
      onExportText: payload => exported.push(payload),
      onOpenExternalUrl: url => openedUrls.push(url),
    });

    const longCode = Array.from({ length: 35 }, (_, i) => `const v${i} = ${i};`).join('\n');
    thread.finishAssistantMessage('m1', {
      text: `参考 https://example.com/spec\n\n\`\`\`js\n${longCode}\n\`\`\``,
      stopReason: 'stop',
    });

    // External link callback wired through ThreadViewport
    const extBtn = root.querySelector('button.aui-md-ext-link');
    assert.ok(extBtn);
    extBtn.dispatchEvent(new FakeEvent('click'));
    assert.deepEqual(openedUrls, ['https://example.com/spec']);

    // Clicking fullscreen opens .aui-content-lightbox without nested collapsible wrapper
    assert.equal(thread.isContentPreviewOpen(), false);
    root.querySelector('.aui-md-collapsible [data-action="fullscreen"]').dispatchEvent(new FakeEvent('click'));
    assert.equal(thread.isContentPreviewOpen(), true);

    const overlay = root.querySelector('.aui-content-lightbox');
    assert.ok(overlay);
    assert.equal(overlay.hidden, false);
    assert.equal(overlay.querySelector('.aui-md-collapsible'), null, 'fullscreen preview must not collapse content');
    assert.equal(collectText(overlay.querySelector('pre code')), longCode);

    // Header copy & export buttons
    overlay.querySelector('[data-action="copy"]').dispatchEvent(new FakeEvent('click'));
    overlay.querySelector('[data-action="export"]').dispatchEvent(new FakeEvent('click'));
    assert.deepEqual(copied, [longCode]);
    assert.deepEqual(exported, [{ defaultName: 'snippet.js', content: longCode }]);

    // Esc closes preview
    env.win.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
    assert.equal(thread.isContentPreviewOpen(), false);

    // Open table preview and close via backdrop click
    const tableMd = '| A | B | C | D |\n| --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 |';
    thread.openContentPreview({ title: '颜色表', kind: 'table', text: tableMd, language: '' });
    assert.equal(thread.isContentPreviewOpen(), true);
    assert.ok(overlay.querySelector('table.aui-md-table'));
    overlay.dispatchEvent(new FakeEvent('click', { target: overlay }));
    assert.equal(thread.isContentPreviewOpen(), false);
  } finally {
    env.restore();
  }
});

test('ThreadViewport floating quote popover appears only for assistant text selections and triggers onQuoteSelection', async () => {
  const env = installDomEnv();
  try {
    const { ThreadViewport } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-quote`);
    const { root, viewport } = env.createThreadRoot();
    const quoted = [];
    const thread = new ThreadViewport(root, {
      onQuoteSelection: text => quoted.push(text),
    });

    const userArticle = thread.appendUserMessage({ text: '用户原话', userTurnIndex: 0 });
    thread.finishAssistantMessage('m1', { text: '建议使用圆角 12px 和主色 #3B82F6', stopReason: 'stop' });

    const popover = root.querySelector('.aui-quote-popover');
    assert.ok(popover);
    assert.equal(popover.hidden, true);

    // Selection inside user message must keep popover hidden
    const userBubble = userArticle.querySelector('.aui-user-message-content');
    env.setSelection({
      toString: () => '用户原话',
      anchorNode: userBubble,
      focusNode: userBubble,
      rangeCount: 0,
    });
    viewport.dispatchEvent(new FakeEvent('mouseup'));
    assert.equal(popover.hidden, true);

    // Selection inside assistant content shows popover
    const assistantContent = viewport.querySelector('.aui-assistant-content');
    const pNode = assistantContent.querySelector('p');
    env.setSelection({
      toString: () => '圆角 12px',
      anchorNode: pNode,
      focusNode: pNode,
      rangeCount: 1,
      getRangeAt: () => ({
        commonAncestorContainer: pNode,
        getBoundingClientRect: () => ({ left: 60, top: 120, width: 80, height: 18 }),
      }),
    });
    viewport.dispatchEvent(new FakeEvent('mouseup'));
    assert.equal(popover.hidden, false);

    popover.dispatchEvent(new FakeEvent('click'));
    assert.deepEqual(quoted, ['圆角 12px']);
    assert.equal(popover.hidden, true);
  } finally {
    env.restore();
  }
});

test('ThreadViewport searchMessages, stepSearchMatch, and clearSearch highlight and cycle matches', async () => {
  const env = installDomEnv();
  try {
    const { ThreadViewport } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-search`);
    const { root, viewport } = env.createThreadRoot();
    const thread = new ThreadViewport(root);

    const u1 = thread.appendUserMessage({ text: '检查 Figma 按钮', userTurnIndex: 0 });
    thread.finishAssistantMessage('m1', { text: '第一个回复不包含关键字', stopReason: 'stop' });
    const u2 = thread.appendUserMessage({ text: '再来一次', userTurnIndex: 1 });
    thread.finishAssistantMessage('m2', { text: '这里有 figma 组件规范', stopReason: 'stop' });

    const articles = viewport.children;
    const a2 = articles[3];
    assert.equal(u1, articles[0]);
    assert.equal(u2, articles[2]);

    const res1 = thread.searchMessages('FIGMA');
    assert.deepEqual(res1, { total: 2, current: 1 });
    assert.equal(u1.dataset.searchMatch, 'true');
    assert.equal(u1.dataset.searchActive, 'true');
    assert.equal(a2.dataset.searchMatch, 'true');
    assert.equal(a2.dataset.searchActive, undefined);
    assert.equal(u1.scrolledIntoViewCount, 1);

    const res2 = thread.stepSearchMatch(1);
    assert.deepEqual(res2, { total: 2, current: 2 });
    assert.equal(u1.dataset.searchActive, undefined);
    assert.equal(a2.dataset.searchActive, 'true');
    assert.equal(a2.scrolledIntoViewCount, 1);

    // Wrap forward to 1
    assert.deepEqual(thread.stepSearchMatch(1), { total: 2, current: 1 });
    assert.equal(u1.dataset.searchActive, 'true');

    // Wrap backward to 2
    assert.deepEqual(thread.stepSearchMatch(-1), { total: 2, current: 2 });
    assert.equal(a2.dataset.searchActive, 'true');

    // No matches
    assert.deepEqual(thread.searchMessages('不存在的词'), { total: 0, current: 0 });
    assert.equal(u1.dataset.searchMatch, undefined);
    assert.equal(a2.dataset.searchActive, undefined);

    // Re-search then clear
    assert.deepEqual(thread.searchMessages('figma'), { total: 2, current: 1 });
    thread.clearSearch();
    assert.equal(u1.dataset.searchMatch, undefined);
    assert.equal(u1.dataset.searchActive, undefined);
    assert.equal(a2.dataset.searchMatch, undefined);
  } finally {
    env.restore();
  }
});

test('adaptive tables support card view for 5+ cols, nowrap short cells, small table bar, and 6-row collapse threshold', async () => {
  const env = installDomEnv();
  try {
    const { renderSafeMarkdown } = await import(`../dist/pi-panel/markdown.js?t=${Date.now()}-adaptive-tables`);
    const container = env.doc.createElement('div');
    const fullscreens = [];
    const copied = [];

    const fiveColTable = [
      '| Token | Type | Light | Dark | Description |',
      '| --- | --- | --- | --- | --- |',
      '| bg-primary | color | #3B82F6 | #1D4ED8 | Primary interactive button background across states |',
      '| spacing-md | size | 12px | 12px | Default spacing between cards |',
    ].join('\n');

    const fourColTable = [
      '| A | B | C | D |',
      '| --- | --- | --- | --- |',
      '| x | 1 | 2 | 3 |',
    ].join('\n');

    const sixRowTable = [
      '| Name | Value |',
      '| --- | --- |',
      '| r1 | 10px |',
      '| r2 | 20px |',
      '| r3 | 30px |',
      '| r4 | 40px |',
      '| r5 | 50px |',
      '| r6 | 60px |',
    ].join('\n');

    const smallTable = [
      '| Key | Val |',
      '| --- | --- |',
      '| radius | 12px |',
    ].join('\n');

    renderSafeMarkdown(
      container,
      [fiveColTable, fourColTable, sixRowTable, smallTable].join('\n\n'),
      {
        onOpenFullscreen: p => fullscreens.push(p),
        onCopy: t => { copied.push(t); return true; },
      },
    );

    const collapsibles = container.querySelectorAll('.aui-md-collapsible');
    assert.equal(collapsibles.length, 3, '5-col, 4-col, and 6-row tables should collapse; 2-col 1-row should not');

    // 5-col table defaults to cards view with badge and toggle-view button
    const c5 = collapsibles[0].querySelector('.aui-md-table-container');
    assert.equal(c5.getAttribute('data-cols'), '5');
    assert.equal(c5.getAttribute('data-view'), 'cards');
    const toggle5 = collapsibles[0].querySelector('[data-action="toggle-view"]');
    assert.ok(toggle5);
    assert.equal(toggle5.textContent, '表格');
    toggle5.dispatchEvent(new FakeEvent('click'));
    assert.equal(c5.getAttribute('data-view'), 'table');
    assert.equal(toggle5.textContent, '卡片');

    const cards = c5.querySelectorAll('.aui-md-table-card');
    assert.equal(cards.length, 2);
    assert.equal(collectText(cards[0].querySelector('.aui-md-table-card-title')), 'bg-primary');
    assert.equal(collectText(cards[0].querySelector('.aui-md-table-card-badge')), 'color');
    const fields = cards[0].querySelectorAll('.aui-md-table-card-field');
    assert.equal(fields.length, 3);
    assert.equal(collectText(fields[0].querySelector('.aui-md-table-card-key')), 'Light');
    assert.ok(fields[0].querySelector('.aui-md-color-swatch'), 'inline markdown color swatch renders in card values');

    // Short cells get data-nowrap="true", long prose does not
    const tds = c5.querySelectorAll('tbody tr')[0].querySelectorAll('td');
    assert.equal(tds[0].getAttribute('data-nowrap'), 'true');
    assert.equal(tds[2].getAttribute('data-nowrap'), 'true');
    assert.equal(tds[4].getAttribute('data-nowrap'), null);

    // 4-col table defaults to table view with toggle-view button
    const c4 = collapsibles[1].querySelector('.aui-md-table-container');
    assert.equal(c4.getAttribute('data-view'), 'table');
    const toggle4 = collapsibles[1].querySelector('[data-action="toggle-view"]');
    assert.equal(toggle4.textContent, '卡片');
    toggle4.dispatchEvent(new FakeEvent('click'));
    assert.equal(c4.getAttribute('data-view'), 'cards');
    assert.equal(toggle4.textContent, '表格');

    // 6-row narrow table collapses without toggle-view button
    assert.equal(collapsibles[2].querySelector('[data-action="toggle-view"]'), null);

    // Small table is not collapsible and has lightweight .aui-md-table-bar
    const allContainers = container.querySelectorAll('.aui-md-table-container');
    const smallContainer = allContainers[3];
    assert.equal(smallContainer.closest('.aui-md-collapsible'), null);
    const smallBar = smallContainer.querySelector('.aui-md-table-bar');
    assert.ok(smallBar);
    smallBar.querySelector('[data-action="fullscreen"]').dispatchEvent(new FakeEvent('click'));
    smallBar.querySelector('[data-action="copy"]').dispatchEvent(new FakeEvent('click'));
    assert.equal(fullscreens.length, 1);
    assert.equal(fullscreens[0].kind, 'table');
    assert.deepEqual(copied, [smallTable]);

    // disableCollapsible forces table view and omits table bar
    const previewContainer = env.doc.createElement('div');
    renderSafeMarkdown(previewContainer, fiveColTable, { disableCollapsible: true });
    assert.equal(previewContainer.querySelector('.aui-md-collapsible'), null);
    assert.equal(previewContainer.querySelector('.aui-md-table-bar'), null);
    assert.equal(previewContainer.querySelector('.aui-md-table-container').getAttribute('data-view'), 'table');
  } finally {
    env.restore();
  }
});

test('code blocks default to soft-wrap with toggle, collapse at >18 lines, and swatches show copied feedback', async () => {
  const env = installDomEnv();
  try {
    const { renderSafeMarkdown } = await import(`../dist/pi-panel/markdown.js?t=${Date.now()}-code-wrap`);
    const container = env.doc.createElement('div');
    const lines18 = Array.from({ length: 18 }, (_, i) => `const a${i} = ${i};`).join('\n');
    const lines19 = Array.from({ length: 19 }, (_, i) => `const b${i} = ${i};`).join('\n');
    renderSafeMarkdown(container, `颜色 #3B82F6\n\n\`\`\`js\n${lines18}\n\`\`\`\n\n\`\`\`js\n${lines19}\n\`\`\``, {
      onCopy: () => true,
    });

    const collapsibles = container.querySelectorAll('.aui-md-collapsible');
    assert.equal(collapsibles.length, 1, '19-line code block collapses while 18-line does not');

    const blocks = container.querySelectorAll('.aui-md-code-block');
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].getAttribute('data-wrap'), 'true');
    const actions = blocks[0].querySelector('.aui-md-code-actions');
    assert.ok(actions);
    const wrapBtn = actions.querySelector('button.aui-md-code-wrap[data-action="toggle-wrap"]');
    assert.ok(wrapBtn);
    assert.equal(wrapBtn.textContent, '换行');
    assert.equal(wrapBtn.getAttribute('data-active'), 'true');
    assert.ok(actions.querySelector('.aui-code-copy.aui-md-code-copy'));

    wrapBtn.dispatchEvent(new FakeEvent('click'));
    assert.equal(blocks[0].getAttribute('data-wrap'), 'false');
    assert.equal(wrapBtn.getAttribute('data-active'), 'false');

    const swatch = container.querySelector('.aui-md-color-swatch');
    swatch.dispatchEvent(new FakeEvent('click'));
    assert.equal(swatch.getAttribute('data-copied'), 'true');
  } finally {
    env.restore();
  }
});

test('quote popover clamps left within root width, search registers CSS highlights, user mentions render node pills, and question card supports keyboard shortcuts', async () => {
  const env = installDomEnv();
  const prevCSS = globalThis.CSS;
  const prevHighlight = globalThis.Highlight;
  try {
    const highlightMap = new Map();
    globalThis.CSS = { highlights: highlightMap };
    globalThis.Highlight = class FakeHighlight {
      constructor(...ranges) { this.ranges = ranges; }
    };
    env.doc.createRange = () => ({
      startNode: null,
      startOffset: 0,
      endNode: null,
      endOffset: 0,
      setStart(n, o) { this.startNode = n; this.startOffset = o; },
      setEnd(n, o) { this.endNode = n; this.endOffset = o; },
    });
    env.doc.createTreeWalker = rootNode => {
      const textNodes = [];
      const walk = n => {
        if (!n) return;
        if (n.nodeType === 3) {
          textNodes.push(n);
          return;
        }
        if (n.children && n.children.length > 0) {
          for (const ch of n.children) walk(ch);
        } else if (n.textContent) {
          textNodes.push({ nodeType: 3, nodeValue: n.textContent, textContent: n.textContent });
        }
      };
      walk(rootNode);
      let idx = 0;
      return { nextNode: () => (idx < textNodes.length ? textNodes[idx++] : null) };
    };

    const { ThreadViewport } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-d1-thread`);
    const { root, viewport } = env.createThreadRoot();
    const revealed = [];
    const copied = [];
    const answered = [];
    const thread = new ThreadViewport(root, {
      onRevealNode: payload => revealed.push(payload),
      onCopy: text => { copied.push(text); return true; },
      onAnswerQuestion: payload => answered.push(payload),
    });

    // User message @图层 node pills
    const rawUserText = '请修改 @图层:HeroCard(10:2) 和 @图层:主按钮(12-34) 的圆角';
    const userArticle = thread.appendUserMessage({ text: rawUserText, userTurnIndex: 0 });
    const pills = userArticle.querySelectorAll('button.pi-node-pill');
    assert.equal(pills.length, 2);
    assert.equal(pills[0].getAttribute('data-node-id'), '10:2');
    assert.equal(pills[0].textContent, 'HeroCard');
    assert.equal(pills[1].getAttribute('data-node-id'), '12:34');
    assert.equal(pills[1].textContent, '主按钮');
    pills[0].dispatchEvent(new FakeEvent('click'));
    assert.deepEqual(revealed, [{ nodeId: '10:2', fileKey: null, label: 'HeroCard' }]);
    userArticle.querySelector('[data-action="copy-user"]').dispatchEvent(new FakeEvent('click'));
    assert.deepEqual(copied, [rawUserText]);

    // Quote popover right-edge clamping (rootRect.left=20, width=320 -> maxLeft=232)
    thread.finishAssistantMessage('m1', { text: '建议使用圆角 12px 和主色 #3B82F6', stopReason: 'stop' });
    const assistantContent = viewport.querySelector('.aui-assistant-content');
    const pNode = assistantContent.querySelector('p');
    env.setSelection({
      toString: () => '圆角 12px',
      anchorNode: pNode,
      focusNode: pNode,
      rangeCount: 1,
      getRangeAt: () => ({
        commonAncestorContainer: pNode,
        getBoundingClientRect: () => ({ left: 320, top: 120, width: 60, height: 18 }),
      }),
    });
    viewport.dispatchEvent(new FakeEvent('mouseup'));
    const popover = root.querySelector('.aui-quote-popover');
    assert.equal(popover.hidden, false);
    assert.equal(popover.style.left, '232px');

    // Word-level search highlight registration & cleanup
    const res = thread.searchMessages('圆角');
    assert.deepEqual(res, { total: 2, current: 1 });
    assert.ok(highlightMap.has('pi-search-match'));
    assert.ok(highlightMap.has('pi-search-active'));
    assert.equal(highlightMap.get('pi-search-match').ranges.length, 2);
    assert.equal(highlightMap.get('pi-search-active').ranges.length, 1);

    thread.stepSearchMatch(1);
    assert.equal(highlightMap.get('pi-search-active').ranges.length, 1);
    thread.clearSearch();
    assert.equal(highlightMap.has('pi-search-match'), false);
    assert.equal(highlightMap.has('pi-search-active'), false);

    // Question Card keyboard shortcuts (1..9 and Enter)
    const card = thread.renderQuestionCard('q-kbd-1', {
      title: '选择圆角方案',
      questions: [{ question: '圆角大小', options: ['8px', '12px', '16px'], isMultiSelect: false }],
    }, { messageId: 'm1' });
    const noteInput = card.querySelector('.pi-question-note');
    // Digit inside INPUT should NOT toggle option pill
    card.dispatchEvent(new FakeEvent('keydown', { key: '2', target: noteInput }));
    const optPills = card.querySelectorAll('.pi-question-pill');
    assert.equal(optPills[1].getAttribute('aria-pressed'), 'false');

    // Digit outside INPUT toggles option 2
    card.dispatchEvent(new FakeEvent('keydown', { key: '2', target: card }));
    assert.equal(optPills[1].getAttribute('aria-pressed'), 'true');

    // Composing Enter must not submit
    card.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', isComposing: true, target: card }));
    assert.equal(answered.length, 0);

    // Normal Enter submits
    card.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', target: card }));
    assert.equal(answered.length, 1);
    assert.equal(answered[0].dialogId, 'q-kbd-1');
    assert.equal(answered[0].cancelled, false);
  } finally {
    if (prevCSS === undefined) delete globalThis.CSS;
    else globalThis.CSS = prevCSS;
    if (prevHighlight === undefined) delete globalThis.Highlight;
    else globalThis.Highlight = prevHighlight;
    env.restore();
  }
});

test('markdown.js and thread.js never use innerHTML', () => {
  const mdSrc = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-panel', 'markdown.js'), 'utf8');
  const threadSrc = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-panel', 'thread.js'), 'utf8');
  assert.doesNotMatch(mdSrc, /\.innerHTML\s*=/);
  assert.doesNotMatch(threadSrc, /\.innerHTML\s*=/);
});
