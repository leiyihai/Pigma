#!/usr/bin/env node
// Zero-dependency stdio MCP wrapper for Pigma's Headless Nine-Slice loopback bridge
// Auto-reads `nine-slice-bridge.json` (or `PIGMA_BRIDGE_FILE` override)

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline';

const APP_IDENTIFIER = 'io.github.leiyihai.myfigma.ligma-pi';
const DISCOVERY_FILE_NAME = 'nine-slice-bridge.json';
const PROTOCOL_VERSION = '2024-11-05';

const TOOLS = [
  {
    name: 'list_files',
    description: '列出 Pigma 中当前已连接的 Figma 编辑文件及会话 ID',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'nine_slice',
    description:
      '零弹窗 Headless Nine-Slice 九宫格组件工具（create / upgrade / update），复用 @myfigma/nine-slice 单源核心并写入 myfigma.nineSlice.v1 兼容记录。action="create" 默认使用 mode="compact" 将可拉伸区域压缩为紧凑可复用基础组件，仅在明确要求保留原始像素尺寸时使用 mode="direct"。设置 margins 时不要卡在圆角、描边、斜切或外发光的极限边界，建议多留 +4 到 +8 px 安全冗余边距（同时保持 left + right < width、top + bottom < height）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'upgrade', 'update'],
          description: 'create 创建新九宫格组件；upgrade 原位升级单图主组件；update 更新已有九宫格主组件',
        },
        nodeId: {
          type: 'string',
          description: '目标 Figma 图层或主组件 ID（支持 123:456 或 123-456）',
        },
        margins: {
          type: 'object',
          properties: {
            left: { type: 'number', minimum: 0 },
            top: { type: 'number', minimum: 0 },
            right: { type: 'number', minimum: 0 },
            bottom: { type: 'number', minimum: 0 },
          },
          required: ['left', 'top', 'right', 'bottom'],
          additionalProperties: false,
          description: '四边固定像素边距（非负数，左右之和须小于宽、上下之和须小于高；建议比最紧圆角、描边、斜切或外发光外扩 +4 到 +8 px 安全冗余，避免卡在极限边缘）',
        },
        mode: {
          type: 'string',
          enum: ['compact', 'direct'],
          default: 'compact',
          description: '仅 create 有效，默认 "compact"：compact 将可拉伸区域压缩为紧凑可复用基础组件；仅在明确要求保留原始像素尺寸时使用 direct',
        },
        overlap: {
          type: 'boolean',
          description: '是否启用接缝微重叠（compact 模式下自动为 false）',
        },
        name: {
          type: 'string',
          description: '仅 create 有效：新九宫格主组件名称',
        },
        sessionId: {
          type: 'string',
          description: '可选：目标文件会话 ID（来自 list_files）',
        },
        fileName: {
          type: 'string',
          description: '可选：目标文件名（同名文件请使用 sessionId）',
        },
      },
      required: ['action', 'nodeId', 'margins'],
      additionalProperties: false,
    },
  },
];

function candidateDiscoveryPaths() {
  if (process.env.PIGMA_BRIDGE_FILE) {
    return [process.env.PIGMA_BRIDGE_FILE];
  }
  const paths = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    paths.push(join(localAppData, APP_IDENTIFIER, DISCOVERY_FILE_NAME));
    paths.push(join(localAppData, 'Pigma', DISCOVERY_FILE_NAME));
  } else if (process.platform === 'darwin') {
    paths.push(join(homedir(), 'Library', 'Application Support', APP_IDENTIFIER, DISCOVERY_FILE_NAME));
    paths.push(join(homedir(), 'Library', 'Application Support', 'Pigma', DISCOVERY_FILE_NAME));
  } else {
    const dataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
    paths.push(join(dataHome, APP_IDENTIFIER, DISCOVERY_FILE_NAME));
    paths.push(join(dataHome, 'Pigma', DISCOVERY_FILE_NAME));
  }
  return paths;
}

function readDiscovery() {
  const candidates = candidateDiscoveryPaths();
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(`未找到 Pigma 运行态发现文件（请先启动 Pigma）。已检查：${candidates.join(', ')}`);
  }
  const parsed = JSON.parse(readFileSync(found, 'utf8'));
  if (!parsed || typeof parsed.port !== 'number' || typeof parsed.token !== 'string' || !parsed.token) {
    throw new Error(`发现文件格式无效：${found}`);
  }
  return parsed;
}

async function callBridge(tool, rawArgs) {
  const { port, token } = readDiscovery();
  const args = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {};
  const { sessionId, fileName, ...params } = args;
  const body = JSON.stringify({
    tool,
    params,
    ...(sessionId ? { sessionId } : {}),
    ...(fileName ? { fileName } : {}),
  });
  const res = await fetch(`http://127.0.0.1:${port}/tool`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return {
      isError: true,
      content: [{ type: 'text', text: `Pigma bridge returned invalid JSON (HTTP ${res.status}): ${text}` }],
    };
  }
  if (!res.ok || json?.ok !== true) {
    return {
      isError: true,
      content: [{ type: 'text', text: json?.error || `工具调用失败（HTTP ${res.status}）` }],
    };
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(json.result) }],
  };
}

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function writeResult(id, result) {
  writeMessage({ jsonrpc: '2.0', id, result });
}

function writeError(id, code, message) {
  writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleRequest(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
    return;
  }
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const { id, method, params } = msg;

  if (method === 'initialize') {
    if (!hasId) return;
    writeResult(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: 'pigma-tools', version: '0.1.0' },
    });
    return;
  }

  if (method === 'notifications/initialized' || method === 'initialized') {
    return;
  }

  if (method === 'ping') {
    if (hasId) writeResult(id, {});
    return;
  }

  if (method === 'tools/list') {
    if (!hasId) return;
    writeResult(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    if (!hasId) return;
    const toolName = params?.name;
    const toolArgs = params?.arguments ?? {};
    if (toolName !== 'nine_slice' && toolName !== 'list_files') {
      writeError(id, -32602, `Unknown tool: ${String(toolName)}`);
      return;
    }
    try {
      const result = await callBridge(toolName, toolArgs);
      writeResult(id, result);
    } catch (error) {
      writeResult(id, {
        isError: true,
        content: [{ type: 'text', text: error?.message || String(error) }],
      });
    }
    return;
  }

  if (hasId) {
    writeError(id, -32601, `Method not found: ${String(method)}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    writeError(null, -32700, 'Parse error');
    return;
  }
  void handleRequest(parsed);
});
