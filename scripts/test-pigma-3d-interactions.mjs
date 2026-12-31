import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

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
