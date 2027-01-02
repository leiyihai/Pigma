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
    this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.scrollTop = 0;
    this.scrollHeight = 200;
    this.clientHeight = 200;
    this.focused = false;
  }
  get parentNode() { return this.parentElement; }
  get firstChild() { return this.children[0] ?? null; }
  setAttribute(name, value) {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'class') this.className = str;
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
  prepend(...nodes) {
    for (const node of [...nodes].reverse()) {
      if (node === null || node === undefined) continue;
      const child = typeof node === 'string' ? new FakeElement('#text', this.ownerDocument, 3) : node;
      if (typeof node === 'string') child.textContent = node;
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.unshift(child);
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
    if (ev.bubbles && this.parentElement) this.parentElement.dispatchEvent(ev);
    return !ev.defaultPrevented;
  }
  focus() {
    this.focused = true;
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  getBoundingClientRect() { return { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 }; }
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.defaultPrevented = false;
    this.propagationStopped = false;
    this.isTrusted = init.isTrusted ?? true;
    this.isComposing = Boolean(init.isComposing);
    this.key = init.key ?? '';
    this.keyCode = init.keyCode ?? 0;
    this.shiftKey = Boolean(init.shiftKey);
    this.ctrlKey = Boolean(init.ctrlKey);
    this.metaKey = Boolean(init.metaKey);
    this.altKey = Boolean(init.altKey);
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
  stopImmediatePropagation() { this.propagationStopped = true; }
}

function createFakeDoc() {
  const listeners = new Map();
  const doc = {
    hidden: false,
    activeElement: null,
    createElement(tag) { return new FakeElement(tag, doc); },
    createElementNS(_ns, tag) { return new FakeElement(tag, doc); },
    createTextNode(text) {
      const n = new FakeElement('#text', doc, 3);
      n.textContent = String(text ?? '');
      return n;
    },
    createDocumentFragment() { return new FakeElement('#fragment', doc, 11); },
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'c' : 'b'}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
  };
  doc.body = new FakeElement('body', doc);
  return doc;
}

function installGlobals(doc) {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    Event: globalThis.Event,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  const timers = [];
  let nextTimerId = 1;
  globalThis.document = doc;
  globalThis.window = {
    addEventListener() {},
    getSelection() { return { toString: () => '' }; },
    innerWidth: 400,
    innerHeight: 800,
  };
  globalThis.Event = FakeEvent;
  globalThis.requestAnimationFrame = fn => { fn(); return 0; };
  globalThis.cancelAnimationFrame = () => {};
  globalThis.setTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timers.push({ id, fn, ms });
    return id;
  };
  globalThis.clearTimeout = id => {
    const idx = timers.findIndex(t => t.id === id);
    if (idx >= 0) timers.splice(idx, 1);
  };
  return {
    timers,
    flushTimers() {
      const copy = [...timers];
      timers.length = 0;
      for (const t of copy) t.fn();
    },
    restore() {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    },
  };
}

function createThreadRoot(doc) {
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
}

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve));
}

test('assistant message footer shows copy full markdown and regenerate only after completion', async () => {
  const doc = createFakeDoc();
  const env = installGlobals(doc);
  try {
    const { ThreadViewport } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-assist`);
    const { root, viewport } = createThreadRoot(doc);
    const copied = [];
    const regenerated = [];
    const thread = new ThreadViewport(root, {
      onCopy: async text => { copied.push(text); return true; },
      onRegenerateMessage: info => regenerated.push(info),
    });

    thread.ensureAssistantMessage('m1', { userTurnIndex: 2 });
    const actions = viewport.querySelector('.aui-assistant-actions');
    assert.ok(actions, 'assistant action bar should exist');
    assert.equal(actions.hidden, true, 'assistant action bar must stay hidden while streaming');

    const rawMd = '# 标题\n\n- 列表项 **加粗**';
    thread.finishAssistantMessage('m1', { text: rawMd, stopReason: 'stop' });
    assert.equal(actions.hidden, false, 'assistant action bar should show after finish');

    const copyBtn = actions.querySelector('[data-action="copy-assistant"]');
    const regenBtn = actions.querySelector('[data-action="regenerate"]');
    const forkBtn = actions.querySelector('[data-action="fork-session"]');
    assert.equal(copyBtn.textContent, '');
    assert.equal(copyBtn.getAttribute('aria-label'), '复制全文');
    assert.equal(copyBtn.getAttribute('title'), '复制全文');
    assert.ok(copyBtn.querySelector('svg'), 'copy button should render an SVG icon');
    assert.equal(regenBtn.textContent, '');
    assert.equal(regenBtn.getAttribute('aria-label'), '重新生成');
    assert.equal(regenBtn.getAttribute('title'), '重新生成');
    assert.ok(regenBtn.querySelector('svg'), 'regenerate button should render an SVG icon');
    assert.equal(forkBtn.getAttribute('title'), '另存为新会话');
    assert.ok(forkBtn.querySelector('svg'), 'fork session button should render an SVG icon');

    copyBtn.dispatchEvent(new FakeEvent('click'));
    await flushMicrotasks();
    assert.deepEqual(copied, [rawMd]);
    assert.equal(copyBtn.dataset.copied, 'true');
    assert.equal(copyBtn.getAttribute('title'), '已复制');
    assert.ok(copyBtn.querySelector('svg'));
    env.flushTimers();
    assert.equal(copyBtn.dataset.copied, 'false');
    assert.equal(copyBtn.getAttribute('title'), '复制全文');

    regenBtn.dispatchEvent(new FakeEvent('click'));
    assert.deepEqual(regenerated, [{ userTurnIndex: 2, messageId: 'm1' }]);

    thread.setActionsDisabled(true);
    assert.equal(regenBtn.disabled, true);
    thread.setActionsDisabled(false);
    assert.equal(regenBtn.disabled, false);
  } finally {
    env.restore();
  }
});

test('user message hover actions support copy and inline edit-and-resend with keyboard guards', async () => {
  const doc = createFakeDoc();
  const env = installGlobals(doc);
  try {
    const { ThreadViewport } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-user`);
    const { root, viewport } = createThreadRoot(doc);
    const copied = [];
    const edits = [];
    const thread = new ThreadViewport(root, {
      onCopy: async text => { copied.push(text); return true; },
      onEditAndResend: info => edits.push(info),
    });

    const article = thread.appendUserMessage({ text: '原始问题', userTurnIndex: 1 });
    const actions = article.querySelector('.aui-user-actions');
    assert.ok(actions, 'user hover action bar should exist');
    const copyBtn = actions.querySelector('[data-action="copy-user"]');
    const editBtn = actions.querySelector('[data-action="edit-user"]');
    assert.equal(copyBtn.textContent, '');
    assert.equal(copyBtn.getAttribute('aria-label'), '复制');
    assert.equal(copyBtn.getAttribute('title'), '复制');
    assert.ok(copyBtn.querySelector('svg'), 'user copy button should render an SVG icon');
    assert.equal(editBtn.textContent, '');
    assert.equal(editBtn.getAttribute('aria-label'), '编辑并重发');
    assert.equal(editBtn.getAttribute('title'), '编辑并重发');
    assert.ok(editBtn.querySelector('svg'), 'user edit button should render an SVG icon');

    copyBtn.dispatchEvent(new FakeEvent('click'));
    await flushMicrotasks();
    assert.deepEqual(copied, ['原始问题']);
    assert.equal(copyBtn.dataset.copied, 'true');
    assert.equal(copyBtn.getAttribute('title'), '已复制');

    // Open inline editor
    editBtn.dispatchEvent(new FakeEvent('click'));
    assert.equal(article.dataset.editing, 'true');
    const textarea = article.querySelector('.aui-user-edit-input');
    const saveBtn = article.querySelector('.aui-user-edit-save');
    const cancelBtn = article.querySelector('.aui-user-edit-cancel');
    assert.ok(textarea && saveBtn && cancelBtn);
    assert.equal(textarea.value, '原始问题');
    assert.equal(textarea.focused, true);

    // Shift+Enter does not submit
    const shiftEnter = new FakeEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true });
    textarea.dispatchEvent(shiftEnter);
    assert.equal(shiftEnter.defaultPrevented, false);
    assert.equal(edits.length, 0);

    // IME composing Enter does not submit
    textarea.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true }));
    textarea.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', keyCode: 229, cancelable: true }));
    assert.equal(edits.length, 0);

    // Blank disables submit
    textarea.value = '   ';
    textarea.dispatchEvent(new FakeEvent('input'));
    assert.equal(saveBtn.disabled, true);
    textarea.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', cancelable: true }));
    assert.equal(edits.length, 0);

    // Escape cancels and restores bubble
    textarea.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', cancelable: true }));
    assert.equal(article.dataset.editing, 'false');
    assert.equal(article.querySelector('.aui-user-edit-box'), null);

    // Re-open, edit, submit with Enter
    editBtn.dispatchEvent(new FakeEvent('click'));
    const textarea2 = article.querySelector('.aui-user-edit-input');
    textarea2.value = '修改后的问题';
    textarea2.dispatchEvent(new FakeEvent('input'));
    const enter = new FakeEvent('keydown', { key: 'Enter', cancelable: true });
    textarea2.dispatchEvent(enter);
    assert.equal(enter.defaultPrevented, true);
    assert.equal(edits.length, 1);
    assert.equal(edits[0].userTurnIndex, 1);
    assert.equal(edits[0].originalText, '原始问题');
    assert.equal(edits[0].newText, '修改后的问题');
  } finally {
    env.restore();
  }
});

test('mountPiPanel wires regenerate_turn, edit_and_resend, fallback draft restore, and busy lock', async () => {
  const doc = createFakeDoc();
  const env = installGlobals(doc);
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-panel`);
    const { root: threadRoot, viewport } = createThreadRoot(doc);
    const headerRoot = doc.createElement('header');
    headerRoot.className = 'pi-header';
    const sendButton = doc.createElement('button');
    sendButton.className = 'pi-send';
    const stopButton = doc.createElement('button');
    stopButton.className = 'pi-stop';
    const draftInput = doc.createElement('textarea');
    draftInput.setAttribute('aria-label', 'Pi 草稿');
    const listeners = [];
    const sent = [];
    const host = {
      addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
      postMessage(raw) { sent.push(JSON.parse(raw)); },
    };
    const emit = data => { for (const fn of listeners) fn({ data: { channel: 'pi-chat', ...data } }); };
    const statusLog = [];
    const changeCbs = new Set();
    const draftApi = {
      getDraftText: () => draftInput.value,
      getAttachments: () => [],
      getFileAttachments: () => [],
      clearDraft() { draftInput.value = ''; for (const cb of changeCbs) cb(); },
      setStatus(text, isError = false) { statusLog.push({ text, isError }); },
      onChange(cb) { changeCbs.add(cb); },
      _setClipboardFilesRequester() {},
    };

    mountPiPanel({ headerRoot, threadRoot, sendButton, stopButton, draftInput, draftApi, host, doc });

    // Hydrate a 2-turn conversation
    emit({
      event: 'session_hydrated',
      sessionId: 's-1',
      messages: [
        { role: 'user', turnId: 1, userTurnIndex: 0, text: '你好', images: [] },
        { role: 'assistant', turnId: 1, userTurnIndex: 0, messageId: 1, text: '你好！', stopReason: 'stop', tools: [], generatedImages: [] },
        { role: 'user', turnId: 2, userTurnIndex: 1, text: '画一个圆', images: [] },
        { role: 'assistant', turnId: 2, userTurnIndex: 1, messageId: 2, text: '旧回答', stopReason: 'stop', tools: [], generatedImages: [] },
      ],
    });

    // Busy state locks regenerate & edit buttons
    emit({ event: 'state', busy: true, sending: false, stopping: false, resetting: false, switching: false });
    const regenBtnsBusy = viewport.querySelectorAll('[data-action="regenerate"]');
    const editBtnsBusy = viewport.querySelectorAll('[data-action="edit-user"]');
    assert.equal(regenBtnsBusy[1].disabled, true);
    assert.equal(editBtnsBusy[1].disabled, true);

    emit({ event: 'state', busy: false, sending: false, stopping: false, resetting: false, switching: false });
    assert.equal(regenBtnsBusy[1].disabled, false);
    assert.equal(editBtnsBusy[1].disabled, false);

    // Keep an unrelated composer draft to verify regenerate does NOT clear it
    draftInput.value = '下一条草稿';
    regenBtnsBusy[1].dispatchEvent(new FakeEvent('click'));
    const regenCmd = sent.find(m => m.cmd === 'regenerate_turn');
    assert.ok(regenCmd, 'clicking regenerate sends regenerate_turn command');
    assert.equal(regenCmd.userTurnIndex, 1);
    assert.equal(regenCmd.text, '画一个圆');

    // Host forks, re-hydrates turn 0, sends fork_action_result ok, then send_result ok
    emit({
      event: 'session_hydrated',
      sessionId: 's-1',
      messages: [
        { role: 'user', turnId: 1, userTurnIndex: 0, text: '你好', images: [] },
        { role: 'assistant', turnId: 1, userTurnIndex: 0, messageId: 1, text: '你好！', stopReason: 'stop', tools: [], generatedImages: [] },
      ],
    });
    emit({
      event: 'fork_action_result',
      requestId: regenCmd.requestId,
      action: 'regenerate',
      ok: true,
      fallback: false,
      text: '画一个圆',
    });
    emit({
      event: 'send_result',
      requestId: regenCmd.requestId,
      ok: true,
      disposition: 'started',
    });
    emit({ event: 'assistant_start', turnId: 2, messageId: 3 });
    emit({ event: 'assistant_end', messageId: 3, text: '新回答', stopReason: 'stop' });
    emit({ event: 'agent_settled', aborted: false });

    assert.equal(draftInput.value, '下一条草稿', 'regenerate must preserve unrelated composer draft');
    const userArticles = viewport.querySelectorAll('.aui-user-message');
    assert.equal(userArticles.length, 2);

    // Edit and resend turn 1
    draftInput.value = '';
    const editBtn1 = userArticles[1].querySelector('[data-action="edit-user"]');
    editBtn1.dispatchEvent(new FakeEvent('click'));
    const editInput = userArticles[1].querySelector('.aui-user-edit-input');
    editInput.value = '画一个方';
    editInput.dispatchEvent(new FakeEvent('input'));
    userArticles[1].querySelector('.aui-user-edit-save').dispatchEvent(new FakeEvent('click'));
    const editCmd = sent.find(m => m.cmd === 'edit_and_resend');
    assert.ok(editCmd, 'saving inline edit sends edit_and_resend command');
    assert.equal(editCmd.userTurnIndex, 1);
    assert.equal(editCmd.originalText, '画一个圆');
    assert.equal(editCmd.newText, '画一个方');

    // Simulate graceful fallback when entry cannot be matched
    emit({
      event: 'fork_action_result',
      requestId: editCmd.requestId,
      action: 'edit_and_resend',
      ok: false,
      fallback: true,
      text: '画一个方',
      error: '未找到对应的可分叉条目，已回填草稿框',
    });
    assert.equal(draftInput.value, '画一个方');
    assert.equal(draftInput.focused, true);
    assert.equal(userArticles[1].dataset.editing, 'false');
    assert.equal(statusLog[statusLog.length - 1].text, '未找到对应的可分叉条目，已回填草稿框');
    assert.equal(statusLog[statusLog.length - 1].isError, true);
  } finally {
    env.restore();
  }
});

test('intermediate assistant messages in the same userTurnIndex hide action bars while final assistant shows icon actions', async () => {
  const doc = createFakeDoc();
  const env = installGlobals(doc);
  try {
    const { ThreadViewport, formatToolLabel } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-interm`);
    const { root, viewport } = createThreadRoot(doc);
    const thread = new ThreadViewport(root, { onCopy: async () => true });

    // Scroll-to-bottom button renders circular SVG icon with tooltip
    const scrollBtn = root.querySelector('.aui-thread-scroll-to-bottom');
    assert.equal(scrollBtn.getAttribute('title'), '回到最新');
    assert.equal(scrollBtn.getAttribute('aria-label'), '回到最新');
    assert.ok(scrollBtn.querySelector('svg'), 'scroll-to-bottom button should contain an SVG icon');

    // New Chinese labels for update_steps and ask_question
    assert.equal(formatToolLabel('update_steps'), '更新步骤进度');
    assert.equal(formatToolLabel('ask_question'), '发起澄清提问');

    // Turn 0 has two intermediate tool steps and one final reply
    thread.ensureAssistantMessage('t0-step1', { userTurnIndex: 0 });
    thread.finishAssistantMessage('t0-step1', { text: '先读取画布', stopReason: 'toolUse' });
    const a1 = viewport.querySelectorAll('.aui-assistant-message')[0];
    assert.equal(a1.querySelector('.aui-assistant-actions').hidden, false);

    thread.ensureAssistantMessage('t0-step2', { userTurnIndex: 0 });
    assert.equal(a1.dataset.intermediate, 'true');
    assert.equal(a1.querySelector('.aui-assistant-actions').hidden, true, 'earlier step in same turn hides actions bar');
    thread.finishAssistantMessage('t0-step2', { text: '修改完成', stopReason: 'stop' });

    const a2 = viewport.querySelectorAll('.aui-assistant-message')[1];
    assert.equal(a2.dataset.intermediate, 'false');
    assert.equal(a2.querySelector('.aui-assistant-actions').hidden, false, 'final assistant message shows actions bar');
    assert.equal(a1.dataset.lastAssistant, 'false');
    assert.equal(a2.dataset.lastAssistant, 'true');

    // Even after settleAll, intermediate message stays hidden
    thread.settleAll({ aborted: false });
    assert.equal(a1.querySelector('.aui-assistant-actions').hidden, true);
    assert.equal(a2.querySelector('.aui-assistant-actions').hidden, false);
  } finally {
    env.restore();
  }
});

test('pi-draft.css defines restrained light/dark styles for message actions and inline editor', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-draft.css'), 'utf8');
  assert.match(css, /\.aui-message-actions/);
  assert.match(css, /\.aui-user-actions/);
  assert.match(css, /\.aui-assistant-actions/);
  assert.match(css, /\.aui-user-edit-box/);
  assert.match(css, /\.aui-user-edit-input/);
  assert.match(css, /var\(--text-secondary\)/);
  assert.match(css, /var\(--border\)/);
  assert.match(css, /var\(--brand\)/);
});
