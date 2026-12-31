import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginsRsPath = path.resolve(__dirname, "..", "src-tauri", "src", "plugins.rs");

function extractPageJs() {
  const rust = fs.readFileSync(pluginsRsPath, "utf8");
  const match = rust.match(/const PAGE_JS: &str = r##"(?<page>[\s\S]*?)"##;/);
  assert.ok(match?.groups?.page, "Could not locate PAGE_JS in src-tauri/src/plugins.rs");
  return match.groups.page.replace("__LIGMA_TOKEN__", "test-token");
}

const pageJsSource = extractPageJs();

class MockClassList {
  constructor(el) {
    this.el = el;
    this._set = new Set();
  }
  syncFromString(str) {
    this._set = new Set(String(str || "").split(/\s+/).filter(Boolean));
  }
  syncToString() {
    this.el._className = [...this._set].join(" ");
  }
  add(...names) {
    for (const n of names) if (n) this._set.add(n);
    this.syncToString();
  }
  remove(...names) {
    for (const n of names) this._set.delete(n);
    this.syncToString();
  }
  toggle(name, force) {
    const has = this._set.has(name);
    const next = force === undefined ? !has : !!force;
    if (next) this._set.add(name);
    else this._set.delete(name);
    this.syncToString();
    return next;
  }
  contains(name) {
    return this._set.has(name);
  }
}

class MockElement {
  constructor(tagName, doc) {
    this.tagName = String(tagName || "div").toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.listeners = new Map();
    this._className = "";
    this.classList = new MockClassList(this);
    this._text = "";
    this._innerHTML = "";
    this.value = "";
    this.id = "";
    this.type = "";
    this.alt = "";
    this.draggable = false;
    this.src = "";
    this.role = "";
    this.tabIndex = 0;
    this.offsetParent = {};
  }
  get className() {
    return this._className;
  }
  set className(val) {
    this._className = String(val || "");
    this.classList.syncFromString(this._className);
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(val) {
    this._text = String(val ?? "");
    this.children = [];
  }
  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(val) {
    this._innerHTML = String(val ?? "");
    if (this._innerHTML && this.children.length === 0) {
      const tagMatch = this._innerHTML.match(/^<([a-z0-9-]+)/i);
      if (tagMatch) {
        const child = new MockElement(tagMatch[1], this.ownerDocument);
        child.parentElement = this;
        this.children.push(child);
      }
    }
  }
  get firstChild() {
    return this.children[0] ?? null;
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get previousElementSibling() {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx > 0 ? this.parentElement.children[idx - 1] : null;
  }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === this.ownerDocument.documentElement) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === "id") this.id = String(v);
    if (k === "role") this.role = String(v);
  }
  getAttribute(k) {
    if (k === "id") return this.id || null;
    if (k === "role") return this.role || null;
    return this.attributes.get(k) ?? null;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      if (node.parentElement) node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }
  prepend(...nodes) {
    for (const node of [...nodes].reverse()) {
      if (!node) continue;
      if (node.parentElement) node.remove();
      node.parentElement = this;
      this.children.unshift(node);
    }
  }
  after(...nodes) {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    let idx = siblings.indexOf(this);
    for (const node of nodes) {
      if (!node) continue;
      if (node.parentElement) node.remove();
      node.parentElement = this.parentElement;
      siblings.splice(idx + 1, 0, node);
      idx += 1;
    }
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }
  replaceWith(replacement) {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    const idx = siblings.indexOf(this);
    if (idx >= 0) {
      this.parentElement = null;
      replacement.parentElement = siblings[idx]?.parentElement ?? null;
      if (replacement.parentElement === null) {
        // Walk from replacement or keep sibling parent
        const parent = this._lastParent;
        replacement.parentElement = parent;
      }
      siblings[idx] = replacement;
    }
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this._lastParent = this.parentElement;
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
  addEventListener(type, fn, opts) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push({ fn, once: !!opts?.once });
  }
  dispatchEvent(event) {
    const list = [...(this.listeners.get(event.type) ?? [])];
    event.target ??= this;
    event.preventDefault ??= () => {};
    event.stopPropagation ??= () => {};
    for (const entry of list) {
      if (entry.once) {
        const arr = this.listeners.get(event.type);
        const idx = arr.indexOf(entry);
        if (idx >= 0) arr.splice(idx, 1);
      }
      entry.fn(event);
    }
  }
  click() {
    this.dispatchEvent({ type: "click", detail: 1 });
  }
  focus() {}
  getBoundingClientRect() {
    return { top: 80, left: 8, right: 48, bottom: 112, width: 40, height: 32, x: 8, y: 80 };
  }
  matches(selector) {
    const sel = selector.trim();
    if (sel.startsWith("#")) return this.id === sel.slice(1);
    if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
    const attrMatch = sel.match(/^\[([a-z0-9-]+)="([^"]+)"\]$/i);
    if (attrMatch) {
      const key = attrMatch[1];
      if (this.getAttribute(key) === attrMatch[2]) return true;
      if (key.startsWith("data-")) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        return String(this.dataset[camel] ?? "") === attrMatch[2];
      }
      return false;
    }
    const attrExist = sel.match(/^\[([a-z0-9-]+)\]$/i);
    if (attrExist) return this.attributes.has(attrExist[1]);
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }
  querySelectorAll(selector) {
    const out = [];
    const parts = selector.trim().split(/\s+/);
    if (parts.length === 2 && !selector.includes(">")) {
      for (const ancestor of this.querySelectorAll(parts[0])) {
        out.push(...ancestor.querySelectorAll(parts[1]));
      }
      return out;
    }
    const check = (node) => {
      if (selector === '[data-testid="navigation-bar"] > [data-testid="navigation-bar-top-section"]') {
        if (node.getAttribute("data-testid") === "navigation-bar-top-section" && node.parentElement?.getAttribute("data-testid") === "navigation-bar") {
          out.push(node);
        }
      } else if (selector === ":scope > button") {
        // Handled separately below
      } else if (selector === '[data-testid="tab-extensions"]') {
        if (node.getAttribute("data-testid") === "tab-extensions") out.push(node);
      } else if (selector === '[role="separator"]') {
        if (node.getAttribute("role") === "separator") out.push(node);
      } else if (node.matches(selector)) {
        out.push(node);
      }
      for (const child of node.children) check(child);
    };
    if (selector === ":scope > button") {
      return this.children.filter((c) => c.tagName === "BUTTON");
    }
    for (const child of this.children) check(child);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

// Keep replacement.parentElement accurate in replaceWith
const origReplaceWith = MockElement.prototype.replaceWith;
MockElement.prototype.replaceWith = function (replacement) {
  const parent = this.parentElement;
  if (!parent) return;
  const idx = parent.children.indexOf(this);
  if (idx >= 0) {
    this.parentElement = null;
    replacement.parentElement = parent;
    parent.children[idx] = replacement;
  }
};

function createDockHarness({ savedPlugins = [], devPlugins = [], pinned = [], localIcons = null, rail = { plugins: true, widgets: true } } = {}) {
  const signals = [];
  const ranSaved = [];
  const timers = new Map();
  let nextTimer = 1;

  const doc = {
    documentElement: null,
    head: null,
    body: null,
    createElement: (tag) => new MockElement(tag, doc),
    getElementById(id) {
      return doc.documentElement.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return doc.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.documentElement.querySelectorAll(sel);
    },
  };
  doc.documentElement = new MockElement("html", doc);
  doc.head = new MockElement("head", doc);
  doc.body = new MockElement("body", doc);
  doc.body.dataset.editorTheme = "figma";
  doc.documentElement.append(doc.head, doc.body);

  // Figma navigation bar scaffold
  const navBar = doc.createElement("div");
  navBar.setAttribute("data-testid", "navigation-bar");
  const topSection = doc.createElement("div");
  topSection.setAttribute("data-testid", "navigation-bar-top-section");
  const sep = doc.createElement("div");
  sep.setAttribute("role", "separator");
  sep.className = "figma-sep";
  topSection.append(sep);
  navBar.append(topSection);
  doc.body.append(navBar);

  // Mock Figma webpack modules for saved plugins
  const savedStoreState = {
    installedPluginVersions: {
      loaded: true,
      plugins: Object.fromEntries(savedPlugins.map((p) => [p.plugin_id, p])),
    },
    currentUserOrgId: null,
  };
  const reduxStore = {
    getState: () => savedStoreState,
    subscribe: () => () => {},
  };
  const modules = {
    store: () => {
      /* This API is intended only for debugging */
      return { store: reduxStore };
    },
    runner: () => {
      /* runExtensionMenuAction: Expected PluginsMenuArgs */
      return {
        runExtensionMenuAction: (ctx, source, action) => {
          ranSaved.push({ source, action, allSavedPlugins: ctx.allSavedPlugins });
        },
        makeMenuItem: (item, mkCb) => {
          if (item.type === "run-menu-action") {
            return { displayText: item.name, callback: mkCb(item) };
          }
          // case"run-menu-action":return{displayText:
          return { displayText: item.name, callback: mkCb(item) };
        },
      };
    },
    manifestMenu: () => {
      /* return{type:"submenu",subtype:"manifest",name: */
      return {
        buildManifestMenu: (menu, plugin) => {
          /* subtype:"manifest" */
          return menu.map((item) => ({
            type: "run-menu-action",
            name: item.name,
            menuAction: { type: "run-menu-action", pluginId: plugin.plugin_id, command: item.command || "" },
          }));
        },
      };
    },
    shortcuts: () => {
      /* [CustomKeyboardShortcuts] no menu action found */
      const mkCtx = (state, view) => ({ state, view, allSavedPlugins: {} });
      const getEditor = () => ({});
      return {
        trigger: (s) => (0, mkCtx)(s, (0, getEditor)()),
      };
    },
  };
  const req = (id) => modules[id]?.({}, {}, req);
  req.m = modules;

  const globalListeners = new Map();
  let rafQueue = [];
  const sandbox = {
    location: { hostname: "www.figma.com", pathname: "/design/abc123/Test" },
    navigator: { userAgent: "Windows" },
    document: doc,
    window: null,
    innerWidth: 1280,
    innerHeight: 800,
    DOMRect: class {
      constructor(x = 0, y = 0, width = 0, height = 0) {
        Object.assign(this, { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
      }
    },
    performance: { now: () => 10000 },
    console,
    URLSearchParams,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame(fn) {
      rafQueue.push(fn);
    },
    setTimeout(fn, ms = 0) {
      const id = nextTimer++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    addEventListener(type, fn) {
      if (!globalListeners.has(type)) globalListeners.set(type, []);
      globalListeners.get(type).push(fn);
    },
    open(url) {
      const parsed = new URL(url);
      signals.push({
        path: parsed.pathname,
        params: Object.fromEntries(parsed.searchParams.entries()),
      });
    },
    rspackChunk_figma_web_bundler: {
      push(chunk) {
        chunk[2](req);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  sandbox.globalThis = sandbox;

  modules[101] = () => ({ ctx: (state, view) => ({ state, view, allSavedPlugins: {} }) });
  modules[102] = () => ({ ed: () => ({}) });
  const makeMenuItem = (item, mkCb) => {
    // case"run-menu-action":return{displayText:
    return { displayText: item.name, callback: mkCb(item) };
  };
  const runExtFn = (ctx, source, action) => {
    // runExtensionMenuAction
    ranSaved.push({ source, action, pluginIds: Object.keys(ctx.allSavedPlugins || {}) });
  };
  const buildMenu = (menu, plugin) => {
    // subtype:"manifest"
    return menu.map((item) => ({
      type: "run-menu-action",
      name: item.name,
      menuAction: { type: "run-menu-action", pluginId: plugin.plugin_id, command: item.command || "" },
    }));
  };
  modules.store = () => {
    /* This API is intended only for debugging */
    return { store: reduxStore };
  };
  modules.runner = () => {
    /* runExtensionMenuAction: Expected PluginsMenuArgs */
    return { runExtensionMenuAction: runExtFn, makeMenuItem };
  };
  modules.manifestMenu = () => {
    /* return{type:"submenu",subtype:"manifest",name: */
    return { buildMenu };
  };
  modules.shortcuts = function(m,e,r){
    /* [CustomKeyboardShortcuts] no menu action found */
    let a=r(101),b=r(102);
    const s = null;
    return { go: () => (0,a.ctx)(s,(0,b.ed)()) };
  };

  vm.runInNewContext(pageJsSource, sandbox);

  const flush = () => {
    while (rafQueue.length) {
      const batch = rafQueue;
      rafQueue = [];
      for (const fn of batch) fn();
    }
  };

  sandbox.__ligmaDevPlugins.set(devPlugins, rail, false, {
    pinned,
    localIcons: localIcons ?? { byManifest: {}, byId: {}, byName: {} },
  });
  flush();

  return { doc, sandbox, signals, ranSaved, flush };
}

test("empty state shows only minimal + button without auto-listing plugins", () => {
  const h = createDockHarness({
    devPlugins: [{ id: "dev1", manifest: "C:\\a\\manifest.json", name: "Local Dev", editorTypes: ["figma"], commands: [], problem: null }],
    savedPlugins: [{ plugin_id: "s1", name: "Saved One", redirect_icon_url: "https://cdn.example.com/s1.png", manifest: { editorType: ["figma"] } }],
    pinned: [],
  });

  const rail = h.doc.getElementById("ligma-rail");
  assert.ok(rail, "rail should render in empty state");
  const buttons = rail.querySelectorAll(":scope > button");
  assert.equal(buttons.length, 1, "only + button should be rendered when nothing is pinned");
  assert.equal(buttons[0].dataset.ligmaDockAdd, "true");
  assert.equal(buttons[0].getAttribute("aria-label"), "固定插件");
});

test("clicking + opens search-and-pin popover merging dev and saved plugins", () => {
  const h = createDockHarness({
    devPlugins: [{ id: "dev1", manifest: "C:\\a\\manifest.json", name: "Power-Slice", editorTypes: ["figma"], commands: [], problem: null }],
    savedPlugins: [{ plugin_id: "s1", name: "Unsplash", redirect_icon_url: "https://cdn.example.com/u.png", manifest: { editorType: ["figma"] } }],
    pinned: [],
  });

  const addBtn = h.doc.querySelector('[data-ligma-dock-add="true"]');
  addBtn.click();

  const popover = h.doc.querySelector(".ligma-dock-popover");
  assert.ok(popover, "popover should open on + click");
  assert.equal(popover.querySelectorAll(".ligma-dock-item").length, 2, "should merge dev and saved plugins");

  // Search filters merged candidates
  const input = popover.querySelector(".ligma-dock-search");
  input.value = "slice";
  input.dispatchEvent({ type: "input" });
  const filtered = popover.querySelectorAll(".ligma-dock-item");
  assert.equal(filtered.length, 1);
  assert.ok(filtered[0].textContent.includes("Power-Slice"));

  // Pinning sends dock-pin signal and updates the rail immediately
  const pinBtn = filtered[0].querySelector(".ligma-dock-pin-btn");
  assert.equal(pinBtn.textContent, "固定");
  pinBtn.click();
  assert.equal(h.signals.at(-1).path, "/dock-pin");
  assert.equal(h.signals.at(-1).params.id, "dev1");
  assert.equal(h.signals.at(-1).params.source, "dev");

  const railButtons = h.doc.getElementById("ligma-rail").querySelectorAll(":scope > button");
  assert.equal(railButtons.length, 2, "pinned plugin + add button");

  // Unpinning from popover sends dock-unpin
  const refreshedPinBtn = popover.querySelector(".ligma-dock-pin-btn");
  assert.equal(refreshedPinBtn.textContent, "已固定");
  refreshedPinBtn.click();
  assert.equal(h.signals.at(-1).path, "/dock-unpin");
  assert.equal(h.signals.at(-1).params.id, "dev1");
});

test("icon fallback chain: Figma icon -> local icon.png -> first character", () => {
  const h = createDockHarness({
    devPlugins: [
      { id: "dev1", manifest: "C:\\a\\manifest.json", name: "Power-Slice", editorTypes: ["figma"], commands: [], problem: null },
      { id: "dev2", manifest: "C:\\b\\manifest.json", name: "alpha tool", editorTypes: ["figma"], commands: [], problem: null },
    ],
    savedPlugins: [
      { plugin_id: "s1", name: "BothIcons", redirect_icon_url: "https://cdn.example.com/official.png", manifest: { editorType: ["figma"] } },
    ],
    localIcons: {
      byManifest: { "C:\\a\\manifest.json": "data:image/png;base64,LOCALA" },
      byId: { s1: "data:image/png;base64,LOCALS1", dev1: "data:image/png;base64,LOCALA" },
      byName: { "power-slice": "data:image/png;base64,LOCALA", bothicons: "data:image/png;base64,LOCALS1" },
    },
    pinned: [
      { id: "s1", name: "BothIcons", source: "saved", iconUrl: "" },
      { id: "dev1", name: "Power-Slice", source: "dev", manifest: "C:\\a\\manifest.json", iconUrl: "" },
      { id: "dev2", name: "alpha tool", source: "dev", manifest: "C:\\b\\manifest.json", iconUrl: "" },
    ],
  });

  const railButtons = h.doc.getElementById("ligma-rail").querySelectorAll(":scope > button");
  assert.equal(railButtons.length, 4);

  // 1) Official Figma icon takes priority over local icon.png
  const img1 = railButtons[0].querySelector(".ligma-rail-image");
  assert.equal(img1.src, "https://cdn.example.com/official.png");

  // On error, falls back to local icon.png
  img1.dispatchEvent({ type: "error" });
  const img1Fallback = railButtons[0].querySelector(".ligma-rail-image");
  assert.equal(img1Fallback.src, "data:image/png;base64,LOCALS1");

  // On second error, falls back to first character
  img1Fallback.dispatchEvent({ type: "error" });
  const letter1 = railButtons[0].querySelector(".ligma-dock-letter");
  assert.equal(letter1.textContent, "B");

  // 2) Dev plugin without Figma icon uses local icon.png
  const img2 = railButtons[1].querySelector(".ligma-rail-image");
  assert.equal(img2.src, "data:image/png;base64,LOCALA");

  // 3) Plugin with no icons falls back directly to uppercased first character
  const letter3 = railButtons[2].querySelector(".ligma-dock-letter");
  assert.equal(letter3.textContent, "A");
});

test("click runs remembered command and right-click supports move up/down, choose command, unpin", () => {
  const h = createDockHarness({
    devPlugins: [
      {
        id: "dev1",
        manifest: "C:\\a\\manifest.json",
        name: "MultiTool",
        editorTypes: ["figma"],
        commands: [["设置", "settings"], ["导出 PNG", "export"], ["压缩", "compress"]],
        problem: null,
      },
      { id: "dev2", manifest: "C:\\b\\manifest.json", name: "SimpleTool", editorTypes: ["figma"], commands: [], problem: null },
    ],
    pinned: [
      { id: "dev1", name: "MultiTool", source: "dev", manifest: "C:\\a\\manifest.json", iconUrl: "", command: "compress" },
      { id: "dev2", name: "SimpleTool", source: "dev", manifest: "C:\\b\\manifest.json", iconUrl: "" },
    ],
  });

  const railButtons = () => h.doc.getElementById("ligma-rail").querySelectorAll(":scope > button");

  // Click runs remembered command "compress"
  railButtons()[0].click();
  assert.equal(h.signals.at(-1).path, "/run");
  assert.equal(h.signals.at(-1).params.command, "compress");

  // Right-click on first entry shows 下移, 选择命令…, 取消固定 (no 上移)
  railButtons()[0].dispatchEvent({ type: "contextmenu", clientX: 20, clientY: 80 });
  const menuItems = () => h.doc.querySelectorAll(".ligma-menu [role=\"menuitem\"]");
  assert.deepEqual(menuItems().map((el) => el.textContent), ["下移", "选择命令…", "取消固定"]);

  // Choose command… updates remembered command and runs it
  menuItems()[1].click();
  const cmdItems = menuItems();
  assert.equal(cmdItems.length, 3);
  assert.ok(cmdItems[2].textContent.startsWith("✓ "));
  cmdItems[1].click();
  assert.ok(h.signals.some((s) => s.path === "/dock-command" && s.params.id === "dev1" && s.params.command === "export"));
  assert.ok(h.signals.some((s) => s.path === "/run" && s.params.command === "export"));

  // Move down
  railButtons()[0].dispatchEvent({ type: "contextmenu", clientX: 20, clientY: 80 });
  menuItems()[0].click();
  assert.equal(h.signals.at(-1).path, "/dock-move");
  assert.equal(h.signals.at(-1).params.id, "dev1");
  assert.equal(h.signals.at(-1).params.dir, "down");
  assert.equal(railButtons()[0].dataset.ligmaKey, "dev2");
  assert.equal(railButtons()[1].dataset.ligmaKey, "dev1");

  // Right-click on second entry shows 上移 and unpin removes it
  railButtons()[1].dispatchEvent({ type: "contextmenu", clientX: 20, clientY: 120 });
  assert.deepEqual(menuItems().map((el) => el.textContent), ["上移", "选择命令…", "取消固定"]);
  menuItems()[2].click();
  assert.equal(h.signals.at(-1).path, "/dock-unpin");
  assert.equal(h.signals.at(-1).params.id, "dev1");
});

test("missing pinned entry shows disabled state and Chinese toast on click", () => {
  const h = createDockHarness({
    pinned: [{ id: "gone-id", name: "已删除插件", source: "saved", iconUrl: "" }],
  });

  const btn = h.doc.getElementById("ligma-rail").querySelectorAll(":scope > button")[0];
  assert.ok(btn.classList.contains("ligma-dock-missing"));
  btn.click();

  const toast = h.doc.querySelector(".ligma-dock-toast");
  assert.ok(toast, "toast should appear on missing plugin click");
  assert.ok(toast.textContent.includes("找不到插件「已删除插件」"));
});

test("disabling rail.plugins hides the Plugin Dock", () => {
  const h = createDockHarness({
    rail: { plugins: false, widgets: true },
    pinned: [{ id: "s1", name: "Saved One", source: "saved", iconUrl: "" }],
  });

  assert.equal(h.doc.getElementById("ligma-rail"), null);
});
