import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const scriptPath = path.join(repoRoot, 'src-tauri', 'src', 'pigma_image_tools.js');

class FakeClassList {
  constructor(el) { this.el = el; }
  _set() { return new Set((this.el.className || '').split(/\s+/).filter(Boolean)); }
  _write(set) { this.el.className = [...set].join(' '); }
  add(...names) { const s = this._set(); for (const n of names) if (n) s.add(n); this._write(s); }
  remove(...names) { const s = this._set(); for (const n of names) s.delete(n); this._write(s); }
  toggle(name, force) {
    const s = this._set();
    const on = force === undefined ? !s.has(name) : Boolean(force);
    if (on) s.add(name); else s.delete(name);
    this._write(s);
    return on;
  }
  contains(name) { return this._set().has(name); }
}

class FakeElement {
  constructor(tagName, doc) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
    this.className = '';
    this.classList = new FakeClassList(this);
    this.textContent = '';
    this.innerHTML = '';
    this.title = '';
    this.type = '';
    this.hidden = false;
    this.disabled = false;
    this.dataset = {};
    this.attributes = new Map();
    this.children = [];
    this.parentElement = null;
    this.style = {};
    this.isConnected = true;
    this._rect = { left: 500, top: 820, width: 200, height: 48 };
  }
  setAttribute(name, value) {
    const v = String(value);
    this.attributes.set(name, v);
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
  prepend(...nodes) {
    for (const n of nodes.reverse()) {
      if (!n) continue;
      n.parentElement = this;
      n.isConnected = true;
      this.children.unshift(n);
    }
  }
  insertAdjacentHTML(_pos, html) { this.innerHTML += html; }
  addEventListener() {}
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(c => c !== this);
    this.parentElement = null;
    this.isConnected = false;
  }
  closest(sel) {
    const parts = sel.split(',').map(s => s.trim());
    for (let cur = this; cur; cur = cur.parentElement) {
      if (parts.some(p => matchesSelector(cur, p))) return cur;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const parts = sel.split(',').map(s => s.trim());
    const walk = node => {
      for (const child of node.children ?? []) {
        if (parts.some(p => matchesSelector(child, p))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  getBoundingClientRect() {
    return {
      ...this._rect,
      right: this._rect.left + this._rect.width,
      bottom: this._rect.top + this._rect.height,
    };
  }
  getClientRects() {
    return this.hidden ? [] : [this.getBoundingClientRect()];
  }
}

function matchesSelector(el, sel) {
  if (!el || !sel) return false;
  if (sel === '[data-testid="design-toolbelt-wrapper"]') return el.getAttribute('data-testid') === 'design-toolbelt-wrapper';
  if (sel === '[data-testid="paint-picker-v2-modal"]') return el.getAttribute('data-testid') === 'paint-picker-v2-modal';
  if (sel === '[aria-expanded="true"]') return el.getAttribute('aria-expanded') === 'true';
  if (sel === '[role="menu"]') return el.getAttribute('role') === 'menu';
  if (sel === '[role="listbox"]') return el.getAttribute('role') === 'listbox';
  if (sel === '[data-testid*="dropdown"]') return (el.getAttribute('data-testid') || '').includes('dropdown');
  if (sel === '[data-testid*="menu-content"]') return (el.getAttribute('data-testid') || '').includes('menu-content');
  if (sel === '[data-pigma-image-tools]') return el.hasAttribute('data-pigma-image-tools');
  if (sel === '[data-pigma-image-tools-trigger]') return el.hasAttribute('data-pigma-image-tools-trigger');
  if (sel === '[data-pigma-image-tools-bar]') return el.hasAttribute('data-pigma-image-tools-bar');
  if (sel === '[data-pigma-swapped-bar]') return el.hasAttribute('data-pigma-swapped-bar');
  if (sel === '[data-secondary-toolbelt="true"] > div') return false;
  return false;
}

function createHarness() {
  const rafQueue = [];
  let observerCb = null;
  const doc = {
    body: null,
    head: null,
    documentElement: null,
    createElement(tag) { return new FakeElement(tag, doc); },
    addEventListener() {},
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.append(doc.head, doc.body);

  const toolbelt = new FakeElement('div', doc);
  toolbelt.setAttribute('data-testid', 'design-toolbelt-wrapper');
  toolbelt._rect = { left: 480, top: 836, width: 480, height: 48 };
  const frameChevron = new FakeElement('button', doc);
  frameChevron.setAttribute('aria-expanded', 'false');
  frameChevron._rect = { left: 540, top: 844, width: 24, height: 32 };
  toolbelt.append(frameChevron);
  doc.body.append(toolbelt);

  const figma = {
    editorType: 'figma',
    mode: 'default',
    currentPage: {
      selection: [
        { type: 'RECTANGLE', visible: true, fills: [{ type: 'IMAGE', visible: true, imageHash: 'a' }] },
        { type: 'RECTANGLE', visible: true, fills: [{ type: 'IMAGE', visible: true, imageHash: 'b' }] },
      ],
    },
    on() {},
  };

  const win = {
    location: { hostname: 'www.figma.com' },
    innerWidth: 1440,
    innerHeight: 900,
    figma,
    document: doc,
    Element: FakeElement,
    HTMLButtonElement: FakeElement,
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener: () => {},
    getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
    MutationObserver: class {
      constructor(cb) { observerCb = cb; }
      observe() {}
      disconnect() {}
    },
  };
  win.self = win;
  win.top = win;

  const source = fs.readFileSync(scriptPath, 'utf8');
  vm.runInNewContext(source, {
    window: win,
    top: win,
    document: doc,
    location: win.location,
    Element: FakeElement,
    HTMLButtonElement: FakeElement,
    requestAnimationFrame: win.requestAnimationFrame,
    setInterval: win.setInterval,
    clearInterval: win.clearInterval,
    addEventListener: win.addEventListener,
    getComputedStyle: win.getComputedStyle,
    MutationObserver: win.MutationObserver,
  });

  const flushRaf = () => { while (rafQueue.length > 0) rafQueue.shift()(); };
  flushRaf();
  return { win, doc, toolbelt, frameChevron, flushRaf, triggerMutation: t => observerCb?.([{ target: t }]) };
}

test('multi-select fallback Image Toolbox ducks on bottom toolbelt dropdown/menu and restores on close', () => {
  const h = createHarness();
  const panel = h.doc.body.children.find(el => el.getAttribute('data-pigma-image-tools') === 'panel');
  assert.ok(panel, 'fallback panel should be mounted');
  assert.equal(h.win.__pigmaImageTools.getState().fallback, true);
  assert.equal(h.win.__pigmaImageTools.getState().ducked, false);
  assert.equal(panel.hidden, false);

  // Open Frame dropdown via aria-expanded="true" inside bottom toolbelt
  h.frameChevron.setAttribute('aria-expanded', 'true');
  h.triggerMutation(h.frameChevron);
  h.flushRaf();
  assert.equal(h.win.__pigmaImageTools.getState().ducked, true);
  assert.equal(panel.hidden, true);
  assert.equal(panel.dataset.pigmaDucked, 'true');

  // Close dropdown
  h.frameChevron.setAttribute('aria-expanded', 'false');
  h.triggerMutation(h.frameChevron);
  h.flushRaf();
  assert.equal(h.win.__pigmaImageTools.getState().ducked, false);
  assert.equal(panel.hidden, false);
  assert.equal(panel.dataset.pigmaDucked, undefined);

  // Open a floating bottom role="menu" portal
  const menu = new FakeElement('div', h.doc);
  menu.setAttribute('role', 'menu');
  menu._rect = { left: 520, top: 640, width: 180, height: 190 };
  h.doc.body.append(menu);
  h.triggerMutation(menu);
  h.flushRaf();
  assert.equal(h.win.__pigmaImageTools.getState().ducked, true);
  assert.equal(panel.hidden, true);

  // Close floating menu
  menu.remove();
  h.triggerMutation(h.doc.body);
  h.flushRaf();
  assert.equal(h.win.__pigmaImageTools.getState().ducked, false);
  assert.equal(panel.hidden, false);
});

test('Image Toolbox icons and labels match native 24x24 optical weight and font spec', () => {
  const source = fs.readFileSync(scriptPath, 'utf8');
  assert.match(source, /const TOOL_ICONS = \{\s*\.\.\.BAR_TOOL_ICONS,/);
  assert.doesNotMatch(source, /stroke-width="1\.35"/);
  assert.doesNotMatch(source, /stroke-width="1\.6"/);
  assert.match(source, /width: 24px;\s*height: 24px;/);
  assert.match(source, /font: var\(--ligma-regular, 450\) 11px\/16px/);
  assert.match(source, /clone\.setAttribute\("width", "24"\)/);
  assert.match(source, /clone\.setAttribute\("height", "24"\)/);
});
