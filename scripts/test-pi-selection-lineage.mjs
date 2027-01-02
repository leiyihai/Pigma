import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const rust = readFileSync(new URL('../src-tauri/src/mcp_bridge.rs', import.meta.url), 'utf8');
const runner = rust.match(/const RUNNER_JS: &str = r#"([\s\S]*?)"#;/)?.[1];
assert.ok(runner, 'Could not locate the Figma bridge runner');

function createPage(id, name) {
  return { id, name, type: 'PAGE', selection: [], instances: [], scans: 0,
    findAllWithCriteria(criteria) {
      assert.equal(criteria.types.join(','), 'INSTANCE');
      this.scans++;
      return this.instances;
    },
  };
}

function instance(id, name, parent, mainComponent) {
  const node = { id, name, type: 'INSTANCE', parent,
    get mainComponent() { throw new Error('mainComponent is write-only with dynamic-page access'); },
    getMainComponentAsync: async () => mainComponent,
  };
  let page = parent;
  while (page.type !== 'PAGE') page = page.parent;
  page.instances.push(node);
  return node;
}

async function readSelection(currentPage) {
  let fullDocumentLoads = 0;
  const window = { figma: {
    currentPage,
    fileKey: 'demo',
    root: { name: 'Design' },
    loadAllPagesAsync: async () => { fullDocumentLoads++; },
  } };
  vm.runInNewContext(runner.replace('__FIND_HOST__', '() => null'), {
    window,
    document: { querySelector: selector => selector === 'canvas' },
    location: { pathname: '/design/demo/Design' },
    MessageChannel: class { port1 = {}; },
    setTimeout: () => {},
  });
  const id = 'selection-test';
  const bridge = window.__ligmaMcp;
  const initial = bridge.selection('demo', id);
  if (initial === 'pending') await new Promise(setImmediate);
  const snapshot = JSON.parse(initial === 'pending' ? bridge.take(id) : initial);
  assert.equal(snapshot?.status, 'ok');
  assert.equal(fullDocumentLoads, 0, 'Selection must not load all pages');
  return snapshot;
}

const layer = (id, name, type, parent) => ({ id, name, type, parent });

const metadata = (node) => {
  const { id, name, type, width, height, ...lineage } = node;
  return lineage;
};

test('Figma selection reports the nearest owning instance and counts matching instances once on the current page', async () => {
  const design = createPage('0:1', 'Design');
  const library = createPage('0:2', 'Components');
  const variants = layer('8:1', 'Buttons', 'COMPONENT_SET', library);
  const main = { ...layer('8:2', 'Primary', 'COMPONENT', variants), remote: false };
  const otherMain = { ...layer('8:3', 'Secondary', 'COMPONENT', variants), remote: false };
  const outer = instance('12:1', 'Toolbar', design, otherMain);
  const nested = instance('I12:1;1:2', 'Confirm', outer, main);
  const peer = instance('12:2', 'Apply', design, main);
  instance('13:1', 'On a different page', library, main);
  const box = layer('I12:1;1:3', 'Inner frame', 'FRAME', nested);
  const label = layer('I12:1;1:4', 'Label', 'TEXT', box);
  design.selection = [label, box, peer, outer];

  const snapshot = await readSelection(design);
  assert.equal(snapshot.selectionCount, 4);
  assert.deepEqual(snapshot.selection.map(metadata), [
    { owningInstanceId: nested.id, owningInstanceName: 'Confirm', mainComponentId: '8:2', mainComponentName: 'Primary', mainComponentPageName: 'Components', isRemoteComponent: false, samePageInstanceCount: 2 },
    { owningInstanceId: nested.id, owningInstanceName: 'Confirm', mainComponentId: '8:2', mainComponentName: 'Primary', mainComponentPageName: 'Components', isRemoteComponent: false, samePageInstanceCount: 2 },
    { owningInstanceId: peer.id, owningInstanceName: 'Apply', mainComponentId: '8:2', mainComponentName: 'Primary', mainComponentPageName: 'Components', isRemoteComponent: false, samePageInstanceCount: 2 },
    { owningInstanceId: outer.id, owningInstanceName: 'Toolbar', mainComponentId: '8:3', mainComponentName: 'Secondary', mainComponentPageName: 'Components', isRemoteComponent: false, samePageInstanceCount: 1 },
  ]);
  assert.equal(design.scans, 1);
  assert.equal(library.scans, 0);
});

test('Figma selection distinguishes remote components, missing main components, and ordinary layers', async () => {
  const design = createPage('0:1', 'Design');
  const remote = {
    id: '8:9', name: 'Remote button', type: 'COMPONENT', remote: true,
    get parent() { throw new Error('Library page is not accessible'); },
  };
  const remoteInstance = instance('12:1', 'Library button', design, remote);
  const missing = instance('12:2', 'Missing component', design, null);
  const inaccessible = instance('12:3', 'Inaccessible component', design, null);
  inaccessible.getMainComponentAsync = async () => { throw new Error('Component unavailable'); };
  const plain = layer('12:4', 'Plain frame', 'FRAME', design);
  design.selection = [remoteInstance, missing, inaccessible, plain];

  const snapshot = await readSelection(design);
  assert.deepEqual(snapshot.selection.map(metadata), [
    { owningInstanceId: '12:1', owningInstanceName: 'Library button', mainComponentId: '8:9', mainComponentName: 'Remote button', isRemoteComponent: true, samePageInstanceCount: 1 },
    { owningInstanceId: '12:2', owningInstanceName: 'Missing component', isRemoteComponent: false },
    { owningInstanceId: '12:3', owningInstanceName: 'Inaccessible component', isRemoteComponent: false },
    {},
  ]);
});

test('Figma selection does not search the page without a resolved main component', async () => {
  const design = createPage('0:1', 'Design');
  design.selection = [instance('12:2', 'Missing component', design, null)];

  const snapshot = await readSelection(design);
  assert.equal(snapshot.selection[0].owningInstanceId, '12:2');
  assert.equal(design.scans, 0);
});
