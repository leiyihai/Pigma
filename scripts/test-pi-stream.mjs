import assert from 'node:assert/strict';
import test from 'node:test';

function createFakeClassList(el) {
  const getSet = () => new Set(String(el.className || '').split(/\s+/).filter(Boolean));
  const writeSet = set => { el.className = [...set].join(' '); };
  return {
    add(...names) {
      const set = getSet();
      for (const n of names) if (n) set.add(n);
      writeSet(set);
    },
    remove(...names) {
      const set = getSet();
      for (const n of names) set.delete(n);
      writeSet(set);
    },
    contains(name) {
      return getSet().has(name);
    },
    toggle(name, force) {
      const set = getSet();
      const shouldAdd = force === undefined ? !set.has(name) : Boolean(force);
      if (shouldAdd) set.add(name);
      else set.delete(name);
      writeSet(set);
      return shouldAdd;
    },
  };
}

function matchesSelector(el, selector) {
  if (!el || el.nodeType !== 1) return false;
  if (selector.startsWith('.')) {
    const cls = selector.slice(1);
    return String(el.className || '').split(/\s+/).includes(cls);
  }
  const dataMatch = selector.match(/^\[data-([a-z0-9-]+)="([^"]*)"\]$/i);
  if (dataMatch) {
    const key = dataMatch[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return el.dataset?.[key] === dataMatch[2];
  }
  return el.tagName?.toLowerCase() === selector.toLowerCase();
}

function createFakeNode(tagName, nodeType = 1) {
  const listeners = new Map();
  const attrs = new Map();
  const el = {
    nodeType,
    tagName: String(tagName || '').toUpperCase(),
    className: '',
    hidden: false,
    open: false,
    disabled: false,
    value: '',
    textContent: '',
    tabIndex: 0,
    src: '',
    alt: '',
    type: '',
    title: '',
    draggable: false,
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: 200,
    clientHeight: 200,
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    get parentElement() { return this.parentNode; },
    get firstChild() { return this.children[0] ?? null; },
    append(...nodes) {
      for (const node of nodes) {
        if (node === null || node === undefined) continue;
        const child = typeof node === 'string' ? createFakeTextNode(node) : node;
        if (child.parentNode) child.remove();
        child.parentNode = el;
        el.children.push(child);
      }
    },
    prepend(...nodes) {
      const normalized = nodes
        .filter(n => n !== null && n !== undefined)
        .map(n => (typeof n === 'string' ? createFakeTextNode(n) : n));
      for (const child of normalized) {
        if (child.parentNode) child.remove();
        child.parentNode = el;
      }
      el.children.unshift(...normalized);
    },
    insertBefore(node, ref) {
      if (!ref) {
        el.append(node);
        return node;
      }
      if (node.parentNode) node.remove();
      const idx = el.children.indexOf(ref);
      node.parentNode = el;
      if (idx >= 0) el.children.splice(idx, 0, node);
      else el.children.push(node);
      return node;
    },
    replaceChildren(...nodes) {
      for (const child of el.children) child.parentNode = null;
      el.children = [];
      el.append(...nodes);
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
      if (name === 'class') el.className = String(value);
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[key] = String(value);
      }
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'c' : 'b'}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    dispatchEvent(event) {
      const ev = { target: el, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...event };
      for (const key of [`${ev.type}:c`, `${ev.type}:b`]) {
        for (const fn of listeners.get(key) || []) fn(ev);
      }
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector) {
      const found = [];
      const walk = node => {
        for (const child of node.children || []) {
          if (child.nodeType === 1 && matchesSelector(child, selector)) found.push(child);
          walk(child);
        }
      };
      walk(el);
      return found;
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    focus() {},
    setSelectionRange() {},
    getBoundingClientRect() { return { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 }; },
  };
  el.classList = createFakeClassList(el);
  return el;
}

function createFakeTextNode(text) {
  return {
    nodeType: 3,
    textContent: String(text ?? ''),
    parentNode: null,
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    },
  };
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
  const docListeners = new Map();
  let nextTimerId = 1;
  const intervals = new Map();
  const timeouts = new Map();
  const rafQueue = new Map();
  let nextRafId = 1;
  let nowMs = 1000;

  const doc = {
    hidden: false,
    body: createFakeNode('body'),
    createElement(tag) { return createFakeNode(tag); },
    createElementNS(_ns, tag) { return createFakeNode(tag); },
    createTextNode(text) { return createFakeTextNode(text); },
    createDocumentFragment() {
      const frag = createFakeNode('#fragment', 11);
      return frag;
    },
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'c' : 'b'}`;
      if (!docListeners.has(key)) docListeners.set(key, []);
      docListeners.get(key).push(fn);
    },
    querySelector() { return null; },
  };

  globalThis.document = doc;
  globalThis.window = {
    addEventListener() {},
    getSelection() { return { toString: () => '' }; },
    innerWidth: 400,
    innerHeight: 800,
  };
  globalThis.URL = {
    _seq: 0,
    createObjectURL() { return `blob:test-${++this._seq}`; },
    revokeObjectURL() {},
  };
  globalThis.Blob = class FakeBlob {
    constructor(parts, opts) { this.parts = parts; this.type = opts?.type || ''; }
  };
  globalThis.atob = s => Buffer.from(s, 'base64').toString('binary');
  globalThis.Event = class FakeEvent {
    constructor(type, init = {}) { this.type = type; Object.assign(this, init); }
  };

  const origNow = Date.now;
  Date.now = () => nowMs;

  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  globalThis.setInterval = (fn, ms) => {
    const id = nextTimerId++;
    intervals.set(id, { fn, ms });
    return id;
  };
  globalThis.clearInterval = id => { intervals.delete(id); };
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = nextTimerId++;
    timeouts.set(id, { fn, ms });
    return id;
  };
  globalThis.clearTimeout = id => { timeouts.delete(id); };
  globalThis.requestAnimationFrame = fn => {
    const id = nextRafId++;
    rafQueue.set(id, fn);
    return id;
  };
  globalThis.cancelAnimationFrame = id => { rafQueue.delete(id); };

  const createThreadRoot = () => {
    const root = createFakeNode('div');
    root.className = 'aui-thread-root';
    const viewport = createFakeNode('div');
    viewport.className = 'aui-thread-viewport';
    const scrollBtn = createFakeNode('button');
    scrollBtn.className = 'aui-thread-scroll-to-bottom';
    root.append(viewport, scrollBtn);
    return { root, viewport, scrollBtn };
  };

  const createPanelEnv = () => {
    const { root: threadRoot, viewport } = createThreadRoot();
    const sendButton = createFakeNode('button');
    sendButton.className = 'pi-send';
    const stopButton = createFakeNode('button');
    stopButton.className = 'pi-stop';
    const draftInput = createFakeNode('textarea');
    const hostListeners = [];
    const posted = [];
    const host = {
      addEventListener(type, fn) { if (type === 'message') hostListeners.push(fn); },
      postMessage(raw) { posted.push(JSON.parse(raw)); },
    };
    const emitHost = data => {
      for (const fn of hostListeners) fn({ data: { channel: 'pi-chat', ...data } });
    };
    let statusText = '';
    const draftApi = {
      getDraftText: () => draftInput.value,
      getAttachments: () => [],
      getFileAttachments: () => [],
      clearDraft() { draftInput.value = ''; },
      setStatus(text) { statusText = text; },
      onChange() {},
      _setClipboardFilesRequester() {},
      getStatus: () => statusText,
    };
    return { threadRoot, viewport, sendButton, stopButton, draftInput, host, emitHost, posted, draftApi };
  };

  return {
    doc,
    intervals,
    timeouts,
    rafQueue,
    advance(ms) {
      nowMs += ms;
      for (const { fn } of [...intervals.values()]) fn();
    },
    flushRaf() {
      const pending = [...rafQueue.values()];
      rafQueue.clear();
      for (const fn of pending) fn(nowMs);
    },
    createThreadRoot,
    createPanelEnv,
    restore() {
      Date.now = origNow;
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    },
  };
}

const SAMPLE_PNG_B64 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64',
).toString('base64');

test('formatToolLabel and parseAspectRatio handle known tools and clamped dimensions', async () => {
  const env = installDomEnv();
  try {
    const { formatToolLabel, parseAspectRatio } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}`);
    assert.equal(formatToolLabel('generate_image'), '原生生图');
    assert.equal(formatToolLabel('publish_generated_image'), '交付原图');
    assert.equal(formatToolLabel('read'), '查看文件');
    assert.equal(formatToolLabel('write'), '写入文件');
    assert.equal(formatToolLabel('edit'), '编辑文件');
    assert.equal(formatToolLabel('bash'), '执行命令');
    assert.equal(formatToolLabel('get_screenshot'), '画布截图');
    assert.equal(formatToolLabel('mcp__figwright__create_frame'), '创建画框');

    const square = parseAspectRatio('1:1');
    assert.equal(square.ratio, 1);

    const wide = parseAspectRatio('1536x1024');
    assert.equal(wide.ratio, 1.5);

    const tallClamped = parseAspectRatio('1:5');
    assert.ok(tallClamped.ratio >= 0.5, `expected clamped ratio >= 0.5, got ${tallClamped.ratio}`);

    const wideClamped = parseAspectRatio('5:1');
    assert.ok(wideClamped.ratio <= 2.5, `expected clamped ratio <= 2.5, got ${wideClamped.ratio}`);

    const fallback = parseAspectRatio('invalid');
    assert.equal(fallback.ratio, 1);
  } finally {
    env.restore();
  }
});

test('the execution summary follows the active action and stops its timer only at turn settlement', async () => {
  const env = installDomEnv();
  try {
    const { ThreadViewport } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-focus`);
    const { root, viewport } = env.createThreadRoot();
    const thread = new ThreadViewport(root);

    thread.ensureAssistantMessage('m1', { execution: 'live', userTurnIndex: 0 });
    const summary = viewport.querySelector('.aui-execution-summary');
    assert.match(collectText(summary), /正在思考/);
    thread.upsertToolEvent('m1', { id: 't1', name: 'read', status: '运行中' });
    assert.match(collectText(summary), /查看文件/);

    env.advance(3000);
    assert.match(collectText(summary), /3 秒/);
    thread.upsertToolEvent('m1', {
      id: 't2', name: 'generate_image', status: '运行中',
      stage: 'generating', stageStatus: 'GPT Image 2 绘制中…',
    });
    assert.match(collectText(summary), /GPT Image 2 绘制中/);

    thread.upsertToolEvent('m1', { id: 't1', name: 'read', status: '完成' });
    assert.match(collectText(summary), /GPT Image 2 绘制中/, 'another completion must not clear the running tool');
    thread.finishAssistantMessage('m1', { text: '完成', stopReason: 'stop' });
    assert.equal(env.intervals.size, 1);
    thread.settleAll();
    assert.equal(env.intervals.size, 0);
    assert.match(collectText(summary), /执行了 2 次操作.*用时 3 秒/s);
    assert.match(collectText(viewport.querySelectorAll('.aui-tool-item')[1]), /未完成/);
  } finally {
    env.restore();
  }
});

test('an execution stays expanded only when the user opened it, including across later turns', async () => {
  const env = installDomEnv();
  try {
    const { ThreadViewport } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-tools`);
    const { root, viewport } = env.createThreadRoot();
    const thread = new ThreadViewport(root);
    thread.ensureAssistantMessage('m1', { execution: 'live', userTurnIndex: 0 });
    thread.upsertToolEvent('m1', { id: 't1', name: 'read', status: '运行中' });
    const summary = viewport.querySelector('.aui-execution-summary');
    assert.equal(summary.getAttribute('aria-expanded'), 'false');
    thread.finishAssistantMessage('m1', { text: 'done', stopReason: 'stop' });
    thread.settleAll();
    assert.equal(summary.getAttribute('aria-expanded'), 'false');

    thread.ensureAssistantMessage('m2', { execution: 'live', userTurnIndex: 1 });
    thread.upsertToolEvent('m2', { id: 't2', name: 'bash', status: '运行中' });
    const summary2 = viewport.querySelectorAll('.aui-execution-summary')[1];
    assert.match(collectText(summary2), /执行命令/);
    summary2.dispatchEvent({ type: 'click', target: summary2 });
    const details2 = viewport.querySelectorAll('.aui-tool-details')[1];
    details2.open = true;
    thread.upsertToolEvent('m2', { id: 't2', name: 'bash', status: '完成' });
    thread.finishAssistantMessage('m2', { text: 'done', stopReason: 'stop' });
    thread.settleAll();
    assert.equal(summary2.getAttribute('aria-expanded'), 'true');
    assert.equal(details2.open, true);
    thread.ensureAssistantMessage('m3', { execution: 'live', userTurnIndex: 2 });
    thread.settleAll();
    assert.equal(summary2.getAttribute('aria-expanded'), 'true');
    assert.equal(viewport.querySelectorAll('.aui-execution')[2].hidden, true, 'ordinary chat leaves no execution summary');
  } finally {
    env.restore();
  }
});

test('generate_image placeholder adapts aspect ratio, updates stage, swaps cleanly on delivery, and never duplicates', async () => {
  const env = installDomEnv();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-ph`);
    const panel = env.createPanelEnv();
    mountPiPanel(panel);

    panel.emitHost({ event: 'assistant_start', turnId: 1, messageId: 10 });
    panel.emitHost({
      event: 'tool_start',
      messageId: 10,
      id: 'gen-1',
      name: 'generate_image',
      aspectRatio: '16:9',
      args: '{"aspectRatio":"16:9"}',
    });

    const ph = panel.viewport.querySelector('.pi-gen-placeholder');
    assert.ok(ph, 'placeholder card should appear when generate_image starts');
    assert.equal(ph.dataset.state, 'generating');
    assert.equal(ph.style.aspectRatio, '16 / 9');
    assert.match(collectText(ph), /连接 Codex/);

    env.advance(4000);
    assert.match(collectText(ph), /4s/);

    panel.emitHost({
      event: 'tool_update',
      messageId: 10,
      id: 'gen-1',
      name: 'generate_image',
      stage: 'generating',
      status: 'GPT Image 2 绘制中…',
      aspectRatio: '16:9',
      text: 'GPT Image 2 绘制中…',
    });
    assert.match(collectText(ph), /GPT Image 2 绘制中/);

    panel.emitHost({
      event: 'tool_end',
      messageId: 10,
      id: 'gen-1',
      name: 'generate_image',
      isError: false,
      durationMs: 5200,
      text: 'saved',
    });
    assert.equal(panel.viewport.querySelectorAll('.pi-gen-placeholder').length, 1, 'placeholder waits for delivered image');

    panel.emitHost({
      event: 'generated_image',
      turnId: 1,
      messageId: 10,
      imageId: 99,
      width: 1536,
      height: 864,
      mimeType: 'image/png',
      data: SAMPLE_PNG_B64,
      original: { available: true, width: 1536, height: 864 },
    });

    assert.equal(panel.viewport.querySelectorAll('.pi-gen-placeholder').length, 0, 'placeholder removed once real image card attaches');
    assert.equal(panel.viewport.querySelectorAll('.pi-image-card').length, 1, 'exactly one real image card should exist');
    assert.equal(env.intervals.size, 1, 'only focus line timer may remain until settle');

    panel.emitHost({ event: 'agent_settled', aborted: false });
    assert.equal(env.intervals.size, 0, 'all timers stopped after settle');
  } finally {
    env.restore();
  }
});

test('placeholder settles to cancelled on abort and error on tool failure without staying stuck spinning', async () => {
  const env = installDomEnv();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-settle`);
    const panel = env.createPanelEnv();
    mountPiPanel(panel);

    panel.emitHost({ event: 'assistant_start', turnId: 1, messageId: 1 });
    panel.emitHost({ event: 'tool_start', messageId: 1, id: 'g1', name: 'generate_image', aspectRatio: '1:1' });
    panel.emitHost({ event: 'agent_settled', aborted: true });

    const abortedPh = panel.viewport.querySelector('.pi-gen-placeholder');
    assert.ok(abortedPh);
    assert.equal(abortedPh.dataset.state, 'aborted');
    assert.match(collectText(abortedPh), /已取消生图/);
    assert.equal(env.intervals.size, 0);

    panel.emitHost({ event: 'assistant_start', turnId: 2, messageId: 2 });
    panel.emitHost({ event: 'tool_start', messageId: 2, id: 'g2', name: 'generate_image', aspectRatio: '4:3' });
    panel.emitHost({ event: 'tool_end', messageId: 2, id: 'g2', name: 'generate_image', isError: true, text: 'upstream error' });

    const allPh = panel.viewport.querySelectorAll('.pi-gen-placeholder');
    assert.equal(allPh.length, 2);
    assert.equal(allPh[1].dataset.state, 'error');
    assert.match(collectText(allPh[1]), /生图失败/);
    assert.equal(env.intervals.size, 1);

    panel.emitHost({ event: 'agent_settled', aborted: false });
    assert.equal(env.intervals.size, 0);
  } finally {
    env.restore();
  }
});

test('stop mid-generate_image settles error placeholder to cancelled within the same turn without altering prior settled errors', async () => {
  const env = installDomEnv();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-abort-order`);
    const panel = env.createPanelEnv();
    mountPiPanel(panel);

    // Turn 1: genuine failure that settles non-aborted
    panel.emitHost({ event: 'assistant_start', turnId: 1, messageId: 1 });
    panel.emitHost({ event: 'tool_start', messageId: 1, id: 'g-fail', name: 'generate_image', aspectRatio: '1:1' });
    panel.emitHost({ event: 'tool_end', messageId: 1, id: 'g-fail', name: 'generate_image', isError: true, text: 'upstream error' });
    panel.emitHost({ event: 'agent_settled', aborted: false });

    // Turn 2: tool_end(isError:true) arrives before assistant_end(stopReason:'aborted')
    panel.emitHost({ event: 'assistant_start', turnId: 2, messageId: 2 });
    panel.emitHost({ event: 'tool_start', messageId: 2, id: 'g-abort-1', name: 'generate_image', aspectRatio: '1:1' });
    panel.emitHost({ event: 'tool_end', messageId: 2, id: 'g-abort-1', name: 'generate_image', isError: true, text: 'aborted' });
    panel.emitHost({ event: 'assistant_end', messageId: 2, stopReason: 'aborted', text: '' });
    panel.emitHost({ event: 'agent_settled', aborted: true });

    // Turn 3: tool_end(isError:true) arrives before agent_settled(aborted:true)
    panel.emitHost({ event: 'assistant_start', turnId: 3, messageId: 3 });
    panel.emitHost({ event: 'tool_start', messageId: 3, id: 'g-abort-2', name: 'generate_image', aspectRatio: '1:1' });
    panel.emitHost({ event: 'tool_end', messageId: 3, id: 'g-abort-2', name: 'generate_image', isError: true, text: 'cancelled' });
    panel.emitHost({ event: 'agent_settled', aborted: true });

    // Turn 4: user clicks stop before tool_end(isError:true)
    panel.emitHost({ event: 'assistant_start', turnId: 4, messageId: 4 });
    panel.emitHost({ event: 'tool_start', messageId: 4, id: 'g-abort-3', name: 'generate_image', aspectRatio: '1:1' });
    panel.stopButton.dispatchEvent({ type: 'click' });
    panel.emitHost({ event: 'tool_end', messageId: 4, id: 'g-abort-3', name: 'generate_image', isError: true, text: 'cancelled' });

    const allPh = panel.viewport.querySelectorAll('.pi-gen-placeholder');
    assert.equal(allPh.length, 4);
    assert.equal(allPh[0].dataset.state, 'error', 'prior settled failure must remain error');
    assert.match(collectText(allPh[0]), /生图失败/);
    assert.equal(allPh[1].dataset.state, 'aborted', 'assistant_end aborted should supersede same-turn error');
    assert.match(collectText(allPh[1]), /已取消生图/);
    assert.equal(allPh[2].dataset.state, 'aborted', 'agent_settled aborted should supersede same-turn error');
    assert.match(collectText(allPh[2]), /已取消生图/);
    assert.equal(allPh[3].dataset.state, 'aborted', 'stopping=true should settle tool_end error directly as aborted');
    assert.match(collectText(allPh[3]), /已取消生图/);

    panel.emitHost({ event: 'agent_settled', aborted: true });
    assert.equal(env.intervals.size, 0);
  } finally {
    env.restore();
  }
});

test('read tool updates active generating placeholder to inspecting and generated_image replaces it', async () => {
  const env = installDomEnv();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-inspecting`);
    const panel = env.createPanelEnv();
    mountPiPanel(panel);

    // Turn 1: standalone read must not invent a placeholder
    panel.emitHost({ event: 'assistant_start', turnId: 1, messageId: 1 });
    panel.emitHost({ event: 'tool_start', messageId: 1, id: 'r0', name: 'read' });
    assert.equal(panel.viewport.querySelectorAll('.pi-gen-placeholder').length, 0);
    panel.emitHost({ event: 'agent_settled', aborted: false });

    // Turn 2: generate_image -> tool_end(ok) -> read (next messageId, same turnId) -> generated_image
    panel.emitHost({ event: 'assistant_start', turnId: 2, messageId: 20 });
    panel.emitHost({ event: 'tool_start', messageId: 20, id: 'g1', name: 'generate_image', aspectRatio: '4:3' });
    panel.emitHost({ event: 'tool_end', messageId: 20, id: 'g1', name: 'generate_image', isError: false });

    panel.emitHost({ event: 'assistant_start', turnId: 2, messageId: 21 });
    panel.emitHost({ event: 'tool_start', messageId: 21, id: 'r1', name: 'read' });

    const ph = panel.viewport.querySelector('.pi-gen-placeholder');
    assert.ok(ph, 'active placeholder should remain visible during read inspection');
    assert.equal(ph.dataset.state, 'generating');
    assert.match(collectText(ph), /视觉自检中…/);

    panel.emitHost({
      event: 'generated_image',
      turnId: 2,
      messageId: 21,
      imageId: 42,
      width: 1024,
      height: 768,
      mimeType: 'image/png',
      data: SAMPLE_PNG_B64,
      original: { available: true, width: 1024, height: 768 },
    });

    assert.equal(panel.viewport.querySelectorAll('.pi-gen-placeholder').length, 0);
    assert.equal(panel.viewport.querySelectorAll('.pi-image-card').length, 1);

    panel.emitHost({ event: 'agent_settled', aborted: false });
    assert.equal(env.intervals.size, 0);
  } finally {
    env.restore();
  }
});

test('streaming markdown deltas batch inside requestAnimationFrame, flush on finish, and preserve scroll-up lock', async () => {
  const env = installDomEnv();
  try {
    const { ThreadViewport } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-raf`);
    const { root, viewport } = env.createThreadRoot();
    viewport.scrollHeight = 1000;
    viewport.clientHeight = 400;
    viewport.scrollTop = 600;

    const thread = new ThreadViewport(root);
    let renderCalls = 0;
    const origRender = thread.renderMarkdownInto.bind(thread);
    thread.renderMarkdownInto = (container, text) => {
      renderCalls += 1;
      origRender(container, text);
    };

    thread.ensureAssistantMessage('m1');
    thread.appendAssistantTextDelta('m1', '# 标题\n\n');
    thread.appendAssistantTextDelta('m1', '- 第一项\n');
    thread.appendAssistantTextDelta('m1', '- 第二项\n');
    assert.equal(renderCalls, 0, 'deltas should be coalesced until rAF fires');
    assert.equal(env.rafQueue.size, 1, 'only one rAF should be scheduled');

    env.flushRaf();
    assert.equal(renderCalls, 1, 'all deltas in a frame should render in a single pass');
    assert.match(collectText(viewport.querySelector('.aui-assistant-content')), /第二项/);

    // User scrolls up to read history
    viewport.scrollTop = 100;
    viewport.dispatchEvent({ type: 'scroll' });
    assert.equal(thread.pinnedToBottom, false);

    thread.appendAssistantTextDelta('m1', '```js\nconst x = 1;\n```');
    env.flushRaf();
    assert.equal(viewport.scrollTop, 100, 'scroll-up lock must not snap back to bottom');

    // Finish flushes any unrendered trailing delta immediately without waiting for rAF
    thread.appendAssistantTextDelta('m1', '\n\n尾段文本');
    assert.equal(env.rafQueue.size, 1);
    thread.finishAssistantMessage('m1', { stopReason: 'stop' });
    assert.equal(env.rafQueue.size, 0, 'finish must cancel pending rAF after flushing');
    assert.match(collectText(viewport.querySelector('.aui-assistant-content')), /尾段文本/);
  } finally {
    env.restore();
  }
});
