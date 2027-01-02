import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const piDraftJsPath = path.join(repoRoot, 'dist', 'pi-draft.js');

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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
      left: '',
      top: '',
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
    };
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
    if (idx < 0) {
      this.append(node);
    } else {
      node.parentElement = this;
      this.children.splice(idx, 0, node);
    }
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
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  getBoundingClientRect() { return { width: 160, height: 120, left: 0, top: 0 }; }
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
    while (cur) {
      if (cur.nodeType === 1 && cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(event) {
    event.target = event.target || this;
    let cur = this;
    while (cur) {
      event.currentTarget = cur;
      for (const fn of [...(cur.listeners.get(event.type) || [])]) fn(event);
      if (event._stopped || !event.bubbles) break;
      cur = cur.parentElement;
    }
    return !event.defaultPrevented;
  }
  focus() { this.focused = true; }
  blur() { this.focused = false; }
  setSelectionRange() {}
  scrollTo() {}
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = init.bubbles ?? false;
    this.cancelable = init.cancelable ?? false;
    this.defaultPrevented = false;
    this._stopped = false;
    this.isTrusted = init.isTrusted ?? true;
    this.button = init.button ?? 0;
    this.buttons = init.buttons ?? 1;
    this.pointerId = init.pointerId ?? 1;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.key = init.key ?? '';
    this.shiftKey = init.shiftKey ?? false;
    this.ctrlKey = init.ctrlKey ?? false;
    this.metaKey = init.metaKey ?? false;
    this.altKey = init.altKey ?? false;
  }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this._stopped = true; }
}

function createFakeDoc() {
  const doc = {
    hidden: false,
    listeners: new Map(),
    body: null,
    createElement(tag) { return new FakeElement(tag, doc); },
    createElementNS(_ns, tag) { return new FakeElement(tag, doc); },
    createTextNode(text) {
      const node = new FakeElement('#text', doc, 3);
      node.textContent = String(text);
      return node;
    },
    addEventListener(type, fn) {
      if (!doc.listeners.has(type)) doc.listeners.set(type, []);
      doc.listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(doc.listeners.get(event.type) || [])]) fn(event);
    },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
  };
  doc.body = new FakeElement('body', doc);
  return doc;
}

function installGlobals(doc) {
  let blobSeq = 0;
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    Event: globalThis.Event,
    URL: globalThis.URL,
    matchMedia: globalThis.matchMedia,
  };
  globalThis.document = doc;
  globalThis.Event = FakeEvent;
  globalThis.URL = {
    createObjectURL: () => `blob:fake-${++blobSeq}`,
    revokeObjectURL: () => {},
  };
  globalThis.window = {
    innerWidth: 320,
    innerHeight: 680,
    addEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  return {
    restore() {
      globalThis.document = saved.document;
      globalThis.window = saved.window;
      globalThis.Event = saved.Event;
      globalThis.URL = saved.URL;
      globalThis.matchMedia = saved.matchMedia;
    },
  };
}

function loadRealDraftApi(doc) {
  const composer = doc.createElement('section');
  composer.className = 'pi-composer';
  const statusEl = doc.createElement('p');
  statusEl.setAttribute('role', 'status');
  statusEl.dataset.idle = 'true';
  statusEl.textContent = '就绪';
  const composerBox = doc.createElement('div');
  composerBox.className = 'pi-composer-box';
  const attachList = doc.createElement('ul');
  attachList.setAttribute('aria-label', '参考图附件');
  const draftInput = doc.createElement('textarea');
  draftInput.setAttribute('aria-label', 'Pi 草稿');
  const toolbar = doc.createElement('div');
  toolbar.className = 'pi-composer-toolbar';
  const sendButton = doc.createElement('button');
  sendButton.className = 'pi-send';
  const stopButton = doc.createElement('button');
  stopButton.className = 'pi-stop';
  toolbar.append(sendButton, stopButton);
  composerBox.append(attachList, draftInput, toolbar);
  const queueRoot = doc.createElement('section');
  queueRoot.className = 'pi-queue';
  queueRoot.hidden = true;
  composer.append(queueRoot, statusEl, composerBox);
  doc.body.append(composer);

  const code = fs.readFileSync(piDraftJsPath, 'utf8');
  const win = {
    innerWidth: 320,
    innerHeight: 680,
    addEventListener() {},
  };
  let blobSeq = 0;
  const ctx = vm.createContext({
    document: doc,
    window: win,
    URL: {
      createObjectURL: () => `blob:draft-${++blobSeq}`,
      revokeObjectURL: () => {},
    },
    Blob,
    atob,
    btoa,
    console,
    setTimeout,
    clearTimeout,
    Event: FakeEvent,
  });
  vm.runInContext(code, ctx, { filename: 'pi-draft.js' });
  return {
    composer,
    composerBox,
    attachList,
    statusEl,
    draftInput,
    sendButton,
    stopButton,
    queueRoot,
    draftApi: win.MyFigmaPiDraft,
  };
}

function createPanelHarness(doc, { useRealDraft = true } = {}) {
  const headerRoot = doc.createElement('header');
  headerRoot.className = 'pi-header';
  const threadRoot = doc.createElement('section');
  threadRoot.className = 'aui-thread-root';
  const viewport = doc.createElement('div');
  viewport.className = 'aui-thread-viewport';
  const scrollBtn = doc.createElement('button');
  scrollBtn.className = 'aui-thread-scroll-to-bottom';
  threadRoot.append(viewport, scrollBtn);
  doc.body.append(headerRoot, threadRoot);

  const draft = loadRealDraftApi(doc);
  assert.ok(useRealDraft);

  const listeners = [];
  const sent = [];
  const host = {
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    postMessage(raw) { sent.push(JSON.parse(raw)); },
  };
  const emit = data => {
    for (const fn of listeners) fn({ data: { channel: 'pi-chat', ...data } });
  };
  return { ...draft, headerRoot, threadRoot, viewport, host, sent, emit };
}

test('image card overlay button triggers continue edit without breaking click, drag, or context menu', async () => {
  const doc = createFakeDoc();
  const env = installGlobals(doc);
  try {
    const { ImageCardController } = await import(`../dist/pi-panel/image-card.js?t=${Date.now()}-card`);
    const container = doc.createElement('div');
    doc.body.append(container);
    const previews = [];
    const contextCalls = [];
    const continueCalls = [];
    const posted = [];
    const controller = new ImageCardController({
      host: { postMessage: raw => posted.push(JSON.parse(raw)) },
      doc,
      onPreview: (src, alt, meta) => previews.push({ src, alt, meta }),
      onContextMenu: (event, info) => contextCalls.push({ event, info }),
      onContinueEdit: imageId => continueCalls.push(imageId),
    });

    const card = controller.renderCard(container, {
      imageId: 7,
      width: 512,
      height: 512,
      mimeType: 'image/png',
      data: TINY_PNG_B64,
      original: { available: true, width: 1024, height: 1024, path: 'artwork/cat.png', threadId: 't-7', threadTurn: 2 },
    });
    assert.ok(card);

    const overlayBtn = card.querySelector('.pi-image-card-overlay-btn');
    assert.ok(overlayBtn, 'card must render subtle overlay continue-edit button');
    assert.equal(overlayBtn.textContent, '继续改');
    assert.equal(overlayBtn.getAttribute('aria-label'), '基于此图继续改');
    assert.equal(overlayBtn.getAttribute('title'), '基于此图继续改');

    // Overlay button stops propagation and does not start drag or open preview
    const downOverlay = new FakeEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 });
    overlayBtn.dispatchEvent(downOverlay);
    assert.equal(downOverlay._stopped, true);
    const clickOverlay = new FakeEvent('click', { bubbles: true, isTrusted: true });
    overlayBtn.dispatchEvent(clickOverlay);
    assert.equal(clickOverlay._stopped, true);
    assert.deepEqual(continueCalls, [7]);
    assert.equal(previews.length, 0);
    assert.equal(posted.filter(m => m.cmd === 'start_generated_image_drag').length, 0);

    // Bottom primary action bar exposes trusted-click buttons
    const actionsBar = card.querySelector('.pi-image-card-actions');
    assert.ok(actionsBar, 'card must render bottom .pi-image-card-actions bar');
    const actionBtns = actionsBar.querySelectorAll('.pi-image-card-action-btn');
    assert.deepEqual(actionBtns.map(b => b.textContent), ['插入画布', '复制', '继续改', '保存']);
    assert.equal(actionBtns[0].classList.contains('pi-image-card-action-primary'), true);

    // Untrusted click on primary action does nothing
    actionBtns[0].dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: false }));
    assert.equal(posted.filter(m => m.cmd === 'propose_generated_insert').length, 0);

    // Trusted clicks dispatch expected actions
    actionBtns[0].dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    assert.equal(posted.filter(m => m.cmd === 'propose_generated_insert').length, 1);
    controller.resetInteractionState();

    actionBtns[1].dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    assert.equal(posted.filter(m => m.cmd === 'copy_generated_image').length, 1);

    actionBtns[2].dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    assert.deepEqual(continueCalls, [7, 7]);

    actionBtns[3].dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    assert.equal(posted.filter(m => m.cmd === 'save_generated_image').length, 1);

    // Card without original omits 保存 button
    const noOrigCard = controller.renderCard(container, {
      imageId: 8,
      width: 256,
      height: 256,
      mimeType: 'image/png',
      data: TINY_PNG_B64,
    });
    assert.deepEqual(
      noOrigCard.querySelectorAll('.pi-image-card-action-btn').map(b => b.textContent),
      ['插入画布', '复制', '继续改'],
    );

    // Left-click preview still opens lightbox
    const previewBtn = card.querySelector('.pi-image-card-preview-btn');
    previewBtn.dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    assert.equal(previews.length, 1);

    // Drag >= 6px still sends start_generated_image_drag and suppresses click
    previewBtn.dispatchEvent(new FakeEvent('pointerdown', { bubbles: true, isTrusted: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 }));
    previewBtn.dispatchEvent(new FakeEvent('pointermove', { bubbles: true, isTrusted: true, buttons: 1, pointerId: 1, clientX: 25, clientY: 10 }));
    previewBtn.dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    assert.equal(posted.filter(m => m.cmd === 'start_generated_image_drag').length, 1);
    assert.equal(previews.length, 1);

    // Right-click context menu still fires
    card.dispatchEvent(new FakeEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }));
    assert.equal(contextCalls.length, 1);
    assert.equal(contextCalls[0].info.imageId, 7);
  } finally {
    env.restore();
  }
});

test('continue-edit flow attaches image, binds thread, sends metadata, and unbinds cleanly', async () => {
  const doc = createFakeDoc();
  const env = installGlobals(doc);
  try {
    const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-cont`);
    const p = createPanelHarness(doc);
    mountPiPanel({
      headerRoot: p.headerRoot,
      threadRoot: p.threadRoot,
      sendButton: p.sendButton,
      stopButton: p.stopButton,
      draftInput: p.draftInput,
      queueRoot: p.queueRoot,
      draftApi: p.draftApi,
      host: p.host,
      doc,
    });

    try {

    p.emit({
      event: 'generated_image',
      turnId: 1,
      messageId: 10,
      imageId: 11,
      width: 512,
      height: 512,
      mimeType: 'image/png',
      data: TINY_PNG_B64,
      original: { available: true, width: 1024, height: 1024, path: 'artwork/hero.png', threadId: 'thread-11', threadTurn: 1 },
    });

    // Context menu includes 「插入画布」 and 「基于此图继续改」 plus existing items
    const card = p.viewport.querySelector('.pi-image-card');
    card.dispatchEvent(new FakeEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    const menuItems = doc.body.querySelectorAll('.pi-context-menu-item').map(el => el.textContent);
    assert.deepEqual(menuItems, ['插入画布', '基于此图继续改', '复制图片', '查看大图', '保存原图']);

    // Click 「基于此图继续改」 context menu item -> sends prepare_continue_edit
    doc.body.querySelectorAll('.pi-context-menu-item')[1].dispatchEvent(new FakeEvent('click', { isTrusted: true }));
    const prep1 = p.sent.findLast(m => m.cmd === 'prepare_continue_edit');
    assert.ok(prep1);
    assert.equal(prep1.imageId, 11);

    // Host responds with lossless original + thread info
    p.emit({
      event: 'continue_edit_prepared',
      requestId: prep1.requestId,
      imageId: 11,
      ok: true,
      image: { mimeType: 'image/png', data: TINY_PNG_B64 },
      sourcePath: 'artwork/hero.png',
      threadId: 'thread-11',
      threadTurn: 1,
      usedPreview: false,
    });
    assert.equal(p.draftApi.getAttachments().length, 1);
    assert.ok(p.draftApi.getAttachments()[0].continueEditId);
    assert.equal(p.draftInput.focused, true);
    const chip = p.composer.querySelector('.pi-thread-chip');
    const chipText = () => chip.querySelector('.pi-thread-chip-text').textContent;
    assert.ok(chip && !chip.hidden, 'thread binding hint chip must be visible');
    assert.match(chipText(), /已绑定生图线程/);

    // Submit sends imageThread* and clears binding after send_result ok
    p.draftInput.value = '把光线调柔和一点';
    p.draftInput.dispatchEvent(new FakeEvent('input'));
    p.sendButton.dispatchEvent(new FakeEvent('click'));
    await new Promise(r => setTimeout(r, 10));
    const send1 = p.sent.findLast(m => m.cmd === 'send');
    assert.equal(send1.imageThreadId, 'thread-11');
    assert.equal(send1.imageThreadPath, 'artwork/hero.png');
    assert.equal(send1.imageThreadTurn, 1);

    p.emit({ event: 'send_result', requestId: send1.requestId, ok: true, disposition: 'started' });
    p.emit({ event: 'agent_settled', aborted: false });
    assert.equal(chip.hidden, true, 'chip must clear after successful send');
    assert.equal(p.draftApi.getAttachments().length, 0);

    // Next unrelated send must NOT leak imageThreadId
    p.draftInput.value = '全新画一张山景';
    p.draftInput.dispatchEvent(new FakeEvent('input'));
    p.sendButton.dispatchEvent(new FakeEvent('click'));
    await new Promise(r => setTimeout(r, 10));
    const send2 = p.sent.findLast(m => m.cmd === 'send');
    assert.equal(send2.imageThreadId, undefined);
    p.emit({ event: 'send_result', requestId: send2.requestId, ok: true, disposition: 'started' });
    p.emit({ event: 'agent_settled', aborted: false });

    // Helper to trigger prepare + response quickly
    const bindThread = ({ threadId = 'thread-11', usedPreview = false, note } = {}) => {
      card.querySelector('.pi-image-card-overlay-btn').dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
      const req = p.sent.findLast(m => m.cmd === 'prepare_continue_edit');
      p.emit({
        event: 'continue_edit_prepared',
        requestId: req.requestId,
        imageId: 11,
        ok: true,
        image: { mimeType: 'image/png', data: TINY_PNG_B64 },
        sourcePath: 'artwork/hero.png',
        ...(threadId ? { threadId, threadTurn: 2 } : {}),
        usedPreview,
        ...(note ? { note } : {}),
      });
    };

    // Removing the linked reference image clears pending thread binding
    bindThread({ threadId: 'thread-remove' });
    assert.equal(chip.hidden, false);
    const removeAttBtn = p.attachList.querySelector('button');
    assert.ok(removeAttBtn);
    removeAttBtn.dispatchEvent(new FakeEvent('click'));
    assert.equal(chip.hidden, true, 'removing linked attachment must clear thread binding');

    // Preview fallback displays warning note
    bindThread({ threadId: 'thread-preview', usedPreview: true, note: '原图已不可访问，已改用聊天预览图作为参考图' });
    assert.equal(chip.hidden, false);
    assert.match(chipText(), /预览/);
    assert.equal(p.statusEl.textContent, '原图已不可访问，已改用聊天预览图作为参考图');

    // Clicking unbind button on chip clears binding while keeping reference image
    const unbindBtn = chip.querySelector('.pi-thread-chip-clear');
    assert.ok(unbindBtn);
    unbindBtn.dispatchEvent(new FakeEvent('click'));
    assert.equal(chip.hidden, true);
    assert.equal(p.draftApi.getAttachments().length, 1);

    // clearDraft clears binding
    p.draftApi.clearDraft();
    bindThread({ threadId: 'thread-clear' });
    assert.equal(chip.hidden, false);
    p.draftApi.clearDraft();
    assert.equal(chip.hidden, true);

    // new_session_result clears binding
    bindThread({ threadId: 'thread-new-sess' });
    assert.equal(chip.hidden, false);
    p.emit({ event: 'new_session_result', requestId: 'ns', ok: true, cancelled: false });
    assert.equal(chip.hidden, true);

    // workspace_result clears binding
    p.emit({
      event: 'generated_image',
      turnId: 2,
      messageId: 12,
      imageId: 12,
      width: 512,
      height: 512,
      mimeType: 'image/png',
      data: TINY_PNG_B64,
      original: { available: true, width: 1024, height: 1024, path: 'artwork/b.png', threadId: 'thread-ws', threadTurn: 1 },
    });
    const card2 = p.viewport.querySelector('.pi-image-card');
    card2.querySelector('.pi-image-card-overlay-btn').dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    const reqWs = p.sent.findLast(m => m.cmd === 'prepare_continue_edit');
    p.emit({
      event: 'continue_edit_prepared',
      requestId: reqWs.requestId,
      imageId: 12,
      ok: true,
      image: { mimeType: 'image/png', data: TINY_PNG_B64 },
      sourcePath: 'artwork/b.png',
      threadId: 'thread-ws',
      threadTurn: 1,
      usedPreview: false,
    });
    assert.equal(chip.hidden, false);
    // Check that workspace_result (matching pendingWorkspace) or session_hydrated clears binding
    p.emit({ event: 'workspace_result', requestId: 'none', ok: true, cancelled: false });
    p.emit({ event: 'session_hydrated', sessionId: 's-new', messages: [] });
    assert.equal(chip.hidden, true);

    // Legacy image without threadId clears stale prior binding
    p.emit({
      event: 'generated_image',
      turnId: 3,
      messageId: 13,
      imageId: 13,
      width: 512,
      height: 512,
      mimeType: 'image/png',
      data: TINY_PNG_B64,
      original: { available: true, width: 1024, height: 1024, path: 'artwork/old.png', threadId: 'thread-old', threadTurn: 1 },
    });
    const card3 = p.viewport.querySelector('.pi-image-card');
    card3.querySelector('.pi-image-card-overlay-btn').dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    const reqOld = p.sent.findLast(m => m.cmd === 'prepare_continue_edit');
    p.emit({
      event: 'continue_edit_prepared',
      requestId: reqOld.requestId,
      imageId: 13,
      ok: true,
      image: { mimeType: 'image/png', data: TINY_PNG_B64 },
      sourcePath: 'artwork/old.png',
      threadId: 'thread-old',
      threadTurn: 1,
      usedPreview: false,
    });
    assert.equal(chip.hidden, false);

    card3.querySelector('.pi-image-card-overlay-btn').dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    const reqNoThread = p.sent.findLast(m => m.cmd === 'prepare_continue_edit');
    p.emit({
      event: 'continue_edit_prepared',
      requestId: reqNoThread.requestId,
      imageId: 13,
      ok: true,
      image: { mimeType: 'image/png', data: TINY_PNG_B64 },
      usedPreview: true,
      note: '此图仅有聊天预览，已挂载预览图作为参考图',
    });
    assert.equal(chip.hidden, true, 'image without threadId must clear stale prior binding');

    // Error response shows error status and does not bind
    p.draftApi.clearDraft();
    card3.querySelector('.pi-image-card-overlay-btn').dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    const reqErr = p.sent.findLast(m => m.cmd === 'prepare_continue_edit');
    p.emit({
      event: 'continue_edit_prepared',
      requestId: reqErr.requestId,
      imageId: 13,
      ok: false,
      error: '该生成图已失效或已被清理，无法基于此图继续改',
    });
    assert.equal(chip.hidden, true);
    assert.equal(p.draftApi.getAttachments().length, 0);
    assert.equal(p.statusEl.dataset.error, 'true');

    // Queueing while busy snapshots imageThread and drains with metadata
    card3.querySelector('.pi-image-card-overlay-btn').dispatchEvent(new FakeEvent('click', { bubbles: true, isTrusted: true }));
    const reqQ = p.sent.findLast(m => m.cmd === 'prepare_continue_edit');
    p.emit({
      event: 'continue_edit_prepared',
      requestId: reqQ.requestId,
      imageId: 13,
      ok: true,
      image: { mimeType: 'image/png', data: TINY_PNG_B64 },
      sourcePath: 'artwork/old.png',
      threadId: 'thread-queued',
      threadTurn: 5,
      usedPreview: false,
    });
    p.emit({ event: 'state', busy: true, sending: false, stopping: false, resetting: false, switching: false });
    p.draftInput.value = '排队微调颜色';
    p.draftInput.dispatchEvent(new FakeEvent('input'));
    p.sendButton.dispatchEvent(new FakeEvent('click'));
    await new Promise(r => setTimeout(r, 10));
    assert.equal(chip.hidden, true, 'queueing must clear active chip immediately');
    p.emit({ event: 'agent_settled', aborted: false });
    const drained = p.sent.findLast(m => m.cmd === 'send');
    assert.equal(drained.text, '排队微调颜色');
    assert.equal(drained.imageThreadId, 'thread-queued');
    assert.equal(drained.imageThreadPath, 'artwork/old.png');
    assert.equal(drained.imageThreadTurn, 5);
    } finally {
      p.emit({ event: 'agent_settled', aborted: false });
    }
  } finally {
    env.restore();
  }
});

test('pi-draft.css defines light/dark variable-based styles for overlay button and thread chip', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-draft.css'), 'utf8');
  assert.match(css, /\.pi-image-card-media/);
  assert.match(css, /\.pi-image-card-overlay-btn/);
  assert.match(css, /\.pi-thread-chip/);
  assert.match(css, /\.pi-thread-chip-clear/);
  assert.match(css, /var\(--brand\)/);
  assert.match(css, /var\(--bg-secondary\)/);
});
