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
    selectionStart: 0,
    selectionEnd: 0,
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
      if (name === 'title') el.title = String(value);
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
      const ev = {
        target: el,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        stopImmediatePropagation() {},
        ...event,
      };
      for (const key of [`${ev.type}:c`, `${ev.type}:b`]) {
        for (const fn of listeners.get(key) || []) fn(ev);
      }
      return ev;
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
    setSelectionRange(start, end) {
      el.selectionStart = start;
      el.selectionEnd = end;
    },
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

function createMemoryStorage({ shouldThrow = false } = {}) {
  const map = new Map();
  return {
    _map: map,
    getItem(key) {
      if (shouldThrow) throw new Error('storage blocked');
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, val) {
      if (shouldThrow) throw new Error('storage blocked');
      map.set(key, String(val));
    },
    removeItem(key) {
      if (shouldThrow) throw new Error('storage blocked');
      map.delete(key);
    },
  };
}

function installDomEnv({ storage = createMemoryStorage() } = {}) {
  const origLocalStorage = globalThis.localStorage;
  const doc = {
    hidden: false,
    body: createFakeNode('body'),
    createElement(tag) { return createFakeNode(tag); },
    createElementNS(_ns, tag) { return createFakeNode(tag); },
    createTextNode(text) { return createFakeTextNode(text); },
    createDocumentFragment() { return createFakeNode('#fragment', 11); },
    addEventListener() {},
    querySelector() { return null; },
  };

  globalThis.document = doc;
  globalThis.window = {
    addEventListener() {},
    getSelection() { return { toString: () => '' }; },
    innerWidth: 400,
    innerHeight: 800,
  };
  globalThis.localStorage = storage;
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

  const createPanelEnv = () => {
    const threadRoot = createFakeNode('div');
    threadRoot.className = 'aui-thread-root';
    const viewport = createFakeNode('div');
    viewport.className = 'aui-thread-viewport';
    const scrollBtn = createFakeNode('button');
    scrollBtn.className = 'aui-thread-scroll-to-bottom';
    threadRoot.append(viewport, scrollBtn);

    const sendButton = createFakeNode('button');
    sendButton.className = 'pi-send';
    const stopButton = createFakeNode('button');
    stopButton.className = 'pi-stop';
    const steerButton = createFakeNode('button');
    steerButton.className = 'pi-steer';
    steerButton.hidden = true;
    const queueRoot = createFakeNode('section');
    queueRoot.className = 'pi-queue';
    queueRoot.hidden = true;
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

    const changeListeners = [];
    let statusText = '';
    const draftApi = {
      getDraftText: () => draftInput.value,
      getAttachments: () => [],
      getFileAttachments: () => [],
      clearDraft() {
        draftInput.value = '';
        draftInput.setSelectionRange(0, 0);
        for (const fn of changeListeners) fn();
      },
      setStatus(text) { statusText = text; },
      onChange(fn) { changeListeners.push(fn); },
      _setClipboardFilesRequester() {},
      getStatus: () => statusText,
    };

    const typeDraft = (text, caret = text.length) => {
      draftInput.value = text;
      draftInput.setSelectionRange(caret, caret);
      draftInput.dispatchEvent({ type: 'input' });
    };

    return {
      threadRoot,
      viewport,
      sendButton,
      stopButton,
      steerButton,
      queueRoot,
      draftInput,
      host,
      emitHost,
      posted,
      draftApi,
      typeDraft,
      doc,
    };
  };

  return {
    doc,
    storage,
    createPanelEnv,
    restore() {
      globalThis.localStorage = origLocalStorage;
    },
  };
}

const flushMicrotasks = () => new Promise(resolve => setTimeout(resolve, 0));

test('Alt+Enter and .pi-steer dispatch cmd: steer while busy, while Enter queues in messageQueue', async () => {
  const env = installDomEnv();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-steer`);
    const panel = env.createPanelEnv();
    mountPiPanel(panel);

    // Idle: steer button stays hidden even with draft content
    panel.typeDraft('未运行时的草稿');
    assert.equal(panel.steerButton.hidden, true);

    // Become busy
    panel.emitHost({ event: 'state', busy: true, sending: false, stopping: false });
    assert.equal(panel.steerButton.hidden, false);
    assert.equal(panel.steerButton.disabled, false);
    assert.equal(panel.steerButton.getAttribute('title'), '立即转向（Alt+Enter）');

    // Empty draft while busy hides steer button
    panel.typeDraft('');
    assert.equal(panel.steerButton.hidden, true);

    // Enter while busy pushes to messageQueue instead of sending steer
    panel.typeDraft('排队消息一');
    assert.equal(panel.steerButton.hidden, false);
    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await flushMicrotasks();

    assert.equal(panel.posted.filter(m => m.cmd === 'steer').length, 0);
    assert.equal(panel.queueRoot.hidden, false);
    assert.match(collectText(panel.queueRoot), /排队消息一/);
    assert.equal(panel.draftInput.value, '');

    // Alt+Enter while busy dispatches cmd: steer
    panel.typeDraft('立刻改用深色主题');
    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter', altKey: true });
    await flushMicrotasks();

    const steerCalls = panel.posted.filter(m => m.cmd === 'steer');
    assert.equal(steerCalls.length, 1);
    assert.equal(steerCalls[0].text, '立刻改用深色主题');

    // steer_result ok: true appends steering user message and clears draft
    panel.emitHost({
      event: 'steer_result',
      requestId: steerCalls[0].requestId,
      ok: true,
      disposition: 'queued',
      error: null,
    });
    assert.equal(panel.draftInput.value, '');
    assert.match(collectText(panel.viewport), /立刻改用深色主题/);

    // Clicking .pi-steer also dispatches cmd: steer; error preserves draft
    panel.typeDraft('改为卡片布局');
    panel.steerButton.dispatchEvent({ type: 'click' });
    await flushMicrotasks();

    const steerCalls2 = panel.posted.filter(m => m.cmd === 'steer');
    assert.equal(steerCalls2.length, 2);
    assert.equal(steerCalls2[1].text, '改为卡片布局');

    panel.emitHost({
      event: 'steer_result',
      requestId: steerCalls2[1].requestId,
      ok: false,
      disposition: null,
      error: '当前没有运行中的任务，无法转向',
    });
    assert.equal(panel.draftInput.value, '改为卡片布局');
    assert.equal(panel.draftApi.getStatus(), '当前没有运行中的任务，无法转向');
  } finally {
    env.restore();
  }
});

test('steering creates a separate execution even with the same runtime turn id and preserves late failures', async () => {
  const env = installDomEnv();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-steer-execution`);
    const panel = env.createPanelEnv();
    mountPiPanel(panel);
    const emit = panel.emitHost;
    panel.typeDraft('检查上一组选区');
    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await flushMicrotasks();
    const send = panel.posted.find(m => m.cmd === 'send');
    emit({ event: 'steps_updated', steps: [{ title: '检查初始选区', status: 'in_progress' }] });
    emit({ event: 'send_result', requestId: send.requestId, ok: true, disposition: 'started' });
    emit({ event: 'assistant_start', messageId: 'previous', turnId: 9 });
    emit({ event: 'tool_call', messageId: 'previous', id: 'old-read', name: 'get_node' });
    const previous = panel.viewport.querySelector('.aui-execution');
    assert.match(collectText(previous.querySelector('.aui-execution-summary')), /检查初始选区/);

    panel.typeDraft('改看另一组选区');
    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter', altKey: true });
    await flushMicrotasks();
    const steer = panel.posted.find(m => m.cmd === 'steer');
    emit({ event: 'steer_result', requestId: steer.requestId, ok: true, disposition: 'queued' });
    emit({ event: 'assistant_start', messageId: 'next', turnId: 9 });
    emit({ event: 'tool_result', messageId: 'next', toolCallId: 'old-read', toolName: 'get_node', isError: true, text: '原图层不存在' });
    emit({ event: 'tool_update', id: 'old-read', name: 'get_node', text: '过期的运行状态' });
    emit({ event: 'tool_end', messageId: 'next', id: 'new-read', name: 'get_node' });
    emit({ event: 'assistant_end', messageId: 'next', text: '已读取新选区', stopReason: 'stop' });
    emit({ event: 'agent_settled' });

    const [oldTimeline, newTimeline, ...duplicates] = panel.viewport.querySelectorAll('.aui-execution');
    assert.equal(oldTimeline, previous);
    assert.equal(duplicates.length, 0);
    assert.match(collectText(oldTimeline.querySelector('.aui-execution-summary')), /有 1 次操作失败/);
    assert.match(collectText(oldTimeline.querySelector('.aui-tool-item')), /原图层不存在/);
    assert.doesNotMatch(collectText(oldTimeline.querySelector('.aui-tool-item')), /过期的运行状态/);
    assert.match(collectText(newTimeline.querySelector('.aui-execution-summary')), /执行了 1 次操作/);
    assert.doesNotMatch(collectText(newTimeline), /检查初始选区|原图层不存在/);
  } finally {
    env.restore();
  }
});

test('per-session draft persists across session switch, reload, and clears on send', async () => {
  const storage = createMemoryStorage();
  const env = installDomEnv({ storage });
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-drafts`);
    const panel = env.createPanelEnv();
    mountPiPanel(panel);

    // Hydrate session A and type a draft
    panel.emitHost({ event: 'session_hydrated', sessionId: 'sess-A', messages: [] });
    panel.typeDraft('会话 A 未发出的草稿');
    assert.equal(storage.getItem('myfigma-pi-draft:sess-A'), '会话 A 未发出的草稿');

    // Switch to session B -> input clears, A draft remains saved
    panel.emitHost({ event: 'session_hydrated', sessionId: 'sess-B', messages: [] });
    assert.equal(panel.draftInput.value, '');
    assert.equal(storage.getItem('myfigma-pi-draft:sess-A'), '会话 A 未发出的草稿');

    // Type draft in session B
    panel.typeDraft('会话 B 草稿内容');
    assert.equal(storage.getItem('myfigma-pi-draft:sess-B'), '会话 B 草稿内容');

    // Switch back to session A -> A draft is restored
    panel.emitHost({ event: 'session_hydrated', sessionId: 'sess-A', messages: [] });
    assert.equal(panel.draftInput.value, '会话 A 未发出的草稿');

    // Sending clears persisted draft for session A
    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await flushMicrotasks();
    const sendCmd = panel.posted.find(m => m.cmd === 'send');
    assert.ok(sendCmd);
    panel.emitHost({ event: 'send_result', requestId: sendCmd.requestId, ok: true, disposition: 'started' });
    assert.equal(panel.draftInput.value, '');
    assert.equal(storage.getItem('myfigma-pi-draft:sess-A'), null);

    // Simulate reload: fresh panel mount restores session B draft on hydration
    const reloaded = env.createPanelEnv();
    mountPiPanel(reloaded);
    reloaded.emitHost({ event: 'session_hydrated', sessionId: 'sess-B', messages: [] });
    assert.equal(reloaded.draftInput.value, '会话 B 草稿内容');
  } finally {
    env.restore();
  }
});

test('per-session draft persistence falls back safely when localStorage throws', async () => {
  const env = installDomEnv({ storage: createMemoryStorage({ shouldThrow: true }) });
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-fallback`);
    const panel = env.createPanelEnv();
    mountPiPanel(panel);

    panel.emitHost({ event: 'session_hydrated', sessionId: 'sess-1', messages: [] });
    panel.typeDraft('内存兜底草稿');
    panel.emitHost({ event: 'session_hydrated', sessionId: 'sess-2', messages: [] });
    assert.equal(panel.draftInput.value, '');
    panel.emitHost({ event: 'session_hydrated', sessionId: 'sess-1', messages: [] });
    assert.equal(panel.draftInput.value, '内存兜底草稿');
  } finally {
    env.restore();
  }
});

test('multi-turn ArrowUp and ArrowDown navigate sentPrompts and restore stashed draft', async () => {
  const env = installDomEnv();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-history`);
    const panel = env.createPanelEnv();
    mountPiPanel(panel);

    // Hydrate a session with 3 user turns
    panel.emitHost({
      event: 'session_hydrated',
      sessionId: 'sess-hist',
      messages: [
        { role: 'user', text: '第一条历史提示', userTurnIndex: 0 },
        { role: 'assistant', messageId: 1, text: '回复 1', userTurnIndex: 0 },
        { role: 'user', text: '第二条历史提示', userTurnIndex: 1 },
        { role: 'assistant', messageId: 2, text: '回复 2', userTurnIndex: 1 },
        { role: 'user', text: '第三条历史提示', userTurnIndex: 2 },
        { role: 'assistant', messageId: 3, text: '回复 3', userTurnIndex: 2 },
      ],
    });

    // Type an in-progress draft (single line, caret at end -> first line)
    panel.typeDraft('正在输入一半的草稿');

    // Walk backwards through history
    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });
    assert.equal(panel.draftInput.value, '第三条历史提示');

    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });
    assert.equal(panel.draftInput.value, '第二条历史提示');

    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });
    assert.equal(panel.draftInput.value, '第一条历史提示');

    // Clamps at oldest entry without hijacking cursor movement
    const clamped = panel.draftInput.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });
    assert.equal(clamped.defaultPrevented, false);
    assert.equal(panel.draftInput.value, '第一条历史提示');

    // Walk forwards and restore stashed draft
    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    assert.equal(panel.draftInput.value, '第二条历史提示');

    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    assert.equal(panel.draftInput.value, '第三条历史提示');

    panel.draftInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    assert.equal(panel.draftInput.value, '正在输入一半的草稿');

    // Multi-line draft with caret on line 2 must not trigger history recall on ArrowUp
    panel.typeDraft('第一行\n第二行', '第一行\n第二行'.length);
    const ev = panel.draftInput.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });
    assert.equal(ev.defaultPrevented, false);
    assert.equal(panel.draftInput.value, '第一行\n第二行');
  } finally {
    env.restore();
  }
});
