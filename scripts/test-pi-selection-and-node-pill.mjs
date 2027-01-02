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
      getFileAttachments: () => [],
      addExternalAttachments(items) {
        externalAttachments.push(...items);
        for (const fn of changeListeners) fn();
        return true;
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
  panel.emitHost({ event: 'selection_changed', ...selectionPayload });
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
  panel.emitHost({ event: 'selection_changed', ...selectionPayload });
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

  panel.emitHost({
    event: 'selection_snapshot_result',
    requestId: snapCmd.requestId,
    ok: true,
    image: { data: 'iVBORw0KGgo=', mimeType: 'image/png' },
  });
  assert.equal(panel.externalAttachments.length, 1);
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
  assert.deepEqual(sendCmd1.selectionContext, selectionPayload);

  // Become busy and steer -> also includes selectionContext
  panel.emitHost({ event: 'send_result', requestId: sendCmd1.requestId, ok: true, disposition: 'started' });
  panel.typeDraft('改成蓝色主题');
  panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter', altKey: true });
  await flushMicrotasks();
  const steerCmd1 = panel.posted.filter(m => m.cmd === 'steer')[0];
  assert.ok(steerCmd1);
  assert.deepEqual(steerCmd1.selectionContext, selectionPayload);
  panel.emitHost({ event: 'steer_result', requestId: steerCmd1.requestId, ok: true, disposition: 'queued' });
  panel.emitHost({ event: 'agent_settled', aborted: false });

  // Dismiss chip with × -> hides chip and stops injecting selectionContext
  const dismissBtn = panel.selectionChip.querySelector('[data-role="selection-dismiss"]');
  assert.ok(dismissBtn);
  dismissBtn.dispatchEvent({ type: 'click' });
  assert.equal(panel.selectionChip.hidden, true);

  // Same selection without forceShow stays dismissed
  panel.emitHost({ event: 'selection_changed', ...selectionPayload });
  assert.equal(panel.selectionChip.hidden, true);

  panel.typeDraft('不再带选区上下文');
  panel.draftInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks();
  const sendCmd2 = panel.posted.filter(m => m.cmd === 'send')[1];
  assert.equal(sendCmd2.selectionContext, undefined);
  panel.emitHost({ event: 'send_result', requestId: sendCmd2.requestId, ok: true, disposition: 'handled' });

  // Same selection with forceShow: true re-shows chip
  panel.emitHost({ event: 'selection_changed', ...selectionPayload, forceShow: true });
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
