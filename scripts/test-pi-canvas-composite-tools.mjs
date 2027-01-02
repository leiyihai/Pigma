import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COMPOSITE_TOOLS,
  executeCompositeTool,
  parseFigmaNodeId,
} from '../src-tauri/src/pi_canvas_extension.js';
import { formatToolLabel } from '../dist/pi-panel/thread.js';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function makeFixture(files) {
  const dir = mkdtempSync(join(tmpdir(), 'pigma-figwright-composite-'));
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

function createMockHost(handlers) {
  const calls = [];
  const invokeHost = async (tool, params) => {
    calls.push({ tool, params });
    const fn = handlers[tool];
    if (!fn) {
      throw new Error(`Unexpected host call: ${tool}`);
    }
    return fn(params);
  };
  invokeHost.calls = calls;
  return invokeHost;
}

test('COMPOSITE_TOOLS covers all 6 Figwright 0.9.0 server-side tools and parses Figma URLs', () => {
  assert.deepEqual(
    [...COMPOSITE_TOOLS].sort(),
    ['analyze_project', 'component_map', 'design_diff', 'icon_map', 'scan_components', 'token_map'],
  );
  assert.equal(parseFigmaNodeId('12:34'), '12:34');
  assert.equal(parseFigmaNodeId('https://www.figma.com/design/abc/File?node-id=10-42&t=xyz'), '10:42');
});

test('analyze_project detects React + Tailwind v4 + svgr + ampersand BEM and Vue + UnoCSS + flat BEM', async () => {
  const reactDir = makeFixture({
    'package.json': JSON.stringify({
      dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
      devDependencies: { typescript: '^5.7.0', tailwindcss: '^4.0.0', 'vite-plugin-svgr': '^4.0.0' },
    }),
    'tsconfig.json': '{}',
    'src/index.css': '@import "tailwindcss";\n@theme { --color-brand: #6266f0; }\n',
    'src/card.scss': '.card { &__title { color: red; } &--active { opacity: 1; } }\n',
  });

  const vueDir = makeFixture({
    'package.json': JSON.stringify({
      dependencies: { vue: '^3.5.0' },
      devDependencies: { unocss: '^0.65.0', 'vite-svg-loader': '^5.1.0' },
    }),
    'uno.config.ts': 'export default {};\n',
    'src/Card.vue': '<template><div /></template>\n<style lang="scss">.card__title { color: blue; }\n.card--open { display: block; }</style>\n',
  });

  try {
    const reactProfile = await executeCompositeTool('analyze_project', { rootDir: reactDir }, createMockHost({}));
    assert.equal(reactProfile.framework, 'react');
    assert.equal(reactProfile.language, 'typescript');
    assert.deepEqual(reactProfile.extensions, ['.tsx', '.jsx']);
    assert.equal(reactProfile.styling.system, 'tailwind');
    assert.equal(reactProfile.styling.tailwindVersion, 4);
    assert.equal(reactProfile.styling.configPath, 'src/index.css');
    assert.equal(reactProfile.styling.classNaming, 'ampersand');
    assert.equal(reactProfile.svg.mode, 'component');
    assert.equal(reactProfile.svg.loader, 'vite-plugin-svgr');

    const vueProfile = await executeCompositeTool('analyze_project', { rootDir: vueDir }, createMockHost({}));
    assert.equal(vueProfile.framework, 'vue');
    assert.deepEqual(vueProfile.extensions, ['.vue']);
    assert.equal(vueProfile.styling.system, 'unocss');
    assert.equal(vueProfile.styling.configPath, 'uno.config.ts');
    assert.equal(vueProfile.styling.classNaming, 'flat');
    assert.equal(vueProfile.svg.mode, 'component');
    assert.equal(vueProfile.svg.loader, 'vite-svg-loader');
  } finally {
    rmSync(reactDir, { recursive: true, force: true });
    rmSync(vueDir, { recursive: true, force: true });
  }
});

test('scan_components extracts React, Vue and Svelte components with props while skipping test files', async () => {
  const dir = makeFixture({
    'package.json': JSON.stringify({
      dependencies: { react: '^19.0.0' },
      devDependencies: { typescript: '^5.7.0' },
    }),
    'tsconfig.json': '{}',
    'src/components/PrimaryButton.tsx': [
      'export interface PrimaryButtonProps { size?: "sm" | "md"; disabled?: boolean; }',
      'export function PrimaryButton({ size, disabled, label }: PrimaryButtonProps & { label: string }) {',
      '  return null;',
      '}',
    ].join('\n'),
    'src/components/PrimaryButton.test.tsx': 'export function ShouldSkip() { return null; }\n',
    'src/components/UserBadge.vue': '<script setup lang="ts">\ndefineProps<{ title: string; tone?: string }>();\n</script>\n',
    'src/components/StatusPill.svelte': '<script>\nexport let label;\nlet { active } = $props();\n</script>\n',
  });

  try {
    const result = await executeCompositeTool(
      'scan_components',
      { rootDir: dir, extensions: ['.tsx', '.vue', '.svelte'] },
      createMockHost({}),
    );
    const byName = new Map(result.components.map(c => [c.name, c]));
    assert.equal(byName.has('ShouldSkip'), false);
    assert.ok(byName.has('PrimaryButton'));
    assert.deepEqual(byName.get('PrimaryButton').props.sort(), ['disabled', 'label', 'size']);
    assert.ok(byName.has('UserBadge'));
    assert.deepEqual(byName.get('UserBadge').props.sort(), ['title', 'tone']);
    assert.ok(byName.has('StatusPill'));
    assert.deepEqual(byName.get('StatusPill').props.sort(), ['active', 'label']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('component_map joins Figma instances with local components, honors map overrides, and reports staleOverrides', async () => {
  const dir = makeFixture({
    'package.json': JSON.stringify({
      dependencies: { react: '^19.0.0' },
      devDependencies: { typescript: '^5.7.0' },
    }),
    'tsconfig.json': '{}',
    'src/components/Button.tsx': 'export function Button({ size, variant }: { size: string; variant: string }) { return null; }\n',
    'src/components/CustomCard.tsx': 'export function CustomCard({ title }: { title: string }) { return null; }\n',
    'docs/figma-component-map.md': [
      '| FigmaName | code/path |',
      '| --- | --- |',
      '| Hero Card | src/components/CustomCard.tsx |',
      '| Button | src/components/DeletedButton.tsx |',
    ].join('\n'),
  });

  const host = createMockHost({
    get_selection: () => ({ pageId: '0:1', pageName: 'Page 1', nodes: [{ id: '1:10' }] }),
    scan_nodes_by_types: () => [
      {
        id: '2:1',
        type: 'INSTANCE',
        name: 'Button',
        mainComponent: { id: '9:1', name: 'Button' },
        componentProperties: { Size: { value: 'md' }, State: { value: 'hover' } },
      },
      {
        id: '2:2',
        type: 'INSTANCE',
        name: 'Button',
        mainComponent: { id: '9:1', name: 'Button' },
        componentProperties: { Size: { value: 'sm' } },
      },
      {
        id: '2:3',
        type: 'INSTANCE',
        name: 'Hero Card',
        mainComponent: { id: '9:2', name: 'Hero Card' },
      },
      {
        id: '2:4',
        type: 'INSTANCE',
        name: 'Completely Unknown Widget',
        mainComponent: { id: '9:3', name: 'Completely Unknown Widget' },
      },
    ],
    get_component_api: ({ nodeId }) => {
      if (nodeId === '9:2') {
        return { id: '9:2', name: 'Hero Card', type: 'COMPONENT', properties: { 'Title#1:0': { type: 'TEXT' } } };
      }
      return { id: nodeId, name: 'Unknown', type: 'COMPONENT', properties: {} };
    },
  });

  try {
    const res = await executeCompositeTool('component_map', { rootDir: dir }, host);
    assert.equal(res.staleOverrides.length, 1);
    assert.equal(res.staleOverrides[0].figmaName, 'Button');

    const hero = res.mappings.find(m => m.figmaName === 'Hero Card');
    assert.ok(hero);
    assert.equal(hero.status, 'high');
    assert.deepEqual(hero.matchedBy, ['map-file']);
    assert.equal(hero.candidate.filePath, 'src/components/CustomCard.tsx');
    assert.deepEqual(hero.candidate.matchedProps, ['Title']);

    const button = res.mappings.find(m => m.figmaName === 'Button');
    assert.ok(button);
    assert.equal(button.status, 'high');
    assert.deepEqual(button.instanceIds, ['2:1', '2:2']);
    assert.deepEqual(button.candidate.matchedProps, ['Size']);
    assert.deepEqual(button.candidate.unmatchedProps, ['State']);

    assert.equal(res.unmapped.length, 1);
    assert.equal(res.unmapped[0].figmaName, 'Completely Unknown Widget');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('token_map maps variables and paint styles, handles multi-mode themes, builtins, overrides, and ambiguity', async () => {
  const dir = makeFixture({
    'package.json': JSON.stringify({
      dependencies: { react: '^19.0.0' },
      devDependencies: { tailwindcss: '^4.0.0' },
    }),
    'src/theme.css': [
      '@import "tailwindcss";',
      '@theme {',
      '  --color-brand-primary: #6266f0;',
      '  --color-accent-a: #112233;',
      '  --color-accent-b: #112233;',
      '  --color-surface-bg: #ffffff;',
      '}',
    ].join('\n'),
    'docs/figma-token-map.md': [
      '| FigmaName | ref |',
      '| --- | --- |',
      '| Surface/Bg | var(--color-surface-bg) |',
      '| Ghost/Token | var(--color-deleted) |',
    ].join('\n'),
  });

  const host = createMockHost({
    get_variable_defs: () => ({
      colorProfile: 'DISPLAY_P3',
      collections: [
        {
          id: 'col-1',
          name: 'Semantic Theme',
          defaultModeId: 'm-light',
          modes: [
            { modeId: 'm-light', name: 'Light' },
            { modeId: 'm-dark', name: 'Dark' },
          ],
        },
      ],
      variables: [
        {
          id: 'v-1',
          name: 'color/brand/primary',
          variableCollectionId: 'col-1',
          resolvedType: 'COLOR',
          valuesByMode: {
            'm-light': { r: 0x62 / 255, g: 0x66 / 255, b: 0xf0 / 255, a: 1 },
            'm-dark': { r: 0x80 / 255, g: 0x84 / 255, b: 0xff / 255, a: 1 },
          },
        },
        {
          id: 'v-2',
          name: 'Surface/Bg',
          variableCollectionId: 'col-1',
          resolvedType: 'COLOR',
          valuesByMode: {
            'm-light': { r: 1, g: 1, b: 1, a: 1 },
            'm-dark': { r: 1, g: 1, b: 1, a: 1 },
          },
        },
        {
          id: 'v-3',
          name: 'spacing/md',
          variableCollectionId: 'col-1',
          resolvedType: 'FLOAT',
          scopes: ['GAP'],
          valuesByMode: { 'm-light': 16, 'm-dark': 16 },
        },
        {
          id: 'v-4',
          name: 'MysteryColor',
          variableCollectionId: 'col-1',
          resolvedType: 'COLOR',
          valuesByMode: {
            'm-light': { r: 0x11 / 255, g: 0x22 / 255, b: 0x33 / 255, a: 1 },
            'm-dark': { r: 0x11 / 255, g: 0x22 / 255, b: 0x33 / 255, a: 1 },
          },
        },
      ],
    }),
    get_styles: () => ({
      paints: [
        {
          id: 's-1',
          name: 'Ghost/Token',
          paints: [{ type: 'SOLID', color: { r: 0.9, g: 0.1, b: 0.2 }, opacity: 1 }],
        },
      ],
      texts: [],
      effects: [],
      grids: [],
    }),
  });

  try {
    const res = await executeCompositeTool('token_map', { rootDir: dir }, host);
    assert.equal(res.colorProfile, 'DISPLAY_P3');
    assert.deepEqual(res.themedCollections, ['Semantic Theme']);

    const brand = res.mappings.find(m => m.figmaName === 'color/brand/primary');
    assert.ok(brand);
    assert.equal(brand.status, 'high');
    assert.equal(brand.candidate.ref, 'var(--color-brand-primary)');
    assert.deepEqual(brand.figmaModes, { Light: '#6266f0', Dark: '#8084ff' });

    const surface = res.mappings.find(m => m.figmaName === 'Surface/Bg');
    assert.ok(surface);
    assert.deepEqual(surface.matchedBy, ['map-file']);
    assert.equal(surface.candidate.ref, 'var(--color-surface-bg)');

    const spacing = res.mappings.find(m => m.figmaName === 'spacing/md');
    assert.ok(spacing);
    assert.equal(spacing.status, 'framework-builtin');
    assert.deepEqual(spacing.builtin, { scale: 'spacing', step: '4' });

    const mystery = res.mappings.find(m => m.figmaName === 'MysteryColor');
    assert.ok(mystery);
    assert.notEqual(mystery.status, 'high');
    assert.ok(Array.isArray(mystery.candidate.ambiguousWith));
    assert.ok(mystery.candidate.ambiguousWith.length >= 1);

    assert.equal(res.staleOverrides.length, 1);
    assert.equal(res.staleOverrides[0].figmaName, 'Ghost/Token');
    assert.equal(res.unmapped.length, 1);
    assert.equal(res.unmapped[0].source, 'style');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('icon_map matches Figma icons to local svgs, inspects color contract, and lists iconLibraries', async () => {
  const dir = makeFixture({
    'package.json': JSON.stringify({
      dependencies: { react: '^19.0.0', 'lucide-react': '^0.460.0' },
      devDependencies: { 'vite-plugin-svgr': '^4.0.0' },
    }),
    'src/icons/arrow-right.svg': '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M0 0h24v24H0z"/></svg>\n',
    'src/icons/logo-badge.svg': '<svg viewBox="0 0 24 24"><path fill="#ff0000"/><path fill="#00ff00"/></svg>\n',
  });

  const host = createMockHost({
    scan_nodes_by_types: () => [
      { id: '3:1', type: 'INSTANCE', name: 'Icon / Arrow Right', width: 24, height: 24 },
      { id: '3:2', type: 'VECTOR', name: 'ic_logo_badge', width: 24, height: 24 },
      { id: '3:3', type: 'VECTOR', name: 'Icon / Missing Rocket', width: 24, height: 24 },
    ],
  });

  try {
    const res = await executeCompositeTool('icon_map', { nodeId: '1:1', rootDir: dir }, host);
    assert.deepEqual(res.iconLibraries, [{ package: 'lucide-react', name: 'lucide' }]);

    const arrow = res.mappings.find(m => m.figmaName === 'Icon / Arrow Right');
    assert.ok(arrow);
    assert.equal(arrow.candidate.filePath, 'src/icons/arrow-right.svg');
    assert.equal(arrow.candidate.colorContract, 'currentColor');
    assert.match(arrow.candidate.recolorHint, /text-\{token\}/);

    const badge = res.mappings.find(m => m.figmaName === 'ic_logo_badge');
    assert.ok(badge);
    assert.equal(badge.candidate.filePath, 'src/icons/logo-badge.svg');
    assert.equal(badge.candidate.colorContract, 'multi-color');

    assert.equal(res.unmapped.length, 1);
    assert.equal(res.unmapped[0].figmaName, 'Icon / Missing Rocket');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('design_diff creates baseline, detects no-changes and diffs, and updates baseline on update:true', async () => {
  const dir = makeFixture({});
  let version = 1;

  const host = createMockHost({
    get_selection: () => ({ pageId: '0:1', pageName: 'Page 1', nodes: [{ id: '10:2' }] }),
    get_design_context: () => {
      if (version === 1) {
        return {
          globalVars: { fill_1: '#ffffff' },
          tree: {
            id: '10:2',
            name: 'Card',
            type: 'FRAME',
            fills: 'fill_1',
            children: [
              { id: '10:3', name: 'Title', type: 'TEXT', characters: 'Hello' },
              { id: '10:4', name: 'OldBadge', type: 'FRAME', width: 20, height: 20 },
            ],
          },
        };
      }
      return {
        globalVars: { fill_1: '#f4f4f5' },
        tree: {
          id: '10:2',
          name: 'Card',
          type: 'FRAME',
          fills: 'fill_1',
          children: [
            { id: '10:3', name: 'Title', type: 'TEXT', characters: 'Hello World' },
            { id: '10:5', name: 'NewIcon', type: 'VECTOR', width: 16, height: 16 },
          ],
        },
      };
    },
  });

  try {
    const first = await executeCompositeTool('design_diff', { rootDir: dir }, host);
    assert.equal(first.status, 'baseline-created');
    assert.equal(first.nodeId, '10:2');

    const second = await executeCompositeTool('design_diff', { nodeId: '10:2', rootDir: dir }, host);
    assert.equal(second.status, 'no-changes');

    version = 2;
    const diff = await executeCompositeTool('design_diff', { nodeId: '10:2', rootDir: dir }, host);
    assert.equal(diff.status, 'diff');
    assert.deepEqual(diff.summary, { added: 1, removed: 1, changed: 2 });
    assert.equal(diff.added[0].id, '10:5');
    assert.equal(diff.removed[0].id, '10:4');
    const cardChange = diff.changed.find(c => c.id === '10:2');
    assert.ok(cardChange);
    assert.deepEqual(cardChange.changes, [{ property: 'fills', before: '#ffffff', after: '#f4f4f5' }]);
    const titleChange = diff.changed.find(c => c.id === '10:3');
    assert.ok(titleChange);
    assert.deepEqual(titleChange.changes, [{ property: 'characters', before: 'Hello', after: 'Hello World' }]);

    const accepted = await executeCompositeTool('design_diff', { nodeId: '10:2', rootDir: dir, update: true }, host);
    assert.equal(accepted.status, 'diff');
    assert.equal(accepted.updated, true);

    const afterAccept = await executeCompositeTool('design_diff', { nodeId: '10:2', rootDir: dir }, host);
    assert.equal(afterAccept.status, 'no-changes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('formatToolLabel covers nine_slice and all Figwright 0.9.0 tools with zh-CN labels and no trailing periods', () => {
  const catalog = JSON.parse(readFileSync(join(REPO_ROOT, 'src-tauri/vendor/figwright/tools.json'), 'utf8'));
  const allNames = [...catalog.tools.map(t => t.name), 'nine_slice'];
  const missing = [];
  const trailingPeriod = [];

  for (const name of allNames) {
    const label = formatToolLabel(name);
    if (!label || label === name) missing.push(name);
    if (/[。.]$/.test(label)) trailingPeriod.push(`${name}: ${label}`);
  }

  assert.deepEqual(missing, [], `Tools missing zh-CN labels: ${missing.join(', ')}`);
  assert.deepEqual(trailingPeriod, [], `Labels with trailing periods: ${trailingPeriod.join(', ')}`);
  assert.equal(formatToolLabel('nine_slice'), '九宫格组件');
  assert.equal(formatToolLabel('mcp__figwright__analyze_project'), '分析项目配置');
});
