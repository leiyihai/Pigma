import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

const root = resolve(import.meta.dirname, '..');
const coreCode = readFileSync(resolve(root, 'src-tauri/bundled-image-tools/nine-slice-core.js'), 'utf8');
const execCode = readFileSync(resolve(root, 'src-tauri/src/pigma_nine_slice.js'), 'utf8');

function loadRuntime() {
  const ctx = {
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    JSON,
    Promise,
    Error,
    RangeError,
    Uint8Array,
    Uint8ClampedArray,
    Float32Array,
    Float64Array,
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(coreCode, ctx, { filename: 'nine-slice-core.js' });
  vm.runInContext(execCode, ctx, { filename: 'pigma_nine_slice.js' });
  return {
    core: ctx.PigmaNineSliceCore,
    executeNineSlice: ctx.__pigmaExecuteNineSlice,
  };
}

function createFakeFigma({ failOnRectIndex = null, forbidPrivatePluginData = true } = {}) {
  let nextId = 100;
  let rectCreated = 0;
  const nodes = new Map();
  const images = new Map();
  const liveRects = [];

  function makeNode(type, init = {}) {
    const pluginData = new Map();
    const sharedData = new Map();
    const node = {
      id: init.id ?? `1:${nextId++}`,
      type,
      name: init.name ?? type,
      x: init.x ?? 0,
      y: init.y ?? 0,
      width: init.width ?? 100,
      height: init.height ?? 100,
      rotation: init.rotation ?? 0,
      visible: init.visible ?? true,
      locked: false,
      removed: false,
      layoutMode: init.layoutMode ?? 'NONE',
      fills: init.fills ?? [],
      strokes: init.strokes ?? [],
      effects: init.effects ?? [],
      cornerRadius: init.cornerRadius ?? 0,
      constraints: { horizontal: 'MIN', vertical: 'MIN' },
      parent: init.parent ?? null,
      children: [],
      resize(w, h) {
        this.width = w;
        this.height = h;
      },
      appendChild(child) {
        if (child.parent && Array.isArray(child.parent.children)) {
          const idx = child.parent.children.indexOf(child);
          if (idx >= 0) child.parent.children.splice(idx, 1);
        }
        child.parent = this;
        this.children.push(child);
      },
      remove() {
        this.removed = true;
        if (this.parent && Array.isArray(this.parent.children)) {
          const idx = this.parent.children.indexOf(this);
          if (idx >= 0) this.parent.children.splice(idx, 1);
        }
        nodes.delete(this.id);
      },
      getPluginData(k) {
        if (forbidPrivatePluginData) throw new Error('Cannot call getPluginData without plugin id');
        return pluginData.get(k) ?? '';
      },
      setPluginData(k, v) {
        if (forbidPrivatePluginData) throw new Error('Cannot call setPluginData without plugin id');
        pluginData.set(k, String(v));
      },
      getSharedPluginData(ns, k) {
        return sharedData.get(`${ns}:${k}`) ?? '';
      },
      setSharedPluginData(ns, k, v) {
        sharedData.set(`${ns}:${k}`, String(v));
      },
    };
    nodes.set(node.id, node);
    return node;
  }

  const page = makeNode('PAGE', { id: '0:1', name: 'Page 1' });
  const figma = {
    currentPage: page,
    async getNodeByIdAsync(id) {
      return nodes.get(id) ?? null;
    },
    getImageByHash(hash) {
      return images.get(hash) ?? null;
    },
    createImage(bytes) {
      const hash = `img-${images.size + 1}`;
      images.set(hash, {
        hash,
        bytes,
        async getBytesAsync() {
          return bytes;
        },
        async getSizeAsync() {
          return { width: 100, height: 60 };
        },
      });
      return images.get(hash);
    },
    createRectangle() {
      rectCreated++;
      if (failOnRectIndex !== null && rectCreated === failOnRectIndex) {
        throw new Error('simulated rectangle creation failure');
      }
      const rect = makeNode('RECTANGLE');
      liveRects.push(rect);
      return rect;
    },
    createComponent() {
      const comp = makeNode('COMPONENT');
      return comp;
    },
    _registerImage(hash, width, height, bytes = new Uint8Array([1, 2, 3, 4])) {
      images.set(hash, {
        hash,
        bytes,
        async getBytesAsync() {
          return bytes;
        },
        async getSizeAsync() {
          return { width, height };
        },
      });
    },
    _makeNode: makeNode,
    _page: page,
    _nodes: nodes,
    _liveRects: liveRects,
  };
  return figma;
}

const plain = (v) => JSON.parse(JSON.stringify(v));
const { core, executeNineSlice } = loadRuntime();

// 1. create (direct): keeps original, creates 3x3 component to the right, writes sharedPluginData
{
  const figma = createFakeFigma();
  figma._registerImage('h1', 120, 80);
  const src = figma._makeNode('RECTANGLE', {
    id: '10:1',
    name: 'Button',
    x: 20,
    y: 30,
    width: 120,
    height: 80,
    fills: [{ type: 'IMAGE', imageHash: 'h1', scaleMode: 'FILL' }],
  });
  figma._page.appendChild(src);

  const res = await executeNineSlice(figma, core, {
    action: 'create',
    nodeId: '10-1',
    margins: { left: 16, top: 12, right: 16, bottom: 12 },
    mode: 'direct',
    name: 'Button Slice',
  });

  assert.equal(res.ok, true);
  assert.equal(res.mode, 'direct');
  assert.equal(res.name, 'Button Slice');
  assert.equal(res.width, 120);
  assert.equal(res.height, 80);
  assert.deepEqual(plain(res.margins), { left: 16, top: 12, right: 16, bottom: 12 });
  assert.equal(src.removed, false, 'source image must be preserved');

  const comp = await figma.getNodeByIdAsync(res.componentId);
  assert.equal(comp.type, 'COMPONENT');
  assert.equal(comp.children.length, 9);
  assert.equal(comp.x, 20 + 120 + 50);
  assert.equal(comp.y, 30);

  const rawRecord = comp.getSharedPluginData('myfigma_nine_slice', 'record');
  assert.ok(rawRecord, 'sharedPluginData record must be written');
  const parsed = core.parseSliceGeometry(JSON.parse(rawRecord));
  assert.deepEqual(plain(parsed), {
    schemaVersion: 1,
    margins: { left: 16, top: 12, right: 16, bottom: 12 },
    overlap: false,
    width: 120,
    height: 80,
  });
}

// 2. create (default compact & empty mode): omitting mode defaults to compact, compresses uniform center to 1px and forces overlap=false
{
  const figma = createFakeFigma();
  const width = 40;
  const height = 30;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = 80;
    rgba[i * 4 + 1] = 140;
    rgba[i * 4 + 2] = 240;
    rgba[i * 4 + 3] = 255;
  }
  figma._registerImage('h-compact', width, height, new Uint8Array([9, 8, 7]));
  const src = figma._makeNode('RECTANGLE', {
    id: '10:2',
    name: 'Solid Panel',
    x: 0,
    y: 0,
    width,
    height,
    fills: [{ type: 'IMAGE', imageHash: 'h-compact', scaleMode: 'FILL' }],
  });
  figma._page.appendChild(src);

  const res = await executeNineSlice(
    figma,
    core,
    {
      action: 'create',
      nodeId: '10:2',
      margins: { left: 8, top: 6, right: 8, bottom: 6 },
      overlap: true,
    },
    {
      decodeImage: async () => ({ width, height, data: rgba }),
      encodePng: async (img) => new Uint8Array([img.width, img.height]),
    },
  );

  assert.equal(res.ok, true);
  assert.equal(res.mode, 'compact', 'omitted mode on create must default to compact');
  assert.equal(res.width, 8 + 1 + 8, 'uniform horizontal center collapses to 1px');
  assert.equal(res.height, 6 + 1 + 6, 'uniform vertical center collapses to 1px');
  assert.equal(src.removed, false);

  const comp = await figma.getNodeByIdAsync(res.componentId);
  const parsed = core.parseSliceGeometry(JSON.parse(comp.getSharedPluginData('myfigma_nine_slice', 'record')));
  assert.equal(parsed.overlap, false, 'compact mode forces overlap=false');
  assert.deepEqual(plain(parsed.imageSize), { width: 17, height: 13 });

  const emptyModeRes = await executeNineSlice(
    figma,
    core,
    {
      action: 'create',
      nodeId: '10:2',
      margins: { left: 8, top: 6, right: 8, bottom: 6 },
      mode: '',
    },
    {
      decodeImage: async () => ({ width, height, data: rgba }),
      encodePng: async (img) => new Uint8Array([img.width, img.height]),
    },
  );
  assert.equal(emptyModeRes.ok, true);
  assert.equal(emptyModeRes.mode, 'compact', 'empty mode on create must default to compact');
  assert.equal(emptyModeRes.width, 17);
  assert.equal(emptyModeRes.height, 13);
}

// 3. upgrade (root fill & single full-coverage child) + update (preserves componentId, canvas size, instances)
{
  const figma = createFakeFigma();
  figma._registerImage('h-up', 100, 60);
  const comp = figma._makeNode('COMPONENT', {
    id: '20:1',
    name: 'Dialog Box',
    width: 200,
    height: 120,
    fills: [],
  });
  const imgChild = figma._makeNode('RECTANGLE', {
    id: '20:2',
    name: 'Image',
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    fills: [{ type: 'IMAGE', imageHash: 'h-up', scaleMode: 'FILL' }],
  });
  comp.appendChild(imgChild);
  figma._page.appendChild(comp);

  const inst = figma._makeNode('INSTANCE', { id: '20:3', name: 'Dialog Instance' });
  inst.mainComponentId = comp.id;

  const up = await executeNineSlice(figma, core, {
    action: 'upgrade',
    nodeId: '20:1',
    margins: { left: 10, top: 10, right: 10, bottom: 10 },
  });
  assert.equal(up.ok, true);
  assert.equal(up.componentId, '20:1');
  assert.equal(up.width, 200);
  assert.equal(up.height, 120);
  assert.equal(comp.children.length, 9);
  assert.equal(inst.mainComponentId, '20:1');

  const upd = await executeNineSlice(figma, core, {
    action: 'update',
    nodeId: '20:1',
    margins: { left: 15, top: 12, right: 15, bottom: 12 },
  });
  assert.equal(upd.ok, true);
  assert.equal(upd.componentId, '20:1');
  assert.equal(upd.width, 200, 'update must restore current canvas width');
  assert.equal(upd.height, 120, 'update must restore current canvas height');
  assert.equal(inst.mainComponentId, '20:1');

  const rec = core.parseSliceGeometry(JSON.parse(comp.getSharedPluginData('myfigma_nine_slice', 'record')));
  assert.deepEqual(plain(rec.margins), { left: 15, top: 12, right: 15, bottom: 12 });
  assert.deepEqual(plain(rec.imageSize), { width: 100, height: 60 });
}

// 4. rollback on upgrade failure leaves component intact with no leftover slice rects
{
  const figma = createFakeFigma({ failOnRectIndex: 4 });
  figma._registerImage('h-fail', 100, 60);
  const comp = figma._makeNode('COMPONENT', {
    id: '30:1',
    name: 'Fail Upgrade',
    width: 100,
    height: 60,
    fills: [{ type: 'IMAGE', imageHash: 'h-fail', scaleMode: 'FILL' }],
  });
  figma._page.appendChild(comp);

  const res = await executeNineSlice(figma, core, {
    action: 'upgrade',
    nodeId: '30:1',
    margins: { left: 10, top: 10, right: 10, bottom: 10 },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'UPGRADE_FAILED');
  assert.equal(comp.fills.length, 1, 'original fill must remain');
  assert.equal(comp.children.length, 0, 'no partial slices attached');
  assert.equal(comp.getSharedPluginData('myfigma_nine_slice', 'record'), '', 'record must be rolled back');
  assert.ok(figma._liveRects.every((r) => r.removed), 'all created slice rectangles must be removed');
}

// 5. validation rejections leave canvas untouched with clear Chinese messages
{
  const figma = createFakeFigma();
  figma._registerImage('h-val', 100, 60);

  const inst = figma._makeNode('INSTANCE', { id: '40:1', name: 'Inst', width: 100, height: 60 });
  const rInst = await executeNineSlice(figma, core, {
    action: 'create',
    nodeId: '40:1',
    margins: { left: 10, top: 10, right: 10, bottom: 10 },
  });
  assert.equal(rInst.ok, false);
  assert.equal(rInst.code, 'INSTANCE_NOT_SUPPORTED');
  assert.match(rInst.error, /主组件/);

  const nonImg = figma._makeNode('RECTANGLE', { id: '40:2', name: 'Box', width: 100, height: 60, fills: [{ type: 'SOLID' }] });
  const rNonImg = await executeNineSlice(figma, core, {
    action: 'create',
    nodeId: '40:2',
    margins: { left: 10, top: 10, right: 10, bottom: 10 },
  });
  assert.equal(rNonImg.ok, false);
  assert.equal(rNonImg.code, 'NOT_IMAGE');

  const rotated = figma._makeNode('RECTANGLE', {
    id: '40:3',
    name: 'Rot',
    width: 100,
    height: 60,
    rotation: 15,
    fills: [{ type: 'IMAGE', imageHash: 'h-val', scaleMode: 'FILL' }],
  });
  const rRot = await executeNineSlice(figma, core, {
    action: 'create',
    nodeId: '40:3',
    margins: { left: 10, top: 10, right: 10, bottom: 10 },
  });
  assert.equal(rRot.ok, false);
  assert.equal(rRot.code, 'ROTATED');

  const multiFill = figma._makeNode('RECTANGLE', {
    id: '40:4',
    name: 'Multi',
    width: 100,
    height: 60,
    fills: [{ type: 'SOLID' }, { type: 'IMAGE', imageHash: 'h-val', scaleMode: 'FILL' }],
  });
  const rMulti = await executeNineSlice(figma, core, {
    action: 'create',
    nodeId: '40:4',
    margins: { left: 10, top: 10, right: 10, bottom: 10 },
  });
  assert.equal(rMulti.ok, false);
  assert.equal(rMulti.code, 'MULTI_FILL');

  const autoFrame = figma._makeNode('FRAME', { id: '40:5', name: 'Auto', layoutMode: 'HORIZONTAL' });
  const inAuto = figma._makeNode('RECTANGLE', {
    id: '40:6',
    name: 'InAuto',
    width: 100,
    height: 60,
    fills: [{ type: 'IMAGE', imageHash: 'h-val', scaleMode: 'FILL' }],
  });
  autoFrame.appendChild(inAuto);
  const rAuto = await executeNineSlice(figma, core, {
    action: 'create',
    nodeId: '40:6',
    margins: { left: 10, top: 10, right: 10, bottom: 10 },
  });
  assert.equal(rAuto.ok, false);
  assert.equal(rAuto.code, 'AUTO_LAYOUT');

  const rNeg = await executeNineSlice(figma, core, {
    action: 'create',
    nodeId: '40:3',
    margins: { left: -1, top: 10, right: 10, bottom: 10 },
  });
  assert.equal(rNeg.ok, false);
  assert.equal(rNeg.code, 'INVALID_MARGINS');

  const validImg = figma._makeNode('RECTANGLE', {
    id: '40:7',
    name: 'Ok',
    width: 100,
    height: 60,
    fills: [{ type: 'IMAGE', imageHash: 'h-val', scaleMode: 'FILL' }],
  });
  const rOverflowDirect = await executeNineSlice(figma, core, {
    action: 'create',
    nodeId: '40:7',
    margins: { left: 50, top: 10, right: 50, bottom: 10 },
    mode: 'direct',
  });
  assert.equal(rOverflowDirect.ok, false);
  assert.equal(rOverflowDirect.code, 'INVALID_MARGINS');

  const rOverflowCompact = await executeNineSlice(
    figma,
    core,
    {
      action: 'create',
      nodeId: '40:7',
      margins: { left: 50, top: 10, right: 50, bottom: 10 },
    },
    {
      decodeImage: async () => ({ width: 100, height: 60, data: new Uint8ClampedArray(100 * 60 * 4) }),
      encodePng: async () => new Uint8Array([1]),
    },
  );
  assert.equal(rOverflowCompact.ok, false);
  assert.equal(rOverflowCompact.code, 'INVALID_MARGINS');
  assert.equal(figma._liveRects.length, 0, 'invalid calls must not create any slice rects');
}

console.log('test-nine-slice-headless: all assertions passed');
