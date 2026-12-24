import { writeFileSync } from 'node:fs';

const [output, ...extra] = process.argv.slice(2);
if (!output || extra.length) {
  console.error('Usage: node scripts/generate-3d-playback-fixture.mjs <output.glb>');
  process.exit(1);
}

const chunks = [];
const bufferViews = [];
const accessors = [];
let byteLength = 0;
function accessor(values, componentType, type, options = {}, target) {
  const width = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
  const size = { 5121: 1, 5123: 2, 5126: 4 }[componentType];
  const data = Buffer.alloc(values.length * size);
  values.forEach((value, i) => {
    if (size === 4) data.writeFloatLE(value, i * size);
    else if (size === 2) data.writeUInt16LE(value, i * size);
    else data.writeUInt8(value, i);
  });
  const bufferView = bufferViews.push({
    buffer: 0, byteOffset: byteLength, byteLength: data.length, ...(target && { target }),
  }) - 1;
  const padding = Buffer.alloc((4 - data.length % 4) % 4);
  chunks.push(data, padding);
  byteLength += data.length + padding.length;
  return accessors.push({ bufferView, componentType, type, count: values.length / width, ...options }) - 1;
}

// The upper half swings around the middle row; the lower half stays put
const POSITION = accessor([
  -0.28, -1, 0, 0.28, -1, 0, -0.28, 0, 0, 0.28, 0, 0, -0.28, 1, 0, 0.28, 1, 0,
], 5126, 'VEC3', { min: [-0.28, -1, 0], max: [0.28, 1, 0] }, 34962);
const NORMAL = accessor(Array.from({ length: 6 }, () => [0, 0, 1]).flat(), 5126, 'VEC3', {}, 34962);
const JOINTS_0 = accessor(Array.from({ length: 6 }, (_, i) => [i < 4 ? 0 : 1, 0, 0, 0]).flat(), 5121, 'VEC4', {}, 34962);
const WEIGHTS_0 = accessor(Array.from({ length: 6 }, () => [1, 0, 0, 0]).flat(), 5126, 'VEC4', {}, 34962);
const indices = accessor([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4], 5123, 'SCALAR', {}, 34963);
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const inverseBindMatrices = accessor([...identity, ...identity], 5126, 'MAT4');
const input = accessor([0, 0.5, 1, 1.5, 2], 5126, 'SCALAR', { min: [0], max: [2] });
const outputRotation = accessor(
  [0, 1, 0, -1, 0].flatMap((sign) => [0, 0, sign * Math.sin(Math.PI / 8), sign ? Math.cos(Math.PI / 8) : 1]),
  5126, 'VEC4',
);

const json = Buffer.from(JSON.stringify({
  asset: { version: '2.0', generator: 'Pigma 3D playback fixture' },
  scene: 0,
  scenes: [{ nodes: [0, 1] }],
  nodes: [{ name: 'Ribbon', mesh: 0, skin: 0 }, { name: 'Root', children: [2] }, { name: 'Hinge' }],
  skins: [{ joints: [1, 2], skeleton: 1, inverseBindMatrices }],
  meshes: [{ primitives: [{ attributes: { POSITION, NORMAL, JOINTS_0, WEIGHTS_0 }, indices, material: 0 }] }],
  materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.08, 0.55, 0.95, 1], metallicFactor: 0 } }],
  animations: [{
    name: 'Hinge sweep',
    samplers: [{ input, output: outputRotation, interpolation: 'LINEAR' }],
    channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }],
  }],
  buffers: [{ byteLength }], bufferViews, accessors,
}));
const paddedJson = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
const header = Buffer.alloc(12);
header.write('glTF');
header.writeUInt32LE(2, 4);
header.writeUInt32LE(12 + 16 + paddedJson.length + byteLength, 8);
function chunkHeader(length, type) {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(length);
  header.write(type, 4);
  return header;
}
writeFileSync(output, Buffer.concat([
  header, chunkHeader(paddedJson.length, 'JSON'), paddedJson, chunkHeader(byteLength, 'BIN\0'), ...chunks,
]), { flag: 'wx' });
