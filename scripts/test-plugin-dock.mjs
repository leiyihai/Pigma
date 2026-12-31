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

function createDockHarness({
  savedPlugins = [],
  devPlugins = [],
  pinned = [],
  localIcons = null,
  rail = { plugins: true, widgets: true },
  recentlyUsedPlugins = undefined,
  publishedPlugins = undefined,
  localStorageData = {},
  fetchImpl = null,
} = {}) {
  const signals = [];
  const ranSaved = [];
  const fetchCalls = [];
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

  // Mock Figma webpack modules for saved and recent plugins
  const savedStoreState = {
    installedPluginVersions: {
      loaded: true,
      plugins: Object.fromEntries(savedPlugins.map((p) => [p.plugin_id, p])),
    },
    currentUserOrgId: null,
    user: { id: "user-42" },
    ...(recentlyUsedPlugins !== undefined ? { recentlyUsedPlugins } : {}),
    ...(publishedPlugins !== undefined ? { publishedPlugins } : {}),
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

  const storageMap = new Map(Object.entries(localStorageData));
  const mockLocalStorage = {
    get length() {
      return storageMap.size;
    },
    key(index) {
      return [...storageMap.keys()][index] ?? null;
    },
    getItem(key) {
      return storageMap.has(key) ? storageMap.get(key) : null;
    },
    setItem(key, value) {
      storageMap.set(String(key), String(value));
    },
    removeItem(key) {
      storageMap.delete(String(key));
    },
  };

  const globalListeners = new Map();
  let rafQueue = [];
  const sandbox = {
    location: { hostname: "www.figma.com", pathname: "/design/abc123/Test" },
    navigator: { userAgent: "Windows" },
    document: doc,
    window: null,
    localStorage: mockLocalStorage,
    fetch: fetchImpl
      ? async (url, opts) => {
          fetchCalls.push({ url, opts });
          return fetchImpl(url, opts);
        }
      : undefined,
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

  return { doc, sandbox, signals, ranSaved, fetchCalls, localStorage: mockLocalStorage, flush };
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

test("clicking + opens search-and-pin popover merging dev, builtin and saved plugins", () => {
  const h = createDockHarness({
    devPlugins: [{ id: "dev1", manifest: "C:\\a\\manifest.json", name: "Power-Slice", editorTypes: ["figma"], commands: [], problem: null }],
    savedPlugins: [{ plugin_id: "s1", name: "Unsplash", redirect_icon_url: "https://cdn.example.com/u.png", manifest: { editorType: ["figma"] } }],
    pinned: [],
  });

  const addBtn = h.doc.querySelector('[data-ligma-dock-add="true"]');
  addBtn.click();

  const popover = h.doc.querySelector(".ligma-dock-popover");
  assert.ok(popover, "popover should open on + click");
  // dev Power-Slice (overrides builtin Power-Slice) + builtin 图片工具箱 + saved Unsplash
  assert.equal(popover.querySelectorAll(".ligma-dock-item").length, 3, "should merge dev, non-overridden builtin, and saved plugins");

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

test("migrated pinned entries resolve across dev, saved, and Pigma built-in plugins", () => {
  const h = createDockHarness({
    devPlugins: [
      { id: "dev-export", manifest: "C:\\Tools\\Export\\manifest.json", name: "My Dev Exporter", editorTypes: ["figma"], commands: [], problem: null },
    ],
    savedPlugins: [
      { plugin_id: "saved-html-1", name: "选区导出 HTML", redirect_icon_url: "https://cdn.example.com/html.png", manifest: { editorType: ["figma"] } },
      { plugin_id: "saved-fw-2", name: "Figwright", icon_url: "https://cdn.example.com/fw.png", manifest: { editorType: ["figma"] } },
    ],
    localIcons: {
      byManifest: { "C:\\Tools\\Export\\manifest.json": "data:image/png;base64,DEVICON" },
      byId: { "dev-export": "data:image/png;base64,DEVICON" },
      byName: { "my dev exporter": "data:image/png;base64,DEVICON" },
    },
    pinned: [
      // Legacy migrated built-in plugin by name (with legacy source: "dev")
      { id: "legacy-matting", name: "图片工具箱", source: "dev", iconUrl: "" },
      // Built-in Power-Slice by id
      { id: "figma-project-assets-nine-slice", name: "Power-Slice", source: "saved", iconUrl: "" },
      // Legacy migrated saved plugin marked development:true with mismatched id
      { id: "legacy-html-id", name: " 选区导出 HTML ", source: "dev", development: true, iconUrl: "" },
      // Legacy migrated saved plugin using icon_url and name: prefix
      { id: "name:figwright", name: "Figwright", source: "saved", iconUrl: "" },
      // Legacy migrated dev plugin with different drive letter casing in manifest
      { id: "legacy-dev", name: "My Dev Exporter", source: "saved", manifest: "c:/tools/export/manifest.json", iconUrl: "" },
    ],
  });

  const railButtons = h.doc.getElementById("ligma-rail").querySelectorAll(":scope > button");
  assert.equal(railButtons.length, 6, "5 pinned + 1 add button");
  for (let i = 0; i < 5; i++) {
    assert.equal(railButtons[i].classList.contains("ligma-dock-missing"), false, `pinned[${i}] should resolve`);
  }

  // Clicking built-in 图片工具箱 launches /run-builtin without missing toast
  railButtons[0].click();
  assert.equal(h.signals.at(-1).path, "/run-builtin");
  assert.equal(h.signals.at(-1).params.id, "figma-project-assets-image-matting");
  assert.equal(h.doc.querySelector(".ligma-dock-toast"), null);

  // Clicking built-in Power-Slice launches /run-builtin
  railButtons[1].click();
  assert.equal(h.signals.at(-1).path, "/run-builtin");
  assert.equal(h.signals.at(-1).params.id, "figma-project-assets-nine-slice");

  // Migrated saved plugins get their live Figma icons instead of fallback letters
  assert.equal(railButtons[2].querySelector(".ligma-rail-image")?.src, "https://cdn.example.com/html.png");
  assert.equal(railButtons[3].querySelector(".ligma-rail-image")?.src, "https://cdn.example.com/fw.png");

  // Clicking migrated saved plugin runs it through Figma's runner
  railButtons[2].click();
  assert.equal(h.ranSaved.at(-1)?.action?.pluginId, "saved-html-1");

  // Migrated dev plugin gets its local icon.png and runs via /run
  assert.equal(railButtons[4].querySelector(".ligma-rail-image")?.src, "data:image/png;base64,DEVICON");
  railButtons[4].click();
  assert.equal(h.signals.at(-1).path, "/run");
  assert.equal(h.signals.at(-1).params.manifest, "C:\\Tools\\Export\\manifest.json");
});

test("add popover flips upward and clamps inside viewport when + is near the bottom", () => {
  const h = createDockHarness({
    savedPlugins: Array.from({ length: 12 }, (_, i) => ({
      plugin_id: `s${i}`,
      name: `Plugin ${i}`,
      redirect_icon_url: `https://cdn.example.com/p${i}.png`,
      manifest: { editorType: ["figma"] },
    })),
    pinned: [],
  });

  // Simulate + button near the bottom of an 800px tall window
  h.sandbox.innerHeight = 800;
  const addBtn = h.doc.querySelector('[data-ligma-dock-add="true"]');
  addBtn.getBoundingClientRect = () => ({ top: 740, bottom: 772, left: 8, right: 48, width: 40, height: 32, x: 8, y: 740 });

  // Simulate realistic rendered height of popover with 14 items (~420px capped)
  const origCreate = h.doc.createElement;
  h.doc.createElement = (tag) => {
    const node = origCreate(tag);
    const origRect = node.getBoundingClientRect.bind(node);
    node.getBoundingClientRect = () => {
      if (node.classList.contains("ligma-dock-popover")) {
        const list = node.querySelector(".ligma-dock-list");
        const contentHeight = 96 + (list?.children.length ?? 0) * 38;
        const maxH = parseInt(node.style.maxHeight || "420", 10);
        const height = Math.min(maxH, contentHeight);
        return { top: 0, left: 0, right: 280, bottom: height, width: 280, height, x: 0, y: 0 };
      }
      return origRect();
    };
    return node;
  };

  addBtn.click();
  const popover = h.doc.querySelector(".ligma-dock-popover");
  assert.ok(popover, "popover should open");
  const top = parseInt(popover.style.top, 10);
  const maxHeight = parseInt(popover.style.maxHeight, 10);
  assert.equal(maxHeight, 420);
  assert.ok(top >= 12, `top (${top}) must be >= 12`);
  assert.ok(top + maxHeight <= 800 - 12, `popover bottom (${top + maxHeight}) must be <= ${800 - 12}`);

  // Also test a very short viewport (320px tall)
  h.sandbox.innerHeight = 320;
  addBtn.getBoundingClientRect = () => ({ top: 270, bottom: 302, left: 8, right: 48, width: 40, height: 32, x: 8, y: 270 });
  const input = popover.querySelector(".ligma-dock-search");
  input.value = "Plugin";
  input.dispatchEvent({ type: "input" });
  const shortMaxH = parseInt(popover.style.maxHeight, 10);
  const shortTop = parseInt(popover.style.top, 10);
  assert.equal(shortMaxH, 320 - 24);
  assert.ok(shortTop >= 12);
  assert.ok(shortTop + shortMaxH <= 320 - 12);
});

test("discovers recent community plugins via localStorage + /api/plugins/batch, supports pinning, icons, commands, caching and refresh", async () => {
  let batchCount = 0;
  const h = createDockHarness({
    localStorageData: {
      "recent-plugins-figma-design": JSON.stringify([
        { id: "738806869514947557" },
      ]),
    },
    fetchImpl: async (url, opts) => {
      batchCount += 1;
      assert.equal(url, "https://www.figma.com/api/plugins/batch");
      assert.equal(opts.method, "POST");
      assert.equal(opts.credentials, "include");
      const body = JSON.parse(opts.body);
      assert.deepEqual(body.ids, ["738806869514947557"]);
      return {
        ok: true,
        async json() {
          return {
            meta: [
              {
                id: "738806869514947557",
                current_plugin_version_id: "v100",
                versions: {
                  v100: {
                    id: "v100",
                    name: "Mockplus for Enterprise",
                    redirect_icon_url: "/community/plugin/738806869514947557/icon",
                    manifest: {
                      name: "Mockplus for Enterprise",
                      editorType: ["figma"],
                      menu: [
                        { name: "设置", command: "settings" },
                        { name: "上传设计稿", command: "upload" },
                      ],
                    },
                  },
                },
              },
            ],
          };
        },
      };
    },
  });

  // Wait for async /api/plugins/batch hydration microtasks and flush rAF
  await new Promise((resolve) => setTimeout(resolve, 10));
  h.flush();
  assert.equal(batchCount, 1);

  const addBtn = h.doc.querySelector('[data-ligma-dock-add="true"]');
  addBtn.click();
  const popover = h.doc.querySelector(".ligma-dock-popover");
  assert.ok(popover);

  // Searching "mock" finds Mockplus for Enterprise with badge "最近使用" and normalized icon URL
  const input = popover.querySelector(".ligma-dock-search");
  input.value = "mock";
  input.dispatchEvent({ type: "input" });
  const items = popover.querySelectorAll(".ligma-dock-item");
  assert.equal(items.length, 1);
  assert.ok(items[0].textContent.includes("Mockplus for Enterprise"));
  assert.equal(items[0].querySelector(".ligma-dock-item-badge").textContent, "最近使用");
  assert.equal(
    items[0].querySelector(".ligma-rail-image").src,
    "https://www.figma.com/community/plugin/738806869514947557/icon",
  );

  // Pinning sends dock-pin with source=recent, id, name, and iconUrl
  items[0].querySelector(".ligma-dock-pin-btn").click();
  const pinSignal = h.signals.at(-1);
  assert.equal(pinSignal.path, "/dock-pin");
  assert.equal(pinSignal.params.id, "738806869514947557");
  assert.equal(pinSignal.params.name, "Mockplus for Enterprise");
  assert.equal(pinSignal.params.source, "recent");
  assert.equal(pinSignal.params.iconUrl, "https://www.figma.com/community/plugin/738806869514947557/icon");

  // Rail button renders icon and runs default non-settings command via runSaved even though not in SavedResources
  const railButtons = h.doc.getElementById("ligma-rail").querySelectorAll(":scope > button");
  assert.equal(railButtons.length, 2);
  assert.equal(
    railButtons[0].querySelector(".ligma-rail-image").src,
    "https://www.figma.com/community/plugin/738806869514947557/icon",
  );
  railButtons[0].click();
  assert.equal(h.ranSaved.at(-1)?.action?.pluginId, "738806869514947557");
  assert.equal(h.ranSaved.at(-1)?.action?.command, "upload");
  assert.ok(h.ranSaved.at(-1)?.pluginIds?.includes("738806869514947557"));

  // Re-opening popover uses in-memory cache without another fetch
  h.doc.querySelector('[data-ligma-dock-add="true"]').click(); // close
  h.doc.querySelector('[data-ligma-dock-add="true"]').click(); // reopen
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(batchCount, 1, "cached recent plugins should not re-fetch on reopen");

  // Clicking "刷新" clears cache, re-fetches /api/plugins/batch, and signals /dock-refresh
  const refreshBtn = h.doc.querySelector(".ligma-dock-action");
  assert.equal(refreshBtn.textContent, "刷新");
  refreshBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  h.flush();
  assert.equal(batchCount, 2, "clicking refresh should re-fetch /api/plugins/batch");
  assert.equal(h.signals.at(-1).path, "/dock-refresh");
});

test("discovers Redux recent/published plugins and deduplicates against dev, builtin, and saved plugins", () => {
  const h = createDockHarness({
    devPlugins: [
      { id: "dev-999", manifest: "C:\\dev\\manifest.json", name: "My Dev Tool", editorTypes: ["figma"], commands: [], problem: null },
    ],
    savedPlugins: [
      { plugin_id: "111222333", name: "Unsplash", redirect_icon_url: "https://cdn.example.com/u.png", manifest: { editorType: ["figma"] } },
    ],
    recentlyUsedPlugins: [
      // Duplicate of saved by plugin_id
      { plugin_id: "111222333", name: "Unsplash", manifest: { editorType: ["figma"] } },
      // Duplicate of builtin by normalized name
      { plugin_id: "444555666", name: " power-slice ", manifest: { editorType: ["figma"] } },
      // Duplicate of dev by normalized name
      { plugin_id: "777888999", name: "my dev tool", manifest: { editorType: ["figma"] } },
      // Unique recent community plugin
      { plugin_id: "222333444", name: "Iconify", icon_url: "https://cdn.example.com/iconify.png", manifest: { editorType: ["figma"] } },
    ],
    publishedPlugins: {
      "333444555": {
        id: "333444555",
        current_plugin_version_id: "v2",
        versions: {
          v2: {
            id: "v2",
            name: "Content Reel",
            direct_icon_url: "https://cdn.example.com/reel.png",
            manifest: { editorType: ["figma"] },
          },
        },
      },
    },
  });

  h.doc.querySelector('[data-ligma-dock-add="true"]').click();
  const popover = h.doc.querySelector(".ligma-dock-popover");
  const items = popover.querySelectorAll(".ligma-dock-item");
  const rows = items.map((el) => ({
    name: el.querySelector(".ligma-dock-item-name").textContent,
    badge: el.querySelector(".ligma-dock-item-badge").textContent,
  }));

  // Should contain: dev My Dev Tool, builtin 图片工具箱, builtin Power-Slice, saved Unsplash, recent Iconify, recent Content Reel
  assert.deepEqual(rows, [
    { name: "My Dev Tool", badge: "开发中" },
    { name: "图片工具箱", badge: "内置" },
    { name: "Power-Slice", badge: "内置" },
    { name: "Unsplash", badge: "已保存" },
    { name: "Iconify", badge: "最近使用" },
    { name: "Content Reel", badge: "最近使用" },
  ]);
});

test("persisted recent community plugin stays runnable across restarts even before hydration", () => {
  const h = createDockHarness({
    pinned: [
      {
        id: "738806869514947557",
        name: "Mockplus for Enterprise",
        source: "recent",
        iconUrl: "https://www.figma.com/community/plugin/738806869514947557/icon",
        command: "upload",
      },
    ],
  });

  const btn = h.doc.getElementById("ligma-rail").querySelectorAll(":scope > button")[0];
  assert.equal(btn.classList.contains("ligma-dock-missing"), false, "persisted recent plugin should not appear missing");
  assert.equal(
    btn.querySelector(".ligma-rail-image").src,
    "https://www.figma.com/community/plugin/738806869514947557/icon",
  );

  btn.click();
  assert.equal(h.ranSaved.at(-1)?.action?.pluginId, "738806869514947557");
  assert.equal(h.ranSaved.at(-1)?.action?.command, "upload");
  assert.equal(h.doc.querySelector(".ligma-dock-toast"), null);
});
