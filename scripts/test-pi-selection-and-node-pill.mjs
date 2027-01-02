import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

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

function installDomEnv() {
  const docListeners = new Map();
  const doc = {
    hidden: false,
    body: createFakeNode('body'),
    createElement(tag) { return createFakeNode(tag); },
    createElementNS(_ns, tag) { return createFakeNode(tag); },
    createTextNode(text) { return createFakeTextNode(text); },
    createDocumentFragment() { return createFakeNode('#fragment', 11); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of docListeners.get(event.type) || []) fn(event);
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

  const createPanelEnv = () => {
    const threadRoot = createFakeNode('div');
    threadRoot.className = 'aui-thread-root';
    const viewport = createFakeNode('div');
    viewport.className = 'aui-thread-viewport';
    const scrollBtn = createFakeNode('button');
    scrollBtn.className = 'aui-thread-scroll-to-bottom';
    threadRoot.append(viewport, scrollBtn);

    const togglePropertiesButton = createFakeNode('button');
    togglePropertiesButton.className = 'pi-icon-btn pi-toggle-properties';
    togglePropertiesButton.setAttribute('data-role', 'toggle-properties');

    const selectionChip = createFakeNode('div');
    selectionChip.className = 'pi-selection-chip';
    selectionChip.setAttribute('data-role', 'selection-chip');
    selectionChip.hidden = true;

    const sendButton = createFakeNode('button');
    sendButton.className = 'pi-send';
    const stopButton = createFakeNode('button');
    stopButton.className = 'pi-stop';
    const steerButton = createFakeNode('button');
    steerButton.className = 'pi-steer';
    steerButton.hidden = true;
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
    const externalAttachments = [];
    let statusText = '';
    let statusIsError = false;
    const draftApi = {
      getDraftText: () => draftInput.value,
      getAttachments: () => externalAttachments.filter(a => a.kind === 'image'),
      getRemainingImageSlots: () => 4 - externalAttachments.filter(a => a.kind === 'image').length,
      getFileAttachments: () => [],
      addExternalAttachments(items) {
        externalAttachments.push(...items);
        for (const fn of changeListeners) fn();
        return items.length;
      },
      clearDraft() {
        draftInput.value = '';
        draftInput.setSelectionRange(0, 0);
        externalAttachments.length = 0;
        for (const fn of changeListeners) fn();
      },
      setStatus(text, isError = false) {
        statusText = text;
        statusIsError = Boolean(isError);
      },
      onChange(fn) { changeListeners.push(fn); },
      _setClipboardFilesRequester() {},
      getStatus: () => ({ text: statusText, isError: statusIsError }),
    };

    const typeDraft = text => {
      draftInput.value = text;
      draftInput.setSelectionRange(text.length, text.length);
      draftInput.dispatchEvent({ type: 'input' });
    };

    return {
      threadRoot,
      viewport,
      togglePropertiesButton,
      selectionChip,
      sendButton,
      stopButton,
      steerButton,
      draftInput,
      host,
      emitHost,
      posted,
      draftApi,
      externalAttachments,
      typeDraft,
      doc,
    };
  };

  return { doc, createPanelEnv };
}

const flushMicrotasks = () => new Promise(resolve => setTimeout(resolve, 0));

test('Component Scope is explicit for local instances, resets after send, and is unavailable for external libraries', async () => {
  const env = installDomEnv();
  const { mountPiPanel } = await import('../dist/pi-panel/app.js?component-scope');
  const panel = env.createPanelEnv();
  mountPiPanel(panel);
  const local = { id: 'I1:2;2:3', type: 'TEXT', name: 'Label', owningInstanceId: '1:2',
    mainComponentId: '2:2', isRemoteComponent: false, samePageInstanceCount: 4 };
  const remote = { id: '1:3', type: 'INSTANCE', name: 'Library button', owningInstanceId: '1:3',
    mainComponentId: '3:3', isRemoteComponent: true, samePageInstanceCount: 2 };
  const emit = selection => panel.emitHost({ event: 'selection_changed', tabId: 2, fileKey: 'demo',
    pageId: '0:1', selectionCount: selection.length, selection });
  const toggle = () => panel.selectionChip.querySelector('[data-role="component-scope"]');

  emit([local, { ...local, id: 'I1:2;2:4' }, remote]);
  assert.equal(collectText(toggle()), '仅改实例');
  toggle().dispatchEvent({ type: 'click' });
  assert.equal(collectText(toggle()), '同步改主组件（当前页 4 处）');
  panel.typeDraft('改按钮文字');
  panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks();
  const sent = panel.posted.find(m => m.cmd === 'send');
  assert.equal(sent.selectionContext.scope, 'main_component');
  assert.equal(sent.selectionContext.selection[0].owningInstanceId, '1:2');
  panel.emitHost({ event: 'send_result', requestId: sent.requestId, ok: true, disposition: 'handled' });
  assert.equal(collectText(toggle()), '仅改实例');

  emit([remote]);
  assert.equal(toggle(), null);
  panel.selectionChip.querySelector('.pi-selection-chip-summary').dispatchEvent({ type: 'click' });
  assert.match(collectText(panel.selectionChip), /外部库·只读/);
});

test('Selection Chip reacts to selection_changed, injects selectionContext on send/steer, respects dismiss/forceShow, and captures PNG snapshot', async () => {
  const env = installDomEnv();
  const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-sel`);
  const panel = env.createPanelEnv();
  mountPiPanel(panel);

  // Initial mount sends ready + get_selection
  assert.ok(panel.posted.some(m => m.cmd === 'ready'));
  assert.equal(panel.posted.filter(m => m.cmd === 'get_selection').length, 1);

  // Visibility refresh also requests selection
  env.doc.hidden = false;
  env.doc.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(panel.posted.filter(m => m.cmd === 'get_selection').length, 2);

  // Show chip when selectionCount > 0
  const selectionPayload = {
    fileKey: 'fileKey123',
    fileName: 'Design System',
    pageId: '0:1',
    pageName: 'Components',
    selectionCount: 3,
    selection: [
      { id: '12:34', name: 'Button', type: 'COMPONENT', width: 120, height: 40 },
      { id: '12:35', name: 'Icon', type: 'VECTOR', width: 16, height: 16 },
      {
        id: 'I12:40;12:36', name: 'Label', type: 'TEXT', width: 64, height: 18,
        owningInstanceId: '12:40', owningInstanceName: 'Confirm', mainComponentId: '12:34',
        mainComponentName: 'Button', mainComponentPageName: 'Components',
        isRemoteComponent: false, samePageInstanceCount: 2,
      },
    ],
  };
  panel.emitHost({ event: 'selection_changed', tabId: 7, ...selectionPayload });
  assert.equal(panel.selectionChip.hidden, false);
  const summary = panel.selectionChip.querySelector('.pi-selection-chip-summary');
  const details = panel.selectionChip.querySelector('.pi-selection-chip-details');
  assert.match(collectText(summary), /3 个图层.*Button、Icon…/);
  assert.equal(summary.getAttribute('aria-expanded'), 'false');
  assert.equal(details.hidden, true);
  summary.dispatchEvent({ type: 'click' });
  assert.equal(summary.getAttribute('aria-expanded'), 'true');
  assert.equal(details.hidden, false);
  assert.deepEqual(details.querySelectorAll('li').map(collectText), ['Button', 'Icon', 'Label']);
  panel.emitHost({ event: 'selection_changed', tabId: 7, ...selectionPayload });
  assert.equal(panel.selectionChip.querySelector('.pi-selection-chip-details'), details);

  // Attaching a screenshot leaves the layer list open
  const snapBtn = panel.selectionChip.querySelector('[data-role="selection-snapshot"]');
  assert.equal(collectText(snapBtn), '附加截图');
  snapBtn.dispatchEvent({ type: 'click' });
  assert.equal(snapBtn.disabled, true);
  assert.equal(collectText(snapBtn), '截图中…');
  assert.equal(details.hidden, false);
  const snapCmd = panel.posted.find(m => m.cmd === 'capture_selection_snapshot');
  assert.ok(snapCmd?.requestId);
  assert.equal(snapCmd.tabId, 7);
  assert.equal(snapCmd.fileKey, 'fileKey123');
  assert.deepEqual(snapCmd.nodeIds, ['12:34', '12:35', 'I12:40;12:36']);
  assert.equal(snapCmd.remainingImageSlots, 4);

  panel.emitHost({
    event: 'selection_snapshot_result',
    requestId: snapCmd.requestId,
    ok: true,
    images: [
      { data: 'iVBORw0KGgo=', mimeType: 'image/png' },
      { data: 'cGl4ZWw=', mimeType: 'image/png' },
      { data: 'Y29sb3I=', mimeType: 'image/png' },
    ],
  });
  assert.equal(panel.externalAttachments.length, 3);
  assert.deepEqual(panel.externalAttachments.map(item => item.data), ['iVBORw0KGgo=', 'cGl4ZWw=', 'Y29sb3I=']);
  assert.match(panel.draftApi.getStatus().text, /已附加 3 张参考图/);
  assert.equal(snapBtn.disabled, false);
  assert.equal(details.hidden, false);
  summary.dispatchEvent({ type: 'click' });
  assert.equal(details.hidden, true);
  assert.deepEqual(panel.externalAttachments[0], {
    kind: 'image',
    data: 'iVBORw0KGgo=',
    mimeType: 'image/png',
  });

  // Snapshot error shows error status
  const snapBtnAgain = panel.selectionChip.querySelector('[data-role="selection-snapshot"]');
  snapBtnAgain.dispatchEvent({ type: 'click' });
  const snapCmd2 = panel.posted.filter(m => m.cmd === 'capture_selection_snapshot')[1];
  panel.emitHost({
    event: 'selection_snapshot_result',
    requestId: snapCmd2.requestId,
    ok: false,
    error: '选区导出失败',
  });
  assert.deepEqual(panel.draftApi.getStatus(), { text: '选区导出失败', isError: true });

  // Clear attached fake images before testing send payload
  panel.externalAttachments.length = 0;

  // Send includes selectionContext while chip is visible
  panel.typeDraft('优化按钮圆角');
  panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks();
  const sendCmd1 = panel.posted.filter(m => m.cmd === 'send')[0];
  assert.ok(sendCmd1);
  assert.deepEqual(sendCmd1.selectionContext, { ...selectionPayload, scope: 'instance_only' });

  // Become busy and steer -> also includes selectionContext
  panel.emitHost({ event: 'send_result', requestId: sendCmd1.requestId, ok: true, disposition: 'started' });
  panel.typeDraft('改成蓝色主题');
  panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter', altKey: true });
  await flushMicrotasks();
  const steerCmd1 = panel.posted.filter(m => m.cmd === 'steer')[0];
  assert.ok(steerCmd1);
  assert.deepEqual(steerCmd1.selectionContext, { ...selectionPayload, scope: 'instance_only' });
  panel.emitHost({ event: 'steer_result', requestId: steerCmd1.requestId, ok: true, disposition: 'queued' });
  panel.emitHost({ event: 'agent_settled', aborted: false });

  // Dismiss chip with × -> hides chip and stops injecting selectionContext
  const dismissBtn = panel.selectionChip.querySelector('[data-role="selection-dismiss"]');
  assert.ok(dismissBtn);
  dismissBtn.dispatchEvent({ type: 'click' });
  assert.equal(panel.selectionChip.hidden, true);

  // Same selection without forceShow stays dismissed
  panel.emitHost({ event: 'selection_changed', tabId: 7, ...selectionPayload });
  assert.equal(panel.selectionChip.hidden, true);

  panel.typeDraft('不再带选区上下文');
  panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks();
  const sendCmd2 = panel.posted.filter(m => m.cmd === 'send')[1];
  assert.equal(sendCmd2.selectionContext, undefined);
  panel.emitHost({ event: 'send_result', requestId: sendCmd2.requestId, ok: true, disposition: 'handled' });

  // Same selection with forceShow: true re-shows chip
  panel.emitHost({ event: 'selection_changed', tabId: 7, ...selectionPayload, forceShow: true });
  assert.equal(panel.selectionChip.hidden, false);

  // Dismiss again, then change selection -> re-shows chip with new label
  panel.selectionChip.querySelector('[data-role="selection-dismiss"]').dispatchEvent({ type: 'click' });
  assert.equal(panel.selectionChip.hidden, true);
  panel.emitHost({
    event: 'selection_changed',
    fileKey: 'fileKey123',
    pageId: '0:1',
    selectionCount: 1,
    selection: [{ id: '99:1', name: 'Hero Card', type: 'FRAME', width: 320, height: 180 }],
  });
  assert.equal(panel.selectionChip.hidden, false);
  assert.equal(collectText(panel.selectionChip.querySelector('.pi-selection-chip-summary')), 'Hero Card');
  assert.equal(panel.selectionChip.querySelector('.pi-selection-chip-details').hidden, true);

  panel.emitHost({
    event: 'selection_changed',
    selectionCount: 28,
    selection: [{ id: '99:2', name: '', type: 'FRAME' }, { id: '99:3', name: 'Header', type: 'FRAME' }],
  });
  assert.match(collectText(panel.selectionChip.querySelector('.pi-selection-chip-summary')), /28 个图层/);
  const limitedDetails = panel.selectionChip.querySelector('.pi-selection-chip-details');
  assert.deepEqual(limitedDetails.querySelectorAll('li').map(collectText), ['未命名图层', 'Header']);
  assert.equal(collectText(limitedDetails.querySelector('.pi-selection-chip-note')), '另有 26 个图层未列出');

  // Empty selection hides chip
  panel.emitHost({ event: 'selection_changed', selectionCount: 0, selection: [] });
  assert.equal(panel.selectionChip.hidden, true);
});

test('cancel and stale picks preserve the pinned base, and only successful send unlocks it', async () => {
  const env = installDomEnv();
  const { mountPiPanel } = await import('../dist/pi-panel/app.js');
  const panel = env.createPanelEnv();
  mountPiPanel(panel);
  const a = { id: '1:1', name: 'Pinned', type: 'FRAME' };
  const b = { id: '1:2', name: 'Live', type: 'FRAME' };
  const sample = (selection, tabId = 7) => ({ fileKey: 'design', tabId, pageId: '0:1', selection });
  const live = (...args) => panel.emitHost({ event: 'selection_changed', ...sample(...args) });
  live([a]);
  panel.selectionChip.querySelector('[data-role="selection-pin"]').dispatchEvent({ type: 'click' });
  live([b]);
  const start = () => {
    panel.selectionChip.querySelector('[data-role="selection-continue"]').dispatchEvent({ type: 'click' });
    return panel.posted.at(-1).requestId;
  };
  const first = start();
  panel.emitHost({ event: 'canvas_pick_update', requestId: first, samples: [sample([b])] });
  panel.emitHost({ event: 'canvas_pick_result', requestId: first, ok: false });
  assert.match(collectText(panel.selectionChip), /Pinned/);
  const second = start();
  panel.emitHost({ event: 'canvas_pick_result', requestId: first, ok: true, samples: [sample([b])] });
  assert.ok(panel.selectionChip.querySelector('[data-role="selection-finish"]'));
  live([b], 8);
  panel.emitHost({ event: 'canvas_pick_result', requestId: second, ok: true, samples: [sample([a])] });
  assert.equal(panel.selectionChip.querySelector('[data-role="selection-finish"]'), null);
  assert.match(collectText(panel.selectionChip), /Live/);
  live([b]);
  const third = start();
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `2:${i}`, name: `Layer ${i}` }));
  panel.emitHost({ event: 'canvas_pick_update', requestId: third, samples: [sample(many)] });
  panel.emitHost({ event: 'canvas_pick_result', requestId: third, ok: true });
  assert.match(collectText(panel.selectionChip), /已锁定前 30 个图层/);
  panel.selectionChip.querySelector('.pi-selection-chip-summary').dispatchEvent({ type: 'click' });
  const nodes = panel.selectionChip.querySelectorAll('[data-role="selection-layer"]');
  assert.equal(nodes.length, 30);
  assert.equal(collectText(nodes[0]), 'Pinned');
  panel.selectionChip.querySelector('[data-role="selection-remove"]').dispatchEvent({ type: 'click' });
  panel.typeDraft('优化设计');
  const submit = async ok => {
    panel.sendButton.dispatchEvent({ type: 'click' });
    await flushMicrotasks();
    const { selectionContext, requestId } = panel.posted.at(-1);
    assert.equal(selectionContext.selectionCount, 29);
    assert.equal(selectionContext.selection[0].id, '2:0');
    panel.emitHost({ event: 'send_result', requestId, ok, disposition: 'started' });
  };
  await submit(false);
  assert.ok(panel.selectionChip.querySelector('[data-role="selection-continue"]'));
  await submit(true);
  assert.ok(panel.selectionChip.querySelector('[data-role="selection-pin"]'));
});

test('Canvas Pick Mode follows native changes on the same page and keeps a deduplicated cross-page set', async () => {
  const env = installDomEnv();
  const { mountPiPanel } = await import('../dist/pi-panel/app.js');
  const panel = env.createPanelEnv();
  const attachButton = env.doc.createElement('button');
  env.doc.body.append(attachButton);
  mountPiPanel({ ...panel, attachButton });
  const sample = (pageId, selection) => ({ fileKey: 'design', tabId: 7, pageId, selection });
  const node = (id, name) => ({ id, name, type: 'FRAME', owningInstanceId: '9:99' });
  const a = node('1:1', 'A');
  const b = node('1:2', 'B');
  const c = node('2:3', 'C');
  panel.emitHost({ event: 'selection_changed', ...sample('0:1', [a]) });
  attachButton.dispatchEvent({ type: 'click' });
  env.doc.body.querySelector('.pi-attach-menu').children[1].dispatchEvent({ type: 'click' });
  const start = panel.posted.find(m => m.cmd === 'start_canvas_pick');
  assert.equal(start?.tabId, 7);
  const update = (...samples) => panel.emitHost({ event: 'canvas_pick_update', requestId: start.requestId, samples });
  update(sample('0:1', [a, b]), sample('0:1', [b]), sample('0:2', [c]));
  panel.selectionChip.querySelector('[data-role="selection-finish"]').dispatchEvent({ type: 'click' });
  assert.equal(panel.posted.at(-1).cmd, 'finish_canvas_pick');
  panel.emitHost({ event: 'canvas_pick_result', requestId: start.requestId, ok: true, samples: [sample('0:1', [b])] });
  panel.selectionChip.querySelector('.pi-selection-chip-summary').dispatchEvent({ type: 'click' });
  const names = panel.selectionChip.querySelectorAll('[data-role="selection-layer"]');
  assert.deepEqual(names.map(collectText), ['B', 'C']);
  names[1].dispatchEvent({ type: 'click' });
  assert.equal(panel.posted.at(-1).cmd, 'reveal_node');
  assert.equal(panel.posted.at(-1).fileKey, 'design');
  assert.equal(panel.posted.at(-1).nodeId, '2:3');
  panel.typeDraft('检查这些图层');
  panel.sendButton.dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  const send = panel.posted.at(-1);
  assert.deepEqual(send.selectionContext.selection.map(n => [n.id, n.pageId, n.owningInstanceId]), [
    ['1:2', '0:1', '9:99'], ['2:3', '0:2', '9:99'],
  ]);
});

test('markdown.js renders figma:// node links as clickable .pi-node-pill buttons with normalized nodeId', async () => {
  installDomEnv();
  const { renderSafeMarkdown } = await import(`../dist/pi-panel/markdown.js?t=${Date.now()}-md`);
  const container = createFakeNode('div');
  const revealed = [];

  renderSafeMarkdown(
    container,
    '检查 [主按钮](figma://node/12:34) 和 [卡片容器](figma://file/abc/node/12-34) 以及 [文档](https://example.com)',
    { onRevealNode: payload => revealed.push(payload) },
  );

  const pills = container.querySelectorAll('.pi-node-pill');
  assert.equal(pills.length, 2);

  assert.equal(pills[0].tagName, 'BUTTON');
  assert.equal(pills[0].type, 'button');
  assert.equal(pills[0].getAttribute('data-node-id'), '12:34');
  assert.equal(pills[0].getAttribute('data-file-key'), null);
  assert.equal(pills[0].textContent, '主按钮');

  assert.equal(pills[1].tagName, 'BUTTON');
  assert.equal(pills[1].type, 'button');
  assert.equal(pills[1].getAttribute('data-node-id'), '12:34');
  assert.equal(pills[1].getAttribute('data-file-key'), 'abc');
  assert.equal(pills[1].textContent, '卡片容器');

  pills[0].dispatchEvent({ type: 'click' });
  pills[1].dispatchEvent({ type: 'click' });

  assert.deepEqual(revealed, [
    { nodeId: '12:34', fileKey: null, label: '主按钮' },
    { nodeId: '12:34', fileKey: 'abc', label: '卡片容器' },
  ]);

  // Regular https links still render as non-navigating .aui-md-link
  const safeLinks = container.querySelectorAll('.aui-md-link');
  assert.equal(safeLinks.length, 1);
  assert.equal(safeLinks[0].getAttribute('data-href'), 'https://example.com');
});

test('thread.js renders .pi-node-pill in tool headers and app.js dispatches reveal_node with missing-node error feedback', async () => {
  const env = installDomEnv();
  const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-reveal`);
  const panel = env.createPanelEnv();
  mountPiPanel(panel);

  // Assistant tool event with nodeId and nodeIds (hyphenated + colon)
  panel.emitHost({ event: 'assistant_start', messageId: 'm1' });
  panel.emitHost({
    event: 'tool_start',
    messageId: 'm1',
    id: 't1',
    name: 'set_fills',
    args: JSON.stringify({ nodeId: '10-20', nodeIds: ['10:20', '30-40'] }),
  });
  panel.emitHost({
    event: 'assistant_end',
    messageId: 'm1',
    text: '已更新 [顶栏](figma://file/fkey9/node/55-66)',
    stopReason: 'stop',
  });

  const toolPills = panel.viewport.querySelector('.aui-tool-item').querySelectorAll('.pi-node-pill');
  assert.equal(toolPills.length, 2);
  assert.equal(toolPills[0].getAttribute('data-node-id'), '10:20');
  assert.equal(toolPills[1].getAttribute('data-node-id'), '30:40');

  // Clicking tool pill dispatches reveal_node
  toolPills[1].dispatchEvent({ type: 'click' });
  const reveal1 = panel.posted.filter(m => m.cmd === 'reveal_node')[0];
  assert.ok(reveal1?.requestId);
  assert.equal(reveal1.nodeId, '30:40');
  assert.equal(reveal1.fileKey, undefined);

  // Missing-node fallback status on reveal_node_result ok: false without explicit error
  panel.emitHost({ event: 'reveal_node_result', requestId: reveal1.requestId, ok: false });
  assert.deepEqual(panel.draftApi.getStatus(), {
    text: '该图层在当前画布中已不存在',
    isError: true,
  });

  // Clicking markdown pill dispatches reveal_node with fileKey and displays custom error
  const mdPill = panel.viewport.querySelector('.aui-assistant-content').querySelector('.pi-node-pill');
  assert.ok(mdPill);
  mdPill.dispatchEvent({ type: 'click' });
  const reveal2 = panel.posted.filter(m => m.cmd === 'reveal_node')[1];
  assert.equal(reveal2.nodeId, '55:66');
  assert.equal(reveal2.fileKey, 'fkey9');

  panel.emitHost({
    event: 'reveal_node_result',
    requestId: reveal2.requestId,
    ok: false,
    error: '目标图层不在当前文件',
  });
  assert.deepEqual(panel.draftApi.getStatus(), {
    text: '目标图层不在当前文件',
    isError: true,
  });
});

test('Ctrl+Shift+Backquote in the panel locks a freshly sampled foreground selection and focuses the composer', async () => {
  const env = installDomEnv();
  const { mountPiPanel } = await import('../dist/pi-panel/app.js');
  const panel = env.createPanelEnv();
  let focused = false;
  panel.draftInput.focus = () => { focused = true; };
  mountPiPanel(panel);
  const foreground = { event: 'selection_changed', tabId: 7, fileKey: 'design', pageId: '0:1' };
  panel.emitHost({ ...foreground, selection: [{ id: '1:1', name: 'Old' }] });
  env.doc.dispatchEvent({ type: 'keydown', ctrlKey: true, shiftKey: true, code: 'Backquote', key: '~' });
  assert.deepEqual(panel.posted.at(-1), { channel: 'pi-chat', cmd: 'lock_canvas_selection', tabId: 7, fileKey: 'design' });
  assert.equal(focused, true);
  panel.emitHost({ ...foreground, lock: true, selection: [{ id: '1:2', name: 'Fresh' }] });
  panel.emitHost({ ...foreground, selection: [{ id: '1:3', name: 'Moved' }] });
  assert.equal(collectText(panel.selectionChip.querySelector('.pi-selection-chip-summary')), 'Fresh');
});

test('cross-page picking keeps the first 30 targets and retains the overflow notice on finish', async () => {
  const env = installDomEnv();
  const { mountPiPanel } = await import('../dist/pi-panel/app.js');
  const panel = env.createPanelEnv();
  const attachButton = env.doc.createElement('button');
  env.doc.body.append(attachButton);
  mountPiPanel({ ...panel, attachButton });
  const firstPage = { tabId: 7, fileKey: 'design', pageId: '0:1', selection: [] };
  panel.emitHost({ event: 'selection_changed', ...firstPage });
  attachButton.dispatchEvent({ type: 'click' });
  env.doc.body.querySelector('.pi-attach-menu').children[1].dispatchEvent({ type: 'click' });
  const { requestId } = panel.posted.at(-1);
  const nodes = Array.from({ length: 30 }, (_, index) => ({ id: `1:${index}`, name: `Layer ${index}` }));
  panel.emitHost({ event: 'canvas_pick_update', requestId, samples: [
    { ...firstPage, selectionCount: 32, selection: nodes },
  ] });
  panel.emitHost({ event: 'canvas_pick_result', requestId, ok: true, samples: [{ ...firstPage, pageId: '0:2' }] });
  assert.match(collectText(panel.selectionChip.querySelector('.pi-selection-chip-note')), /前 30 个图层.*外层父画框/);
  panel.typeDraft('设置所选目标');
  panel.sendButton.dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  assert.deepEqual(panel.posted.at(-1).selectionContext.selection.map(node => node.id), nodes.map(node => node.id));
});

test('selected layers appear as file-scoped Node Pills in live and restored user messages', async () => {
  const env = installDomEnv();
  const { mountPiPanel } = await import('../dist/pi-panel/app.js');
  const panel = env.createPanelEnv();
  mountPiPanel(panel);
  panel.emitHost({ event: 'selection_changed', tabId: 7, fileKey: 'design', pageId: '0:1', selection: [
    { id: 'I12:34;56:78', name: 'New Button', type: 'FRAME' },
  ] });
  panel.typeDraft('检查按钮');
  panel.sendButton.dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  const send = panel.posted.find(m => m.cmd === 'send');
  panel.emitHost({ event: 'send_result', requestId: send.requestId, ok: true, disposition: 'handled' });
  const live = panel.viewport.querySelector('.aui-user-message');
  const pill = live.querySelector('.pi-node-pill');
  assert.equal(collectText(pill), 'New Button');
  pill.dispatchEvent({ type: 'click' });
  assert.equal(panel.posted.at(-1).nodeId, 'I12:34;56:78');
  assert.equal(panel.posted.at(-1).fileKey, 'design');

  panel.emitHost({ event: 'session_hydrated', sessionId: 'restored', messages: [{
    role: 'user', text: '检查旧图层', nodePills: [{ nodeId: '4:9', fileKey: 'archived', label: 'Old Button' }],
  }] });
  const restored = panel.viewport.querySelector('.aui-user-message');
  assert.doesNotMatch(collectText(restored), /当前 Figma 选区上下文/);
  const oldPill = restored.querySelector('.pi-node-pill');
  assert.equal(collectText(oldPill), 'Old Button');
  oldPill.dispatchEvent({ type: 'click' });
  assert.equal(panel.posted.at(-1).fileKey, 'archived');
  assert.equal(panel.posted.at(-1).nodeId, '4:9');
});

test('toggle-properties button mounts icon, tracks coexist state, resets on collapse, and exists in HTML/CSS', async () => {
  const env = installDomEnv();
  const { mountPiPanel } = await import(`../dist/pi-panel/app.js?t=${Date.now()}-props`);
  const panel = env.createPanelEnv();
  const collapseButton = env.doc.createElement('button');
  collapseButton.className = 'pi-icon-btn pi-collapse-panel';
  collapseButton.setAttribute('data-role', 'collapse-panel');
  mountPiPanel({ ...panel, collapseButton });

  assert.equal(panel.togglePropertiesButton.children.length, 1);
  assert.equal(panel.togglePropertiesButton.children[0].tagName, 'SVG');
  assert.equal(panel.togglePropertiesButton.getAttribute('aria-pressed'), 'false');
  assert.equal(panel.togglePropertiesButton.getAttribute('aria-label'), '展开属性面板并排');
  assert.equal(panel.togglePropertiesButton.getAttribute('title'), '展开属性面板并排');

  panel.togglePropertiesButton.dispatchEvent({ type: 'click' });
  const toggleCmds = panel.posted.filter(m => m.cmd === 'toggle_properties_panel');
  assert.equal(toggleCmds.length, 1);
  assert.equal(panel.togglePropertiesButton.getAttribute('aria-pressed'), 'true');
  assert.equal(panel.togglePropertiesButton.getAttribute('aria-label'), '收起属性面板');
  assert.equal(panel.togglePropertiesButton.getAttribute('title'), '收起属性面板');

  // Clicking collapse resets coexist button state back to false
  collapseButton.dispatchEvent({ type: 'click' });
  assert.equal(panel.posted.filter(m => m.cmd === 'hide_panel').length, 1);
  assert.equal(panel.togglePropertiesButton.getAttribute('aria-pressed'), 'false');
  assert.equal(panel.togglePropertiesButton.getAttribute('aria-label'), '展开属性面板并排');

  const html = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-draft.html'), 'utf8');
  const css = fs.readFileSync(path.join(repoRoot, 'dist', 'pi-draft.css'), 'utf8');
  assert.match(html, /class="pi-icon-btn pi-toggle-properties"[^>]*data-role="toggle-properties"/);
  assert.match(html, /class="pi-selection-chip"[^>]*data-role="selection-chip"/);
  assert.match(css, /\.pi-selection-chip\b/);
  assert.match(css, /\.pi-node-pill\b/);
});
