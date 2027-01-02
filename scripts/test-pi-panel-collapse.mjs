import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const piPanelJsPath = path.join(repoRoot, 'src-tauri', 'src', 'pi_panel.js');
const piDraftHtmlPath = path.join(repoRoot, 'dist', 'pi-draft.html');
const piDraftCssPath = path.join(repoRoot, 'dist', 'pi-draft.css');
const piAppJsPath = path.join(repoRoot, 'dist', 'pi-panel', 'app.js');

class FakeClassList {
  constructor(el) { this.el = el; }
  _set() { return new Set((this.el.className || '').split(/\s+/).filter(Boolean)); }
  _write(set) { this.el.className = [...set].join(' '); }
  add(...names) { const s = this._set(); for (const n of names) if (n) s.add(n); this._write(s); }
  remove(...names) { const s = this._set(); for (const n of names) s.delete(n); this._write(s); }
  contains(name) { return this._set().has(name); }
}

class FakeElement {
  constructor(tagName, doc, rect = { left: 0, top: 0, width: 0, height: 0 }) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
    this.className = '';
    this.classList = new FakeClassList(this);
    this.id = '';
    this.textContent = '';
    this.title = '';
    this.type = '';
    this.dataset = {};
    this.attributes = new Map();
    this.children = [];
    this.parentElement = null;
    this.listeners = new Map();
    this.style = {};
    this.isConnected = true;
    this._rect = rect;
  }
  get offsetWidth() { return this.getBoundingClientRect().width; }
  setAttribute(name, value) {
    const v = String(value);
    this.attributes.set(name, v);
    if (name === 'id') this.id = v;
    if (name === 'class') this.className = v;
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[key] = v;
    }
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      delete this.dataset[key];
    }
  }
  append(...nodes) {
    for (const n of nodes) {
      if (!n) continue;
      n.parentElement = this;
      n.isConnected = true;
      this.children.push(n);
    }
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(c => c !== this);
    this.parentElement = null;
    this.isConnected = false;
  }
  contains(node) {
    for (let cur = node; cur; cur = cur.parentElement) if (cur === this) return true;
    return false;
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(event) {
    const list = this.listeners.get(event.type) ?? [];
    for (const fn of list) fn(event);
  }
  getBoundingClientRect() {
    const collapsed = this._isCollapsed();
    const width = this._rect.width;
    const left = collapsed ? 1440 : this._rect.left;
    return {
      left,
      top: this._rect.top,
      width,
      height: this._rect.height,
      right: left + width,
      bottom: this._rect.top + this._rect.height,
    };
  }
  _isCollapsed() {
    for (let cur = this; cur; cur = cur.parentElement) {
      if (cur.hasAttribute('data-pigma-pi-collapsed')) return true;
    }
    return false;
  }
  checkVisibility() {
    if (!this.isConnected) return false;
    if (this._isCollapsed()) return false;
    if (this.hasAttribute('data-pigma-pi-hidden-help')) return false;
    return this.getBoundingClientRect().width > 0;
  }
}

function createHarness({ reducedMotion = false, width = 1440 } = {}) {
  const signals = [];
  const rafQueue = [];
  const listeners = new Map();
  let observerCallback = null;

  const doc = {
    hidden: false,
    body: null,
    head: null,
    documentElement: null,
    _elements: [],
    createElement(tag) { return new FakeElement(tag, doc); },
    createElementNS(_ns, tag) { return new FakeElement(tag, doc); },
    getElementById(id) {
      return [...(doc.head?.children ?? []), ...(doc.body?.children ?? [])].find(el => el.id === id) ?? null;
    },
    querySelector(sel) { return doc.querySelectorAll(sel)[0] ?? null; },
    querySelectorAll(sel) {
      return doc._elements.filter(el => {
        if (!el.isConnected) return false;
        if (sel === '[data-testid="properties-panel"]') return el.getAttribute('data-testid') === 'properties-panel';
        if (sel === '[data-testid="navigation-bar"]') return el.getAttribute('data-testid') === 'navigation-bar';
        if (sel === '[data-testid="left-panel-body"]') return el.getAttribute('data-testid') === 'left-panel-body';
        if (sel === 'button[data-testid="help-widget-button"]') return el.tagName === 'BUTTON' && el.getAttribute('data-testid') === 'help-widget-button';
        if (sel === 'canvas') return el.tagName === 'CANVAS';
        return false;
      });
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
    },
  };

  doc.documentElement = new FakeElement('html', doc);
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.append(doc.head, doc.body);

  const leftPanel = new FakeElement('div', doc, { left: 0, top: 0, width: 240, height: 900 });
  leftPanel.setAttribute('data-testid', 'left-panel-body');
  const rightSidebar = new FakeElement('aside', doc, { left: 1196, top: 0, width: 244, height: 900 });
  const rightPanel = new FakeElement('div', doc, { left: 1200, top: 0, width: 240, height: 840 });
  rightPanel.setAttribute('data-testid', 'properties-panel');
  rightSidebar.append(rightPanel);
  const helpBtn = new FakeElement('button', doc, { left: 1400, top: 860, width: 32, height: 32 });
  helpBtn.setAttribute('data-testid', 'help-widget-button');
  doc.body.append(leftPanel, rightSidebar, helpBtn);
  doc._elements.push(leftPanel, rightSidebar, rightPanel, helpBtn);

  const timers = [];
  const storage = new Map();
  const win = {
    location: { protocol: 'https:', hostname: 'www.figma.com', pathname: '/design/abc/Test' },
    innerWidth: width,
    figma: { on() {}, off() {} },
    __ligmaMcp: { selection: () => JSON.stringify({ status: 'ok', pageId: '0:1', selection: [] }) },
    innerHeight: 900,
    document: doc,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
    },
    matchMedia: q => ({ matches: reducedMotion && q.includes('prefers-reduced-motion') }),
    open: url => signals.push(url),
    addEventListener: () => {},
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class {
      constructor(cb) { observerCallback = cb; }
      observe() {}
      disconnect() {}
    },
  };
  win.self = win;
  win.top = win;

  const source = fs.readFileSync(piPanelJsPath, 'utf8');
  vm.runInNewContext(source, {
    window: win,
    self: win,
    top: win,
    document: doc,
    location: win.location,
    localStorage: win.localStorage,
    innerWidth: win.innerWidth,
    innerHeight: win.innerHeight,
    requestAnimationFrame: win.requestAnimationFrame,
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    ResizeObserver: win.ResizeObserver,
    MutationObserver: win.MutationObserver,
  });

  const flushRaf = () => {
    while (rafQueue.length > 0) rafQueue.shift()();
  };
  const flushTimers = () => {
    while (timers.length > 0) timers.shift().fn();
  };
  const triggerMutation = target => observerCallback?.([{ target }]);

  flushRaf();
  const piBtn = doc.body.children.find(el => el.hasAttribute('data-pigma-pi-btn'));
  const resizer = doc.body.children.find(el => el.hasAttribute('data-pigma-pi-resizer'));
  return { win, doc, storage, leftPanel, rightSidebar, rightPanel, helpBtn, piBtn, resizer, signals, flushRaf, flushTimers, triggerMutation };
}

test('Canvas Pick Mode reports available width and reserves only Ctrl+Enter and Ctrl+Shift+Backquote for completion', () => {
  for (const [width, available] of [[1440, 560], [1050, 180]]) {
    const h = createHarness({ width });
    h.win.__pigmaPiToggle();
    h.win.__pigmaPiPickStart('canvas-7', 'abc');
    h.flushRaf();
    assert.ok(h.signals.includes(`https://pi-panel.ligma.invalid/pick_layout?canvas-7,${available}`));
    const key = (key, opts = {}) => {
      const event = { type: 'keydown', key, prevented: false, stopped: false,
        preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...opts };
      h.doc.dispatchEvent(event);
      return [event.prevented, event.stopped];
    };
    assert.deepEqual(key('Escape'), [false, false]);
    assert.deepEqual(key('Enter'), [false, false]);
    assert.deepEqual(key('Enter', { shiftKey: true }), [false, false]);
    assert.deepEqual(key('Enter', { ctrlKey: true }), [true, true]);
    assert.deepEqual(key('~', { ctrlKey: true, shiftKey: true, code: 'Backquote' }), [true, true]);
    assert.equal(h.signals.filter(url => url.endsWith('/pick_finish?canvas-7')).length, 2);
    h.win.__pigmaPiPickStop('canvas-7');
    assert.deepEqual(key('Enter', { ctrlKey: true }), [false, false]);
  }
});

test('Canvas Pick Mode waits for the lineage of the latest selection on both visited pages', async () => {
  const h = createHarness();
  const bridge = fs.readFileSync(path.join(repoRoot, 'src-tauri/src/mcp_bridge.rs'), 'utf8')
    .match(/const RUNNER_JS: &str = r#"([\s\S]*?)"#;/)[1];
  const listeners = new Map();
  let resolveMain;
  const local = new Promise(resolve => { resolveMain = resolve; });
  const createPage = (id, name, instanceId, main) => {
    const page = { id, name, type: 'PAGE', findAllWithCriteria: () => [owner] };
    const owner = { id: instanceId, name, type: 'INSTANCE', parent: page, getMainComponentAsync: () => main };
    page.selection = [{ id: `I${instanceId};9:2`, name: 'Label', type: 'TEXT', parent: owner }];
    return page;
  };
  const first = createPage('0:1', 'First', '2:1', local);
  const second = createPage('0:2', 'Second', '3:1', Promise.resolve({ id: '8:2', name: 'Remote', remote: true }));
  const api = h.win.figma = { fileKey: 'abc', root: { name: 'Demo' }, currentPage: first,
    on(event, listener) { listeners.set(event, listener); }, off(event) { listeners.delete(event); },
    loadAllPagesAsync() { assert.fail('Picking must not load all pages'); },
  };
  delete h.win.__ligmaMcp;
  vm.runInNewContext(bridge.replace('__FIND_HOST__', '() => null'), {
    window: h.win, location: h.win.location, document: { querySelector: selector => selector === 'canvas' },
    MessageChannel: class { port1 = {}; }, setTimeout: h.win.setTimeout,
  });
  h.win.__pigmaPiToggle();
  h.win.__pigmaPiPickStart('canvas-7', 'abc');
  api.currentPage = second;
  listeners.get('currentpagechange')();
  assert.equal(h.win.__pigmaPiPickRead('canvas-7'), 'pending');
  resolveMain({ id: '8:1', name: 'Local', remote: false });
  await new Promise(setImmediate);
  const samples = JSON.parse(h.win.__pigmaPiPickRead('canvas-7'));
  assert.deepEqual(samples.map(sample => sample.selection.map(node => [
    sample.pageId, node.owningInstanceId, node.mainComponentId, node.isRemoteComponent, node.samePageInstanceCount,
  ])), [[['0:1', '2:1', '8:1', false, 1]], [['0:2', '3:1', '8:2', true, 1]]]);
  assert.deepEqual(JSON.parse(h.win.__pigmaPiPickRead('canvas-7')), []);
});

test('the injected bridge cannot commit a stale Pick Mode sample after the editor becomes unavailable', () => {
  const h = createHarness();
  h.win.__pigmaPiToggle();
  h.win.__pigmaPiPickStart('canvas-7', 'abc');
  assert.equal(h.win.__pigmaPiPickRead('canvas-6'), null);
  assert.equal(JSON.parse(h.win.__pigmaPiPickRead('canvas-7'))[0].pageId, '0:1');
  h.win.__ligmaMcp.selection = () => JSON.stringify({ status: 'error' });
  assert.equal(h.win.__pigmaPiPickRead('canvas-7'), null);
});

test('Pi Panel collapses full outer right Properties Panel, runs full-height flush right, and hides/restores π and ? buttons', () => {
  const h = createHarness();
  assert.ok(h.piBtn, 'Pi button must be mounted');
  assert.equal(h.piBtn.hasAttribute('data-pigma-pi-hidden'), false);
  assert.equal(h.helpBtn.hasAttribute('data-pigma-pi-hidden-help'), false);

  h.win.__pigmaPiToggle();

  // Outer full-height right sidebar is collapsed so no bottom background strip remains
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), true);
  assert.equal(h.leftPanel.hasAttribute('data-pigma-pi-collapsed'), false);
  assert.equal(h.win.__pigmaPiState().open, true);
  assert.equal(h.win.__pigmaPiState().collapsedByPi, true);

  // Both π and ? buttons are hidden while open
  assert.equal(h.piBtn.getAttribute('data-pigma-pi-hidden'), 'true');
  assert.equal(h.helpBtn.getAttribute('data-pigma-pi-hidden-help'), 'true');

  // Pi Panel bounds run full-height (height === innerHeight), default 640px wide, and flush right (x + width === innerWidth)
  const openSignal = h.signals.find(url => url.startsWith('https://pi-panel.ligma.invalid/open?'));
  assert.ok(openSignal, 'Expected /open signal');
  const [x, y, width, height] = openSignal.split('?')[1].split(',').map(Number);
  assert.equal(y, 0);
  assert.equal(width, 640);
  assert.equal(height, h.win.innerHeight);
  assert.equal(x + width, h.win.innerWidth);
  assert.equal(h.signals.some(url => url.includes('Backslash')), false);

  h.flushTimers();
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsing'), false);
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), true);

  // Close via __pigmaPiHide (used by top-right collapse button)
  h.win.__pigmaPiHide();
  assert.equal(h.win.__pigmaPiState().open, false);
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), false);
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsing'), true);
  assert.equal(h.piBtn.hasAttribute('data-pigma-pi-hidden'), false);
  assert.equal(h.helpBtn.hasAttribute('data-pigma-pi-hidden-help'), false);
  h.flushTimers();
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsing'), false);
  assert.equal(h.helpBtn.hasAttribute('data-pigma-pi-restoring-help'), false);
  assert.ok(h.signals.some(url => url === 'https://pi-panel.ligma.invalid/hide'));

  // Reopen and close via Ctrl+`
  h.win.__pigmaPiToggle();
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), true);
  assert.equal(h.piBtn.getAttribute('data-pigma-pi-hidden'), 'true');
  assert.equal(h.helpBtn.getAttribute('data-pigma-pi-hidden-help'), 'true');
  h.doc.dispatchEvent({
    type: 'keydown',
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    repeat: false,
    code: 'Backquote',
    key: '`',
    preventDefault() {},
    stopImmediatePropagation() {},
  });
  assert.equal(h.win.__pigmaPiState().open, false);
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), false);
  assert.equal(h.piBtn.hasAttribute('data-pigma-pi-hidden'), false);
  assert.equal(h.helpBtn.hasAttribute('data-pigma-pi-hidden-help'), false);
});

test('Pi Panel allows coexistence when Properties Panel is manually reopened', () => {
  const h = createHarness();
  h.win.__pigmaPiToggle();
  assert.equal(h.win.__pigmaPiState().collapsedByPi, true);

  // Simulate user manually expanding the Properties Panel while Pi is open
  h.rightSidebar.removeAttribute('data-pigma-pi-collapsed');
  h.triggerMutation(h.rightSidebar);
  h.flushRaf();

  assert.equal(h.win.__pigmaPiState().open, true);
  assert.equal(h.win.__pigmaPiState().coexisting, true);
  assert.equal(h.win.__pigmaPiState().collapsedByPi, false);
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), false);
});

test('Pi Panel respects prefers-reduced-motion and collapses with off-screen transform CSS', () => {
  const source = fs.readFileSync(piPanelJsPath, 'utf8');
  assert.match(source, /transform:\s*translateX\(100%\)\s*!important/);
  assert.match(source, /visibility:\s*hidden\s*!important/);
  assert.match(source, /\[data-pigma-pi-hidden-help="true"\]/);

  const h = createHarness({ reducedMotion: true });
  h.win.__pigmaPiToggle();
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), true);
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsing'), false);
  assert.equal(h.piBtn.getAttribute('data-pigma-pi-hidden'), 'true');
  assert.equal(h.helpBtn.getAttribute('data-pigma-pi-hidden-help'), 'true');

  h.win.__pigmaPiHide();
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), false);
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsing'), false);
  assert.equal(h.piBtn.hasAttribute('data-pigma-pi-hidden'), false);
  assert.equal(h.helpBtn.hasAttribute('data-pigma-pi-hidden-help'), false);
  assert.equal(h.helpBtn.hasAttribute('data-pigma-pi-restoring-help'), false);
});

test('Pi draft header includes top-right collapse button wired to hide_panel', () => {
  const html = fs.readFileSync(piDraftHtmlPath, 'utf8');
  const css = fs.readFileSync(piDraftCssPath, 'utf8');
  const appJs = fs.readFileSync(piAppJsPath, 'utf8');

  assert.match(html, /class="pi-icon-btn pi-collapse-panel"[^>]*data-role="collapse-panel"/);
  assert.match(css, /\.pi-collapse-panel/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(appJs, /cmd:\s*'hide_panel'/);
  assert.match(appJs, /collapseButton/);
});

test('Pi Panel stays sticky across tab switches without sending /hide on visibilitychange', () => {
  const tabA = createHarness();
  tabA.win.__pigmaPiToggle();
  assert.equal(tabA.win.__pigmaPiState().open, true);
  assert.equal(tabA.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), true);

  // Switching away from Tab A hides the document but must not emit /hide
  const beforeHideCount = tabA.signals.filter(u => u === 'https://pi-panel.ligma.invalid/hide').length;
  tabA.doc.hidden = true;
  tabA.doc.dispatchEvent({ type: 'visibilitychange' });
  const afterHideCount = tabA.signals.filter(u => u === 'https://pi-panel.ligma.invalid/hide').length;
  assert.equal(afterHideCount, beforeHideCount, 'visibilitychange hidden must not send /hide');
  assert.equal(tabA.win.__pigmaPiState().open, false);
  assert.equal(tabA.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), false);

  // Returning to Tab A queries /status so the host can restore if still sticky-open
  tabA.doc.hidden = false;
  tabA.doc.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(tabA.signals.at(-1), 'https://pi-panel.ligma.invalid/status');

  // Restoring onto Design Tab B collapses Tab B Properties Panel and sends /restore flush right
  const tabB = createHarness();
  assert.equal(tabB.win.__pigmaPiRestore({ coexist: false }), true);
  assert.equal(tabB.win.__pigmaPiState().open, true);
  assert.equal(tabB.win.__pigmaPiState().collapsedByPi, true);
  assert.equal(tabB.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), true);
  const restoreSignal = tabB.signals.find(u => u.startsWith('https://pi-panel.ligma.invalid/restore?'));
  assert.ok(restoreSignal, 'Expected /restore signal on Tab B');
  const [bx, , bw] = restoreSignal.split('?')[1].split(',').map(Number);
  assert.equal(bx + bw, tabB.win.innerWidth);

  // Restoring onto Design Tab C in coexist mode keeps Properties Panel visible side-by-side
  const tabC = createHarness();
  assert.equal(tabC.win.__pigmaPiRestore({ coexist: true }), true);
  assert.equal(tabC.win.__pigmaPiState().open, true);
  assert.equal(tabC.win.__pigmaPiState().coexisting, true);
  assert.equal(tabC.win.__pigmaPiState().collapsedByPi, false);
  assert.equal(tabC.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), false);
  const coexistRestore = tabC.signals.find(u => u.startsWith('https://pi-panel.ligma.invalid/restore?'));
  assert.ok(coexistRestore, 'Expected /restore signal on Tab C');
  const [cx, , cw] = coexistRestore.split('?')[1].split(',').map(Number);
  assert.equal(cx + cw, tabC.rightSidebar.getBoundingClientRect().left);
});

test('window.__pigmaPiToggleProperties swaps between collapsed and side-by-side coexist modes', () => {
  const h = createHarness();
  assert.equal(h.win.__pigmaPiToggleProperties(), false);

  h.win.__pigmaPiToggle();
  assert.equal(h.win.__pigmaPiState().collapsedByPi, true);
  assert.equal(h.win.__pigmaPiState().coexisting, false);

  // Swap to coexist mode
  assert.equal(h.win.__pigmaPiToggleProperties(), true);
  assert.equal(h.win.__pigmaPiState().collapsedByPi, false);
  assert.equal(h.win.__pigmaPiState().coexisting, true);
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), false);
  assert.ok(h.signals.includes('https://pi-panel.ligma.invalid/coexist?1'));
  const coexistPlace = [...h.signals].reverse().find(u => u.startsWith('https://pi-panel.ligma.invalid/place?'));
  assert.ok(coexistPlace, 'Expected /place signal when entering coexist mode');
  const [cx, , cw] = coexistPlace.split('?')[1].split(',').map(Number);
  assert.equal(cx + cw, h.rightSidebar.getBoundingClientRect().left);

  // Swap back to collapsed full-canvas mode
  assert.equal(h.win.__pigmaPiToggleProperties(), true);
  assert.equal(h.win.__pigmaPiState().collapsedByPi, true);
  assert.equal(h.win.__pigmaPiState().coexisting, false);
  assert.equal(h.rightSidebar.hasAttribute('data-pigma-pi-collapsed'), true);
  assert.ok(h.signals.includes('https://pi-panel.ligma.invalid/coexist?0'));
  const collapsedPlace = [...h.signals].reverse().find(u => u.startsWith('https://pi-panel.ligma.invalid/place?'));
  const [fx, , fw] = collapsedPlace.split('?')[1].split(',').map(Number);
  assert.equal(fx + fw, h.win.innerWidth);
});

test('Ctrl+Shift+` opens Pi Panel with /open_selection and keeps it open if already open', () => {
  const h = createHarness();
  const dispatchCtrlShiftBackquote = () => {
    h.doc.dispatchEvent({
      type: 'keydown',
      ctrlKey: true,
      altKey: false,
      shiftKey: true,
      metaKey: false,
      repeat: false,
      code: 'Backquote',
      key: '~',
      preventDefault() {},
      stopImmediatePropagation() {},
    });
  };

  // Closed -> opens with /open_selection
  dispatchCtrlShiftBackquote();
  assert.equal(h.win.__pigmaPiState().open, true);
  assert.equal(h.win.__pigmaPiState().collapsedByPi, true);
  const firstSel = h.signals.filter(u => u.startsWith('https://pi-panel.ligma.invalid/open_selection?'));
  assert.equal(firstSel.length, 1);

  // Already open -> stays open and emits /open_selection again
  dispatchCtrlShiftBackquote();
  assert.equal(h.win.__pigmaPiState().open, true);
  assert.equal(h.win.__pigmaPiState().collapsedByPi, true);
  const secondSel = h.signals.filter(u => u.startsWith('https://pi-panel.ligma.invalid/open_selection?'));
  assert.equal(secondSel.length, 2);

  // Already open in coexist mode -> stays in coexist mode and emits /open_selection
  h.win.__pigmaPiToggleProperties();
  assert.equal(h.win.__pigmaPiState().coexisting, true);
  dispatchCtrlShiftBackquote();
  assert.equal(h.win.__pigmaPiState().open, true);
  assert.equal(h.win.__pigmaPiState().coexisting, true);
  const thirdSel = h.signals.filter(u => u.startsWith('https://pi-panel.ligma.invalid/open_selection?'));
  assert.equal(thirdSel.length, 3);
  const [sx, , sw] = thirdSel[2].split('?')[1].split(',').map(Number);
  assert.equal(sx + sw, h.rightSidebar.getBoundingClientRect().left);
});

test('double-clicking resizer resets Pi Panel width to 640px and updates localStorage', () => {
  const h = createHarness();
  h.win.__pigmaPiToggle();
  assert.ok(h.resizer, 'resizer element must be mounted');

  // Drag resizer to narrow width (400px)
  h.resizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, preventDefault() {} });
  h.resizer.dispatchEvent({ type: 'pointermove', clientX: h.win.innerWidth - 400 });
  h.resizer.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  assert.equal(h.storage.get('pigma-pi-width'), '400');

  const narrowedPlace = [...h.signals].reverse().find(u => u.startsWith('https://pi-panel.ligma.invalid/place?'));
  assert.ok(narrowedPlace);
  assert.equal(Number(narrowedPlace.split('?')[1].split(',')[2]), 400);

  // Double-click resizer resets width back to 640px
  h.resizer.dispatchEvent({ type: 'dblclick', preventDefault() {} });
  assert.equal(h.storage.get('pigma-pi-width'), '640');
  const resetPlace = [...h.signals].reverse().find(u => u.startsWith('https://pi-panel.ligma.invalid/place?'));
  assert.ok(resetPlace);
  const [rx, , rw] = resetPlace.split('?')[1].split(',').map(Number);
  assert.equal(rw, 640);
  assert.equal(rx + rw, h.win.innerWidth);
});
