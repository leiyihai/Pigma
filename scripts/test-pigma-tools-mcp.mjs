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
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        result: {
          ok: true,
          componentId: '99:1',
          name: parsed.params.name ?? 'Slice',
          width: 120,
          height: 80,
          margins: parsed.params.margins,
          mode: parsed.params.action === 'create' ? (parsed.params.mode ?? 'direct') : parsed.params.action,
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

  const filesRes = await rpc(3, 'tools/call', { name: 'list_files', arguments: {} });
  assert.equal(filesRes.result.isError, undefined);
  const filesJson = JSON.parse(filesRes.result.content[0].text);
  assert.equal(filesJson.files[0].sessionId, 'pigma-abc');

  const createRes = await rpc(4, 'tools/call', {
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
  assert.equal(createRes.result.isError, undefined);
  const created = JSON.parse(createRes.result.content[0].text);
  assert.equal(created.componentId, '99:1');
  assert.equal(received[1].payload.sessionId, 'pigma-abc');
  assert.equal(received[1].payload.params.action, 'create');

  const errRes = await rpc(5, 'tools/call', {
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
