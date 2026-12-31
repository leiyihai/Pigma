import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const zhPath = path.join(repoRoot, 'dist', 'pigma-zh.js');
const adjustmentsRsPath = path.join(repoRoot, 'src-tauri', 'src', 'adjustments.rs');
const colorAdjustmentsJsPath = path.join(repoRoot, 'src-tauri', 'src', 'color_adjustments.js');

const EXPECTED_ZH = {
  Custom: '自定义',
  Exposure: '曝光',
  Contrast: '对比度',
  Saturation: '饱和度',
  Temperature: '色温',
  Tint: '色调',
  Highlights: '高光',
  Shadows: '阴影',
  'On this page': '当前页面',
  'Document colors': '文档颜色',
  'Used in this file': '本文件使用',
  Gradient: '渐变',
  Pattern: '图案',
  Noise: '噪点',
  Texture: '纹理',
  Mesh: '网格渐变',
  Solid: '纯色',
  'Color profile': '色彩配置文件',
  'Selection colors': '所选颜色',
  'Show/hide': '显示/隐藏',
  Libraries: '组件库',
  'All libraries': '全部组件库',
  Styles: '样式',
  Variables: '变量',
};

test('dist/pigma-zh.js translates Custom, adjustment sliders, and paint picker labels while keeping internal hooks untouched', () => {
  const source = fs.readFileSync(zhPath, 'utf8');
  for (const [en, zh] of Object.entries(EXPECTED_ZH)) {
    const escapedEn = en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?:^|[,{\\s])(?:'${escapedEn}'|${escapedEn}):\\s*'${zh}'`, 'm');
    assert.match(source, pattern, `Expected ${en}: '${zh}' in pigma-zh.js`);
  }
  assert.doesNotMatch(source, /(?:^|[,\s])(?:'Free'|Free):\s*'/m, 'Free must stay untouched');
  assert.doesNotMatch(source, /(?:^|[,\s])(?:'Pencil'|Pencil):\s*'/m, 'Pencil must stay untouched');
});

function extractLabelPairs(source) {
  const match = /const LABEL_PAIRS = \[([\s\S]*?)\];/.exec(source);
  assert.ok(match, 'LABEL_PAIRS constant must exist');
  return vm.runInNewContext(`[${match[1]}]`);
}

function findSliderBox(rootTextPairs, pairs) {
  const visibleNodes = rootTextPairs;
  for (const item of visibleNodes) {
    const trimmed = item.text.trim();
    const pair = pairs.find(([first]) => first === trimmed);
    if (!pair || !item.visible || item.ours) continue;
    for (let box = item.parent; box; box = box.parent) {
      if (box.textContent.includes(pair[1])) return box;
    }
  }
  return null;
}

test('adjustments.rs and color_adjustments.js both use bilingual EN/ZH slider container fallback', () => {
  const adjustmentsRs = fs.readFileSync(adjustmentsRsPath, 'utf8');
  const colorJs = fs.readFileSync(colorAdjustmentsJsPath, 'utf8');

  const rsPairs = JSON.parse(JSON.stringify(extractLabelPairs(adjustmentsRs)));
  const colorPairs = JSON.parse(JSON.stringify(extractLabelPairs(colorJs)));

  assert.deepEqual(rsPairs, [['Exposure', 'Shadows'], ['曝光', '阴影']]);
  assert.deepEqual(colorPairs, [['Exposure', 'Shadows'], ['曝光', '阴影']]);

  const enBox = { textContent: 'Exposure Contrast Saturation Temperature Tint Highlights Shadows', parent: null };
  const zhBox = { textContent: '曝光 对比度 饱和度 色温 色调 高光 阴影', parent: null };

  assert.equal(findSliderBox([{ text: 'Exposure', visible: true, ours: false, parent: enBox }], rsPairs), enBox);
  assert.equal(findSliderBox([{ text: '曝光', visible: true, ours: false, parent: zhBox }], rsPairs), zhBox);
  assert.equal(findSliderBox([{ text: 'Exposure', visible: true, ours: false, parent: enBox }], colorPairs), enBox);
  assert.equal(findSliderBox([{ text: '曝光', visible: true, ours: false, parent: zhBox }], colorPairs), zhBox);

  // Our own color adjustments section must still be ignored by color_adjustments.js
  assert.equal(findSliderBox([{ text: '曝光', visible: true, ours: true, parent: zhBox }], colorPairs), null);
});
