import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import readline from 'node:readline';

const root = resolve(import.meta.dirname, '..');
const wrapperPath = resolve(root, 'scripts/pigma-tools-mcp.mjs');
const expectedToken = 'test-mcp-token-abcdef';

const received = [];
const server = http.createServer((req, res) => {
  const auth = req.headers.authorization;
  if (auth !== `Bearer ${expectedToken}`) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, code: 'UNAUTHORIZED', error: '鉴权失败：缺少或无效的 token' }));
    return;
  }
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const parsed = JSON.parse(body || '{}');
    received.push({ url: req.url, auth, payload: parsed });
    if (parsed.tool === 'list_files') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        result: { files: [{ sessionId: 'pigma-abc', fileKey: 'abc', fileName: 'Demo', routed: true }] },
      }));
      return;
    }
    if (parsed.tool === 'nine_slice' && parsed.params?.nodeId === 'bad:1') {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'ROTATED', error: '旋转图层不支持创建九宫格组件' }));
      return;
    }
    if (parsed.tool === 'nine_slice') {
      const effectiveMode = parsed.params.action === 'create' ? (parsed.params.mode || 'compact') : parsed.params.action;
      const margins = parsed.params.margins;
      const width = effectiveMode === 'compact' ? margins.left + 1 + margins.right : 120;
      const height = effectiveMode === 'compact' ? margins.top + 1 + margins.bottom : 80;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        result: {
          ok: true,
          componentId: '99:1',
          name: parsed.params.name ?? 'Slice',
          width,
          height,
          margins,
          mode: effectiveMode,
        },
      }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, code: 'UNKNOWN_TOOL', error: 'unknown' }));
  });
});

await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const port = server.address().port;

const tempDir = mkdtempSync(join(tmpdir(), 'pigma-mcp-test-'));
const discoveryPath = join(tempDir, 'nine-slice-bridge.json');
writeFileSync(discoveryPath, JSON.stringify({ port, token: expectedToken, pid: process.pid }));

const child = spawn(process.execPath, [wrapperPath], {
  env: { ...process.env, PIGMA_BRIDGE_FILE: discoveryPath },
  stdio: ['pipe', 'pipe', 'pipe'],
});

const rl = readline.createInterface({ input: child.stdout });
const pending = new Map();
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (pending.has(msg.id)) {
    const resolveMsg = pending.get(msg.id);
    pending.delete(msg.id);
    resolveMsg(msg);
  }
});

function rpc(id, method, params) {
  return new Promise((resolveMsg) => {
    pending.set(id, resolveMsg);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

try {
  const initRes = await rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
  assert.equal(initRes.result.serverInfo.name, 'pigma-tools');

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  const listRes = await rpc(2, 'tools/list', {});
  const names = listRes.result.tools.map((t) => t.name);
  assert.ok(names.includes('list_files'));
  assert.ok(names.includes('nine_slice'));
  const nineSliceTool = listRes.result.tools.find((t) => t.name === 'nine_slice');
  assert.equal(nineSliceTool.inputSchema.properties.mode.default, 'compact');
  assert.match(nineSliceTool.inputSchema.properties.mode.description, /默认.*compact/);
  assert.match(nineSliceTool.inputSchema.properties.margins.description, /\+4.*\+8/);

  const filesRes = await rpc(3, 'tools/call', { name: 'list_files', arguments: {} });
  assert.equal(filesRes.result.isError, undefined);
  const filesJson = JSON.parse(filesRes.result.content[0].text);
  assert.equal(filesJson.files[0].sessionId, 'pigma-abc');

  const createDefaultRes = await rpc(4, 'tools/call', {
    name: 'nine_slice',
    arguments: {
      action: 'create',
      nodeId: '10:2',
      margins: { left: 16, top: 12, right: 16, bottom: 12 },
      name: 'Button',
      sessionId: 'pigma-abc',
    },
  });
  assert.equal(createDefaultRes.result.isError, undefined);
  const createdDefault = JSON.parse(createDefaultRes.result.content[0].text);
  assert.equal(createdDefault.mode, 'compact');
  assert.equal(createdDefault.width, 33);
  assert.equal(createdDefault.height, 25);
  assert.equal(received[1].payload.params.mode, undefined);

  const createDirectRes = await rpc(5, 'tools/call', {
    name: 'nine_slice',
    arguments: {
      action: 'create',
      nodeId: '10:1',
      margins: { left: 12, top: 10, right: 12, bottom: 10 },
      mode: 'direct',
      name: 'Card',
      sessionId: 'pigma-abc',
    },
  });
  assert.equal(createDirectRes.result.isError, undefined);
  const createdDirect = JSON.parse(createDirectRes.result.content[0].text);
  assert.equal(createdDirect.componentId, '99:1');
  assert.equal(createdDirect.mode, 'direct');
  assert.equal(createdDirect.width, 120);
  assert.equal(createdDirect.height, 80);
  assert.equal(received[2].payload.sessionId, 'pigma-abc');
  assert.equal(received[2].payload.params.action, 'create');
  assert.equal(received[2].payload.params.mode, 'direct');

  const errRes = await rpc(6, 'tools/call', {
    name: 'nine_slice',
    arguments: {
      action: 'create',
      nodeId: 'bad:1',
      margins: { left: 4, top: 4, right: 4, bottom: 4 },
    },
  });
  assert.equal(errRes.result.isError, true);
  assert.match(errRes.result.content[0].text, /旋转/);

  console.log('test-pigma-tools-mcp: all assertions passed');
} finally {
  child.kill();
  server.close();
  rmSync(tempDir, { recursive: true, force: true });
}
