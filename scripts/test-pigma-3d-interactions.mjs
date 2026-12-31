import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import vm from "node:vm";
import { gzipSync } from "node:zlib";

const viewSource = await readFile(new URL("../src-tauri/src/pigma_3d_view.js", import.meta.url), "utf8");
const threeDSource = await readFile(new URL("../src-tauri/src/three_d.js", import.meta.url), "utf8");

function loadViewApi() {
  const sandbox = {
    window: {},
    Math,
    Number,
    Array,
    Object,
    String,
    Error,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(viewSource, sandbox, { filename: "pigma_3d_view.js" });
  return sandbox.window.__pigma3dView;
}

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.className = "";
    this.textContent = "";
    this.innerHTML = "";
    this.title = "";
    this.type = "";
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.captured = new Set();
  }
  setAttribute(name, val) {
    this.attributes.set(name, String(val));
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type, event = {}) {
    const ev = {
      type,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      ...event,
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
    return ev;
  }
  setPointerCapture(id) { this.captured.add(id); }
  hasPointerCapture(id) { return this.captured.has(id); }
  releasePointerCapture(id) { this.captured.delete(id); }
  getBoundingClientRect() { return { left: 0, top: 0, width: 224, height: 168 }; }
}

function createFakeDocument() {
  return {
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag);
    },
  };
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const near = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;

test("isModelViewValid enforces finite bounds, FOV, aspect and float32 separation", () => {
  const api = loadViewApi();
  assert.equal(api.isModelViewValid({ position: [0, 0, 5], target: [0, 0, 0], fov: 40 }, 1.5), true);
  assert.equal(api.isModelViewValid({ position: [0, 0, 0], target: [0, 0, 0], fov: 40 }, 1), false);
  assert.equal(api.isModelViewValid({ position: [NaN, 0, 5], target: [0, 0, 0], fov: 40 }, 1), false);
  assert.equal(api.isModelViewValid({ position: [1e13, 0, 5], target: [0, 0, 0], fov: 40 }, 1), false);
  assert.equal(api.isModelViewValid({ position: [0, 0, 5], target: [0, 0, 0], fov: 0 }, 1), false);
  assert.equal(api.isModelViewValid({ position: [0, 0, 5], target: [0, 0, 0], fov: 180 }, 1), false);
  assert.equal(api.isModelViewValid({ position: [0, 0, 5], target: [0, 0, 0], fov: 40 }, 0), false);
  assert.equal(api.isModelViewValid({ position: [1e8 + 0.001, 0, 0], target: [1e8, 0, 0], fov: 40 }, 1), false);
  assert.equal(api.isModelViewValid({ position: [0, 5, 0], target: [0, 0, 0], fov: 40 }, 1), true);
});

test("panModelView shifts camera and target equally while preserving distance and FOV", () => {
  const api = loadViewApi();
  const base = { position: [1.5, 0.8, 3.2], target: [0, 0, 0], fov: 40 };
  const panned = api.panModelView(base, 40, -25, 200, 1.2);
  assert.equal(api.isModelViewValid(panned, 1.2), true);
  assert.ok(near(dist(panned.position, panned.target), dist(base.position, base.target)));
  assert.equal(panned.fov, base.fov);
  for (let i = 0; i < 3; i++) {
    assert.ok(near(panned.position[i] - panned.target[i], base.position[i] - base.target[i]));
  }
  assert.deepEqual(api.panModelView(base, 10, 10, 0, 1), base);
});

test("orbitModelView and zoomModelView preserve target and enforce distance clamps", () => {
  const api = loadViewApi();
  const base = { position: [1, -1, 4], target: [1, -1, 0], fov: 40 };
  const orbited = api.orbitModelView(base, 50, -30, 0.01, 1);
  assert.ok(near(dist(orbited.position, base.target), 4));
  assert.deepEqual(plain(orbited.target), base.target);
  assert.ok(orbited.position[0] !== base.position[0]);

  const zoomedIn = api.zoomModelView(base, -500, 0.5, 100);
  const zoomedOut = api.zoomModelView(base, 500, 0.5, 100);
  assert.ok(dist(zoomedIn.position, base.target) < 4);
  assert.ok(dist(zoomedOut.position, base.target) > 4);
  const clampedMin = api.zoomModelView(base, -10000, 1.5, 100);
  assert.ok(near(dist(clampedMin.position, base.target), 1.5));
});

test("computeAutoFrame handles bounding boxes, center/radius and narrow aspects", () => {
  const api = loadViewApi();
  const wide = api.computeAutoFrame({ min: [-2, -1, -1], max: [2, 1, 1] }, 1.6, 40);
  const narrow = api.computeAutoFrame({ min: [-2, -1, -1], max: [2, 1, 1] }, 0.5, 40);
  assert.equal(api.isModelViewValid(wide, 1.6), true);
  assert.equal(api.isModelViewValid(narrow, 0.5), true);
  assert.deepEqual(plain(wide.target), [0, 0, 0]);
  assert.ok(dist(narrow.position, narrow.target) > dist(wide.position, wide.target));

  const offset = api.computeAutoFrame({ center: [3, 4, -2], radius: 2 }, 1, 45);
  assert.deepEqual(plain(offset.target), [3, 4, -2]);
  assert.equal(api.isModelViewValid(offset, 1), true);
});

test("anglesToCameraView and cameraViewToAngles round-trip cleanly for upstream Ligma layers", () => {
  const api = loadViewApi();
  const view = api.anglesToCameraView(12, -28, 0, 100, 40, 1.5);
  assert.equal(api.isModelViewValid(view, 1.5), true);
  const roundTrip = api.cameraViewToAngles(view, 1.5);
  assert.ok(near(roundTrip.rx, 12, 0.2));
  assert.ok(near(roundTrip.ry, -28, 0.2));
  assert.ok(near(roundTrip.fov, 40, 0.2));
  assert.ok(near(roundTrip.scale, 100, 1));
});

test("createDraftSession commits once on apply, discards on cancel or Escape and blocks invalid apply", () => {
  const api = loadViewApi();
  const applied = [];
  let cancelled = 0;
  const initial = { position: [0, 0, 4], target: [0, 0, 0], fov: 40 };
  const session = api.createDraftSession(initial, {
    aspect: 1,
    onApply: (v) => applied.push(v),
    onCancel: () => { cancelled++; },
  });

  assert.equal(session.isOpen(), false);
  session.open(initial);
  assert.equal(session.isOpen(), true);
  assert.equal(session.isDirty(), false);

  session.pan(30, -20, 200, 1);
  session.orbit(15, 5, 0.01, 1);
  session.zoom(-120, 0.01, 1000, 1);
  assert.equal(session.isDirty(), true);
  assert.equal(applied.length, 0);
  assert.deepEqual(plain(session.getInitial()), initial);

  const committed = session.apply();
  assert.ok(committed);
  assert.equal(applied.length, 1);
  assert.equal(session.isOpen(), false);
  assert.equal(session.apply(), null);
  assert.equal(applied.length, 1);

  session.open(committed);
  session.update({ ...committed, fov: 220 });
  assert.equal(session.isValid(), false);
  assert.equal(session.apply(), null);
  assert.equal(applied.length, 1);

  let prevented = false;
  let stopped = false;
  const handled = session.handleKeyDown({
    key: "Escape",
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  });
  assert.equal(handled, true);
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(cancelled, 1);
  assert.equal(session.isOpen(), false);
  assert.deepEqual(plain(session.getCurrent()), plain(committed));
});

test("bindViewportGestures handles orbit, Shift+middle pan, right-drag pan and wheel zoom", () => {
  const api = loadViewApi();
  const target = new FakeElement("canvas");
  const events = [];
  const unbind = api.bindViewportGestures(target, {
    onOrbit: (dx, dy) => events.push(["orbit", dx, dy]),
    onPan: (dx, dy, h) => events.push(["pan", dx, dy, h]),
    onZoom: (dy) => events.push(["zoom", dy]),
    onGestureEnd: (mode) => events.push(["end", mode]),
  });

  target.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
  target.dispatch("pointermove", { pointerId: 1, clientX: 25, clientY: 15 });
  target.dispatch("pointerup", { pointerId: 1 });

  target.dispatch("pointerdown", { button: 1, shiftKey: true, pointerId: 2, clientX: 10, clientY: 10 });
  target.dispatch("pointermove", { pointerId: 2, clientX: 18, clientY: 4 });
  target.dispatch("pointerup", { pointerId: 2 });

  target.dispatch("pointerdown", { button: 2, pointerId: 3, clientX: 20, clientY: 20 });
  target.dispatch("pointermove", { pointerId: 3, clientX: 12, clientY: 28 });
  target.dispatch("pointerup", { pointerId: 3 });

  const ctxEv = target.dispatch("contextmenu", {});
  const auxEv = target.dispatch("auxclick", { button: 1 });
  target.dispatch("wheel", { deltaY: -120 });

  assert.deepEqual(events, [
    ["orbit", 15, 5],
    ["end", "orbit"],
    ["pan", 8, -6, 168],
    ["end", "pan"],
    ["pan", -8, 8, 168],
    ["end", "pan"],
    ["zoom", -120],
  ]);
  assert.equal(ctxEv.defaultPrevented, true);
  assert.equal(auxEv.defaultPrevented, true);

  unbind();
  const count = events.length;
  target.dispatch("wheel", { deltaY: 120 });
  assert.equal(events.length, count);
});

test("buildCameraSection renders compact Figma UI3 controls without dark modal backdrop", () => {
  const api = loadViewApi();
  const doc = createFakeDocument();
  let calls = [];
  const ui = api.buildCameraSection({
    document: doc,
    onAutoFrame: () => calls.push("auto"),
    onReset: () => calls.push("reset"),
    onApply: () => calls.push("apply"),
    onCancel: () => calls.push("cancel"),
    onFieldChange: (field, idx, val) => calls.push(["field", field, idx, val]),
  });

  assert.equal(ui.element.className, "pigma-camera-section");
  assert.equal(ui.buttons.autoBtn.textContent, "自动取景");
  assert.equal(ui.buttons.resetBtn.textContent, "重置取景");
  assert.equal(ui.buttons.applyBtn.textContent, "应用视角");
  assert.equal(ui.buttons.cancelBtn.textContent, "取消");
  assert.equal(ui.isAdvanced(), false);

  ui.buttons.advancedToggle.dispatch("click");
  assert.equal(ui.isAdvanced(), true);
  assert.equal(ui.buttons.advancedToggle.getAttribute("aria-expanded"), "true");

  ui.sync({ position: [1, 2, 3], target: [0, 0, 0], fov: 40 }, { open: true, dirty: true, valid: true });
  assert.equal(ui.inputs.position[0].value, "1");
  assert.equal(ui.inputs.target[2].value, "0");
  assert.equal(ui.inputs.fov.value, "40");
  assert.equal(ui.buttons.applyBtn.disabled, false);

  ui.setDraftState({ open: true, dirty: true, valid: false });
  assert.equal(ui.buttons.applyBtn.disabled, true);

  ui.buttons.autoBtn.dispatch("click");
  ui.buttons.resetBtn.dispatch("click");
  ui.inputs.fov.value = "55";
  ui.inputs.fov.dispatch("input");
  assert.deepEqual(calls, ["auto", "reset", ["field", "fov", 0, 55]]);
});

test("buildCameraSection FOV label supports horizontal double-arrow pointer-drag scrubbing", () => {
  const api = loadViewApi();
  const doc = createFakeDocument();
  const events = [];
  const ui = api.buildCameraSection({
    document: doc,
    onScrubStart: () => events.push(["start"]),
    onScrubEnd: () => events.push(["end"]),
    onFieldChange: (field, idx, val) => events.push([field, idx, val]),
  });

  ui.sync({ position: [0, 0, 4], target: [0, 0, 0], fov: 40 }, { open: false, dirty: false, valid: true });
  assert.equal(ui.labels.fovLabel.textContent, "视场角");
  assert.match(ui.labels.fovLabel.className, /pigma-scrub-label/);

  ui.labels.fovLabel.dispatch("pointerdown", { button: 0, pointerId: 7, clientX: 100 });
  ui.labels.fovLabel.dispatch("pointermove", { pointerId: 7, clientX: 140 });
  ui.labels.fovLabel.dispatch("pointerup", { pointerId: 7, clientX: 140 });

  assert.equal(ui.inputs.fov.value, "60");
  assert.equal(ui.inputs.fovRange.value, "60");
  assert.deepEqual(events, [["start"], ["fov", 0, 60], ["end"]]);

  // Shift accelerates scrub and clamps at 120
  ui.labels.fovLabel.dispatch("pointerdown", { button: 0, pointerId: 8, clientX: 100 });
  ui.labels.fovLabel.dispatch("pointermove", { pointerId: 8, clientX: 200, shiftKey: true });
  ui.labels.fovLabel.dispatch("pointerup", { pointerId: 8, clientX: 200 });
  assert.equal(ui.inputs.fov.value, "120");
});

test("three_d.js preserves upstream ligma/3d storage keys and wires pigmaView cleanly", () => {
  assert.match(threeDSource, /const PLUGIN = "ligma";/);
  assert.match(threeDSource, /const SETTINGS = "3d";/);
  assert.match(threeDSource, /const CHUNKS = "3d-model";/);
  assert.match(threeDSource, /window\.__pigma3dView/);
  assert.match(threeDSource, /pigmaView\.buildCameraSection/);
  assert.match(threeDSource, /pigmaView\.bindViewportGestures/);
  assert.match(threeDSource, /pigmaView\.createDraftSession/);
  assert.doesNotMatch(threeDSource, /model-resource-backdrop/);
});

test("setBaseline avoids redundant notifications and prevents onChange recursion", () => {
  const api = loadViewApi();
  const initial = { position: [0, 0, 4], target: [0, 0, 0], fov: 40 };
  let changes = 0;
  let session;
  session = api.createDraftSession(initial, {
    aspect: 1,
    onChange: (st) => {
      changes++;
      session.setBaseline(st.view);
    },
  });
  session.setBaseline(initial);
  assert.equal(changes, 0);

  const next = { position: [1, 2, 5], target: [0, 0, 0], fov: 45 };
  session.setBaseline(next, { silent: true });
  assert.equal(changes, 0);
  assert.deepEqual(plain(session.getCurrent()), next);

  const another = { position: [2, 1, 5], target: [0, 0, 0], fov: 50 };
  session.setBaseline(another);
  assert.equal(changes, 1);
});

function findBrowser() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const candidate of [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return "msedge";
}

function packedAnimatedModel() {
  const values = new Float32Array([-0.6, -0.5, 0, 0.6, -0.5, 0, 0, 0.6, 0, 0, 2, 0, 0, 0, 0.4, 0, 0]);
  const data = Buffer.from(values.buffer);
  const gltf = Buffer.from(JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.2, 0.5, 1, 1] }, doubleSided: true }],
    buffers: [{ byteLength: data.length, uri: "data:application/octet-stream;base64," + data.toString("base64") }],
    bufferViews: [[0, 36], [36, 8], [44, 24]].map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
    accessors: ["VEC3", "SCALAR", "VEC3"].map((type, bufferView) => ({ bufferView, type, componentType: 5126, count: bufferView ? 2 : 3 })),
    animations: [{ name: "idle", samplers: [{ input: 1, output: 2 }], channels: [{ sampler: 0, target: { node: 0, path: "translation" } }] }],
  }));
  const header = Buffer.from(JSON.stringify({ main: "test.gltf", files: [["test.gltf", gltf.length]] }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(header.length);
  return gzipSync(Buffer.concat([size, header, gltf])).toString("base64");
}

test("browser e2e: Edit 3D preview, canvas playback and gestures", async (t) => {
  const profile = await mkdtemp(resolve(".pigma-3d-e2e-"));
  const browser = spawn(findBrowser(), [
    "--headless", "--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader",
    "--force-device-scale-factor=1", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
  ]);
  const exited = once(browser, "exit");
  let socket;
  try {
    let stderr = "";
    const port = await new Promise((resolvePort, reject) => {
      browser.on("error", reject);
      exited.then(() => reject(new Error(stderr)), reject);
      browser.stderr.on("data", (chunk) => {
        stderr += chunk;
        const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
        if (match) resolvePort(match[1]);
      });
    });
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(targets.find(({ type }) => type === "page").webSocketDebuggerUrl);
    await once(socket, "open");
    let reqId = 0;
    const call = (method, params = {}) => new Promise((resolveCall, reject) => {
      const id = ++reqId;
      const onMsg = ({ data }) => {
        const msg = JSON.parse(data);
        if (msg.id !== id) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMsg);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolveCall(msg.result);
      };
      const timer = setTimeout(() => {
        socket.removeEventListener("message", onMsg);
        reject(new Error(`Timeout waiting for ${method}`));
      }, 10000);
      socket.addEventListener("message", onMsg);
      socket.send(JSON.stringify({ id, method, params }));
    });
    const run = async (expression) => {
      const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

    const packed = packedAnimatedModel();
    await run(`(() => {
      window.__errors = [];
      window.__commits = 0;
      window.addEventListener("error", (e) => window.__errors.push(String(e.error || e.message)));
      window.addEventListener("unhandledrejection", (e) => window.__errors.push(String(e.reason)));
      const style = document.head.appendChild(document.createElement("style"));
      style.textContent = "body{margin:0;background:#e7e7e7;--color-bg:#fff;--color-bg-hover:#ebebeb;--color-bg-secondary:#f5f5f5;--color-bg-tertiary:#e6e6e6;--color-border:#dedfe0;--color-text:#1e1e1e;--color-icon:#1e1e1e;--color-text-secondary:#616161;--color-text-tertiary:#707070}";
      const canvas = document.body.appendChild(document.createElement("canvas"));
      canvas.id = "figma-canvas";
      canvas.width = 1000;
      canvas.height = 700;
      canvas.style.cssText = "display:block;width:1000px;height:700px;";
      const toolbelt = document.body.appendChild(document.createElement("div"));
      toolbelt.setAttribute("data-secondary-toolbelt", "true");
      const bar = toolbelt.appendChild(document.createElement("div"));
      const crop = bar.appendChild(document.createElement("button"));
      crop.type = "button";
      crop.innerHTML = '<svg><path d="M1.5.5V15h6V9"/></svg><span>裁剪</span>';

      const data = {
        "3d": JSON.stringify({ model: "tri", file: "tri.gltf", animPlay: false, animation: 0, fit: false, hash: "saved", size: [240, 180], shading: "unlit", rx: 0, ry: 0 }),
        "3d-model": "1",
        "3d-model-0": ${JSON.stringify(packed)},
      };
      const model = {
        id: "1:1", type: "RECTANGLE", width: 240, height: 180, visible: true, opacity: 1,
        fills: [{ type: "IMAGE", imageHash: "saved", scaleMode: "FILL", visible: true }],
        strokes: [], effects: [], cornerRadius: 0,
        absoluteTransform: [[1, 0, 100], [0, 1, 80]],
        absoluteBoundingBox: { x: 100, y: 80, width: 240, height: 180 },
        absoluteRenderBounds: { x: 100, y: 80, width: 240, height: 180 },
        getSharedPluginData: (_, key) => data[key] || "",
        setSharedPluginData: (_, key, val) => { data[key] = val; },
      };
      window.__pluginData = data;
      window.__modelNode = model;
      const page = {
        id: "0:1", type: "PAGE", selection: [model], children: [model],
        backgrounds: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }],
        findAllWithCriteria: () => [model],
        on() {}, off() {},
      };
      model.parent = page;
      window.figma = {
        editorType: "figma",
        get currentPage() { return page; },
        viewport: { bounds: { x: 0, y: 0 }, zoom: 1 },
        notify() {},
        commitUndo() { window.__commits++; },
        createImage: () => ({ hash: "saved-next" }),
        on() {}, off() {},
      };
    })()`);

    // Inject BOTH pigma_3d_view.js and three_d.js exactly as three_d.rs::page_js() does
    await run(viewSource);
    await run(`new Function("location", "__LIGMA_3D__", ${JSON.stringify(threeDSource)})({ hostname: "www.figma.com" }, { on: true, rev: 1, session: 1 })`);

    // Trigger MutationObserver so the "编辑 3D" bar button is inserted
    await run(`(() => { const d = document.createElement("span"); document.body.appendChild(d); d.remove(); })()`);
    const waitFor = async (expr, msg) => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (await run(expr)) return;
        await sleep(50);
      }
      assert.fail(msg);
    };
    await waitFor(`!!document.querySelector("[data-ligma-3d-bar]")`, "Edit 3D button never appeared in image bar");

    const panel = '[data-ligma-3d="panel"]';
    const preview = panel + " .preview";
    const liveFrame = '[data-ligma-3d="live-picture"] canvas';
    const liveVisible = `document.querySelector('${liveFrame}')?.closest('[data-ligma-3d="overlay"]')?.style.visibility === "visible"`;
    const saved = () => run('JSON.parse(window.__pluginData["3d"])');
    const setLive = (on) => run(`(() => {
      const box = document.querySelector('.animation-box input[type="checkbox"]');
      box.checked = ${on};
      box.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);

    const initial = await saved();
    await run(`document.querySelector("[data-ligma-3d-bar]").click()`);
    await waitFor(`(() => {
      const p = document.querySelector('[data-ligma-3d="panel"]');
      return !!p && p.offsetWidth > 0 && p.offsetHeight > 0 && !!p.querySelector('[data-pigma-camera-section]') && !!p.querySelector('.preview');
    })()`, "3D edit panel with live preview and camera section did not appear after clicking Edit 3D");
    await waitFor(`(() => {
      const c = document.querySelector('[data-ligma-3d="panel"] .preview');
      if (!c || !c.width || !c.height) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 10) return true;
      return false;
    })()`, "Embedded live 3D preview canvas never rendered non-blank pixels");
    const sampleFrame = (selector) => run(`(() => {
      const c = document.querySelector(${JSON.stringify(selector)});
      if (!c?.width || !c.height) return null;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let sum = 0, count = 0;
      for (let y = 0; y < c.height; y += 4) {
        for (let x = 0; x < c.width; x += 4) {
          if (d[(y * c.width + x) * 4 + 3] > 20) { sum += x; count++; }
        }
      }
      return count ? sum / count : null;
    })()`);
    const assertPlayback = async (selector, message) => {
      let before = null;
      for (let i = 0; i < 10 && before === null; i++) {
        before = await sampleFrame(selector);
        if (before === null) await sleep(50);
      }
      assert.notEqual(before, null, "Playback surface is blank");
      for (let i = 0; i < 10; i++) {
        await sleep(80);
        const after = await sampleFrame(selector);
        if (after !== null && Math.abs(after - before) > 0.5) return;
      }
      assert.fail(message);
    };
    await t.test("saved idle animates in the editor with live canvas off", async () => {
      assert.equal(await run("!!document.querySelector('.animation-box input[type=checkbox]:checked')"), false);
      assert.equal(await run(`!!document.querySelector('${liveFrame}')`), false);
      await assertPlayback(preview, "Idle preview pixels stayed frozen with live canvas off");
    });
    await t.test("preview and inspector use two columns, with actions below both", async () => {
      const measure = () => run(`(() => {
        const p = document.querySelector('${panel}');
        const stage = p.querySelector('.stage').getBoundingClientRect();
        const inspector = p.querySelector('.inspector').getBoundingClientRect();
        const foot = p.querySelector('.foot').getBoundingClientRect();
        return { left: stage.right < inspector.left, stacked: stage.bottom < inspector.top,
          below: foot.top >= inspector.bottom, fits: foot.bottom <= innerHeight,
          actions: [...p.querySelectorAll('.foot button')].map((b) => b.textContent) };
      })()`);
      assert.deepEqual(await measure(), { left: true, stacked: false, below: true, fits: true, actions: ["恢复默认", "取消", "应用"] });
      if (process.env.PIGMA_3D_SCREENSHOT) {
        const png = await call("Page.captureScreenshot", { format: "png" });
        await writeFile(process.env.PIGMA_3D_SCREENSHOT, Buffer.from(png.data, "base64"));
      }
      try {
        await call("Emulation.setDeviceMetricsOverride", { width: 500, height: 600, deviceScaleFactor: 1, mobile: false });
        assert.deepEqual(await measure(), { left: false, stacked: true, below: true, fits: true, actions: ["恢复默认", "取消", "应用"] });
      } finally {
        await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      }
    });

    await t.test("zoom with editor open never positions a second model over the baked fill", async () => {
      await setLive(true);
      await waitFor(liveVisible, "Live canvas did not start while the editor was open");
      assert.equal(await run(`document.querySelector('#figma-canvas').nextElementSibling?.matches('[data-ligma-3d="overlay"]')`), true);
      await assertPlayback(liveFrame, "Live canvas pixels stayed frozen while the editor was open");
      const { stacked, times } = await run(`(async () => {
        const stacked = [];
        const times = new Set();
        const zooms = [2.5, 0.5, 3, 1.25];
        const start = performance.now();
        for (let i = 0; performance.now() - start < 850; i++) {
          const zoom = zooms[i % zooms.length];
          window.figma.viewport.zoom = zoom;
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          const duplicate = [...document.querySelectorAll('[data-ligma-3d="overlay"] > canvas')].some((el) => {
            if (getComputedStyle(el.parentElement).visibility === 'hidden' || !el.width || !el.height) return false;
            const data = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
            // A partially transparent frame cannot cover the underlying baked pose
            return data[3] === 0 && data.some((value, i) => i % 4 === 3 && value > 0);
          });
          if (duplicate && window.__modelNode.fills[0].visible !== false) stacked.push(zoom);
          times.add(document.querySelector('.anim-time').textContent);
        }
        window.figma.viewport.zoom = 1;
        return { stacked, times: times.size };
      })()`);
      assert.deepEqual(stacked, [], "Both baked fill and a transparent editor frame were visible during zoom");
      assert.ok(times > 1, "Zoom froze the separate editor preview");
      await waitFor(liveVisible, "Live canvas did not recover after zoom settled");
      await assertPlayback(liveFrame, "Live canvas stopped animating after zoom settled");
      assert.equal(await run("window.__modelNode.fills[0].visible"), true, "Canvas playback changed the baked fill");
      assert.deepEqual(await saved(), initial, "Previewing on canvas must not persist the draft");
    });
    await run(`(() => {
      const select = document.querySelector('.animation-box select');
      select.value = '-1';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await run(`document.querySelector("[data-ligma-3d-bar]").click()`);
    await waitFor(`!document.querySelector('[data-ligma-3d="panel"]')`, "3D edit panel did not close on second Edit 3D click");
    for (const z of [2.5, 0.5, 3, 1]) {
      await run(`window.figma.viewport.zoom = ${z};`);
      await sleep(50);
      const editorOverlays = await run(`[...document.querySelectorAll('[data-ligma-3d="overlay"]')].filter((el) => !el.querySelector('[data-ligma-3d="live-picture"]')).length`);
      assert.equal(editorOverlays, 0, `Stale editor overlay remained after clean close at zoom=${z}`);
    }

    // Reopen with the saved values, not the previous draft
    await run(`document.querySelector("[data-ligma-3d-bar]").click()`);
    await waitFor(`!!document.querySelector('[data-ligma-3d="panel"] .preview')`, "3D edit panel did not reopen");

    // Test FOV horizontal scrub drag reacts immediately and updates FOV input
    const fovBefore = await run(`Number(document.querySelector('[data-pigma-camera-section] .pigma-fov-input').value)`);
    await run(`(() => {
      const label = document.querySelector('[data-pigma-camera-section] .pigma-scrub-label');
      label.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 11, clientX: 50, clientY: 50 }));
      label.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, pointerId: 11, clientX: 110, clientY: 50 }));
      label.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 11, clientX: 110, clientY: 50 }));
    })()`);
    await sleep(60);
    const fovAfter = await run(`Number(document.querySelector('[data-pigma-camera-section] .pigma-fov-input').value)`);
    assert.ok(fovAfter > fovBefore, `FOV scrub drag did not react (before=${fovBefore}, after=${fovAfter})`);

    // Orbit and pan also remain draft changes
    await run(`(() => {
      const preview = document.querySelector('[data-ligma-3d="panel"] .preview');
      preview.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 50, clientY: 50 }));
      preview.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, pointerId: 1, clientX: 70, clientY: 60 }));
      preview.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: 70, clientY: 60 }));
      preview.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2, pointerId: 2, clientX: 50, clientY: 50 }));
      preview.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 2, pointerId: 2, clientX: 65, clientY: 55 }));
      preview.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 2, pointerId: 2, clientX: 65, clientY: 55 }));
    })()`);
    assert.deepEqual(await saved(), initial);
    await run(`document.querySelector('${panel} .dialog-cancel').click()`);
    assert.deepEqual(await saved(), initial, "Cancel must discard the view and motion draft");
    assert.equal(await run("window.__commits"), 0, "Opening and cancelling a draft must not create undo entries");

    await run(`document.querySelector('[data-ligma-3d-bar]').click()`);
    await waitFor(`!!document.querySelector('${preview}')`, "Editor did not reopen after Cancel");
    assert.equal(await run(`Number(document.querySelector('.pigma-fov-input').value)`), fovBefore);
    await run(`(() => {
      const input = document.querySelector('.pigma-fov-input');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    assert.equal(await run(`document.querySelector('${panel} .dialog-apply').disabled`), true, "Invalid camera should block Apply");
    await run(`(() => {
      const input = document.querySelector('.pigma-fov-input');
      input.value = '54';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const clip = document.querySelector('.animation-box select');
      clip.value = '-1';
      clip.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await setLive(true);
    await run(`document.querySelector('${panel} .dialog-apply').click()`);
    await waitFor(`!document.querySelector('${panel}')`, "3D edit panel did not close after Apply");
    const applied = await saved();
    assert.equal(applied.fov, 54);
    assert.equal(applied.scale, 100, "Changing the lens must not change the model scale");
    assert.equal(applied.animPlay, true);
    assert.equal(applied.animation, 0);
    assert.equal(await run("window.__commits"), 1, "Applying view and playback should make one undo entry");
    await waitFor(liveVisible, "Live canvas playback did not become visible after Apply");
    await assertPlayback(liveFrame, "Live canvas playback remained static after Apply");

    await run(`document.querySelector('[data-ligma-3d-bar]').click()`);
    await waitFor(`!!document.querySelector('${preview}')`, "Editor did not reopen with saved live playback");
    assert.equal(await run(liveVisible), true, "Opening the editor should not replace an active canvas player");
    await setLive(false);
    await waitFor(`!document.querySelector('${liveFrame}')`, "Turning off canvas playback should restore the baked fill");
    await assertPlayback(preview, "Turning off canvas playback paused the editor preview");
    await run(`document.querySelector('${panel} .dialog-cancel').click()`);
    assert.deepEqual(await saved(), applied, "Cancelling must keep previously applied playback");
    await waitFor(liveVisible, "Cancel did not restore the saved live canvas playback");
    assert.deepEqual(await run("window.__errors"), [], "Editing, zooming, applying and cancelling must throw zero errors");
  } finally {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ id: 0, method: "Browser.close" }));
      await Promise.race([exited, sleep(1500)]);
    }
    socket?.close();
    if (browser.pid && browser.exitCode === null) {
      browser.kill();
      await Promise.race([exited, sleep(1500)]);
    }
    browser.stdout.destroy();
    browser.stderr.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
