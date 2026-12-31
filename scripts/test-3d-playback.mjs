// Run with CHROME=/path/to/chromium node scripts/test-3d-playback.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

const source = await readFile(new URL('../src-tauri/src/three_d.js', import.meta.url), 'utf8');
const profile = await mkdtemp(resolve('.playback-chrome-'));
const browser = spawn(process.env.CHROME || 'chrome', [
  '--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  '--force-device-scale-factor=1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
]);
const exited = once(browser, 'exit');
let socket;

function packedModel() {
  const values = new Float32Array([-0.6, -0.5, 0, 0.6, -0.5, 0, 0, 0.6, 0, 0, 2, 0, 0, 0, 0.4, 0, 0]);
  const data = Buffer.from(values.buffer);
  const gltf = Buffer.from(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1] }, doubleSided: true }],
    buffers: [{ byteLength: data.length, uri: 'data:application/octet-stream;base64,' + data.toString('base64') }],
    bufferViews: [[0, 36], [36, 8], [44, 24]].map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
    accessors: ['VEC3', 'SCALAR', 'VEC3'].map((type, bufferView) => ({ bufferView, type, componentType: 5126, count: bufferView ? 2 : 3 })),
    animations: [{ samplers: [{ input: 1, output: 2 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }],
  }));
  const header = Buffer.from(JSON.stringify({ main: 'test.gltf', files: [['test.gltf', gltf.length]] }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(header.length);
  return gzipSync(Buffer.concat([size, header, gltf])).toString('base64');
}

// Simulate the Figma API at its boundary; actual browser Canvas, PNG decoding,
// WebGL, animation scheduling, DOM layout, CSS clipping and screenshots run unchanged
function fixture(packed) {
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = 'body{margin:0} canvas{display:block}';
  const native = document.body.appendChild(document.createElement('canvas'));
  native.width = 1800;
  native.height = 600;
  const listeners = new Set();
  const models = [];
  const page = {
    id: 'page', type: 'PAGE', selection: [],
    backgrounds: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }],
    findAllWithCriteria: () => models,
    on(type, callback) { if (type === 'nodechange') listeners.add(callback); },
    off(type, callback) { if (type === 'nodechange') listeners.delete(callback); },
  };
  const viewport = { bounds: { x: 0, y: 0 }, zoom: 2 };
  const solid = (r, g, b) => ({ type: 'SOLID', color: { r, g, b } });
  const drawLayer = (ctx, layer, scale) => {
    const blur = layer.effects.find(effect => effect.visible !== false && effect.type === 'LAYER_BLUR');
    const { x, y, width, height } = layer.absoluteBoundingBox;
    ctx.save();
    if (blur) ctx.filter = `blur(${blur.radius * scale}px)`;
    ctx.fillStyle = layer.color;
    ctx.fillRect(x, y, width, height);
    ctx.restore();
  };
  const rect = (id, x, y, width, height, color, fills) => ({
    id, type: 'RECTANGLE', width, height, color, fills, opacity: 1, visible: true,
    blendMode: 'NORMAL', effects: [], strokes: [], cornerRadius: 0,
    absoluteTransform: [[1, 0, x], [0, 1, y]],
    absoluteBoundingBox: { x, y, width, height }, absoluteRenderBounds: { x, y, width, height },
    async exportAsync({ constraint }) {
      this.exports = (this.exports || 0) + 1;
      const { value } = constraint;
      const { x, y, width, height } = this.absoluteRenderBounds;
      const canvas = new OffscreenCanvas(Math.ceil(width * value), Math.ceil(height * value));
      const ctx = canvas.getContext('2d');
      ctx.setTransform(value, 0, 0, value, -x * value, -y * value);
      drawLayer(ctx, this, value);
      const png = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
      const hold = this.hold;
      if (hold) {
        this.started = true;
        await hold;
      }
      if (this.fail) throw new Error('Figma export failed');
      return png;
    },
    getSharedPluginData: () => '',
  });
  const frame = { ...rect('frame', 0, 0, 500, 110, '#fff', [solid(1, 1, 1)]), type: 'FRAME', clipsContent: true, parent: page };
  const outer = { ...rect('outer', 0, 0, 500, 160, '#fff', []), type: 'FRAME', parent: page, children: [frame] };
  frame.parent = outer;
  const model = rect('model', 0, 0, 500, 160, '#f00', [{ type: 'IMAGE', imageHash: 'saved', scaleMode: 'FILL' }]);
  const data = { '3d': JSON.stringify({ model: 'triangle', animPlay: true, animation: 0, hash: 'saved', size: [500, 160], shading: 'unlit', rx: 0, ry: 0 }), '3d-model': '1', '3d-model-0': packed };
  model.getSharedPluginData = (_, key) => data[key] || '';
  models.push(model);
  const extras = [];
  window.addModel = (id, x, y, width = 60, height = 60) => {
    const layer = rect(id, x, y, width, height, '#f00', model.fills);
    layer.getSharedPluginData = (_, key) => key === '3d' ? JSON.stringify({ ...JSON.parse(data[key]), size: [width, height] }) : data[key] || '';
    const stripe = rect(id + '-stripe', x + 8, y, 1, 15, '#000', [solid(0, 0, 0)]);
    for (const node of [layer, stripe]) node.parent = page;
    page.children.push(layer, stripe);
    models.push(layer);
    extras.push(layer, stripe);
    change(layer, 'children');
    return { layer, stripe };
  };
  window.editModel = (layer) => {
    page.selection = [layer];
    const { x, y } = layer.absoluteBoundingBox;
    native.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, button: 0, detail: 2, clientX: (x + 10) * viewport.zoom, clientY: (y + 10) * viewport.zoom,
    }));
  };
  window.clearSelection = () => { page.selection = []; };
  const front = rect('front', 240, 0, 0.5, 80, '#000', [solid(0, 0, 0)]);
  const back = rect('back', 16, 0, 0.5, 80, '#000', [solid(0, 0, 0)]);
  const frost = rect('frost', 0, 152, 500, 8, '#ff0', [solid(1, 1, 0)]);
  frost.visible = false;
  frost.effects = [{ type: 'BACKGROUND_BLUR', radius: 4, visible: true }];
  window.placeFrost = (y) => {
    frost.absoluteBoundingBox.y = frost.absoluteRenderBounds.y = frost.absoluteTransform[1][2] = y;
    frost.visible = true;
    change(frost, 'y');
  };
  frost.parent = page;
  const section = { ...rect('section', 530, 0, 60, 60, '#fff', []), type: 'SECTION', parent: page, absoluteRenderBounds: null };
  const shadowed = { ...rect('shadowed', 540, 0, 10, 10, '#888', []), parent: section,
    effects: [{ type: 'DROP_SHADOW', visible: true }], absoluteRenderBounds: { x: 534, y: 0, width: 22, height: 16 } };
  section.children = [shadowed];
  section.visible = false;
  page.children = [section, outer, frost];
  frame.children = [back, model, front];
  window.setSection = (visible, shadowLeft) => {
    section.visible = visible;
    shadowed.absoluteRenderBounds = shadowLeft == null ? null : { x: shadowLeft, y: 0, width: 22, height: 16 };
    change(visible ? shadowed : section, visible ? 'effects' : 'visible');
  };
  for (const node of frame.children) node.parent = frame;
  const originalOuter = { ...outer };
  const originalChildren = [...frame.children];
  window.setGameUi = (on, opaqueTiny = false) => {
    Object.assign(outer, originalOuter);
    frame.children = [...originalChildren];
    if (on) {
      Object.assign(outer, {
        type: 'SECTION', absoluteBoundingBox: { x: -40, y: -40, width: 600, height: 220 }, absoluteRenderBounds: null,
        cornerRadius: 2, strokes: [solid(0, 0, 0)], strokeWeight: 1, strokeAlign: 'INSIDE',
      });
      const shade = rect('ui-shade', 0, 0, 110, 36, '#404040', [solid(64 / 255, 64 / 255, 64 / 255)]);
      const mask = { ...rect('ui-mask', 0, 0, 22, 36, '#fff', []), isMask: true, maskType: 'ALPHA', absoluteRenderBounds: null,
        exportAsync() { throw new Error('The native export already applies ancestor masks'); } };
      const dodge = { ...rect('ui-dodge', 0, 0, 60, 36, '#808080', []), blendMode: 'COLOR_DODGE',
        absoluteRenderBounds: { x: 0, y: 0, width: 22, height: 36 } };
      const glow = { ...rect('ui-glow', 40, 0, 20, 36, '#204010', []), blendMode: 'LINEAR_DODGE', type: 'INSTANCE', children: [] };
      const button = { ...rect('ui-button', 70, 0, 12, 36, '#35ae59', []), type: 'INSTANCE', children: [] };
      const masked = { ...rect('ui-masked', 0, 0, 22, 36, '#fff', []), type: 'GROUP', blendMode: 'PASS_THROUGH', children: [mask, dodge] };
      const clippedText = { ...rect('clipped-text', 0, 0, 40, 36, '#fff', []), type: 'TEXT', async exportAsync() {
        const canvas = new OffscreenCanvas(1, 1);
        const ctx = canvas.getContext('2d');
        if (opaqueTiny) ctx.fillRect(0, 0, 1, 1);
        const png = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
        window.uiTinyExports = (window.uiTinyExports ?? 0) + 1;
        return png;
      } };
      const ui = { ...rect('ui', 0, 0, 82, 36, '#fff', []), type: 'FRAME', blendMode: 'PASS_THROUGH', children: [masked, glow, button, clippedText] };
      for (const child of masked.children) child.parent = masked;
      for (const child of ui.children) child.parent = ui;
      shade.parent = ui.parent = frame;
      frame.children.unshift(shade);
      frame.children.push(ui);
    }
    unknownChange();
  };
  window.figma = { editorType: 'figma', get currentPage() { return page; }, viewport, on() {}, off() {} };
  window.drawNative = () => {
    const ctx = native.getContext('2d');
    const z = viewport.zoom;
    ctx.resetTransform();
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, native.width, native.height);
    const { x: vx, y: vy } = viewport.bounds;
    ctx.setTransform(z, 0, 0, z, -vx * z, -vy * z);
    for (const n of [back, model, front, ...extras]) {
      if (!n.visible) continue;
      ctx.fillStyle = n.color;
      const { x, y, width, height } = n.absoluteBoundingBox;
      if (n === model) ctx.fillRect(x, y, width, frame.height);
      else drawLayer(ctx, n, z);
    }
    if (frost.visible) {
      const { x, y, width, height } = frost.absoluteBoundingBox;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, width, height);
      ctx.clip();
      ctx.resetTransform();
      ctx.filter = `blur(${frost.effects[0].radius * z}px)`;
      ctx.drawImage(native, 0, 0);
      ctx.filter = 'none';
      ctx.fillStyle = 'rgba(255,255,0,0.4)';
      ctx.fillRect((x - vx) * z, (y - vy) * z, width * z, height * z);
      ctx.restore();
    }
  };
  window.nativePixels = (points) => points.map(([x, y]) => [...native.getContext('2d').getImageData(x, y, 1, 1).data].slice(0, 3));
  window.change = (node = front, property = 'fills') => {
    drawNative();
    for (const listener of listeners) listener({ nodeChanges: [{ type: 'PROPERTY_CHANGE', node, properties: [property] }] });
  };
  window.holdExport = (node) => {
    node.started = false;
    let done;
    node.hold = new Promise(resolve => { done = resolve; });
    return () => { node.hold = null; done(); };
  };
  window.pauseFront = () => { window.releaseFront = holdExport(front); };
  window.unknownChange = () => { for (const listener of listeners) listener({}); };
  Object.assign(window, { front, back, model, outer, frost, viewport });
  drawNative();
}

try {
  let stderr = '';
  const port = await new Promise((resolve, reject) => {
    browser.on('error', reject);
    exited.then(() => reject(new Error(stderr)), reject);
    browser.stderr.on('data', (chunk) => {
      stderr += chunk;
      const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (match) resolve(match[1]);
    });
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find(({ type }) => type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let id = 0;
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const request = ++id;
    const receive = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id !== request) return;
      clearTimeout(timeout);
      socket.removeEventListener('message', receive);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    };
    const timeout = setTimeout(() => {
      socket.removeEventListener('message', receive);
      reject(new Error(`No DevTools response to ${method} (${request})`));
    }, 10000);
    socket.addEventListener('message', receive);
    socket.send(JSON.stringify({ id: request, method, params }));
  });
  const run = async (expression) => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  await call('Emulation.setDeviceMetricsOverride', { width: 1600, height: 450, deviceScaleFactor: 1, mobile: false });
  await run(`(${fixture})(${JSON.stringify(packedModel())})`);
  const pixel = async (...points) => {
    const x = Math.min(...points.map(([x]) => x)), y = Math.min(...points.map(([, y]) => y));
    const width = 1 + Math.max(...points.map(([x]) => x)) - x;
    const height = 1 + Math.max(...points.map(([, y]) => y)) - y;
    const { data } = await call('Page.captureScreenshot', { clip: { x, y, width, height, scale: 1 } });
    return run(`(async () => {
      const img = await createImageBitmap(new Blob([Uint8Array.from(atob(${JSON.stringify(data)}), c => c.charCodeAt(0))]));
      const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
      ctx.drawImage(img, 0, 0);
      return ${JSON.stringify(points)}.map(([x,y]) => [...ctx.getImageData(x-${x},y-${y},1,1).data].slice(0,3));
    })()`);
  };
  const red = [255, 0, 0], white = [255, 255, 255], black = [0, 0, 0];
  assert.deepEqual(await pixel([10, 20], [10, 230]), [red, white]);
  await run(`pauseFront(); new Function('location', '__LIGMA_3D__', ${JSON.stringify(source)})({hostname:'www.figma.com'}, { on:true })`);
  const waitFor = async (condition, message, timeout = 14000) => {
    const end = Date.now() + timeout;
    do {
      if (await condition()) return;
      await sleep(100);
    } while (Date.now() < end);
    assert.fail(message);
  };
  const shows = async (point, color) => (await pixel(point))[0].join() === color.join();
  await waitFor(() => run('front.started'), 'Figma never received the initial export');
  assert.ok(await shows([10, 20], red), 'a partial initial snapshot must leave the baked model visible');
  await run('releaseFront()');
  await waitFor(() => shows([10, 20], white), 'playback never replaced the baked red frame');
  const [backStripe, frontStripe, clipped] = await pixel([32, 20], [480, 20], [10, 230]);
  assert.deepEqual([backStripe, frontStripe, clipped], [black, black, white], 'playback preserves one-device-pixel foreground/background detail and frame clipping');
  const bluePixels = async () => {
    const points = Array.from({ length: 90 }, (_, i) => [340 + 4 * i, 140]);
    const row = await pixel(...points);
    return row.map(([r, g, b]) => r < 50 && g < 50 && b > 100 ? 'B' : '.').join('');
  };
  const pose = await bluePixels();
  assert.match(pose, /B/, 'the moving model is visible, not just the snapshots');
  await waitFor(async () => {
    const nextPose = await bluePixels();
    return nextPose.includes('B') && nextPose !== pose;
  }, 'the model did not animate');
  await waitFor(async () => {
    const row = await bluePixels();
    return row.slice(34, 37) === 'B.B' && await shows([480, 140], black);
  }, 'the foreground stripe did not occlude the moving model');
  assert.deepEqual(await run('[back.exports, front.exports]'), [1, 1], 'stable playback does not export static layers again');

  await run('setSection(true, 534)');
  const sectionPose = await bluePixels();
  await waitFor(async () => {
    const nextPose = await bluePixels();
    return nextPose.includes('B') && sectionPose !== nextPose;
  }, 'a distant section without render bounds froze canvas playback despite bounded child shadows', 2200);
  assert.deepEqual(await run('[back.exports, front.exports]'), [1, 1], 'a safely excluded section does not need a new snapshot');
  await run('setSection(true, 490)');
  await waitFor(() => shows([10, 20], red), 'a child shadow extending outside its section into the model must fall back');
  await run('setSection(true, 534)');
  await waitFor(() => shows([10, 20], white), 'playback must recover when the child shadow moves away');
  await run('setSection(true, null)');
  await waitFor(() => shows([10, 20], red), 'a shadow without render bounds must conservatively fall back');
  await run('setSection(false, 534)');
  await waitFor(() => shows([10, 20], white), 'playback must recover once the uncertain section is hidden');

  await run('setGameUi(true)');
  const uiPoints = [[10, 20], [60, 20], [90, 20], [145, 20]];
  const uiColors = [[129, 129, 129], [64, 64, 64], [96, 128, 80], [53, 174, 89]];
  await waitFor(async () => (await pixel(...uiPoints)).every((rgb, i) => rgb.every((v, c) => Math.abs(v - uiColors[i][c]) <= 1)),
    'a model inside a styled section must animate behind masked color dodge, additive glows and normal instances', 3000);
  const uiPose = await bluePixels();
  await waitFor(async () => {
    const pose = await bluePixels();
    return pose.includes('B') && pose !== uiPose;
  }, 'the composite with complex foreground must still advance the model frames');
  const firstUiExport = await run('uiTinyExports');
  await run('setGameUi(true, true)');
  await waitFor(() => run(`${firstUiExport} < uiTinyExports`), 'the opaque 1×1 export was not tested');
  await sleep(150);
  assert.ok(await shows([10, 20], red), 'an opaque 1×1 export for a large layer must still fall back');
  await run('setGameUi(false)');
  await waitFor(() => shows([10, 20], white), 'removing the composite UI must restore ordinary playback');

  await run('viewport.zoom = 4; drawNative()');
  assert.ok(await shows([10, 20], red), 'zoom invalidates the visible composite before preparing another');
  await run('viewport.zoom = 2; drawNative()');
  await waitFor(() => shows([10, 20], white), 'playback did not resume after returning to the original zoom');

  const green = [0, 255, 0], cyan = [0, 255, 255];
  await run('pauseFront(); viewport.zoom = 4; drawNative()');
  await waitFor(() => run('front.started'), 'Figma never received an export at the new zoom');
  assert.ok(await shows([10, 20], red), 'the old zoom snapshot must not show while the new export is pending');
  await run(`front.color = '#0f0'; change(); releaseFront(); pauseFront()`);
  await waitFor(() => run('front.started'), 'a content change did not request fresh pixels');
  assert.ok(await shows([10, 20], red), 'a superseded export must not commit even when it finishes first');
  await run('releaseFront()');
  await waitFor(() => shows([10, 20], white), 'the composite did not recover after the new export');
  assert.deepEqual(await pixel([64, 20], [960, 20]), [black, green], 'settled zoom renders both static layers at the new pixel density');

  await run(`front.fail = true; front.color = '#0ff'; change()`);
  await waitFor(() => shows([10, 20], red), 'failed export must restore the baked frame');
  await sleep(350);
  assert.deepEqual(await pixel([10, 20], [960, 20]), [red, cyan], 'export failure must not expose a partial composite');
  await run('front.fail = false');
  await waitFor(() => shows([10, 20], white), 'a transient export failure must retry without a document edit');
  await run(`pauseFront(); change(); window.releaseOld = releaseFront`);
  await waitFor(() => run('front.started'), 'the export to supersede did not start');
  await run(`front.hold = null; front.color = '#0f0'; change()`);
  await waitFor(() => shows([10, 20], white), 'new demand must recover while its predecessor remains stuck');
  assert.ok(await shows([960, 20], green), 'only the new pixels may be displayed');
  await run('releaseOld()');
  await sleep(250);
  assert.ok(await shows([960, 20], green), 'late stale pixels must not replace the new snapshot');
  await run(`front.color = '#000'; front.effects = [{ type: 'LAYER_BLUR', radius: 2, visible: true }];
    front.absoluteRenderBounds = { x: 234, y: -6, width: 12.5, height: 92 }; change(front, 'effects')`);
  await waitFor(() => shows([10, 20], white), 'an independently exported layer blur must not stop animation');
  const [blurHalo, blurOutside, crispBack] = await pixel([954, 20], [928, 20], [64, 20]);
  const [[nativeHalo]] = await run('nativePixels([[954,20]])');
  assert.ok(nativeHalo > 220 && nativeHalo < 250, 'the mock Figma export has a visible blur halo');
  assert.ok(blurHalo.every(c => Math.abs(c - nativeHalo) <= 1), 'the blur halo has the same strength over the new white backdrop as over the baked red frame');
  assert.deepEqual([blurOutside, crispBack], [white, black], 'the layer blur does not soften unrelated pixels');

  await run(`pauseFront(); change(front, 'effects')`);
  await waitFor(() => run('front.started'), 'the replacement layer-blur snapshot did not start');
  await run(`front.color = '#0ff'; front.absoluteRenderBounds = front.absoluteBoundingBox;
    front.effects = [{ type: 'BACKGROUND_BLUR', radius: 4, visible: true }]; change(front, 'effects'); releaseFront()`);
  await sleep(350);
  assert.deepEqual(await pixel([10, 20], [960, 20]), [red, cyan], 'an in-flight layer-blur PNG cannot replace the native frame after switching to background blur');
  await run(`front.effects = []; change(front, 'effects'); viewport.zoom = 2; placeFrost(152)`);
  await waitFor(() => shows([10, 20], white), 'page-level blur well outside the clipped replacement must not stop playback');
  const beforeDistantEdit = await run('[back.exports, front.exports]');
  await run(`pauseFront(); frost.color = '#f80'; change(frost, 'fills')`);
  await sleep(350);
  assert.ok(await shows([10, 20], white), 'a well-scoped edit outside the composite must not interrupt playback');
  assert.deepEqual(await run('[back.exports, front.exports]'), beforeDistantEdit, 'unrelated paint edits do not export the cached layers again');
  await run('unknownChange()');
  await waitFor(() => run('front.started'), 'an unrecognized host notification must refresh the snapshot');
  assert.ok(await shows([10, 20], red), 'an unrecognized change cannot keep showing a potentially stale composite');
  await run('releaseFront()');
  await waitFor(() => shows([10, 20], white), 'playback resumes after the conservative refresh');
  await run('placeFrost(113)');
  await waitFor(() => shows([10, 20], red), 'a nearby background blur above the clipped frame must not sample the baked model during playback');
  const frostPixels = [[10, 20], [480, 20], [800, 140], [800, 230], [800, 250]];
  const nativeFrost = await run(`nativePixels(${JSON.stringify(frostPixels)})`);
  assert.notDeepEqual(nativeFrost[3], white, 'the native fixture draws visible frosted glass beyond the clip');
  await sleep(350);
  assert.deepEqual(await pixel(...frostPixels), nativeFrost, 'fallback preserves native frost, occlusion and clipping without a dynamic ghost');
  await run('placeFrost(50)');
  await sleep(350);
  assert.deepEqual(await pixel([10, 20], [800, 102]), await run('nativePixels([[10,20],[800,102]])'), 'overlapping background blur on a higher stacking level also falls back');
  await run('placeFrost(152)');
  await waitFor(() => shows([10, 20], white), 'playback resumes when the background blur leaves the affected area');
  await run(`frost.effects = [{ type: 'GLASS', radius: 4, visible: true }]; change(frost, 'effects')`);
  await sleep(350);
  assert.ok(await shows([10, 20], white), 'distant glass with known render bounds must not halt playback');
  await run('placeFrost(50)');
  await waitFor(() => shows([10, 20], red), 'overlapping glass must preserve the native composite');
  await run('placeFrost(152)');
  await waitFor(() => shows([10, 20], white), 'playback resumes when glass moves away');
  await run(`outer.effects = [{ type: 'LAYER_BLUR', radius: 2, visible: true }]; change(outer, 'effects')`);
  await waitFor(() => shows([10, 20], red), 'layer blur on an ancestor containing the live model cannot be baked independently');
  await sleep(350);
  assert.ok(await shows([10, 20], red), 'the ancestor effect keeps playback static after snapshots settle');
  await run(`outer.effects = [{ ...outer.effects[0], visible: false }]; change(outer, 'effects')`);
  await waitFor(() => shows([10, 20], white), 'a hidden ancestor effect does not block playback');
  await run(`front.color = '#000'; viewport.bounds.x = 0.125; model.width = model.absoluteBoundingBox.width = model.absoluteRenderBounds.width = 499.75;
    for (const stripe of [back, front]) {
      stripe.absoluteBoundingBox.x = stripe.absoluteRenderBounds.x = stripe.absoluteTransform[0][2] += 0.125;
      stripe.width = stripe.absoluteBoundingBox.width = stripe.absoluteRenderBounds.width = 0.75;
    }
    change(model, 'width')`);
  await waitFor(() => shows([10, 20], white), 'fractional geometry should still play');
  const fractional = [[479, 20], [480, 20], [481, 20], [482, 20]];
  const nativeFractional = await run(`nativePixels(${JSON.stringify(fractional)})`);
  assert.deepEqual(nativeFractional[1], black, 'the fixture has a full pixel next to a fractional edge');
  const playedFractional = await pixel(...fractional);
  assert.deepEqual(playedFractional[1], black, 'fractional PNG padding and viewport phase must not soften the full pixel');
  assert.deepEqual(playedFractional[0], white, 'fractional alignment must not shift the stripe onto its left neighbor');
  const beforeOversize = await run('[back.exports, front.exports]');
  await run(`window.smallBounds = back.absoluteRenderBounds;
    back.absoluteRenderBounds = { ...smallBounds, width: 5000 }; change(back, 'width')`);
  await waitFor(() => shows([10, 20], red), 'oversized uncroppable content retains the native frame');
  await sleep(350);
  assert.deepEqual(await run('[back.exports, front.exports]'), beforeOversize, 'oversized siblings are rejected before starting an export');
  await run(`back.absoluteRenderBounds = smallBounds; change(back, 'width')`);
  await waitFor(() => shows([10, 20], white), 'playback resumes when the full-density export fits');
  await run(`window.other = addModel('other', 540, 10); void 0`);
  await waitFor(() => shows([1100, 30], white), 'the second model did not start playback');
  const beforeEditor = await run('[back.exports, front.exports]');
  await run('editModel(other.layer)');
  await waitFor(() => run(`!!document.querySelector('[data-ligma-3d="panel"]')`), 'the other model editor did not open');
  await sleep(350);
  assert.ok(await shows([10, 20], white), 'opening a distant editor must not freeze unrelated playback');
  const editingPose = await bluePixels();
  await waitFor(async () => {
    const row = await bluePixels();
    return row.includes('B') && row !== editingPose;
  }, 'the model must continue animating while the other editor is open');
  assert.deepEqual(await run('[back.exports, front.exports]'), beforeEditor, 'opening a distant editor does not rebuild the composite');
  await run(`const edited = other.layer; edited.absoluteBoundingBox.x = edited.absoluteRenderBounds.x = edited.absoluteTransform[0][2] = 220;
    change(edited, 'x')`);
  await waitFor(() => shows([10, 20], red), 'an overlapping editor still needs the native canvas behind it');
  await run('clearSelection()');
  await waitFor(() => run(`!document.querySelector('[data-ligma-3d="panel"]')`), 'the other editor did not close');
  await run(`other.layer.visible = false; change(other.layer, 'visible');
    window.first = addModel('first', 520, 10); window.second = addModel('second', 600, 10);
    window.abandoned = addModel('abandoned', 680, 10); window.wanted = addModel('wanted', 520, 90);
    abandoned.layer.visible = wanted.layer.visible = false; change(wanted.layer, 'visible');
    window.releaseFirst = holdExport(first.stripe); window.releaseSecond = holdExport(second.stripe)`);
  await waitFor(() => run('first.stripe.started && second.stripe.started'), 'two held exports did not start');
  await run(`abandoned.layer.visible = wanted.layer.visible = true; change(abandoned.layer, 'visible'); change(wanted.layer, 'visible')`);
  await sleep(1000);
  assert.deepEqual(await run('[abandoned.stripe.exports ?? 0, wanted.stripe.exports ?? 0]'), [0, 0], 'the page may not launch more exports while its capture slots are occupied');
  await run(`abandoned.layer.visible = first.layer.visible = false; change(abandoned.layer, 'visible'); change(first.layer, 'visible'); releaseFirst()`);
  await waitFor(() => run('wanted.stripe.exports > 0'), 'current demand did not get the freed capture slot');
  await waitFor(() => shows([1045, 186], white), 'the surviving demand must display its complete snapshot');
  assert.equal(await run('abandoned.stripe.exports ?? 0'), 0, 'abandoned demand must not run later from a backlog');
  await run(`releaseSecond();
    for (const node of [model, frost, first.layer, second.layer, wanted.layer]) node.visible = false;
    window.bigLeft = addModel('bigLeft', -1700, 0, 2000, 500);
    window.bigRight = addModel('bigRight', 360, 0, 2000, 500);
    for (const { layer, stripe } of [bigLeft, bigRight]) stripe.absoluteRenderBounds = { ...layer.absoluteBoundingBox };
    bigRight.layer.visible = false; change(bigRight.layer, 'visible');
    window.releaseBig = holdExport(bigLeft.stripe)`);
  await waitFor(() => run('bigLeft.stripe.started'), 'the first large snapshot did not start');
  await run('bigRight.layer.visible = true; change(bigRight.layer, "visible")');
  await sleep(1000);
  assert.ok(await shows([740, 20], red), 'the second large model retains its native frame under shared raster pressure');
  assert.equal(await run('bigRight.stripe.exports ?? 0'), 0, 'concurrency alone must not admit a second capture over the shared pixel budget');
  await run('bigLeft.layer.visible = false; change(bigLeft.layer, "visible")');
  await waitFor(() => shows([740, 20], white), 'a canceled snapshot must release its surfaces even while its host export is stuck');
  await run('releaseBig(); bigLeft.layer.visible = true; change(bigLeft.layer, "visible")');
  await sleep(1000);
  assert.ok(await shows([20, 20], red), 'a ready snapshot also counts toward the shared budget');
  assert.equal(await run('bigLeft.stripe.exports'), 1, 'a ready snapshot prevents a capture that would exceed the pixel budget');
  await run('bigRight.layer.visible = false; change(bigRight.layer, "visible")');
  await waitFor(() => shows([20, 20], white), 'discarding a ready snapshot makes its budget available to the current model');
  assert.deepEqual(await run('model.fills'), [{ type: 'IMAGE', imageHash: 'saved', scaleMode: 'FILL' }]);
  console.log('Canvas playback: pixels, animation, clipping, change scoping, retries, editor isolation and shared raster limits passed');
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ id: 0, method: 'Browser.close' }));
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
