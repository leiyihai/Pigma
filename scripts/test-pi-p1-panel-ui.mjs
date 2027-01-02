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
    this.placeholder = '';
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
  insertBefore(node, ref) {
    if (!ref) {
      this.append(node);
      return node;
    }
    if (node.parentElement) node.remove();
    const idx = this.children.indexOf(ref);
    node.parentElement = this;
    if (idx >= 0) this.children.splice(idx, 0, node);
    else this.children.push(node);
    return node;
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
  focus() { this.focused = true; }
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

function installPanelHarness() {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    Event: globalThis.Event,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  };
  const docListeners = new Map();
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
      if (!docListeners.has(key)) docListeners.set(key, []);
      docListeners.get(key).push(fn);
    },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
  };
  doc.body = new FakeElement('body', doc);

  const intervals = new Map();
  let nextIntervalId = 1;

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
  globalThis.setInterval = fn => {
    const id = nextIntervalId++;
    intervals.set(id, fn);
    return id;
  };
  globalThis.clearInterval = id => { intervals.delete(id); };

  const threadRoot = doc.createElement('section');
  threadRoot.className = 'aui-thread-root';
  const viewport = doc.createElement('div');
  viewport.className = 'aui-thread-viewport';
  const scrollBtn = doc.createElement('button');
  scrollBtn.className = 'aui-thread-scroll-to-bottom';
  scrollBtn.hidden = true;
  threadRoot.append(viewport, scrollBtn);

  const composer = doc.createElement('section');
  composer.className = 'pi-composer';
  const stepsBarRoot = doc.createElement('section');
  stepsBarRoot.className = 'pi-steps-bar';
  stepsBarRoot.setAttribute('data-role', 'steps-bar');
  stepsBarRoot.hidden = true;
  const queueRoot = doc.createElement('section');
  queueRoot.className = 'pi-queue';
  queueRoot.setAttribute('data-role', 'queue');
  queueRoot.hidden = true;
  const contextWarningRoot = doc.createElement('div');
  contextWarningRoot.className = 'pi-context-warning';
  contextWarningRoot.setAttribute('data-role', 'context-warning');
  contextWarningRoot.hidden = true;
  const composerBox = doc.createElement('div');
  composerBox.className = 'pi-composer-box';
  const draftInput = doc.createElement('textarea');
  draftInput.setAttribute('aria-label', 'Pi 草稿');
  const sendButton = doc.createElement('button');
  sendButton.className = 'pi-send';
  const stopButton = doc.createElement('button');
  stopButton.className = 'pi-stop';
  composerBox.append(draftInput, sendButton, stopButton);
  composer.append(stepsBarRoot, queueRoot, contextWarningRoot, composerBox);
  doc.body.append(threadRoot, composer);

  const hostListeners = [];
  const posted = [];
  const host = {
    addEventListener(type, fn) { if (type === 'message') hostListeners.push(fn); },
    postMessage(raw) { posted.push(JSON.parse(raw)); },
  };
  const emitHost = data => {
    for (const fn of hostListeners) fn({ data: { channel: 'pi-chat', ...data } });
  };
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

  return {
    doc,
    threadRoot,
    viewport,
    stepsBarRoot,
    queueRoot,
    contextWarningRoot,
    sendButton,
    stopButton,
    draftInput,
    host,
    emitHost,
    posted,
    statusLog,
    draftApi,
    restore() {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    },
  };
}

test('a user turn has one execution summary across assistant messages and duplicate tool receipts', async () => {
  const env = installPanelHarness();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-execution`);
    mountPiPanel(env);
    const emit = env.emitHost;
    emit({ event: 'assistant_start', messageId: 'a', turnId: 4, userTurnIndex: 0 });
    emit({ event: 'assistant_end', messageId: 'a', text: '先检查选区', stopReason: 'toolUse' });
    emit({ event: 'tool_start', messageId: 'a', id: 't1', name: 'get_selection' });
    emit({ event: 'tool_end', messageId: 'a', id: 't1', name: 'get_selection', durationMs: 900 });
    emit({ event: 'assistant_start', messageId: 'b', turnId: 4, userTurnIndex: 0 });
    emit({ event: 'tool_result', messageId: 'b', toolCallId: 't1', toolName: 'get_selection', text: '选区已读取' });
    emit({ event: 'tool_end', messageId: 'b', id: 't2', name: 'design_diff' });
    emit({ event: 'assistant_end', messageId: 'b', stopReason: 'toolUse' });
    assert.equal(env.viewport.querySelector('.aui-execution').dataset.phase, 'running');
    emit({ event: 'assistant_start', messageId: 'c', turnId: 4, userTurnIndex: 0 });
    emit({ event: 'assistant_end', messageId: 'c', text: '未修改画布', stopReason: 'stop' });
    emit({ event: 'agent_settled' });

    const summaries = env.viewport.querySelectorAll('.aui-execution-summary');
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].getAttribute('aria-expanded'), 'false');
    assert.match(collectText(summaries[0]), /执行了 2 次操作/);
    assert.equal(env.viewport.querySelectorAll('.aui-tool-item').length, 2);
    assert.match(collectText(env.viewport), /先检查选区.*执行了 2 次操作.*未修改画布/s);
  } finally {
    env.restore();
  }
});

test('live plan replaces snapshots inline, limits the preview, and collapses after settlement', async () => {
  const env = installPanelHarness();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-steps`);
    mountPiPanel(env);
    env.emitHost({ event: 'assistant_start', messageId: 'm1', turnId: 1 });
    const steps = [
      { title: '读取选区结构', status: 'done' },
      { title: '调整按钮圆角与间距', status: 'in_progress' },
      { title: '生成预览校验', status: 'pending' },
      { title: '导出资产', status: 'pending' },
    ];
    env.emitHost({ event: 'steps_updated', steps });
    const summary = env.viewport.querySelector('.aui-execution-summary');
    assert.equal(env.stepsBarRoot.hidden, true);
    assert.equal(summary.getAttribute('aria-expanded'), 'true');
    assert.match(collectText(summary), /正在调整按钮圆角与间距.*1\/4 步/s);
    assert.deepEqual(env.viewport.querySelectorAll('.aui-execution-row').map(row => row.dataset.status),
      ['done', 'in_progress', 'pending']);
    assert.ok(env.viewport.querySelector('.aui-execution-step-icon svg'));

    const more = env.viewport.querySelector('.aui-execution-more');
    more.dispatchEvent(new FakeEvent('click'));
    assert.equal(env.viewport.querySelectorAll('.aui-execution-row').length, 4);
    more.dispatchEvent(new FakeEvent('click'));
    assert.equal(env.viewport.querySelectorAll('.aui-execution-row').length, 3);
    summary.dispatchEvent(new FakeEvent('click'));

    env.emitHost({ event: 'steps_updated', steps: [] });
    assert.equal(summary.getAttribute('aria-expanded'), 'false');
    env.emitHost({
      event: 'steps_updated',
      steps: steps.map((step, i) => ({...step, status: ['done', 'done', 'skipped', 'failed'][i]})),
    });
    assert.equal(env.viewport.querySelector('.aui-execution-summary'), summary);
    env.emitHost({ event: 'assistant_end', messageId: 'm1', text: '处理完成', stopReason: 'stop' });
    env.emitHost({ event: 'agent_settled', aborted: false });
    assert.equal(summary.getAttribute('aria-expanded'), 'false');
    assert.match(collectText(summary), /已完成 2\/4 步.*1 步失败/s);
    summary.dispatchEvent(new FakeEvent('click'));
    assert.equal(summary.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(env.viewport.querySelectorAll('.aui-execution-row').map(row => row.dataset.status),
      ['done', 'done', 'skipped', 'failed']);
  } finally {
    env.restore();
  }
});

test('history rebuilds one collapsed execution per user turn and never invents clock time', async () => {
  const env = installPanelHarness();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-timeline-history`);
    mountPiPanel(env);
    const plan = steps => ({ name: 'update_steps', status: '完成', args: JSON.stringify({ steps }) });
    const read = (id, detail) => ({ id, name: 'get_node', status: '完成', detail });
    const steps = [{ title: '读取节点', status: 'done' }, { title: '对比差异', status: 'done' }];
    const messages = [
      { role: 'user', userTurnIndex: 0, text: '检查并解释' },
      { role: 'assistant', messageId: 1, turnId: 1, text: '先读取图层', thinking: '已有摘要',
        tools: [plan([{...steps[0], status: 'in_progress'}]), read('a', '第一条')] },
      { role: 'assistant', messageId: 2, turnId: 1, tools: [read('a', '补充明细'), plan(steps)] },
      { role: 'assistant', messageId: 3, turnId: 1, text: '| 项目 | 结果 |\n| --- | --- |\n| 差异 | 无 |' },
      { role: 'user', userTurnIndex: 1, text: '再扫描 20 个目标' },
      { role: 'assistant', messageId: 4, turnId: 2, tools: Array.from({ length: 20 }, (_, i) => read(`scan-${i}`, `目标 ${i}`)) },
      { role: 'assistant', messageId: 5, turnId: 2, text: '扫描结束' },
      { role: 'user', userTurnIndex: 2, text: '谢谢' },
      { role: 'assistant', messageId: 6, turnId: 3, text: '不客气', thinking: '不要显示单独思考过程' },
    ];
    env.emitHost({ event: 'session_hydrated', sessionId: 'old', messages });
    const summaries = env.viewport.querySelectorAll('.aui-execution-summary');
    assert.equal(summaries.length, 2);
    assert.match(collectText(summaries[0]), /已完成 2\/2 步/);
    assert.match(collectText(summaries[1]), /执行了 20 次操作/);
    assert.equal(summaries[0].getAttribute('aria-expanded'), 'false');
    assert.ok(env.viewport.querySelector('table'), 'the result remains available outside the disclosure');
    assert.ok(env.viewport.querySelectorAll('.aui-execution-time').every(el => el.hidden));
    assert.equal(env.viewport.querySelectorAll('.aui-tool-item').length, 21);
    assert.equal(env.viewport.querySelectorAll('.aui-assistant-message').filter(el => !el.hidden).length, 5);
    assert.match(collectText(env.viewport), /先读取图层.*已完成 2\/2 步.*差异.*执行了 20 次操作.*扫描结束/s);
    summaries[0].dispatchEvent(new FakeEvent('click'));
    env.emitHost({ event: 'steps_updated', steps: [{ title: '过期步骤', status: 'in_progress' }] });
    env.emitHost({ event: 'agent_settled' });
    assert.equal(summaries[0].getAttribute('aria-expanded'), 'true');
    assert.doesNotMatch(collectText(env.viewport), /过期步骤/);
    env.emitHost({ event: 'session_hydrated', sessionId: 'empty', messages: [] });
    assert.equal(env.viewport.querySelectorAll('.aui-execution-summary').length, 0);
  } finally {
    env.restore();
  }
});

test('interruption settles the timeline and keeps technical errors behind the disclosure', async () => {
  const env = installPanelHarness();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-timeline-interrupt`);
    mountPiPanel(env);
    const emit = env.emitHost;
    emit({ event: 'assistant_start', messageId: 'one', turnId: 1, userTurnIndex: 0 });
    emit({ event: 'tool_start', messageId: 'one', id: 'pending', name: 'read' });
    emit({ event: 'process_exited', error: 'EPIPE: technical detail' });
    const timeline = env.viewport.querySelector('.aui-execution');
    const summary = timeline.querySelector('.aui-execution-summary');
    assert.equal(timeline.dataset.live, 'false');
    assert.equal(summary.getAttribute('aria-expanded'), 'false');
    assert.match(collectText(summary), /执行中断/);
    assert.doesNotMatch(collectText(summary), /EPIPE/);
    assert.equal(timeline.querySelector('.aui-execution-error-detail').textContent, 'EPIPE: technical detail');
    assert.match(collectText(timeline.querySelector('.aui-tool-item')), /未完成/);
    emit({ event: 'assistant_start', messageId: 'two', turnId: 2, userTurnIndex: 1 });
    emit({ event: 'agent_settled', aborted: true });
    const second = env.viewport.querySelectorAll('.aui-execution')[1];
    assert.match(collectText(second.querySelector('.aui-execution-summary')), /已停止/);
    assert.equal(second.dataset.live, 'false');
    assert.match(collectText(summary), /执行中断/);
  } finally {
    env.restore();
  }
});

test('Question Card supports confirm_destructive, single/multi ask_question, question_answered, and abort lock', async () => {
  const env = installPanelHarness();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-q`);
    mountPiPanel({
      threadRoot: env.threadRoot,
      sendButton: env.sendButton,
      stopButton: env.stopButton,
      draftInput: env.draftInput,
      stepsBarRoot: env.stepsBarRoot,
      contextWarningRoot: env.contextWarningRoot,
      draftApi: env.draftApi,
      host: env.host,
      doc: env.doc,
    });

    env.emitHost({ event: 'assistant_start', messageId: 'm1', turnId: 1 });

    // 1. Destructive confirm gate -> confirm
    env.emitHost({
      event: 'question_prompt',
      dialogId: 'dlg-dest-1',
      payload: {
        kind: 'confirm_destructive',
        title: '确认删除节点',
        summary: '将永久删除 12 个图层',
        tool: 'delete_nodes',
      },
    });
    const destCard = env.viewport.querySelector('[data-dialog-id="dlg-dest-1"]');
    assert.ok(destCard);
    assert.equal(destCard.dataset.kind, 'confirm_destructive');
    assert.equal(destCard.dataset.state, 'open');
    assert.match(collectText(destCard), /确认删除节点/);
    assert.match(collectText(destCard), /将永久删除 12 个图层/);

    const confirmBtn = destCard.querySelector('[data-action="confirm"]');
    confirmBtn.dispatchEvent(new FakeEvent('click'));
    assert.equal(destCard.dataset.state, 'answered');
    assert.equal(confirmBtn.disabled, true);
    const ans1 = env.posted.find(m => m.cmd === 'answer_question' && m.dialogId === 'dlg-dest-1');
    assert.ok(ans1);
    assert.equal(ans1.cancelled, false);
    assert.deepEqual(JSON.parse(ans1.value), { confirmed: true, answer: '确认执行' });

    // 2. Ask question with single-select + multi-select + supplement note
    env.emitHost({
      event: 'question_prompt',
      dialogId: 'dlg-ask-1',
      payload: {
        kind: 'ask_question',
        title: '设计偏好确认',
        questions: [
          { question: '主色调', options: ['蓝紫', '暖橙'], isMultiSelect: false },
          { question: '需要包含模块', options: ['导航栏', '价格表', '页脚'], isMultiSelect: true },
        ],
      },
    });
    const askCard = env.viewport.querySelector('[data-dialog-id="dlg-ask-1"]');
    assert.ok(askCard);
    const submitBtn = askCard.querySelector('[data-action="submit"]');
    assert.equal(submitBtn.disabled, true, 'submit should be disabled before any selection or input');

    const blocks = askCard.querySelectorAll('.pi-question-block');
    assert.equal(blocks.length, 2);

    // Single-select toggles exclusively
    const q1Pills = blocks[0].querySelectorAll('.pi-question-pill');
    q1Pills[0].dispatchEvent(new FakeEvent('click'));
    assert.equal(q1Pills[0].getAttribute('aria-pressed'), 'true');
    q1Pills[1].dispatchEvent(new FakeEvent('click'));
    assert.equal(q1Pills[0].getAttribute('aria-pressed'), 'false');
    assert.equal(q1Pills[1].getAttribute('aria-pressed'), 'true');

    // Multi-select toggles independently
    const q2Pills = blocks[1].querySelectorAll('.pi-question-pill');
    q2Pills[0].dispatchEvent(new FakeEvent('click'));
    q2Pills[2].dispatchEvent(new FakeEvent('click'));
    assert.equal(q2Pills[0].getAttribute('aria-pressed'), 'true');
    assert.equal(q2Pills[1].getAttribute('aria-pressed'), 'false');
    assert.equal(q2Pills[2].getAttribute('aria-pressed'), 'true');

    // Add free-text supplement on first question
    const q1Note = blocks[0].querySelector('.pi-question-note');
    q1Note.value = '偏深色模式';
    q1Note.dispatchEvent(new FakeEvent('input'));
    assert.equal(submitBtn.disabled, false);

    submitBtn.dispatchEvent(new FakeEvent('click'));
    assert.equal(askCard.dataset.state, 'answered');
    const ans2 = env.posted.find(m => m.cmd === 'answer_question' && m.dialogId === 'dlg-ask-1');
    assert.ok(ans2);
    assert.equal(ans2.cancelled, false);
    assert.deepEqual(JSON.parse(ans2.value), {
      answers: [
        { question: '主色调', selected: ['暖橙'], note: '偏深色模式' },
        { question: '需要包含模块', selected: ['导航栏', '页脚'] },
      ],
    });

    // 3. External question_answered locks open card
    env.emitHost({
      event: 'question_prompt',
      dialogId: 'dlg-ext-cancel',
      payload: { kind: 'confirm_destructive', summary: '清空页面' },
    });
    const extCard = env.viewport.querySelector('[data-dialog-id="dlg-ext-cancel"]');
    assert.equal(extCard.dataset.state, 'open');
    env.emitHost({ event: 'question_answered', dialogId: 'dlg-ext-cancel', ok: true, cancelled: true });
    assert.equal(extCard.dataset.state, 'cancelled');

    // 4. Aborted agent_settled locks any remaining open question card
    env.emitHost({
      event: 'question_prompt',
      dialogId: 'dlg-abort',
      payload: { kind: 'ask_question', questions: [{ question: '继续吗', options: ['是', '否'] }] },
    });
    const abortCard = env.viewport.querySelector('[data-dialog-id="dlg-abort"]');
    assert.equal(abortCard.dataset.state, 'open');
    env.emitHost({ event: 'agent_settled', aborted: true });
    assert.equal(abortCard.dataset.state, 'cancelled');
  } finally {
    env.restore();
  }
});

test('execution groups consecutive operations and keeps node pills and failures in optional details', async () => {
  const env = installPanelHarness();
  try {
    const { ThreadViewport } = await import(`../dist/pi-panel/thread.js?t=${Date.now()}-tool-l2`);
    const thread = new ThreadViewport(env.threadRoot);
    thread.ensureAssistantMessage('m1');

    // Three consecutive canvas_read calls
    thread.upsertToolEvent('m1', {
      id: 't1',
      name: 'get_node',
      status: '完成',
      args: JSON.stringify({ nodeId: '12:34' }),
      detail: '{"name":"Card"}',
      isError: false,
    });
    thread.upsertToolEvent('m1', {
      id: 't2',
      name: 'get_styles',
      status: '完成',
      args: '{}',
      detail: 'styles ok',
      isError: false,
    });
    thread.upsertToolEvent('m1', {
      id: 't3',
      name: 'get_viewport',
      status: '完成',
      args: '{}',
      detail: 'viewport ok',
      isError: false,
    });

    thread.settleAll();
    const summary = env.viewport.querySelector('.aui-execution-summary');
    assert.match(collectText(summary), /执行了 3 次操作/);
    summary.dispatchEvent(new FakeEvent('click'));
    const groups = env.viewport.querySelectorAll('.aui-execution-row');
    assert.equal(groups.length, 1);
    assert.match(collectText(groups[0]), /读取画布.*3 次/s);
    const items = env.viewport.querySelectorAll('.aui-tool-item');
    assert.equal(items.length, 3);

    const firstPill = items[0].querySelector('.pi-node-pill');
    assert.ok(firstPill);
    assert.equal(firstPill.getAttribute('data-node-id'), '12:34');

    const toggle0 = items[0].querySelector('.aui-tool-detail-toggle');
    const args0 = items[0].querySelector('.aui-tool-args');
    const detail0 = items[0].querySelector('.aui-tool-detail');
    assert.equal(toggle0.hidden, false);
    assert.equal(toggle0.getAttribute('aria-expanded'), 'false');
    assert.equal(args0.hidden, true);
    assert.equal(detail0.hidden, true);

    // Clicking 明细 toggles Level 2 visibility
    toggle0.dispatchEvent(new FakeEvent('click'));
    assert.equal(toggle0.getAttribute('aria-expanded'), 'true');
    assert.equal(args0.hidden, false);
    assert.equal(detail0.hidden, false);

    // A late failure is visible in the summary without opening the technical payload
    thread.upsertToolEvent('m1', {
      id: 't4',
      name: 'set_fills',
      status: '失败',
      args: JSON.stringify({ nodeId: '99:1' }),
      detail: 'Node 99:1 not found',
      isError: true,
    });
    const errItem = env.viewport.querySelectorAll('.aui-tool-item')[3];
    const errToggle = errItem.querySelector('.aui-tool-detail-toggle');
    const errDetail = errItem.querySelector('.aui-tool-detail');
    const toolDetails = env.viewport.querySelector('.aui-tool-details');
    assert.equal(errItem.dataset.error, 'true');
    assert.equal(errToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(errDetail.hidden, true);
    assert.notEqual(toolDetails.open, true);
    assert.match(collectText(summary), /有 1 次操作失败/);
    errToggle.dispatchEvent(new FakeEvent('click'));
    assert.equal(errDetail.hidden, false);
    assert.equal(errDetail.textContent, 'Node 99:1 not found');
    thread.finishAssistantMessage('m1', { text: '部分失败', stopReason: 'stop' });
    assert.equal(summary.getAttribute('aria-expanded'), 'true');
  } finally {
    env.restore();
  }
});

test('Session Tree branch pager dispatches switch_branch and secondary fork button dispatches fork_to_new_session', async () => {
  const env = installPanelHarness();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-tree`);
    mountPiPanel({
      threadRoot: env.threadRoot,
      sendButton: env.sendButton,
      stopButton: env.stopButton,
      draftInput: env.draftInput,
      stepsBarRoot: env.stepsBarRoot,
      contextWarningRoot: env.contextWarningRoot,
      draftApi: env.draftApi,
      host: env.host,
      doc: env.doc,
    });

    env.emitHost({
      event: 'session_hydrated',
      sessionId: 'sess-tree-1',
      branches: {
        0: { index: 1, total: 1, siblingLeafIds: ['leaf-root'] },
        1: { index: 2, total: 3, siblingLeafIds: ['leaf-a', 'leaf-b', 'leaf-c'], entryId: 'e2', parentId: 'e1' },
      },
      messages: [
        { role: 'user', turnId: 1, userTurnIndex: 0, text: '第一轮', images: [] },
        { role: 'assistant', turnId: 1, userTurnIndex: 0, messageId: 1, text: '回复一', stopReason: 'stop', tools: [], generatedImages: [] },
        { role: 'user', turnId: 2, userTurnIndex: 1, text: '第二轮方案 B', images: [] },
        { role: 'assistant', turnId: 2, userTurnIndex: 1, messageId: 2, text: '回复二', stopReason: 'stop', tools: [], generatedImages: [] },
      ],
    });

    const userArticles = env.viewport.querySelectorAll('.aui-user-message');
    assert.equal(userArticles[0].querySelector('.aui-branch-pager'), null, 'total=1 should not render branch pager');
    const pager = userArticles[1].querySelector('.aui-branch-pager');
    assert.ok(pager, 'total>1 should render .aui-branch-pager');
    assert.equal(pager.closest('.aui-user-actions'), null, '.aui-branch-pager must stay outside hover-only .aui-user-actions');
    assert.ok(pager.closest('.aui-user-footer'), '.aui-branch-pager should live in always-visible .aui-user-footer');
    assert.equal(pager.querySelector('.aui-branch-indicator').textContent, '2 / 3');

    const prevBtn = pager.querySelector('[data-action="branch-prev"]');
    const nextBtn = pager.querySelector('[data-action="branch-next"]');
    assert.ok(prevBtn.querySelector('svg'), 'branch-prev should render SVG chevron');
    assert.ok(nextBtn.querySelector('svg'), 'branch-next should render SVG chevron');
    assert.equal(prevBtn.disabled, false);
    assert.equal(nextBtn.disabled, false);

    // Click < to switch to leaf-a
    prevBtn.dispatchEvent(new FakeEvent('click'));
    const switchCmd1 = env.posted.find(m => m.cmd === 'switch_branch');
    assert.ok(switchCmd1);
    assert.equal(switchCmd1.targetLeafId, 'leaf-a');

    // Controls locked while switching, unlocked on switch_branch_result
    assert.equal(nextBtn.disabled, true);
    env.emitHost({ event: 'switch_branch_result', requestId: switchCmd1.requestId, ok: true });
    assert.equal(nextBtn.disabled, false);

    // Click > to switch to leaf-c
    nextBtn.dispatchEvent(new FakeEvent('click'));
    const switchCmd2 = env.posted.filter(m => m.cmd === 'switch_branch')[1];
    assert.equal(switchCmd2.targetLeafId, 'leaf-c');
    env.emitHost({ event: 'switch_branch_result', requestId: switchCmd2.requestId, ok: true });

    // Verify 2-branch 1-based boundary behavior: index 1 -> 1/2 (> dispatches siblingLeafIds[1])
    env.emitHost({
      event: 'session_hydrated',
      sessionId: 'sess-tree-2',
      branches: {
        0: { index: 1, total: 2, siblingLeafIds: ['leaf-first', 'leaf-second'], entryId: 'e1', parentId: 'e0' },
      },
      messages: [
        { role: 'user', turnId: 1, userTurnIndex: 0, text: '分支一', images: [] },
        { role: 'assistant', turnId: 1, userTurnIndex: 0, messageId: 1, text: '回复分支一', stopReason: 'stop', tools: [], generatedImages: [] },
      ],
    });
    const pagerFirst = env.viewport.querySelector('.aui-user-message .aui-branch-pager');
    assert.equal(pagerFirst.querySelector('.aui-branch-indicator').textContent, '1 / 2');
    const prevFirst = pagerFirst.querySelector('[data-action="branch-prev"]');
    const nextFirst = pagerFirst.querySelector('[data-action="branch-next"]');
    assert.equal(prevFirst.disabled, true);
    assert.equal(nextFirst.disabled, false);
    nextFirst.dispatchEvent(new FakeEvent('click'));
    const switchToSecond = env.posted.filter(m => m.cmd === 'switch_branch')[2];
    assert.equal(switchToSecond.targetLeafId, 'leaf-second');
    env.emitHost({ event: 'switch_branch_result', requestId: switchToSecond.requestId, ok: true });

    // Verify 2-branch 1-based boundary behavior: index 2 -> 2/2 (< dispatches siblingLeafIds[0])
    env.emitHost({
      event: 'session_hydrated',
      sessionId: 'sess-tree-2',
      branches: {
        0: { index: 2, total: 2, siblingLeafIds: ['leaf-first', 'leaf-second'], entryId: 'e2', parentId: 'e0' },
      },
      messages: [
        { role: 'user', turnId: 1, userTurnIndex: 0, text: '分支二', images: [] },
        { role: 'assistant', turnId: 1, userTurnIndex: 0, messageId: 1, text: '回复分支二', stopReason: 'stop', tools: [], generatedImages: [] },
      ],
    });
    const pagerSecond = env.viewport.querySelector('.aui-user-message .aui-branch-pager');
    assert.equal(pagerSecond.querySelector('.aui-branch-indicator').textContent, '2 / 2');
    const prevSecond = pagerSecond.querySelector('[data-action="branch-prev"]');
    const nextSecond = pagerSecond.querySelector('[data-action="branch-next"]');
    assert.equal(prevSecond.disabled, false);
    assert.equal(nextSecond.disabled, true);
    prevSecond.dispatchEvent(new FakeEvent('click'));
    const switchToFirst = env.posted.filter(m => m.cmd === 'switch_branch')[3];
    assert.equal(switchToFirst.targetLeafId, 'leaf-first');
    env.emitHost({ event: 'switch_branch_result', requestId: switchToFirst.requestId, ok: true });

    // Secondary fork button in assistant message actions
    const forkBtns = env.viewport.querySelectorAll('[data-action="fork-session"]');
    assert.equal(forkBtns.length, 1);
    assert.equal(forkBtns[0].textContent, '');
    assert.equal(forkBtns[0].getAttribute('title'), '另存为新会话');
    assert.equal(forkBtns[0].getAttribute('aria-label'), '另存为新会话');
    assert.ok(forkBtns[0].querySelector('svg'), 'fork button should render SVG icon');
    forkBtns[0].dispatchEvent(new FakeEvent('click'));
    const forkCmd = env.posted.find(m => m.cmd === 'fork_to_new_session');
    assert.ok(forkCmd);
    assert.equal(forkCmd.userTurnIndex, 0);
    assert.equal(forkCmd.text, '分支二');

    env.emitHost({
      event: 'fork_action_result',
      requestId: forkCmd.requestId,
      action: 'fork_to_new_session',
      ok: true,
    });
    assert.equal(env.statusLog[env.statusLog.length - 1].text, '已另存为新会话');
  } finally {
    env.restore();
  }
});

test('Context Overload Warning (>80%) triggers /compact or dismisses per session, and compaction dividers render hydrated and live', async () => {
  const env = installPanelHarness();
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-compact`);
    mountPiPanel({
      threadRoot: env.threadRoot,
      sendButton: env.sendButton,
      stopButton: env.stopButton,
      draftInput: env.draftInput,
      stepsBarRoot: env.stepsBarRoot,
      contextWarningRoot: env.contextWarningRoot,
      draftApi: env.draftApi,
      host: env.host,
      doc: env.doc,
    });

    // Hydrate with an existing compaction divider
    env.emitHost({
      event: 'session_hydrated',
      sessionId: 'sess-ctx-1',
      messages: [
        { role: 'compaction', tokensBefore: 128000, estimatedTokensAfter: 24500, summary: '保留了核心组件规范' },
        { role: 'user', turnId: 1, userTurnIndex: 0, text: '继续优化', images: [] },
      ],
    });
    const dividers1 = env.viewport.querySelectorAll('.aui-compaction-divider');
    assert.equal(dividers1.length, 1);
    assert.equal(dividers1[0].tagName, 'DETAILS');
    assert.match(collectText(dividers1[0].querySelector('.aui-compaction-summary')), /上下文已压缩 · 128k → 24\.5k tokens/);
    assert.match(collectText(dividers1[0].querySelector('.aui-compaction-body')), /保留了核心组件规范/);

    // Below 80% -> hidden
    env.emitHost({
      event: 'session_status',
      status: { sessionId: 'sess-ctx-1', stats: { contextUsage: { percent: 79 } } },
    });
    assert.equal(env.contextWarningRoot.hidden, true);

    // At/above 80% -> shown with 立即压缩 and ×
    env.emitHost({
      event: 'session_status',
      status: { sessionId: 'sess-ctx-1', stats: { contextUsage: { percent: 84 } } },
    });
    assert.equal(env.contextWarningRoot.hidden, false);
    assert.match(collectText(env.contextWarningRoot), /84%/);

    // Clicking 立即压缩 dispatches compact command
    const compactBtn = env.contextWarningRoot.querySelector('[data-action="compact"]');
    assert.ok(compactBtn);
    compactBtn.dispatchEvent(new FakeEvent('click'));
    const compactCmd = env.posted.find(m => m.cmd === 'compact');
    assert.ok(compactCmd);

    // Live compaction_event appends divider and hides warning
    env.emitHost({
      event: 'compaction_event',
      tokensBefore: 96000,
      estimatedTokensAfter: 18000,
      summary: '实时压缩摘要内容',
      auto: false,
    });
    env.emitHost({ event: 'compact_result', requestId: compactCmd.requestId, ok: true });
    assert.equal(env.contextWarningRoot.hidden, true);
    const dividers2 = env.viewport.querySelectorAll('.aui-compaction-divider');
    assert.equal(dividers2.length, 2);
    assert.match(collectText(dividers2[1].querySelector('.aui-compaction-summary')), /上下文已压缩 · 96k → 18k tokens/);
    assert.match(collectText(dividers2[1].querySelector('.aui-compaction-body')), /实时压缩摘要内容/);

    // Dismissing warning suppresses it for the current session
    env.emitHost({
      event: 'session_status',
      status: { sessionId: 'sess-ctx-1', stats: { contextUsage: { percent: 88 } } },
    });
    assert.equal(env.contextWarningRoot.hidden, false);
    env.contextWarningRoot.querySelector('[data-action="dismiss"]').dispatchEvent(new FakeEvent('click'));
    assert.equal(env.contextWarningRoot.hidden, true);
    env.emitHost({
      event: 'session_status',
      status: { sessionId: 'sess-ctx-1', stats: { contextUsage: { percent: 91 } } },
    });
    assert.equal(env.contextWarningRoot.hidden, true);

    // Switching to another session resets dismissal
    env.emitHost({ event: 'session_hydrated', sessionId: 'sess-ctx-2', messages: [] });
    env.emitHost({
      event: 'session_status',
      status: { sessionId: 'sess-ctx-2', stats: { contextUsage: { percent: 85 } } },
    });
    assert.equal(env.contextWarningRoot.hidden, false);
  } finally {
    env.restore();
  }
});

test('pi-draft.html and pi-draft.css wire P1 slots and styles cleanly', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-draft.html'), 'utf8');
  const css = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-draft.css'), 'utf8');

  const stepsIdx = html.indexOf('data-role="steps-bar"');
  const queueIdx = html.indexOf('data-role="queue"');
  const warningIdx = html.indexOf('data-role="context-warning"');
  const composerBoxIdx = html.indexOf('class="pi-composer-box"');
  assert.equal(stepsIdx, -1, 'progress must not have a duplicate composer slot');
  assert.ok(queueIdx > 0 && composerBoxIdx > queueIdx);
  assert.ok(warningIdx > 0 && composerBoxIdx > warningIdx, 'context-warning must appear above .pi-composer-box');

  for (const selector of [
    '.aui-execution-summary',
    '.aui-execution-row',
    '.pi-question-card',
    '.pi-question-pill',
    '.aui-execution-records',
    '.aui-tool-detail-toggle',
    '.aui-branch-pager',
    '.pi-context-warning',
    '.aui-compaction-divider',
  ]) {
    assert.ok(css.includes(selector), `pi-draft.css should define ${selector}`);
  }
});
