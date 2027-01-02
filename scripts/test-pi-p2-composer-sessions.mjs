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
      const actual = this.getAttribute(attr) ?? (attr.startsWith('data-')
        ? this.dataset[attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())]
        : null);
      if (expected === undefined) {
        if (actual === null || actual === undefined) return false;
      } else if (actual !== expected) {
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
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(event) {
    const isNativeEvent = typeof Event !== 'undefined' && event instanceof Event;
    const ev = isNativeEvent
      ? { type: event.type, bubbles: Boolean(event.bubbles), isTrusted: true }
      : (event && typeof event === 'object' ? event : { type: String(event) });
    ev.target = ev.target ?? this;
    let stopped = false;
    let defaultPrevented = false;
    const origStop = ev.stopPropagation;
    const origPrevent = ev.preventDefault;
    ev.stopPropagation = () => { stopped = true; origStop?.call(ev); };
    ev.preventDefault = () => { defaultPrevented = true; origPrevent?.call(ev); };
    Object.defineProperty(ev, 'defaultPrevented', { get: () => defaultPrevented, configurable: true });
    let cur = this;
    while (cur) {
      ev.currentTarget = cur;
      const list = cur.listeners.get(ev.type) || [];
      for (const fn of [...list]) {
        fn(ev);
      }
      if (stopped || !ev.bubbles) break;
      cur = cur.parentElement;
    }
    return !defaultPrevented;
  }
  click(extra = {}) {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', bubbles: true, isTrusted: true, ...extra });
  }
  focus() { this.focused = true; }
  select() {}
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  scrollIntoView() {}
}

class FakeDocument {
  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.append(this.body);
    this.hidden = false;
    this.readyState = 'complete';
    this.listeners = new Map();
  }
  createElement(tag) { return new FakeElement(tag, this); }
  createElementNS(_ns, tag) { return new FakeElement(tag, this); }
  createTextNode(text) { const n = new FakeElement('#text', this, 3); n.textContent = String(text); return n; }
  querySelector(sel) { return this.body.querySelector(sel); }
  querySelectorAll(sel) { return this.body.querySelectorAll(sel); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(ev) {
    let defaultPrevented = false;
    const origPrevent = ev.preventDefault;
    ev.preventDefault = () => { defaultPrevented = true; origPrevent?.call(ev); };
    Object.defineProperty(ev, 'defaultPrevented', { get: () => defaultPrevented, configurable: true });
    for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
    return !defaultPrevented;
  }
}

function createFakeHost() {
  const sent = [];
  const listeners = [];
  return {
    sent,
    postMessage(raw) { sent.push(JSON.parse(raw)); },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    emit(data) { for (const fn of [...listeners]) fn({ data }); },
  };
}

async function mountTestPanel(tag) {
  const doc = new FakeDocument();

  const headerRoot = doc.createElement('header');
  headerRoot.className = 'pi-header';
  headerRoot.setAttribute('data-role', 'session-bar');
  const titleBtn = doc.createElement('button');
  titleBtn.className = 'pi-session-title';
  titleBtn.setAttribute('data-role', 'session-title');
  const titleText = doc.createElement('span');
  titleText.setAttribute('data-role', 'session-title-text');
  titleText.textContent = '新会话';
  const titleChevron = doc.createElement('span');
  titleChevron.className = 'pi-session-chevron';
  titleChevron.textContent = '▾';
  titleBtn.append(titleText, titleChevron);
  const renameInput = doc.createElement('input');
  renameInput.className = 'pi-session-rename-input';
  renameInput.setAttribute('data-role', 'session-rename-input');
  renameInput.hidden = true;
  const newSessionBtn = doc.createElement('button');
  newSessionBtn.className = 'pi-icon-btn pi-new-session';
  const sessionPopover = doc.createElement('div');
  sessionPopover.className = 'pi-session-popover';
  sessionPopover.setAttribute('data-role', 'session-popover');
  sessionPopover.hidden = true;
  headerRoot.append(titleBtn, renameInput, newSessionBtn, sessionPopover);

  const threadSearchRoot = doc.createElement('div');
  threadSearchRoot.className = 'pi-thread-search';
  threadSearchRoot.setAttribute('data-role', 'thread-search');
  threadSearchRoot.hidden = true;
  const searchInput = doc.createElement('input');
  searchInput.setAttribute('data-role', 'thread-search-input');
  const searchCount = doc.createElement('span');
  searchCount.setAttribute('data-role', 'thread-search-count');
  searchCount.textContent = '0/0';
  const searchPrev = doc.createElement('button');
  searchPrev.setAttribute('data-role', 'thread-search-prev');
  const searchNext = doc.createElement('button');
  searchNext.setAttribute('data-role', 'thread-search-next');
  const searchClose = doc.createElement('button');
  searchClose.setAttribute('data-role', 'thread-search-close');
  threadSearchRoot.append(searchInput, searchCount, searchPrev, searchNext, searchClose);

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
  const mentionRoot = doc.createElement('div');
  mentionRoot.id = 'pi-mention-menu';
  mentionRoot.className = 'pi-mention-menu';
  mentionRoot.setAttribute('data-role', 'mention-menu');
  mentionRoot.hidden = true;
  const quoteChipsRoot = doc.createElement('div');
  quoteChipsRoot.className = 'pi-quote-chips';
  quoteChipsRoot.setAttribute('data-role', 'quote-chips');
  quoteChipsRoot.hidden = true;
  const statusRoot = doc.createElement('section');
  statusRoot.className = 'pi-status-bar';
  const composerControls = doc.createElement('div');
  composerControls.className = 'pi-composer-controls';
  const composerStatus = doc.createElement('div');
  composerStatus.className = 'pi-composer-status';
  const composerBox = doc.createElement('div');
  composerBox.className = 'pi-composer-box';
  const draftInput = doc.createElement('textarea');
  const sendButton = doc.createElement('button');
  sendButton.className = 'pi-send';
  const stopButton = doc.createElement('button');
  stopButton.className = 'pi-stop';
  stopButton.hidden = true;
  const steerButton = doc.createElement('button');
  steerButton.className = 'pi-steer';
  steerButton.hidden = true;
  composerBox.append(draftInput, composerControls, composerStatus, steerButton, stopButton, sendButton);
  composer.append(mentionRoot, quoteChipsRoot, statusRoot, composerBox);

  doc.body.append(headerRoot, threadSearchRoot, threadRoot, composer);

  const statusLog = [];
  const changeListeners = [];
  const draftApi = {
    getDraftText: () => draftInput.value,
    getAttachments: () => [],
    getFileAttachments: () => [],
    clearDraft: () => { draftInput.value = ''; },
    setStatus: (text, isError = false) => { statusLog.push({ text, isError }); },
    onChange: fn => { changeListeners.push(fn); },
    syncHeight: () => {},
  };

  const host = createFakeHost();
  globalThis.document = doc;
  const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-${tag}`);
  const panel = mountPiPanel({
    headerRoot,
    threadRoot,
    sendButton,
    stopButton,
    steerButton,
    newSessionButton: newSessionBtn,
    draftInput,
    statusRoot,
    composerControls,
    composerStatus,
    mentionRoot,
    quoteChipsRoot,
    threadSearchRoot,
    draftApi,
    host,
    doc,
  });

  return {
    doc,
    host,
    panel,
    headerRoot,
    titleBtn,
    sessionPopover,
    statusRoot,
    composerControls,
    threadSearchRoot,
    searchInput,
    searchCount,
    searchPrev,
    searchNext,
    searchClose,
    draftInput,
    sendButton,
    steerButton,
    mentionRoot,
    quoteChipsRoot,
    statusLog,
  };
}

test('Composer @ lists only workspace files and inserts references by keyboard and click', async () => {
  const ctx = await mountTestPanel('mention');
  const { draftInput, mentionRoot, host } = ctx;

  // Mid-email must NOT trigger mention menu
  draftInput.value = 'contact user@example.com';
  draftInput.setSelectionRange(draftInput.value.length, draftInput.value.length);
  draftInput.dispatchEvent({ type: 'input', isComposing: false });
  assert.equal(mentionRoot.hidden, true);

  // Trigger at start or after whitespace
  draftInput.value = '请参考 @';
  draftInput.setSelectionRange(draftInput.value.length, draftInput.value.length);
  draftInput.dispatchEvent({ type: 'input', isComposing: false });
  assert.equal(mentionRoot.hidden, false);

  const loadCmd = host.sent.find(m => m.cmd === 'list_mention_targets');
  assert.ok(loadCmd, 'dispatches list_mention_targets');

  host.emit({
    channel: 'pi-chat',
    event: 'mention_targets_result',
    requestId: loadCmd.requestId,
    ok: true,
    workspaceSelected: true,
    layers: [{ id: '10:2', name: 'HeroCard', type: 'FRAME' }],
    files: ['src/App.tsx', 'docs/design.md'],
  });

  const options = mentionRoot.querySelectorAll('[role="option"]');
  assert.deepEqual(options.map(el => el.querySelector('.pi-mention-main').textContent), [
    'src/App.tsx', 'docs/design.md',
  ]);

  // Enter chooses the highlighted file instead of submitting the composer
  const sentBefore = host.sent.filter(m => m.cmd === 'send').length;
  draftInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown', isTrusted: true });
  assert.equal(options[1].getAttribute('aria-selected'), 'true');
  draftInput.dispatchEvent({ type: 'keydown', key: 'Enter', isTrusted: true });
  assert.equal(mentionRoot.hidden, true);
  assert.equal(draftInput.value, '请参考 @文件:docs/design.md ');
  assert.equal(host.sent.filter(m => m.cmd === 'send').length, sentBefore);

  // Trigger again and select file via click
  draftInput.value = '检查 @App';
  draftInput.setSelectionRange(draftInput.value.length, draftInput.value.length);
  draftInput.dispatchEvent({ type: 'input', isComposing: false });
  assert.equal(mentionRoot.hidden, false);
  const searchCmd = host.sent.filter(m => m.cmd === 'list_mention_targets').at(-1);
  assert.equal(searchCmd.query, 'App');
  host.emit({
    channel: 'pi-chat', event: 'mention_targets_result', requestId: searchCmd.requestId,
    ok: true, workspaceSelected: true, files: ['src/App.tsx'],
  });
  mentionRoot.querySelector('[role="option"]').click();
  assert.equal(draftInput.value, '检查 @文件:src/App.tsx ');
  assert.equal(mentionRoot.hidden, true);

  // Escape closes menu
  draftInput.value = '@';
  draftInput.setSelectionRange(1, 1);
  draftInput.dispatchEvent({ type: 'input', isComposing: false });
  assert.equal(mentionRoot.hidden, false);
  draftInput.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(mentionRoot.hidden, true);
});

test('Composer @ reports missing workspace separately from no matches and keeps the latest result', async () => {
  const { draftInput, mentionRoot, host } = await mountTestPanel('mention-empty');
  const search = query => {
    draftInput.value = `@${query}`;
    draftInput.setSelectionRange(draftInput.value.length, draftInput.value.length);
    draftInput.dispatchEvent({ type: 'input', isComposing: false });
    return host.sent.filter(m => m.cmd === 'list_mention_targets').at(-1);
  };
  const respond = (request, workspaceSelected, files = []) => host.emit({
    channel: 'pi-chat', event: 'mention_targets_result', requestId: request.requestId,
    ok: true, workspaceSelected, files,
  });
  const emptyText = () => mentionRoot.querySelector('.pi-mention-empty')?.textContent;

  respond(search(''), false);
  assert.equal(emptyText(), '请先选择工作区');

  const previous = search('doc');
  const current = search('missing');
  assert.equal(current.query, 'missing');
  respond(current, true);
  respond(previous, true, ['docs/design.md']);
  assert.equal(emptyText(), '没有匹配的工作区文件');
  assert.equal(mentionRoot.querySelectorAll('[role="option"]').length, 0);
});

test('A legacy @图层 reference in a restored session reveals its node', async () => {
  const { doc, host } = await mountTestPanel('legacy-node-pill');
  host.emit({
    channel: 'pi-chat', event: 'session_hydrated', sessionId: 'saved-session',
    messages: [{ role: 'user', text: '请调整 @图层:HeroCard(10-2) 的圆角' }],
  });
  const pill = doc.querySelector('button.pi-node-pill');
  assert.equal(pill?.textContent, 'HeroCard');
  pill.click();
  const reveal = host.sent.find(m => m.cmd === 'reveal_node');
  assert.equal(reveal?.nodeId, '10:2');
});

test('Quote Chips stack, remove individually, prepend Markdown quotes on send/steer, and clear on send/steer/session change', async () => {
  const ctx = await mountTestPanel('quotes');
  const { panel, quoteChipsRoot, draftInput, sendButton, steerButton, host } = ctx;

  // Simulate ThreadViewport invoking onQuoteSelection -> addQuoteChip
  assert.equal(typeof panel.addQuoteChip, 'function');
  panel.addQuoteChip('第一行引用\n第二行引用');
  panel.addQuoteChip('另一段重点内容');

  assert.equal(quoteChipsRoot.hidden, false);
  let chips = quoteChipsRoot.querySelectorAll('.pi-quote-chip');
  assert.equal(chips.length, 2);
  assert.equal(chips[0].querySelector('.pi-quote-chip-text').textContent, '第一行引用 第二行引用');

  // Remove the second chip
  chips[1].querySelector('.pi-quote-chip-remove').click();
  chips = quoteChipsRoot.querySelectorAll('.pi-quote-chip');
  assert.equal(chips.length, 1);

  // Send with follow-up text
  draftInput.value = '请详细解释一下';
  sendButton.click();
  await Promise.resolve();
  const sendCmd = host.sent.find(m => m.cmd === 'send');
  assert.ok(sendCmd);
  assert.equal(sendCmd.text, '> 第一行引用\n> 第二行引用\n\n请详细解释一下');

  // Chips clear after send_result ok
  host.emit({ channel: 'pi-chat', event: 'send_result', requestId: sendCmd.requestId, ok: true });
  assert.equal(quoteChipsRoot.hidden, true);
  assert.equal(quoteChipsRoot.querySelectorAll('.pi-quote-chip').length, 0);

  // While busy, steer with quote chip only (empty draft text)
  host.emit({ channel: 'pi-chat', event: 'state', busy: true, sending: false, stopping: false, resetting: false });
  panel.addQuoteChip('转向重点');
  assert.equal(steerButton.hidden, false);
  assert.equal(steerButton.disabled, false);
  steerButton.click();
  await Promise.resolve();
  const steerCmd = host.sent.find(m => m.cmd === 'steer');
  assert.ok(steerCmd);
  assert.equal(steerCmd.text, '> 转向重点');

  host.emit({ channel: 'pi-chat', event: 'steer_result', requestId: steerCmd.requestId, ok: true });
  assert.equal(quoteChipsRoot.hidden, true);

  // Clear on session switch (session_hydrated)
  panel.addQuoteChip('待清理引用');
  assert.equal(quoteChipsRoot.hidden, false);
  host.emit({ channel: 'pi-chat', event: 'session_hydrated', sessionId: 'sess-2', messages: [] });
  assert.equal(quoteChipsRoot.hidden, true);
});

test('SessionBar renders Antigravity popover with SVG icons, dispatches pin_session, and enforces 2-step delete confirmation', async () => {
  const ctx = await mountTestPanel('session-bar');
  const { doc, titleBtn, sessionPopover, host, statusLog } = ctx;

  // Header title chevron upgraded to SVG
  assert.ok(titleBtn.querySelector('.pi-session-chevron svg.pi-trigger-chevron'));

  titleBtn.click();
  assert.equal(sessionPopover.hidden, false);

  // Antigravity header: title + borderless pencil SVG icon button, no "关闭" text button
  assert.equal(sessionPopover.querySelector('.pi-popover-title')?.textContent, '历史会话');
  const renameBtn = sessionPopover.querySelector('[data-role="popover-rename"]');
  assert.ok(renameBtn);
  assert.equal(renameBtn.getAttribute('title'), '重命名当前会话');
  assert.equal(renameBtn.getAttribute('aria-label'), '重命名当前会话');
  assert.ok(renameBtn.querySelector('svg'));
  assert.equal(sessionPopover.querySelector('[aria-label="关闭历史会话"]'), null);

  host.emit({
    channel: 'pi-chat',
    event: 'sessions_list',
    ok: true,
    sessions: [
      { key: 'sess-a', id: 'aaa', name: '置顶会话', messageCount: 4, updatedAtMs: Date.now(), isCurrent: true, pinned: true },
      { key: 'sess-b', id: 'bbb', name: '普通会话', messageCount: 2, updatedAtMs: Date.now(), isCurrent: false, pinned: false },
    ],
  });

  const rows = sessionPopover.querySelectorAll('.pi-session-item');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].dataset.pinned, 'true');
  assert.ok(rows[0].querySelector('svg.pi-check-icon'));
  assert.equal(rows[0].querySelector('.pi-session-item-dot'), null);
  assert.equal(rows[1].querySelector('svg.pi-check-icon'), null);

  const pinBtnA = rows[0].querySelector('[data-action="pin"]');
  const pinBtnB = rows[1].querySelector('[data-action="pin"]');
  assert.equal(pinBtnA.dataset.pinned, 'true');
  assert.equal(pinBtnA.getAttribute('title'), '取消置顶');
  assert.equal(pinBtnA.getAttribute('aria-label'), '取消置顶');
  assert.ok(pinBtnA.querySelector('svg.pi-session-pin-icon'));
  assert.equal(pinBtnB.dataset.pinned, 'false');
  assert.equal(pinBtnB.getAttribute('title'), '置顶');
  assert.equal(pinBtnB.getAttribute('aria-label'), '置顶');
  assert.ok(pinBtnB.querySelector('svg.pi-session-pin-icon'));

  // Clicking pin stops propagation (does NOT switch session) and dispatches pin_session
  pinBtnB.click();
  assert.equal(host.sent.some(m => m.cmd === 'switch_session'), false);
  const pinCmd = host.sent.find(m => m.cmd === 'pin_session');
  assert.deepEqual(
    { key: pinCmd.key, pinned: pinCmd.pinned },
    { key: 'sess-b', pinned: true },
  );

  host.emit({ channel: 'pi-chat', event: 'pin_session_result', requestId: pinCmd.requestId, ok: true, key: 'sess-b', pinned: true });
  assert.equal(statusLog.at(-1).text, '已置顶会话');

  // 1st click on delete icon switches to compact confirming pill without dispatching delete_session
  let delBtnB = sessionPopover.querySelectorAll('.pi-session-item')[1].querySelector('[data-action="delete"]');
  assert.equal(delBtnB.getAttribute('title'), '删除');
  assert.equal(delBtnB.getAttribute('aria-label'), '删除');
  assert.ok(delBtnB.querySelector('svg.pi-session-trash-icon'));
  delBtnB.click();
  assert.equal(host.sent.some(m => m.cmd === 'delete_session'), false);

  delBtnB = sessionPopover.querySelectorAll('.pi-session-item')[1].querySelector('[data-action="delete"]');
  assert.equal(delBtnB.textContent, '确认删除');
  assert.equal(delBtnB.dataset.confirming, 'true');

  // Clicking outside (pointerdown on another element inside popover) resets confirming state back to trash icon
  const searchInput = sessionPopover.querySelector('[data-role="session-search"]');
  doc.dispatchEvent({ type: 'pointerdown', target: searchInput });
  delBtnB = sessionPopover.querySelectorAll('.pi-session-item')[1].querySelector('[data-action="delete"]');
  assert.equal(delBtnB.dataset.confirming, 'false');
  assert.ok(delBtnB.querySelector('svg.pi-session-trash-icon'));

  // 1st click -> confirming, 2nd click -> dispatches delete_session
  delBtnB.click();
  delBtnB = sessionPopover.querySelectorAll('.pi-session-item')[1].querySelector('[data-action="delete"]');
  delBtnB.click();
  const delCmd = host.sent.find(m => m.cmd === 'delete_session');
  assert.ok(delCmd);
  assert.equal(delCmd.key, 'sess-b');

  host.emit({ channel: 'pi-chat', event: 'delete_session_result', requestId: delCmd.requestId, ok: true, key: 'sess-b', wasCurrent: false });
  assert.equal(statusLog.at(-1).text, '已删除历史会话');
});

test('Shift+Tab cycles availableThinkingLevels with wrap-around, dispatches set_thinking_level, and updates tooltip', async () => {
  const ctx = await mountTestPanel('shift-tab-thinking');
  const { doc, draftInput, composerControls, host } = ctx;

  host.emit({
    channel: 'pi-chat',
    event: 'session_status',
    status: {
      model: { provider: 'openai', id: 'gpt-5' },
      thinkingLevel: 'low',
      availableThinkingLevels: ['low', 'medium', 'high'],
    },
  });

  const thinkingTrigger = composerControls.querySelector('[data-role="thinking-trigger"]');
  assert.ok(thinkingTrigger);
  assert.equal(thinkingTrigger.getAttribute('title'), '推理档位：低（Shift+Tab 切换）');

  // Shift+Tab on draftInput cycles low -> medium
  let prevented = false;
  draftInput.dispatchEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  let cmds = host.sent.filter(m => m.cmd === 'set_thinking_level');
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].level, 'medium');

  // Acknowledge switch -> status updates to medium
  host.emit({
    channel: 'pi-chat',
    event: 'session_status',
    status: {
      model: { provider: 'openai', id: 'gpt-5' },
      thinkingLevel: 'medium',
      availableThinkingLevels: ['low', 'medium', 'high'],
    },
  });
  host.emit({ channel: 'pi-chat', event: 'switch_result', requestId: cmds[0].requestId, ok: true, kind: 'thinking' });
  host.emit({ channel: 'pi-chat', event: 'state', busy: false, sending: false, switching: false });
  assert.equal(thinkingTrigger.getAttribute('title'), '推理档位：中（Shift+Tab 切换）');

  // Shift+Tab on doc cycles medium -> high
  doc.dispatchEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
  });
  cmds = host.sent.filter(m => m.cmd === 'set_thinking_level');
  assert.equal(cmds.length, 2);
  assert.equal(cmds[1].level, 'high');

  host.emit({
    channel: 'pi-chat',
    event: 'session_status',
    status: {
      model: { provider: 'openai', id: 'gpt-5' },
      thinkingLevel: 'high',
      availableThinkingLevels: ['low', 'medium', 'high'],
    },
  });
  host.emit({ channel: 'pi-chat', event: 'switch_result', requestId: cmds[1].requestId, ok: true, kind: 'thinking' });
  host.emit({ channel: 'pi-chat', event: 'state', busy: false, sending: false, switching: false });

  // Shift+Tab wraps around high -> low
  doc.dispatchEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
  });
  cmds = host.sent.filter(m => m.cmd === 'set_thinking_level');
  assert.equal(cmds.length, 3);
  assert.equal(cmds[2].level, 'low');

  // While switching (locked), Shift+Tab is ignored
  doc.dispatchEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
  });
  assert.equal(host.sent.filter(m => m.cmd === 'set_thinking_level').length, 3);

  // Unlock and verify IME composing guard ignores Shift+Tab
  host.emit({ channel: 'pi-chat', event: 'switch_result', requestId: cmds[2].requestId, ok: true, kind: 'thinking' });
  host.emit({ channel: 'pi-chat', event: 'state', busy: false, sending: false, switching: false });
  doc.dispatchEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: true,
  });
  assert.equal(host.sent.filter(m => m.cmd === 'set_thinking_level').length, 3);
});

test('Ctrl+F opens panel-scoped thread search bar, steps matches with Enter/Shift+Enter, and clears on Escape', async () => {
  const ctx = await mountTestPanel('search');
  const { doc, panel, threadSearchRoot, searchInput, searchCount, searchPrev, searchNext, searchClose } = ctx;

  const calls = [];
  let active = 0;
  let total = 0;
  panel.thread.searchMessages = q => {
    calls.push(['search', q]);
    total = q ? 3 : 0;
    active = total > 0 ? 1 : 0;
    return { total, current: active };
  };
  panel.thread.stepSearchMatch = delta => {
    calls.push(['step', delta]);
    if (total === 0) return { total: 0, current: 0 };
    active = ((active - 1 + delta + total) % total) + 1;
    return { total, current: active };
  };
  panel.thread.clearSearch = () => {
    calls.push(['clear']);
    total = 0;
    active = 0;
  };

  assert.equal(threadSearchRoot.hidden, true);
  let prevented = false;
  doc.dispatchEvent({
    type: 'keydown',
    key: 'f',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.equal(threadSearchRoot.hidden, false);
  assert.equal(searchInput.focused, true);

  searchInput.value = '按钮';
  searchInput.dispatchEvent({ type: 'input' });
  assert.equal(searchCount.textContent, '1/3');

  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false });
  assert.equal(searchCount.textContent, '2/3');

  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: true });
  assert.equal(searchCount.textContent, '1/3');

  searchNext.click();
  assert.equal(searchCount.textContent, '2/3');
  searchPrev.click();
  assert.equal(searchCount.textContent, '1/3');

  searchInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(threadSearchRoot.hidden, true);
  assert.equal(searchCount.textContent, '0/0');
  assert.ok(calls.some(([op]) => op === 'clear'));

  // Reopen and close via × button
  doc.dispatchEvent({ type: 'keydown', key: 'F', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false });
  assert.equal(threadSearchRoot.hidden, false);
  searchClose.click();
  assert.equal(threadSearchRoot.hidden, true);
});

test('onOpenExternalUrl and onExportText dispatch host commands and surface result status feedback', async () => {
  const ctx = await mountTestPanel('external-export');
  const { panel, host, statusLog } = ctx;

  panel.openExternalUrl('https://figma.com/community');
  const openCmd = host.sent.find(m => m.cmd === 'open_external_url');
  assert.ok(openCmd);
  assert.equal(openCmd.url, 'https://figma.com/community');

  host.emit({ channel: 'pi-chat', event: 'open_external_url_result', requestId: openCmd.requestId, ok: false, error: '协议不受支持' });
  assert.deepEqual(statusLog.at(-1), { text: '协议不受支持', isError: true });

  panel.exportText({ defaultName: 'table.csv', content: 'a,b\n1,2' });
  const exportCmd = host.sent.find(m => m.cmd === 'export_text_file');
  assert.ok(exportCmd);
  assert.equal(exportCmd.defaultName, 'table.csv');
  assert.equal(exportCmd.content, 'a,b\n1,2');

  host.emit({ channel: 'pi-chat', event: 'export_text_result', requestId: exportCmd.requestId, ok: true, path: 'C:/tmp/table.csv' });
  assert.deepEqual(statusLog.at(-1), { text: '已导出到 C:/tmp/table.csv', isError: false });

  host.emit({ channel: 'pi-chat', event: 'export_text_result', requestId: exportCmd.requestId, ok: false, cancelled: true });
  assert.deepEqual(statusLog.at(-1), { text: '已取消导出', isError: false });
});

test('pi-draft.html, pi-draft.css, and owned P2 JS modules wire required slots/styles without innerHTML', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-draft.html'), 'utf8');
  const css = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-draft.css'), 'utf8');
  const mentionJs = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-panel', 'mention-menu.js'), 'utf8');
  const sessionJs = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-panel', 'session-bar.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-panel', 'app.js'), 'utf8');
  const imageCardJs = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-panel', 'image-card.js'), 'utf8');
  const welcomeJs = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-panel', 'welcome.js'), 'utf8');
  const draftJs = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-draft.js'), 'utf8');

  assert.match(html, /id="pi-mention-menu"[^>]*data-role="mention-menu"/);
  assert.match(html, /class="pi-quote-chips"[^>]*data-role="quote-chips"/);
  assert.match(html, /class="pi-thread-search"[^>]*data-role="thread-search"/);

  for (const selector of [
    '.pi-mention-menu',
    '.pi-quote-chips',
    '.pi-thread-search',
    '.pi-session-item-actions',
    '.aui-md-color-swatch',
    '.aui-md-task-item',
    '.aui-md-task-box',
    '.aui-md-alert',
    '.aui-tok-keyword',
    '.aui-md-collapsible',
    '.aui-content-lightbox',
    '.aui-quote-popover',
    '[data-search-match="true"]',
    '[data-search-active="true"]',
  ]) {
    assert.ok(css.includes(selector), `pi-draft.css defines ${selector}`);
  }

  for (const [name, src] of [
    ['mention-menu.js', mentionJs],
    ['session-bar.js', sessionJs],
    ['app.js', appJs],
    ['image-card.js', imageCardJs],
    ['welcome.js', welcomeJs],
    ['pi-draft.js', draftJs],
  ]) {
    assert.equal(/\.innerHTML\b/.test(src), false, `${name} must not use innerHTML`);
  }
  assert.match(appJs, /onQuoteSelection:\s*text\s*=>\s*addQuoteChip\(text\)/);
  assert.match(appJs, /onOpenExternalUrl:\s*openExternalUrl/);
  assert.match(appJs, /onExportText:\s*exportText/);
});
