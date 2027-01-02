import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const piDraftJsPath = path.join(repoRoot, 'dist', 'pi-draft.js');

class FakeClassList {
  constructor(el) {
    this.el = el;
  }
  _set() {
    return new Set((this.el.className || '').split(/\s+/).filter(Boolean));
  }
  _write(set) {
    this.el.className = [...set].join(' ');
  }
  add(...names) {
    const s = this._set();
    for (const n of names) if (n) s.add(n);
    this._write(s);
  }
  remove(...names) {
    const s = this._set();
    for (const n of names) s.delete(n);
    this._write(s);
  }
  toggle(name, force) {
    const s = this._set();
    const shouldAdd = force === undefined ? !s.has(name) : Boolean(force);
    if (shouldAdd) s.add(name);
    else s.delete(name);
    this._write(s);
    return shouldAdd;
  }
  contains(name) {
    return this._set().has(name);
  }
}

class FakeElement {
  constructor(tagName, doc = null) {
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
    this.type = '';
    this.tabIndex = 0;
    this.dataset = {};
    this.attributes = new Map();
    this.children = [];
    this.parentElement = null;
    this.listeners = new Map();
    this.style = {
      height: '',
      overflowY: '',
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
    };
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.scrollHeight = 24;
    this.scrollTop = 0;
    this.clientHeight = 200;
    this.focused = false;
  }

  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children[this.children.length - 1] ?? null; }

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
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'hidden') this.hidden = false;
    if (name === 'disabled') this.disabled = false;
  }
  hasAttribute(name) { return this.attributes.has(name); }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      if (typeof node === 'string') {
        const textNode = new FakeElement('#text', this.ownerDocument);
        textNode.textContent = node;
        textNode.parentElement = this;
        this.children.push(textNode);
      } else {
        if (node.parentElement) node.remove();
        node.parentElement = this;
        this.children.push(node);
      }
    }
  }
  appendChild(node) { this.append(node); return node; }
  prepend(...nodes) {
    for (const node of [...nodes].reverse()) {
      if (node.parentElement) node.remove();
      node.parentElement = this;
      this.children.unshift(node);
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
  contains(target) {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  matches(selector) {
    const parts = selector.trim().split(/\s+/);
    if (parts.length > 1) {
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
    return this._matchesSimple(selector);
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
    const classes = [...sel.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map(x => x[1]);
    for (const cls of classes) {
      if (!this.classList.contains(cls)) return false;
    }
    sel = sel.replace(/\.[a-zA-Z0-9_-]+/g, '');
    const ids = [...sel.matchAll(/#([a-zA-Z0-9_-]+)/g)].map(x => x[1]);
    for (const id of ids) {
      if (this.id !== id) return false;
    }
    sel = sel.replace(/#[a-zA-Z0-9_-]+/g, '');
    if (sel && this.tagName !== sel.toUpperCase()) return false;
    return true;
  }
  querySelector(selector) {
    const list = selector.split(',').map(s => s.trim()).filter(Boolean);
    const visit = node => {
      for (const child of node.children) {
        if (child.tagName === '#TEXT') continue;
        if (list.some(sel => child.matches(sel))) return child;
        const found = visit(child);
        if (found) return found;
      }
      return null;
    };
    return visit(this);
  }
  querySelectorAll(selector) {
    const list = selector.split(',').map(s => s.trim()).filter(Boolean);
    const out = [];
    const visit = node => {
      for (const child of node.children) {
        if (child.tagName === '#TEXT') continue;
        if (list.some(sel => child.matches(sel))) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(event) {
    const ev = event || { type: '' };
    ev.target ??= this;
    ev.currentTarget = this;
    ev.defaultPrevented ??= false;
    ev.propagationStopped ??= false;
    ev.preventDefault ??= () => { ev.defaultPrevented = true; };
    ev.stopPropagation ??= () => { ev.propagationStopped = true; };
    ev.isTrusted ??= true;
    const list = [...(this.listeners.get(ev.type) || [])];
    for (const fn of list) {
      fn.call(this, ev);
      if (ev.propagationStopped) break;
    }
    if (ev.bubbles && !ev.propagationStopped && this.parentElement) {
      this.parentElement.dispatchEvent(ev);
    }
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
  scrollIntoView() {}
  closest(selector) {
    let cur = this;
    while (cur && cur.tagName !== '#TEXT') {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  get textContentAll() {
    if (this.tagName === '#TEXT') return this.textContent;
    if (this.children.length === 0) return this.textContent;
    return this.children.map(c => c.textContentAll).join('');
  }
}

class FakeDocument {
  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.append(this.body);
    this.hidden = false;
    this.activeElement = null;
    this.listeners = new Map();
  }
  createElement(tag) { return new FakeElement(tag, this); }
  createElementNS(_ns, tag) { return new FakeElement(tag, this); }
  createTextNode(text) {
    const node = new FakeElement('#text', this);
    node.textContent = String(text ?? '');
    return node;
  }
  querySelector(sel) { return this.body.querySelector(sel); }
  querySelectorAll(sel) { return this.body.querySelectorAll(sel); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(ev) {
    ev.target ??= this;
    ev.preventDefault ??= () => { ev.defaultPrevented = true; };
    for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
  }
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
    this.clipboardData = init.clipboardData;
    this.dataTransfer = init.dataTransfer;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
}

function createFakeHost() {
  const sent = [];
  const listeners = new Map();
  return {
    sent,
    postMessage(raw) { sent.push(JSON.parse(raw)); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    emit(data) {
      for (const fn of [...(listeners.get('message') || [])]) fn({ data });
    },
  };
}

function loadDraftScript({ withDecoyUl = false, withDropOverlay = false, timers = { setTimeout, clearTimeout } } = {}) {
  const doc = new FakeDocument();
  if (withDecoyUl) {
    const decoy = doc.createElement('ul');
    decoy.className = 'decoy-list';
    doc.body.append(decoy);
  }
  const composer = doc.createElement('section');
  composer.className = 'pi-composer';
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = '支持粘贴或拖入图片、Excel、Markdown、TXT 等文件';
  const box = doc.createElement('div');
  box.className = 'pi-composer-box';
  const tray = doc.createElement('div');
  tray.className = 'pi-composer-tray';
  tray.setAttribute('data-role', 'composer-tray');
  const attachmentList = doc.createElement('ul');
  attachmentList.setAttribute('aria-label', '参考图附件');
  tray.append(attachmentList);
  const textarea = doc.createElement('textarea');
  textarea.setAttribute('aria-label', 'Pi 草稿');
  box.append(tray, textarea);
  composer.append(status, box);
  doc.body.append(composer);
  let dropOverlay = null;
  if (withDropOverlay) {
    dropOverlay = doc.createElement('div');
    dropOverlay.className = 'pi-drop-overlay';
    dropOverlay.setAttribute('data-role', 'drop-overlay');
    dropOverlay.hidden = true;
    doc.body.append(dropOverlay);
  }

  let blobSeq = 0;
  const revoked = [];
  const sandbox = {
    document: doc,
    window: null,
    Event: FakeEvent,
    URL: {
      createObjectURL: () => `blob:fake-${++blobSeq}`,
      revokeObjectURL: url => revoked.push(url),
    },
    atob: str => Buffer.from(str, 'base64').toString('binary'),
    btoa: str => Buffer.from(str, 'binary').toString('base64'),
    Blob: class FakeBlob {
      constructor(parts, opts = {}) {
        this.parts = parts;
        this.type = opts.type || '';
        this.size = parts.reduce((acc, p) => acc + (p?.byteLength ?? p?.length ?? 0), 0);
      }
    },
    Uint8Array,
    ArrayBuffer,
    console,
    ...timers,
  };
  sandbox.window = sandbox;
  const code = fs.readFileSync(piDraftJsPath, 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'pi-draft.js' });
  return { doc, box, dropOverlay, textarea, attachmentList, decoyUl: doc.querySelector('.decoy-list'), status, draftApi: sandbox.window.MyFigmaPiDraft, revoked };
}

function setupPanelDom() {
  const doc = new FakeDocument();
  const header = doc.createElement('header');
  header.className = 'pi-header';
  header.setAttribute('data-role', 'session-bar');
  const titleBtn = doc.createElement('button');
  titleBtn.setAttribute('data-role', 'session-title');
  const titleText = doc.createElement('span');
  titleText.setAttribute('data-role', 'session-title-text');
  titleText.textContent = '新会话';
  titleBtn.append(titleText);
  const renameInput = doc.createElement('input');
  renameInput.setAttribute('data-role', 'session-rename-input');
  renameInput.hidden = true;
  const popover = doc.createElement('div');
  popover.setAttribute('data-role', 'session-popover');
  popover.hidden = true;
  const newSessionBtn = doc.createElement('button');
  newSessionBtn.className = 'pi-icon-btn pi-new-session';
  newSessionBtn.setAttribute('aria-label', '新建会话');
  header.append(titleBtn, renameInput, newSessionBtn, popover);

  const threadRoot = doc.createElement('section');
  threadRoot.className = 'aui-thread-root';
  const viewport = doc.createElement('div');
  viewport.className = 'aui-thread-viewport';
  const welcomeRoot = doc.createElement('div');
  welcomeRoot.className = 'pi-welcome';
  welcomeRoot.setAttribute('data-role', 'welcome');
  const scrollBtn = doc.createElement('button');
  scrollBtn.className = 'aui-thread-scroll-to-bottom';
  scrollBtn.hidden = true;
  threadRoot.append(viewport, welcomeRoot, scrollBtn);

  const slashRoot = doc.createElement('div');
  slashRoot.id = 'pi-slash-commands';
  slashRoot.className = 'pi-slash-menu';
  slashRoot.setAttribute('data-role', 'slash-menu');
  slashRoot.hidden = true;

  const queueRoot = doc.createElement('section');
  queueRoot.className = 'pi-queue';
  queueRoot.setAttribute('data-role', 'queue');
  queueRoot.hidden = true;

  const composerControls = doc.createElement('div');
  composerControls.className = 'pi-composer-controls';
  composerControls.setAttribute('data-role', 'composer-controls');

  const attachBtn = doc.createElement('button');
  attachBtn.type = 'button';
  attachBtn.className = 'pi-attach-btn';
  attachBtn.setAttribute('data-role', 'attach-btn');
  attachBtn.setAttribute('aria-label', '添加附件');

  const draftInput = doc.createElement('textarea');
  draftInput.setAttribute('aria-label', 'Pi 草稿');

  const sendBtn = doc.createElement('button');
  sendBtn.className = 'pi-send';
  sendBtn.dataset.mode = 'send';

  const stopBtn = doc.createElement('button');
  stopBtn.className = 'pi-stop';
  stopBtn.hidden = true;

  const statusRoot = doc.createElement('section');
  statusRoot.className = 'pi-status-bar';
  const wsPopover = doc.createElement('div');
  wsPopover.setAttribute('data-role', 'workspace-popover');
  wsPopover.hidden = true;
  const wsBtn = doc.createElement('button');
  wsBtn.setAttribute('data-role', 'workspace-btn');
  const wsLabel = doc.createElement('span');
  wsLabel.setAttribute('data-role', 'workspace-label');
  wsLabel.textContent = '工作区';
  wsBtn.append(wsLabel);
  statusRoot.append(wsPopover, wsBtn);

  doc.body.append(header, threadRoot, slashRoot, queueRoot, attachBtn, composerControls, draftInput, sendBtn, stopBtn, statusRoot);

  const listeners = new Set();
  const statusHistory = [];
  const externalAdded = [];
  const draftApi = {
    getDraftText: () => draftInput.value,
    getAttachments: () => [],
    getFileAttachments: () => [],
    addExternalAttachments: items => {
      externalAdded.push(...items);
      return items.length;
    },
    _setClipboardFilesRequester: () => {},
    clearDraft: () => {
      draftInput.value = '';
      for (const cb of listeners) cb();
    },
    setStatus: (text, isError = false) => {
      statusHistory.push({ text, isError });
    },
    onChange: cb => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  draftInput.addEventListener('input', () => {
    for (const cb of listeners) cb();
  });

  const host = createFakeHost();
  return {
    doc,
    header,
    threadRoot,
    viewport,
    welcomeRoot,
    slashRoot,
    queueRoot,
    composerControls,
    attachBtn,
    draftInput,
    sendBtn,
    stopBtn,
    newSessionBtn,
    statusRoot,
    draftApi,
    host,
    statusHistory,
    externalAdded,
  };
}

function installGlobalShim(doc) {
  const prevDoc = globalThis.document;
  const prevEvent = globalThis.Event;
  const prevUrl = globalThis.URL;
  globalThis.document = doc;
  globalThis.Event = FakeEvent;
  return () => {
    globalThis.document = prevDoc;
    globalThis.Event = prevEvent;
    globalThis.URL = prevUrl;
  };
}

test('pi-draft.js binds attachments to .pi-composer-box ul even with an earlier <ul>', () => {
  const { attachmentList, decoyUl, draftApi } = loadDraftScript({ withDecoyUl: true });
  assert.ok(decoyUl);
  const count = draftApi.addExternalAttachments([
    { kind: 'file', name: 'spec.md', size: 12, data: Buffer.from('# hi').toString('base64') },
  ]);
  assert.equal(count, 1);
  assert.equal(decoyUl.children.length, 0);
  assert.equal(attachmentList.children.length, 1);
});

test('locked reference screenshots use only free image slots and keep attachment validation', async () => {
  const { doc, box, textarea, status, draftApi } = loadDraftScript();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const { mountPiPanel } = await import('../dist/pi-panel/app.js');
    const host = createFakeHost();
    const threadRoot = doc.createElement('section');
    const viewport = doc.createElement('div');
    viewport.className = 'aui-thread-viewport';
    threadRoot.append(viewport);
    const selectionChip = doc.createElement('div');
    box.append(selectionChip);
    const attachButton = doc.createElement('button');
    box.append(attachButton);
    mountPiPanel({
      doc, host, threadRoot, selectionChip, attachButton, draftApi, draftInput: textarea,
      sendButton: doc.createElement('button'),
    });
    const origin = { tabId: 7, fileKey: 'design' };
    const sample = (pageId, ...ids) => ({ ...origin, pageId, selection: ids.map(id => ({ id, name: id })) });
    const firstPage = sample('0:1', '10:3');
    host.emit({ channel: 'pi-chat', event: 'selection_changed', ...firstPage, lock: true });
    selectionChip.querySelector('[data-role="selection-continue"]').dispatchEvent(new FakeEvent('click'));
    const pickId = host.sent.at(-1).requestId;
    host.emit({ channel: 'pi-chat', event: 'canvas_pick_result', requestId: pickId, ok: true, samples: [
      firstPage, sample('0:2', '20:2', '20:1', '20:3', '20:4'),
    ] });
    host.emit({ channel: 'pi-chat', event: 'selection_changed', ...sample('0:2', '99:1') });

    const image = data => ({ kind: 'image', data, mimeType: 'image/png' });
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    assert.equal(draftApi.addExternalAttachments([
      image(png), image(png), { kind: 'file', name: 'notes.txt', data: 'dGV4dA==' },
    ]), 3);
    const clickSnapshot = () => selectionChip.querySelector('[data-role="selection-snapshot"]').dispatchEvent(new FakeEvent('click'));
    const reply = (requestId, images) => host.emit({ channel: 'pi-chat', event: 'selection_snapshot_result', requestId, ok: true, images });
    clickSnapshot();
    const first = host.sent.at(-1);
    assert.deepEqual(first.nodeIds, ['10:3', '20:2']);
    assert.equal(first.remainingImageSlots, 2);
    reply(first.requestId, [image(png), image(png)]);
    assert.equal(draftApi.getAttachments().length, 4);
    assert.equal(draftApi.getFileAttachments().length, 1);
    assert.match(status.textContent, /前 2 个图层.*最多 4 张.*外层画框/);

    const posted = host.sent.length;
    clickSnapshot();
    assert.equal(host.sent.length, posted);
    assert.match(status.textContent, /参考图已满 4 张/);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('the session switch notice expires without clearing a newer composer warning', () => {
  let nextId = 0;
  const pending = new Map();
  const { status, draftApi } = loadDraftScript({
    timers: {
      setTimeout(fn, delay) {
        assert.equal(delay, 2000);
        pending.set(++nextId, fn);
        return nextId;
      },
      clearTimeout(id) { pending.delete(id); },
    },
  });
  draftApi.setStatus('已切换历史会话');
  assert.equal(status.dataset.idle, 'false');
  assert.equal(pending.size, 1);
  pending.values().next().value();
  assert.equal(status.textContent, '');
  assert.equal(status.dataset.idle, 'true');
  draftApi.setStatus('已切换历史会话');
  draftApi.setStatus('操作失败', true);
  assert.equal(pending.size, 0);
  assert.equal(status.textContent, '操作失败');
  assert.equal(status.dataset.error, 'true');
});

test('pi-draft.js auto-grows textarea up to max height and shrinks back on clearDraft', () => {
  const { textarea, draftApi } = loadDraftScript();
  // Initial single-row compact height
  const initialHeight = parseInt(textarea.style.height, 10);
  assert.ok(initialHeight > 0 && initialHeight <= 40, `expected compact initial height, got ${textarea.style.height}`);

  textarea.value = 'line1\nline2\nline3';
  textarea.scrollHeight = 96;
  textarea.dispatchEvent(new FakeEvent('input'));
  assert.equal(textarea.style.height, '96px');
  assert.equal(textarea.style.overflowY, 'hidden');

  textarea.value = 'line\n'.repeat(20);
  textarea.scrollHeight = 320;
  textarea.dispatchEvent(new FakeEvent('input'));
  assert.equal(textarea.style.height, '168px');
  assert.equal(textarea.style.overflowY, 'auto');

  textarea.scrollHeight = 24;
  draftApi.clearDraft();
  assert.equal(parseInt(textarea.style.height, 10), initialHeight);
  assert.equal(textarea.style.overflowY, 'hidden');
});

test('SlashMenu exposes isOpen() reflecting menu visibility', async () => {
  const { SlashMenu } = await import('../dist/pi-panel/slash-menu.js');
  const doc = new FakeDocument();
  const input = doc.createElement('textarea');
  const list = doc.createElement('div');
  list.id = 'slash-test';
  list.hidden = true;
  const menu = new SlashMenu(input, list, { doc, onLoad: () => 'r1', onSelect: () => {} });
  assert.equal(menu.isOpen(), false);
  input.value = '/';
  input.setSelectionRange(1, 1);
  menu.refresh();
  assert.equal(menu.isOpen(), true);
  menu.close();
  assert.equal(menu.isOpen(), false);
});

test('Enter sends, Shift+Enter inserts newline, Ctrl/Meta+Enter sends, IME and slash guards block send', async () => {
  const env = setupPanelDom();
  const restore = installGlobalShim(env.doc);
  try {
    const { mountPiPanel } = await import('../dist/pi-panel/app.js');
    mountPiPanel({
      headerRoot: env.header,
      threadRoot: env.threadRoot,
      welcomeRoot: env.welcomeRoot,
      sendButton: env.sendBtn,
      stopButton: env.stopBtn,
      newSessionButton: env.newSessionBtn,
      attachButton: env.attachBtn,
      draftInput: env.draftInput,
      statusRoot: env.statusRoot,
      composerControls: env.composerControls,
      slashRoot: env.slashRoot,
      queueRoot: env.queueRoot,
      draftApi: env.draftApi,
      host: env.host,
      doc: env.doc,
    });

    const flush = () => new Promise(resolve => setImmediate(resolve));
    const sends = () => env.host.sent.filter(m => m.cmd === 'send');

    // Shift+Enter does NOT send or preventDefault
    env.draftInput.value = '第一行';
    const shiftEnter = new FakeEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true });
    env.draftInput.dispatchEvent(shiftEnter);
    assert.equal(shiftEnter.defaultPrevented, false);
    assert.equal(sends().length, 0);

    // IME composing Enter (isComposing or keyCode 229) NEVER sends
    const ime1 = new FakeEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true });
    env.draftInput.dispatchEvent(ime1);
    assert.equal(sends().length, 0);
    const ime2 = new FakeEvent('keydown', { key: 'Enter', keyCode: 229, cancelable: true });
    env.draftInput.dispatchEvent(ime2);
    assert.equal(sends().length, 0);

    // Slash menu open with zero matches still NEVER sends on Enter
    env.draftInput.value = '/zzzz-no-match';
    env.draftInput.setSelectionRange(14, 14);
    env.draftInput.dispatchEvent(new FakeEvent('input'));
    assert.equal(env.slashRoot.hidden, false);
    env.draftInput.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', cancelable: true }));
    await flush();
    assert.equal(sends().length, 0);

    // Slash menu open: Enter selects slash item instead of sending
    env.draftInput.value = '/com';
    env.draftInput.setSelectionRange(4, 4);
    env.draftInput.dispatchEvent(new FakeEvent('input'));
    assert.equal(env.slashRoot.hidden, false);
    const slashEnter = new FakeEvent('keydown', { key: 'Enter', cancelable: true });
    env.draftInput.dispatchEvent(slashEnter);
    assert.equal(sends().length, 0);
    assert.equal(env.slashRoot.hidden, true);
    assert.equal(env.draftInput.value, '/compact ');

    // Plain Enter sends
    env.draftInput.value = '你好 Pi';
    const plainEnter = new FakeEvent('keydown', { key: 'Enter', cancelable: true });
    env.draftInput.dispatchEvent(plainEnter);
    assert.equal(plainEnter.defaultPrevented, true);
    await flush();
    assert.equal(sends().length, 1);
    assert.equal(sends()[0].text, '你好 Pi');
    env.host.emit({ channel: 'pi-chat', event: 'send_result', requestId: sends()[0].requestId, ok: true, disposition: 'handled' });

    // Ctrl+Enter still sends
    env.draftInput.value = '继续';
    const ctrlEnter = new FakeEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true });
    env.draftInput.dispatchEvent(ctrlEnter);
    assert.equal(ctrlEnter.defaultPrevented, true);
    await flush();
    assert.equal(sends().length, 2);
    assert.equal(sends()[1].text, '继续');
    env.host.emit({ channel: 'pi-chat', event: 'send_result', requestId: sends()[1].requestId, ok: true, disposition: 'handled' });

    // Meta+Enter also sends
    env.draftInput.value = '再继续';
    const metaEnter = new FakeEvent('keydown', { key: 'Enter', metaKey: true, cancelable: true });
    env.draftInput.dispatchEvent(metaEnter);
    assert.equal(metaEnter.defaultPrevented, true);
    await flush();
    assert.equal(sends().length, 3);
    assert.equal(sends()[2].text, '再继续');
  } finally {
    restore();
  }
});

test('ArrowUp recalls last sent prompt only when draft is empty and resets on new session/workspace', async () => {
  const env = setupPanelDom();
  const restore = installGlobalShim(env.doc);
  try {
    const { mountPiPanel } = await import('../dist/pi-panel/app.js');
    mountPiPanel({
      headerRoot: env.header,
      threadRoot: env.threadRoot,
      welcomeRoot: env.welcomeRoot,
      sendButton: env.sendBtn,
      stopButton: env.stopBtn,
      newSessionButton: env.newSessionBtn,
      attachButton: env.attachBtn,
      draftInput: env.draftInput,
      statusRoot: env.statusRoot,
      composerControls: env.composerControls,
      slashRoot: env.slashRoot,
      queueRoot: env.queueRoot,
      draftApi: env.draftApi,
      host: env.host,
      doc: env.doc,
    });

    // Empty history does nothing
    const emptyUp = new FakeEvent('keydown', { key: 'ArrowUp', cancelable: true });
    env.draftInput.dispatchEvent(emptyUp);
    assert.equal(emptyUp.defaultPrevented, false);
    assert.equal(env.draftInput.value, '');

    // Send a prompt
    env.draftInput.value = '生成一张水墨山河图';
    env.draftInput.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', cancelable: true }));
    await new Promise(resolve => setImmediate(resolve));
    const req = env.host.sent.find(m => m.cmd === 'send');
    env.host.emit({ channel: 'pi-chat', event: 'send_result', requestId: req.requestId, ok: true, disposition: 'handled' });
    assert.equal(env.draftInput.value, '');

    // Empty draft + ArrowUp recalls it
    const recall = new FakeEvent('keydown', { key: 'ArrowUp', cancelable: true });
    env.draftInput.dispatchEvent(recall);
    assert.equal(recall.defaultPrevented, true);
    assert.equal(env.draftInput.value, '生成一张水墨山河图');

    // Non-empty draft lets ArrowUp move cursor normally
    const moveCursor = new FakeEvent('keydown', { key: 'ArrowUp', cancelable: true });
    env.draftInput.dispatchEvent(moveCursor);
    assert.equal(moveCursor.defaultPrevented, false);

    // New session clears history
    env.draftInput.value = '';
    env.host.emit({ channel: 'pi-chat', event: 'new_session_result', requestId: 'n1', ok: true, cancelled: false });
    const afterNew = new FakeEvent('keydown', { key: 'ArrowUp', cancelable: true });
    env.draftInput.dispatchEvent(afterNew);
    assert.equal(afterNew.defaultPrevented, false);
    assert.equal(env.draftInput.value, '');

    // Hydrated session seeds history from user messages
    env.host.emit({
      channel: 'pi-chat',
      event: 'session_hydrated',
      sessionId: 's1',
      messages: [
        { role: 'user', turnId: 1, text: '历史问题一', images: [] },
        { role: 'assistant', turnId: 1, messageId: 1, text: '回答一' },
        { role: 'user', turnId: 2, text: '历史问题二', images: [] },
      ],
    });
    const hydratedRecall = new FakeEvent('keydown', { key: 'ArrowUp', cancelable: true });
    env.draftInput.dispatchEvent(hydratedRecall);
    assert.equal(env.draftInput.value, '历史问题二');

    // Workspace switch clears history
    env.draftInput.value = '';
    env.host.emit({ channel: 'pi-chat', event: 'workspace_result', requestId: null, ok: true, cancelled: false });
    const afterWorkspace = new FakeEvent('keydown', { key: 'ArrowUp', cancelable: true });
    env.draftInput.dispatchEvent(afterWorkspace);
    assert.equal(afterWorkspace.defaultPrevented, false);
    assert.equal(env.draftInput.value, '');
  } finally {
    restore();
  }
});

test('attachment menu offers file upload and only enables canvas picking on an editable tab', async () => {
  const env = setupPanelDom();
  const restore = installGlobalShim(env.doc);
  try {
    const { mountPiPanel } = await import('../dist/pi-panel/app.js');
    mountPiPanel({
      headerRoot: env.header,
      threadRoot: env.threadRoot,
      welcomeRoot: env.welcomeRoot,
      sendButton: env.sendBtn,
      stopButton: env.stopBtn,
      newSessionButton: env.newSessionBtn,
      attachButton: env.attachBtn,
      draftInput: env.draftInput,
      statusRoot: env.statusRoot,
      composerControls: env.composerControls,
      slashRoot: env.slashRoot,
      queueRoot: env.queueRoot,
      draftApi: env.draftApi,
      host: env.host,
      doc: env.doc,
    });

    const picks = () => env.host.sent.filter(m => m.cmd === 'pick_attachments');
    const openMenu = () => env.attachBtn.dispatchEvent(new FakeEvent('click'));

    openMenu();
    assert.equal(picks().length, 0);
    const menu = env.attachBtn.parentElement.querySelector('.pi-attach-menu');
    assert.equal(menu.hidden, false);
    const [upload, canvas] = menu.children;
    assert.equal(upload.textContent, '上传图片或文档…');
    assert.equal(canvas.textContent, '从画布选择');
    assert.equal(canvas.disabled, true);
    env.host.emit({ channel: 'pi-chat', event: 'selection_changed', tabId: 3, fileKey: 'design', pageId: '0:1', selection: [] });
    assert.equal(canvas.disabled, false);
    upload.dispatchEvent(new FakeEvent('click'));
    assert.equal(picks().length, 1);
    env.host.emit({
      channel: 'pi-chat',
      event: 'pick_attachments_result',
      requestId: picks()[0].requestId,
      items: [],
      error: null,
      cancelled: true,
    });
    assert.equal(env.externalAdded.length, 0);
    assert.equal(env.statusHistory.some(s => s.isError), false);

    openMenu();
    upload.dispatchEvent(new FakeEvent('click'));
    assert.equal(picks().length, 2);
    env.host.emit({
      channel: 'pi-chat',
      event: 'pick_attachments_result',
      requestId: picks()[1].requestId,
      items: [{ kind: 'file', name: 'plan.xlsx', size: 128, data: 'UEs=' }],
      error: '不支持的文件格式：bad.exe',
      cancelled: false,
    });
    assert.equal(env.externalAdded.length, 1);
    assert.equal(env.externalAdded[0].name, 'plan.xlsx');
    assert.ok(env.statusHistory.some(s => s.isError && s.text.includes('bad.exe')));
  } finally {
    restore();
  }
});

test('welcome state displays workspace name and 3 fill-only cards, hiding once messages exist', async () => {
  const env = setupPanelDom();
  const restore = installGlobalShim(env.doc);
  try {
    const { mountPiPanel } = await import('../dist/pi-panel/app.js');
    mountPiPanel({
      headerRoot: env.header,
      threadRoot: env.threadRoot,
      welcomeRoot: env.welcomeRoot,
      sendButton: env.sendBtn,
      stopButton: env.stopBtn,
      newSessionButton: env.newSessionBtn,
      attachButton: env.attachBtn,
      draftInput: env.draftInput,
      statusRoot: env.statusRoot,
      composerControls: env.composerControls,
      slashRoot: env.slashRoot,
      queueRoot: env.queueRoot,
      draftApi: env.draftApi,
      host: env.host,
      doc: env.doc,
    });

    assert.equal(env.welcomeRoot.hidden, false);
    const cards = env.welcomeRoot.querySelectorAll('.pi-welcome-card');
    assert.equal(cards.length, 3);
    assert.match(cards[0].textContentAll, /原生生图/);
    assert.match(cards[1].textContentAll, /Figma 选区/);
    assert.match(cards[2].textContentAll, /附件文档/);

    // Workspace sync updates label
    env.host.emit({
      channel: 'pi-chat',
      event: 'workspaces',
      entries: [{ key: 'w1', name: '星海项目', path: 'E:\\Projects\\StarSea', current: true }],
    });
    assert.match(env.welcomeRoot.textContentAll, /星海项目/);

    // Clicking a card ONLY fills draft and focuses, never sends
    cards[1].dispatchEvent(new FakeEvent('click'));
    assert.ok(env.draftInput.value.length > 0);
    assert.equal(env.draftInput.focused, true);
    assert.equal(env.host.sent.filter(m => m.cmd === 'send').length, 0);

    // Sending hides welcome
    env.draftInput.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', cancelable: true }));
    await new Promise(resolve => setImmediate(resolve));
    const req = env.host.sent.find(m => m.cmd === 'send');
    env.host.emit({ channel: 'pi-chat', event: 'send_result', requestId: req.requestId, ok: true, disposition: 'handled' });
    assert.equal(env.welcomeRoot.hidden, true);

    // New session shows welcome again
    env.host.emit({ channel: 'pi-chat', event: 'new_session_result', requestId: 'ns1', ok: true, cancelled: false });
    assert.equal(env.welcomeRoot.hidden, false);

    // Hydrated non-empty session hides welcome
    env.host.emit({
      channel: 'pi-chat',
      event: 'session_hydrated',
      sessionId: 's2',
      messages: [{ role: 'user', turnId: 1, text: 'hi', images: [] }],
    });
    assert.equal(env.welcomeRoot.hidden, true);
  } finally {
    restore();
  }
});

test('pi-draft.js image thumbnail invokes previewer on click and uses compact corner SVG remove button', () => {
  const { attachmentList, draftApi } = loadDraftScript();
  const previews = [];
  draftApi._setImagePreviewer(info => previews.push(info));

  const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  const added = draftApi.addExternalAttachments([
    { kind: 'image', mimeType: 'image/png', data: pngBase64 },
  ]);
  assert.equal(added, 1);

  const thumb = attachmentList.querySelector('li.pi-image-thumb');
  assert.ok(thumb, 'image attachment should render .pi-image-thumb');
  const img = thumb.querySelector('img');
  const removeBtn = thumb.querySelector('button.pi-image-thumb-remove');
  assert.ok(img && removeBtn);
  assert.equal(img.title, '点击查看大图');
  assert.equal(removeBtn.textContent, '');
  assert.equal(removeBtn.getAttribute('aria-label'), '移除参考图');
  assert.equal(removeBtn.getAttribute('title'), '移除参考图');
  assert.ok(removeBtn.querySelector('svg'), 'corner remove button should render SVG icon');

  img.dispatchEvent(new FakeEvent('click'));
  assert.equal(previews.length, 1);
  assert.equal(previews[0].mimeType, 'image/png');
  assert.equal(previews[0].base64, pngBase64);
  assert.match(previews[0].url, /^blob:fake-/);

  removeBtn.dispatchEvent(new FakeEvent('click'));
  assert.equal(attachmentList.children.length, 0);
  assert.equal(previews.length, 1, 'clicking remove must not trigger image preview');
});

test('streamlined composer bar mounts context ring inside composer toolbar with no separate bottom footer strip', async () => {
  const env = setupPanelDom();
  const composerStatus = env.doc.createElement('div');
  composerStatus.className = 'pi-composer-status';
  composerStatus.setAttribute('data-role', 'composer-status');
  env.doc.body.append(composerStatus);

  const restore = installGlobalShim(env.doc);
  try {
    const { mountPiPanel } = await import('../dist/pi-panel/app.js');
    mountPiPanel({
      headerRoot: env.header,
      threadRoot: env.threadRoot,
      welcomeRoot: env.welcomeRoot,
      sendButton: env.sendBtn,
      stopButton: env.stopBtn,
      newSessionButton: env.newSessionBtn,
      attachButton: env.attachBtn,
      draftInput: env.draftInput,
      statusRoot: env.statusRoot,
      composerControls: env.composerControls,
      composerStatus,
      slashRoot: env.slashRoot,
      queueRoot: env.queueRoot,
      draftApi: env.draftApi,
      host: env.host,
      doc: env.doc,
    });

    // No separate bottom status footer inside statusRoot
    assert.equal(env.statusRoot.querySelector('[data-role="status-footer"]'), null);
    // Model, thinking, and workspace triggers live in composerControls
    assert.ok(env.composerControls.querySelector('[data-role="model-trigger"]'));
    assert.ok(env.composerControls.querySelector('[data-role="thinking-trigger"]'));
    assert.ok(env.composerControls.querySelector('[data-role="workspace-btn"]'));

    // Context ring sits inside composerStatus (toolbar right side) with SVG icon and no text clutter
    const ringBtn = composerStatus.querySelector('[data-role="context-summary"]');
    assert.ok(ringBtn, 'context ring button should mount inside composerStatus');
    assert.ok(ringBtn.querySelector('svg.pi-context-ring'), 'context ring should render SVG');
    assert.equal(ringBtn.textContent, '');

    env.host.emit({
      channel: 'pi-chat',
      event: 'session_status',
      status: {
        model: { provider: 'openai', id: 'gpt-5', contextWindow: 200000 },
        thinkingLevel: 'medium',
        stats: { contextUsage: { percent: 13.8, contextWindow: 200000 } },
        usage: {
          available: true,
          providerId: 'openai',
          windows: [
            { kind: 'hourly', windowMinutes: 300, remainingPercent: 92, usedPercent: 8 },
            { kind: 'weekly', remainingPercent: 90, usedPercent: 10 },
          ],
        },
      },
    });

    assert.equal(
      ringBtn.getAttribute('title'),
      '上下文 13.8% / 200k · 5 小时剩 92% · 7 天剩 90%',
    );

    const detailsPopover = env.statusRoot.querySelector('[data-role="details-popover"]');
    assert.equal(detailsPopover.hidden, true);
    ringBtn.dispatchEvent(new FakeEvent('click'));
    assert.equal(detailsPopover.hidden, false);

    // Verify dist/pi-draft.html places .pi-status-bar inside .pi-composer with no separate footer after .pi-composer
    const html = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-draft.html'), 'utf8');
    assert.match(html, /<section class="pi-composer"[\s\S]*?<section class="pi-status-bar"[\s\S]*?<div class="pi-composer-box"[\s\S]*?<div class="pi-composer-tray" data-role="composer-tray"[\s\S]*?<div class="pi-composer-status" data-role="composer-status">/);
    assert.match(html, /<div class="pi-drop-overlay" data-role="drop-overlay" hidden>/);
    assert.doesNotMatch(html, /<\/section>\s*<section class="pi-status-bar"/);
  } finally {
    restore();
  }
});

test('full-panel drag and drop toggles drop overlay and attaches dropped files anywhere in document', () => {
  const { doc, box, dropOverlay, attachmentList } = loadDraftScript({ withDropOverlay: true });
  assert.equal(dropOverlay.hidden, true);

  const dragEnter = new FakeEvent('dragenter', {
    cancelable: true,
    dataTransfer: { types: ['Files'] },
  });
  doc.dispatchEvent(dragEnter);
  assert.equal(dragEnter.defaultPrevented, true);
  assert.equal(dropOverlay.hidden, false);
  assert.equal(box.dataset.dragOver, 'true');

  const dragOver = new FakeEvent('dragover', {
    cancelable: true,
    dataTransfer: { types: ['Files'], dropEffect: '' },
  });
  doc.dispatchEvent(dragOver);
  assert.equal(dragOver.dataTransfer.dropEffect, 'copy');
  assert.equal(dropOverlay.hidden, false);

  const dragLeave = new FakeEvent('dragleave', {
    dataTransfer: { types: ['Files'] },
  });
  doc.dispatchEvent(dragLeave);
  assert.equal(dropOverlay.hidden, true);
  assert.equal(box.dataset.dragOver, 'false');

  // Re-enter and drop a markdown file on document
  doc.dispatchEvent(new FakeEvent('dragenter', { cancelable: true, dataTransfer: { types: ['Files'] } }));
  assert.equal(dropOverlay.hidden, false);
  const dropEvent = new FakeEvent('drop', {
    cancelable: true,
    dataTransfer: {
      types: ['Files'],
      files: [{ name: 'notes.md', size: 64, type: 'text/markdown' }],
    },
  });
  doc.dispatchEvent(dropEvent);
  assert.equal(dropEvent.defaultPrevented, true);
  assert.equal(dropOverlay.hidden, true);
  assert.equal(box.dataset.dragOver, 'false');
  assert.equal(attachmentList.children.length, 1);
  assert.equal(attachmentList.querySelector('.pi-file-name')?.textContent, 'notes.md');
});

test('sendButton uses distinct queue icon when busy and returns to send icon when idle', async () => {
  const env = setupPanelDom();
  const restore = installGlobalShim(env.doc);
  try {
    const { mountPiPanel } = await import('../dist/pi-panel/app.js');
    mountPiPanel({
      headerRoot: env.header,
      threadRoot: env.threadRoot,
      welcomeRoot: env.welcomeRoot,
      sendButton: env.sendBtn,
      stopButton: env.stopBtn,
      newSessionButton: env.newSessionBtn,
      attachButton: env.attachBtn,
      draftInput: env.draftInput,
      statusRoot: env.statusRoot,
      composerControls: env.composerControls,
      slashRoot: env.slashRoot,
      queueRoot: env.queueRoot,
      draftApi: env.draftApi,
      host: env.host,
      doc: env.doc,
    });

    assert.equal(env.sendBtn.dataset.mode, 'send');
    assert.equal(env.sendBtn.querySelector('svg.pi-queue-icon'), null);

    env.host.emit({ channel: 'pi-chat', event: 'state', busy: true, sending: false, stopping: false, resetting: false });
    assert.equal(env.sendBtn.dataset.mode, 'queue');
    assert.ok(env.sendBtn.querySelector('svg.pi-queue-icon'), 'queue mode should render distinct queue SVG icon');

    env.host.emit({ channel: 'pi-chat', event: 'state', busy: false, sending: false, stopping: false, resetting: false });
    assert.equal(env.sendBtn.dataset.mode, 'send');
    assert.equal(env.sendBtn.querySelector('svg.pi-queue-icon'), null);
  } finally {
    restore();
  }
});

test('context-aware WelcomeView adapts to Figma selection and renders up to 2 recent sessions', async () => {
  const env = setupPanelDom();
  const restore = installGlobalShim(env.doc);
  try {
    const { mountPiPanel } = await import('../dist/pi-panel/app.js');
    mountPiPanel({
      headerRoot: env.header,
      threadRoot: env.threadRoot,
      welcomeRoot: env.welcomeRoot,
      sendButton: env.sendBtn,
      stopButton: env.stopBtn,
      newSessionButton: env.newSessionBtn,
      attachButton: env.attachBtn,
      draftInput: env.draftInput,
      statusRoot: env.statusRoot,
      composerControls: env.composerControls,
      slashRoot: env.slashRoot,
      queueRoot: env.queueRoot,
      draftApi: env.draftApi,
      host: env.host,
      doc: env.doc,
    });

    // Lazily requests list_sessions on initial ready when empty
    assert.equal(env.host.sent.filter(m => m.cmd === 'list_sessions').length, 1);

    // Single selection updates selection quick card title and prompt
    env.host.emit({
      channel: 'pi-chat',
      event: 'selection_changed',
      selectionCount: 1,
      selection: [{ id: '1:2', name: 'Hero Banner', type: 'FRAME' }],
    });
    const cards = env.welcomeRoot.querySelectorAll('.pi-welcome-card');
    assert.equal(cards[1].querySelector('.pi-welcome-card-title')?.textContent, '检查或修改「Hero Banner」');
    cards[1].dispatchEvent(new FakeEvent('click'));
    assert.match(env.draftInput.value, /Hero Banner/);

    // Multi-selection updates title with count
    env.host.emit({
      channel: 'pi-chat',
      event: 'selection_changed',
      selectionCount: 3,
      selection: [
        { id: '1:2', name: 'Card A', type: 'FRAME' },
        { id: '1:3', name: 'Card B', type: 'FRAME' },
        { id: '1:4', name: 'Card C', type: 'FRAME' },
      ],
    });
    assert.equal(cards[1].querySelector('.pi-welcome-card-title')?.textContent, '检查或修改选中的 3 个图层');

    // Empty selection restores default title
    env.host.emit({ channel: 'pi-chat', event: 'selection_changed', selectionCount: 0, selection: [] });
    assert.equal(cards[1].querySelector('.pi-welcome-card-title')?.textContent, '检查或修改当前 Figma 选区');

    // Recent sessions list renders up to 2 non-current sessions and switches on click
    env.host.emit({
      channel: 'pi-chat',
      event: 'sessions_list',
      ok: true,
      sessions: [
        { key: 'cur', id: 'cur', name: '当前会话', isCurrent: true },
        { key: 'old-1', id: 'old-1', name: '登录页视觉优化', isCurrent: false },
        { key: 'old-2', id: 'old-2', name: '图标规范整理', isCurrent: false },
        { key: 'old-3', id: 'old-3', name: '多余的第三条', isCurrent: false },
      ],
    });
    const recent = env.welcomeRoot.querySelector('.pi-welcome-recent');
    assert.equal(recent.hidden, false);
    assert.equal(recent.querySelector('.pi-welcome-recent-label')?.textContent, '最近会话');
    const recentItems = recent.querySelectorAll('.pi-welcome-recent-item');
    assert.equal(recentItems.length, 2);
    assert.equal(recentItems[0].textContent, '登录页视觉优化');
    assert.equal(recentItems[1].textContent, '图标规范整理');

    recentItems[0].dispatchEvent(new FakeEvent('click'));
    const switchCmd = env.host.sent.find(m => m.cmd === 'switch_session');
    assert.ok(switchCmd);
    assert.equal(switchCmd.key, 'old-1');
  } finally {
    restore();
  }
});
