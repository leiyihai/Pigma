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
  const page = {
    id: 'page', type: 'PAGE', selection: [],
    backgrounds: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }],
    findAllWithCriteria: () => [model],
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
  page.children = [outer, frost];
  frame.children = [back, model, front];
  for (const node of frame.children) node.parent = frame;
  window.figma = { editorType: 'figma', get currentPage() { return page; }, viewport, on() {}, off() {} };
  window.drawNative = () => {
    const ctx = native.getContext('2d');
    const z = viewport.zoom;
    ctx.resetTransform();
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, native.width, native.height);
    ctx.scale(z, z);
    for (const n of [back, model, front]) {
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
      ctx.fillRect(x * z, y * z, width * z, height * z);
      ctx.restore();
    }
  };
  window.nativePixels = (points) => points.map(([x, y]) => [...native.getContext('2d').getImageData(x, y, 1, 1).data].slice(0, 3));
  window.change = (node = front, property = 'fills') => {
    drawNative();
    for (const listener of listeners) listener({ nodeChanges: [{ type: 'PROPERTY_CHANGE', node, properties: [property] }] });
  };
  window.pauseFront = () => {
    front.started = false;
    front.hold = new Promise(resolve => window.releaseFront = () => { front.hold = null; resolve(); });
  };
  Object.assign(window, { front, back, model, outer, viewport });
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
      socket.removeEventListener('message', receive);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    };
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
    const { data } = await call('Page.captureScreenshot');
    return run(`(async () => {
      const img = await createImageBitmap(new Blob([Uint8Array.from(atob(${JSON.stringify(data)}), c => c.charCodeAt(0))]));
      const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
      ctx.drawImage(img, 0, 0);
      return ${JSON.stringify(points)}.map(([x,y]) => [...ctx.getImageData(x,y,1,1).data].slice(0,3));
    })()`);
  };
  const red = [255, 0, 0], white = [255, 255, 255], black = [0, 0, 0];
  assert.deepEqual(await pixel([10, 20], [10, 230]), [red, white]);
  await run(`pauseFront(); new Function('location', '__LIGMA_3D__', ${JSON.stringify(source)})({hostname:'www.figma.com'}, { on:true })`);
  const waitFor = async (condition, message) => {
    const end = Date.now() + 14000;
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
  await run(`front.fail = false; change()`);
  await waitFor(() => shows([10, 20], white), 'a fresh complete snapshot must resume playback');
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
  await run(`outer.effects = [{ type: 'LAYER_BLUR', radius: 2, visible: true }]; change(outer, 'effects')`);
  await waitFor(() => shows([10, 20], red), 'layer blur on an ancestor containing the live model cannot be baked independently');
  await sleep(350);
  assert.ok(await shows([10, 20], red), 'the ancestor effect keeps playback static after snapshots settle');
  await run(`outer.effects = [{ ...outer.effects[0], visible: false }]; change(outer, 'effects')`);
  await waitFor(() => shows([10, 20], white), 'a hidden ancestor effect does not block playback');
  assert.deepEqual(await run('model.fills'), [{ type: 'IMAGE', imageHash: 'saved', scaleMode: 'FILL' }]);
  console.log('Closed-panel playback: sharp detail, animation, clipping, cache reuse, layer blur and native fallback passed');
} finally {
  socket?.close();
  if (browser.pid) {
    browser.kill();
    await exited;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
