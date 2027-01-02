import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.key = init.key ?? '';
    this.isTrusted = init.isTrusted ?? true;
    this.isComposing = init.isComposing ?? false;
    this.target = init.target ?? null;
    this.defaultPrevented = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() {}
  stopImmediatePropagation() {}
}

class FakeClassList {
  constructor(el) { this.el = el; }
  _set() { return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean)); }
  add(...names) { const s = this._set(); names.forEach(n => s.add(n)); this.el.className = [...s].join(' '); }
  remove(...names) { const s = this._set(); names.forEach(n => s.delete(n)); this.el.className = [...s].join(' '); }
  contains(name) { return this._set().has(name); }
}

class FakeElement {
  constructor(tag, ns = null) {
    this.tagName = String(tag).toUpperCase();
    this.namespaceURI = ns;
    this.nodeType = 1;
    this.className = '';
    this.classList = new FakeClassList(this);
    this.attrs = new Map();
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.parentNode = null;
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.focused = false;
    this._text = '';
    this._scrollTop = 0;
    this._scrollHeight = 400;
    this._clientHeight = 200;
    this.scrollTopWrites = 0;
    this.scrollHeightReads = 0;
    this.listeners = new Map();
  }

  get scrollTop() { return this._scrollTop; }
  set scrollTop(v) {
    this.scrollTopWrites += 1;
    this._scrollTop = v;
  }

  get scrollHeight() {
    this.scrollHeightReads += 1;
    return this._scrollHeight;
  }
  set scrollHeight(v) { this._scrollHeight = v; }

  get clientHeight() { return this._clientHeight; }
  set clientHeight(v) { this._clientHeight = v; }

  get parentElement() { return this.parentNode; }
  get childNodes() { return this.children; }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this.children.map(c => c.textContent).join('');
  }
  set textContent(v) {
    this.children = [];
    this._text = String(v ?? '');
  }

  setAttribute(name, value) {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === 'class') this.className = str;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(name) {
    if (name === 'class') return this.className;
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  removeAttribute(name) { this.attrs.delete(name); }

  append(...nodes) {
    for (const node of nodes) {
      if (node == null) continue;
      if (typeof node === 'string') {
        const span = new FakeElement('#text');
        span.nodeType = 3;
        span._text = node;
        span.parentNode = this;
        this.children.push(span);
      } else {
        if (node.parentNode) {
          const idx = node.parentNode.children.indexOf(node);
          if (idx >= 0) node.parentNode.children.splice(idx, 1);
        }
        node.parentNode = this;
        this.children.push(node);
      }
    }
  }

  replaceChildren(...nodes) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }

  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  contains(target) {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  focus() { this.focused = true; }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(event) {
    if (!event.target) event.target = this;
    for (const fn of this.listeners.get(event.type) || []) {
      fn(event);
    }
  }

  _matches(selector) {
    const attrMatch = selector.match(/^([a-zA-Z0-9_-]+)?\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      const got = this.getAttribute(attr);
      return val === undefined ? got !== null : got === val;
    }
    if (selector.includes('.')) {
      const parts = selector.split('.');
      const tag = parts[0];
      const classes = parts.slice(1);
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      return classes.every(c => this.classList.contains(c));
    }
    return this.tagName === selector.toUpperCase();
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.nodeType === 1) {
          if (child._matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class FakeDocument {
  constructor() {
    this.body = new FakeElement('body');
    this.listeners = new Map();
  }
  createElement(tag) { return new FakeElement(tag); }
  createElementNS(ns, tag) { return new FakeElement(tag, ns); }
  createTextNode(text) {
    const node = new FakeElement('#text');
    node.nodeType = 3;
    node._text = String(text ?? '');
    return node;
  }
  createDocumentFragment() {
    const frag = new FakeElement('#fragment');
    frag.nodeType = 11;
    return frag;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(event) {
    for (const fn of this.listeners.get(event.type) || []) {
      fn(event);
    }
  }
}

function installFakeDom() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const doc = new FakeDocument();
  globalThis.document = doc;
  globalThis.window = {
    addEventListener: () => {},
    getSelection: () => null,
  };
  return {
    doc,
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    },
  };
}

test('StatusBar model & thinking picker renders Antigravity header, SVG checkmarks, Chinese thinking labels, and dismisses on Esc/outside click', async () => {
  const { doc, restore } = installFakeDom();
  try {
    const mod = await import(
      `${pathToFileURL(path.join(repoRoot, 'dist/pi-panel/status-bar.js')).href}?t=${Date.now()}-picker`
    );
    const { StatusBar, formatThinkingLevel } = mod;

    assert.equal(formatThinkingLevel('off'), '关闭');
    assert.equal(formatThinkingLevel('minimal'), '最低');
    assert.equal(formatThinkingLevel('low'), '低');
    assert.equal(formatThinkingLevel('medium'), '中');
    assert.equal(formatThinkingLevel('high'), '高');
    assert.equal(formatThinkingLevel('xhigh'), '极高');
    assert.equal(formatThinkingLevel('max'), '最大');

    const root = doc.createElement('section');
    const controlsSlot = doc.createElement('div');
    const statusSlot = doc.createElement('div');
    let refreshCount = 0;
    let selectedModel = null;
    let selectedThinking = null;

    const bar = new StatusBar(root, {
      controlsSlot,
      statusSlot,
      onOpenPicker: () => { refreshCount += 1; },
      onSelectModel: (p, id) => { selectedModel = `${p}/${id}`; },
      onSelectThinkingLevel: level => { selectedThinking = level; },
    });

    bar.updateStatus({
      model: { provider: 'openai', id: 'gpt-5', contextWindow: 200000 },
      thinkingLevel: 'high',
      availableModels: [
        { provider: 'openai', id: 'gpt-5' },
        { provider: 'anthropic', id: 'claude-sonnet-4' },
      ],
      availableThinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh'],
    });

    // Trigger pills show Chinese thinking label and crisp SVG chevrons
    const modelTrigger = controlsSlot.querySelector('[data-role="model-trigger"]');
    const thinkingTrigger = controlsSlot.querySelector('[data-role="thinking-trigger"]');
    assert.equal(modelTrigger.querySelector('.pi-trigger-label').textContent, 'gpt-5');
    assert.ok(modelTrigger.querySelector('svg.pi-trigger-chevron'));
    assert.equal(thinkingTrigger.querySelector('.pi-trigger-label').textContent, '高');
    assert.ok(thinkingTrigger.querySelector('svg.pi-trigger-chevron'));

    // Open picker with <= 6 models: search input is subtle (not prominent / not auto-focused)
    bar.openPicker();
    assert.equal(bar.pickerPopover.hidden, false);
    assert.equal(bar.searchInput.getAttribute('data-prominent'), 'false');
    assert.equal(bar.searchInput.focused, false);

    // Header has title "模型" + circular refresh SVG button and NO "关闭" text button
    assert.equal(bar.pickerPopover.querySelector('.pi-popover-title').textContent, '模型');
    const refreshBtn = bar.pickerPopover.querySelector('[data-role="picker-refresh"]');
    assert.ok(refreshBtn?.querySelector('svg'));
    assert.equal(bar.pickerPopover.querySelector('[data-role="picker-close"]'), null);
    assert.ok(!bar.pickerPopover.textContent.includes('关闭模型'));

    const beforeRefresh = refreshCount;
    refreshBtn.dispatchEvent(new FakeEvent('click'));
    assert.equal(refreshCount, beforeRefresh + 1);

    // Model rows have provider badge + SVG checkmark on active model and NO raw "● " prefix
    const modelRows = bar.pickerPopover.querySelectorAll('[data-role="model-option"]');
    assert.equal(modelRows.length, 2);
    assert.equal(modelRows[0].getAttribute('data-selected'), 'true');
    assert.ok(modelRows[0].querySelector('svg.pi-check-icon'));
    assert.equal(modelRows[0].querySelector('.pi-model-provider').textContent, 'openai');
    assert.ok(!modelRows[0].textContent.includes('●'));
    assert.equal(modelRows[1].querySelector('svg.pi-check-icon'), null);

    modelRows[1].dispatchEvent(new FakeEvent('click'));
    assert.equal(selectedModel, 'anthropic/claude-sonnet-4');

    // Thinking level chips show Chinese labels and SVG checkmark on selected pill
    const thinkingChips = bar.pickerPopover.querySelectorAll('[data-role="thinking-option"]');
    assert.deepEqual(
      thinkingChips.map(c => c.querySelector('.pi-thinking-chip-label').textContent),
      ['关闭', '低', '中', '高', '极高'],
    );
    const activeChip = thinkingChips.find(c => c.getAttribute('data-selected') === 'true');
    assert.equal(activeChip.getAttribute('data-level'), 'high');
    assert.ok(activeChip.querySelector('svg.pi-check-icon'));
    assert.ok(!activeChip.textContent.includes('●'));

    thinkingChips[2].dispatchEvent(new FakeEvent('click'));
    assert.equal(selectedThinking, 'medium');

    // >6 models makes search prominent and focused on open
    bar.closePicker();
    bar.updateStatus({
      availableModels: Array.from({ length: 7 }, (_, i) => ({ provider: 'p', id: `model-${i}` })),
    });
    bar.openPicker();
    assert.equal(bar.searchInput.getAttribute('data-prominent'), 'true');
    assert.equal(bar.searchInput.focused, true);

    // Esc closes picker
    doc.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
    assert.equal(bar.pickerPopover.hidden, true);

    // Click outside closes picker
    bar.openPicker();
    const outside = doc.createElement('div');
    doc.dispatchEvent(new FakeEvent('pointerdown', { target: outside }));
    assert.equal(bar.pickerPopover.hidden, true);
  } finally {
    restore();
  }
});

test('StatusBar context & usage details popover renders segmented progress bar, 3-row legend, quota rings, and compact footer', async () => {
  const { doc, restore } = installFakeDom();
  try {
    const mod = await import(
      `${pathToFileURL(path.join(repoRoot, 'dist/pi-panel/status-bar.js')).href}?t=${Date.now()}-details`
    );
    const { StatusBar, formatRelativeReset } = mod;

    const nowMs = Date.UTC(2027, 0, 2, 10, 0, 0);
    assert.equal(
      formatRelativeReset(Math.floor((nowMs + (1 * 60 + 57) * 60 * 1000) / 1000), nowMs),
      '1 小时 57 分钟后重置',
    );
    assert.equal(
      formatRelativeReset(Math.floor((nowMs + 45 * 60 * 1000) / 1000), nowMs),
      '45 分钟后重置',
    );

    const root = doc.createElement('section');
    const bar = new StatusBar(root);
    const futureSec = Math.floor((Date.now() + 2 * 3600 * 1000 + 15 * 60 * 1000) / 1000);

    bar.updateStatus({
      gitBranch: 'feat/popovers',
      sessionId: 'abcdef1234567890',
      model: { provider: 'openai', id: 'gpt-5', contextWindow: 200000 },
      stats: {
        cost: 0.0425,
        contextUsage: { percent: 50, contextWindow: 200000 },
        tokens: { input: 20000, output: 4000, cacheRead: 80000, cacheWrite: 0, total: 104000 },
      },
      usage: {
        available: true,
        providerId: 'openai',
        windows: [
          { kind: 'hourly', windowMinutes: 300, remainingPercent: 82, usedPercent: 18, resetsAt: futureSec },
          { kind: 'weekly', remainingPercent: 30, usedPercent: 70, resetsAt: futureSec },
          { kind: 'monthly', remainingPercent: 8, usedPercent: 92 },
        ],
      },
    });

    bar.openDetails();
    const pop = bar.detailsPopover;
    assert.equal(pop.hidden, false);
    assert.equal(pop.querySelector('[data-role="details-close"]'), null);
    assert.equal(pop.querySelector('dl'), null);

    // Context section header & segmented bar
    assert.equal(pop.querySelector('[data-role="context-percent"]').textContent, '已用 50%');
    assert.equal(pop.querySelector('[data-role="context-tokens"]').textContent, '100k / 200k 个 token');
    assert.equal(pop.querySelector('[data-role="context-seg-input"]').style.width, '10%');
    assert.equal(pop.querySelector('[data-role="context-seg-cache"]').style.width, '40%');

    // 3-row legend
    assert.equal(pop.querySelector('[data-role="ctx-input-val"]').textContent, '20k');
    assert.equal(pop.querySelector('[data-role="ctx-cache-val"]').textContent, '80k');
    assert.equal(pop.querySelector('[data-role="ctx-cache-hit"]').textContent, '命中 80%');
    assert.equal(pop.querySelector('[data-role="ctx-avail-val"]').textContent, '100k');

    // Usage section: provider + 3 rows with 16px SVG rings colored good / warn / low
    assert.equal(pop.querySelector('[data-role="usage-provider"]').textContent, 'openai');
    const rows = pop.querySelectorAll('[data-role="usage-row"]');
    assert.equal(rows.length, 3);
    assert.equal(rows[0].querySelector('.pi-usage-window-title').textContent, '5 小时限额');
    assert.equal(rows[0].querySelector('.pi-usage-pct').textContent, '剩余 82%');
    assert.equal(rows[0].querySelector('svg.pi-usage-ring').getAttribute('width'), '16');
    assert.equal(rows[0].querySelector('svg.pi-usage-ring').getAttribute('data-level'), 'good');
    assert.match(rows[0].querySelector('.pi-usage-reset').textContent, /后重置/);

    assert.equal(rows[1].querySelector('.pi-usage-window-title').textContent, '每周限额');
    assert.equal(rows[1].querySelector('svg.pi-usage-ring').getAttribute('data-level'), 'warn');

    assert.equal(rows[2].querySelector('.pi-usage-window-title').textContent, '每月限额');
    assert.equal(rows[2].querySelector('svg.pi-usage-ring').getAttribute('data-level'), 'low');

    // Compact muted footer strip
    assert.equal(
      pop.querySelector('[data-role="details-footer"]').textContent,
      'feat/popovers · $0.0425 · abcdef12',
    );
  } finally {
    restore();
  }
});

test('WorkspaceBar renders Antigravity header, folder/check/action SVG icons, and trigger SVG chevron', async () => {
  const { doc, restore } = installFakeDom();
  try {
    const { WorkspaceBar } = await import(
      `${pathToFileURL(path.join(repoRoot, 'dist/pi-panel/workspace-bar.js')).href}?t=${Date.now()}-ws`
    );
    const root = doc.createElement('section');
    const popover = doc.createElement('div');
    popover.setAttribute('data-role', 'workspace-popover');
    popover.hidden = true;
    const btn = doc.createElement('button');
    btn.setAttribute('data-role', 'workspace-btn');
    const label = doc.createElement('span');
    label.setAttribute('data-role', 'workspace-label');
    label.textContent = '工作区';
    btn.append(label);
    root.append(popover, btn);

    const actions = [];
    const wsBar = new WorkspaceBar(root, {
      doc,
      onOpen: () => {},
      onAction: (cmd, payload) => actions.push({ cmd, payload }),
    });

    assert.ok(btn.querySelector('svg.pi-trigger-chevron'));

    wsBar.update([
      { key: 'a', name: 'myfigma', path: 'C:/work/myfigma', current: true },
      { key: 'b', name: 'docs', path: 'C:/work/docs', current: false },
    ]);
    btn.dispatchEvent(new FakeEvent('click', { isTrusted: true }));

    assert.equal(popover.hidden, false);
    assert.equal(popover.querySelector('.pi-popover-title').textContent, '工作区');

    const rows = popover.querySelectorAll('.pi-workspace-row');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].querySelector('.pi-workspace-row-name').textContent, 'myfigma');
    assert.ok(!rows[0].textContent.includes('●'));
    assert.ok(rows[0].querySelector('svg.pi-workspace-icon'));
    assert.ok(rows[0].querySelector('svg.pi-check-icon'));
    assert.equal(rows[1].querySelector('svg.pi-check-icon'), null);

    const actionBtns = popover.querySelectorAll('.pi-workspace-action');
    assert.equal(actionBtns.length, 2);
    assert.equal(actionBtns[0].textContent, '打开文件夹…');
    assert.ok(actionBtns[0].querySelector('svg.pi-workspace-icon'));
    assert.equal(actionBtns[1].textContent, '新建工作区…');
    assert.ok(actionBtns[1].querySelector('svg.pi-workspace-icon'));

    actionBtns[0].dispatchEvent(new FakeEvent('click', { isTrusted: true }));
    assert.deepEqual(actions, [{ cmd: 'choose_workspace', payload: {} }]);
  } finally {
    restore();
  }
});

test('ThreadViewport beginBatch/endBatch defers scrollToBottom and updateScrollButton until a single flush', async () => {
  const { doc, restore } = installFakeDom();
  try {
    const { ThreadViewport } = await import(
      `${pathToFileURL(path.join(repoRoot, 'dist/pi-panel/thread.js')).href}?t=${Date.now()}-batch`
    );
    const root = doc.createElement('section');
    const viewport = doc.createElement('div');
    viewport.className = 'aui-thread-viewport';
    const scrollBtn = doc.createElement('button');
    scrollBtn.className = 'aui-thread-scroll-to-bottom';
    scrollBtn.hidden = true;
    root.append(viewport, scrollBtn);

    const thread = new ThreadViewport(root);
    try {
      viewport.scrollTopWrites = 0;
      viewport.scrollHeightReads = 0;

      thread.beginBatch();
      for (let i = 0; i < 10; i++) {
        thread.appendUserMessage({ text: `msg ${i}`, userTurnIndex: i });
        thread.ensureAssistantMessage(`a-${i}`, { userTurnIndex: i });
        thread.finishAssistantMessage(`a-${i}`, { text: `reply ${i}`, stopReason: 'stop' });
      }
      assert.equal(viewport.scrollTopWrites, 0, 'scrollToBottom should be deferred during batch');
      assert.equal(viewport.scrollHeightReads, 0, 'scrollHeight layout reads should be deferred during batch');

      thread.endBatch();
      assert.equal(viewport.scrollTopWrites, 1, 'endBatch should flush a single scrollToBottom(true)');
      assert.equal(viewport.scrollTop, viewport._scrollHeight);
    } finally {
      thread.clear();
    }
  } finally {
    restore();
  }
});

test('status-bar.js and workspace-bar.js never use innerHTML', () => {
  for (const rel of ['dist/pi-panel/status-bar.js', 'dist/pi-panel/workspace-bar.js']) {
    const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.doesNotMatch(src, /\.innerHTML\b/, `${rel} must not use innerHTML`);
  }
});
