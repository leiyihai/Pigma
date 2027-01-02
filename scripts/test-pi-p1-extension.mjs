import test from 'node:test';
import assert from 'node:assert/strict';

import piCanvasExtension, {
  describeDestructiveCanvasCall,
  isDestructiveCanvasCall,
  isDestructiveConfirmed,
  normalizeSteps,
  parseAskResponse,
  parseNavTreeArgs,
} from '../src-tauri/src/pi_canvas_extension.js';

function createMockPi() {
  const tools = new Map();
  const commands = new Map();
  const pi = {
    registerTool(def) {
      tools.set(def.name, def);
    },
    registerCommand(name, def) {
      commands.set(name, def);
    },
  };
  piCanvasExtension(pi);
  return { tools, commands };
}

test('helper functions normalize steps, parse ask responses, and parse nav-tree args', () => {
  assert.deepEqual(
    normalizeSteps([
      { title: '分析设计稿', status: 'done' },
      { title: '  构建卡片  ', status: 'in_progress' },
      { title: '未知状态回退', status: 'invalid' },
      { title: '   ', status: 'pending' },
    ]),
    [
      { title: '分析设计稿', status: 'done' },
      { title: '构建卡片', status: 'in_progress' },
      { title: '未知状态回退', status: 'pending' },
    ],
  );

  assert.deepEqual(parseAskResponse(undefined), { cancelled: true });
  assert.deepEqual(parseAskResponse(null), { cancelled: true });
  assert.deepEqual(parseAskResponse(''), { cancelled: true });
  assert.deepEqual(parseAskResponse(JSON.stringify({ cancelled: true })), { cancelled: true });
  assert.deepEqual(
    parseAskResponse(JSON.stringify({ answers: [{ question: '风格', selected: ['极简'] }] })),
    { cancelled: false, data: { answers: [{ question: '风格', selected: ['极简'] }] } },
  );
  assert.deepEqual(parseAskResponse('极简'), { cancelled: false, data: { answer: '极简' } });

  assert.deepEqual(parseNavTreeArgs('{"requestId":"r1","targetId":"e42"}'), {
    requestId: 'r1',
    targetId: 'e42',
  });
  assert.deepEqual(parseNavTreeArgs('r2   e99'), { requestId: 'r2', targetId: 'e99' });
  assert.deepEqual(parseNavTreeArgs(''), { requestId: '', targetId: '' });
});

test('isDestructiveCanvasCall and isDestructiveConfirmed match ADR-0004 boundaries', () => {
  assert.equal(isDestructiveCanvasCall('get_selection', {}), false);
  assert.equal(isDestructiveCanvasCall('create_frame', { name: 'Hero' }), false);
  assert.equal(isDestructiveCanvasCall('delete_nodes', { nodeIds: ['1:1'] }), false);
  assert.equal(isDestructiveCanvasCall('delete_nodes', { nodeIds: [] }), false);

  assert.equal(isDestructiveCanvasCall('delete_page', { pageId: '0:2' }), true);
  assert.equal(isDestructiveCanvasCall('delete_nodes', { nodeIds: ['1:1', '1:2'] }), true);

  assert.equal(
    isDestructiveCanvasCall('batch', {
      ops: [
        { tool: 'create_frame', params: { name: 'Card' } },
        { tool: 'delete_nodes', params: { nodeIds: ['1:1'] } },
      ],
    }),
    false,
  );
  assert.equal(
    isDestructiveCanvasCall('batch', {
      ops: [
        { tool: 'delete_nodes', params: { nodeIds: ['1:1'] } },
        { tool: 'delete_nodes', params: { nodeIds: ['1:2'] } },
      ],
    }),
    true,
  );
  assert.equal(
    isDestructiveCanvasCall('batch', {
      ops: [{ tool: 'delete_page', params: { pageId: '0:3' } }],
    }),
    true,
  );

  const info = describeDestructiveCanvasCall('delete_nodes', { nodeIds: ['1:1', '1:2', '1:3'] });
  assert.equal(info.tool, 'delete_nodes');
  assert.match(info.summary, /3/);

  assert.equal(isDestructiveConfirmed('确认执行'), true);
  assert.equal(isDestructiveConfirmed(JSON.stringify({ confirmed: true })), true);
  assert.equal(isDestructiveConfirmed(JSON.stringify({ answer: '确认执行' })), true);
  assert.equal(isDestructiveConfirmed('取消'), false);
  assert.equal(isDestructiveConfirmed(JSON.stringify({ confirmed: false })), false);
  assert.equal(isDestructiveConfirmed(JSON.stringify({ cancelled: true, confirmed: true })), false);
  assert.equal(isDestructiveConfirmed(undefined), false);
  assert.equal(isDestructiveConfirmed(null), false);
});

test('update_steps emits pigma-steps status payload and clears when empty', async () => {
  const { tools } = createMockPi();
  const tool = tools.get('update_steps');
  assert.ok(tool);
  assert.equal(tool.parameters.type, 'object');
  assert.deepEqual(tool.parameters.required, ['steps']);

  const statusCalls = [];
  const ctx = {
    ui: {
      setStatus(key, text) {
        statusCalls.push({ key, text });
      },
    },
  };

  const steps = [
    { title: '扫描组件', status: 'done' },
    { title: '生成页面', status: 'in_progress' },
  ];
  const res = await tool.execute('call-1', { steps }, undefined, undefined, ctx);
  assert.deepEqual(res, {
    content: [{ type: 'text', text: 'OK' }],
    details: { steps },
  });
  assert.deepEqual(statusCalls[0], {
    key: 'pigma-steps',
    text: JSON.stringify({ v: 1, steps }),
  });

  const clearRes = await tool.execute('call-2', { steps: [] }, undefined, undefined, ctx);
  assert.deepEqual(clearRes, {
    content: [{ type: 'text', text: 'OK' }],
    details: { steps: [] },
  });
  assert.deepEqual(statusCalls[1], {
    key: 'pigma-steps',
    text: undefined,
  });
});

test('ask_question sends pigma:ask:1 dialog, handles answers and cancellation', async () => {
  const { tools } = createMockPi();
  const tool = tools.get('ask_question');
  assert.ok(tool);
  assert.equal(tool.parameters.type, 'object');
  assert.deepEqual(tool.parameters.required, ['questions']);

  const controller = new AbortController();
  const inputCalls = [];
  const questions = [
    { question: '请选择布局密度', options: ['紧凑', '宽松'], isMultiSelect: false },
  ];

  const answeredCtx = {
    ui: {
      async input(title, placeholder, opts) {
        inputCalls.push({ title, placeholder, opts });
        return JSON.stringify({ answers: [{ question: '请选择布局密度', selected: ['紧凑'] }] });
      },
    },
  };

  const answered = await tool.execute('call-1', { questions }, controller.signal, undefined, answeredCtx);
  assert.equal(inputCalls.length, 1);
  assert.equal(inputCalls[0].title, 'pigma:ask:1');
  assert.deepEqual(JSON.parse(inputCalls[0].placeholder), { kind: 'ask_question', questions });
  assert.equal(inputCalls[0].opts.signal, controller.signal);
  assert.deepEqual(answered.details, {
    answers: [{ question: '请选择布局密度', selected: ['紧凑'] }],
  });
  assert.equal(
    answered.content[0].text,
    JSON.stringify({ answers: [{ question: '请选择布局密度', selected: ['紧凑'] }] }),
  );

  const cancelledUndefinedCtx = { ui: { async input() { return undefined; } } };
  const cancelledUndefined = await tool.execute('call-2', { questions }, undefined, undefined, cancelledUndefinedCtx);
  assert.deepEqual(cancelledUndefined, {
    content: [{ type: 'text', text: '用户已取消或跳过提问' }],
    details: { cancelled: true },
  });

  const cancelledFlagCtx = { ui: { async input() { return JSON.stringify({ cancelled: true }); } } };
  const cancelledFlag = await tool.execute('call-3', { questions }, undefined, undefined, cancelledFlagCtx);
  assert.deepEqual(cancelledFlag, {
    content: [{ type: 'text', text: '用户已取消或跳过提问' }],
    details: { cancelled: true },
  });
});

test('destructive canvas gate blocks unconfirmed calls and passes through routine edits', async () => {
  const { tools } = createMockPi();
  const deleteNodes = tools.get('delete_nodes');
  const deletePage = tools.get('delete_page');
  const batch = tools.get('batch');
  assert.ok(deleteNodes);
  assert.ok(deletePage);
  assert.ok(batch);

  // Single-node delete passes straight to host without asking
  const routineCalls = [];
  const routineCtx = {
    ui: {
      async input(title, placeholder) {
        routineCalls.push({ title, payload: JSON.parse(placeholder) });
        return JSON.stringify({ ok: true, result: { deleted: 1 } });
      },
    },
  };
  const singleRes = await deleteNodes.execute('c1', { nodeIds: ['1:1'] }, undefined, undefined, routineCtx);
  assert.equal(routineCalls.length, 1);
  assert.equal(routineCalls[0].title, 'pigma:figwright:1');
  assert.equal(singleRes.content[0].text, JSON.stringify({ deleted: 1 }));

  // Multi-node delete cancelled -> throws without calling pigma:figwright:1
  const cancelCalls = [];
  const cancelCtx = {
    ui: {
      async input(title, placeholder) {
        cancelCalls.push({ title, payload: JSON.parse(placeholder) });
        return JSON.stringify({ confirmed: false });
      },
    },
  };
  await assert.rejects(
    () => deleteNodes.execute('c2', { nodeIds: ['1:1', '1:2'] }, undefined, undefined, cancelCtx),
    /用户已取消高危操作/,
  );
  assert.equal(cancelCalls.length, 1);
  assert.equal(cancelCalls[0].title, 'pigma:ask:1');
  assert.equal(cancelCalls[0].payload.kind, 'confirm_destructive');
  assert.equal(cancelCalls[0].payload.tool, 'delete_nodes');
  assert.deepEqual(cancelCalls[0].payload.options, ['确认执行', '取消']);

  // delete_page confirmed via JSON confirmed:true -> calls host
  const confirmCalls = [];
  const confirmCtx = {
    ui: {
      async input(title, placeholder) {
        confirmCalls.push({ title, payload: JSON.parse(placeholder) });
        if (title === 'pigma:ask:1') {
          return JSON.stringify({ confirmed: true });
        }
        return JSON.stringify({ ok: true, result: { deletedPage: '0:2' } });
      },
    },
  };
  const pageRes = await deletePage.execute('c3', { pageId: '0:2' }, undefined, undefined, confirmCtx);
  assert.equal(confirmCalls.length, 2);
  assert.equal(confirmCalls[0].title, 'pigma:ask:1');
  assert.equal(confirmCalls[1].title, 'pigma:figwright:1');
  assert.equal(pageRes.content[0].text, JSON.stringify({ deletedPage: '0:2' }));

  // batch with total > 1 deleted nodes confirmed via raw '确认执行' -> calls host
  const batchCalls = [];
  const batchCtx = {
    ui: {
      async input(title, placeholder) {
        batchCalls.push({ title, payload: JSON.parse(placeholder) });
        if (title === 'pigma:ask:1') {
          return '确认执行';
        }
        return JSON.stringify({ ok: true, result: { results: [{ ok: true }, { ok: true }] } });
      },
    },
  };
  const batchRes = await batch.execute(
    'c4',
    {
      ops: [
        { tool: 'delete_nodes', params: { nodeIds: ['2:1'] } },
        { tool: 'delete_nodes', params: { nodeIds: ['2:2'] } },
      ],
    },
    undefined,
    undefined,
    batchCtx,
  );
  assert.equal(batchCalls.length, 2);
  assert.equal(batchCalls[0].title, 'pigma:ask:1');
  assert.equal(batchCalls[0].payload.tool, 'batch');
  assert.equal(batchCalls[1].title, 'pigma:figwright:1');
  assert.equal(batchRes.content[0].text, JSON.stringify({ results: [{ ok: true }, { ok: true }] }));
});

test('pigma-nav-tree command navigates Session Tree and reports status for success, cancel, and error', async () => {
  const { commands } = createMockPi();
  const cmd = commands.get('pigma-nav-tree');
  assert.ok(cmd);

  const navCalls = [];
  const statusCalls = [];
  const okCtx = {
    sessionManager: { getLeafId: () => 'leaf-actual' },
    async navigateTree(targetId, opts) {
      navCalls.push({ targetId, opts });
      return { cancelled: false };
    },
    ui: {
      setStatus(key, text) {
        statusCalls.push({ key, payload: JSON.parse(text) });
      },
    },
  };

  await cmd.handler(JSON.stringify({ requestId: 'req-1', targetId: 'entry-1' }), okCtx);
  assert.deepEqual(navCalls[0], { targetId: 'entry-1', opts: { summarize: false } });
  assert.deepEqual(statusCalls[0], {
    key: 'pigma-nav-tree',
    payload: { requestId: 'req-1', ok: true, cancelled: false, leafId: 'leaf-actual' },
  });

  // Whitespace-separated args + cancelled response
  const cancelCtx = {
    async navigateTree(targetId, opts) {
      navCalls.push({ targetId, opts });
      return { cancelled: true };
    },
    ui: {
      setStatus(key, text) {
        statusCalls.push({ key, payload: JSON.parse(text) });
      },
    },
  };
  await cmd.handler('req-2 entry-2', cancelCtx);
  assert.deepEqual(navCalls[1], { targetId: 'entry-2', opts: { summarize: false } });
  assert.deepEqual(statusCalls[1], {
    key: 'pigma-nav-tree',
    payload: { requestId: 'req-2', ok: false, cancelled: true, leafId: 'entry-2' },
  });

  // Error from navigateTree
  const errCtx = {
    async navigateTree() {
      throw new Error('Target entry not found');
    },
    ui: {
      setStatus(key, text) {
        statusCalls.push({ key, payload: JSON.parse(text) });
      },
    },
  };
  await cmd.handler('{"requestId":"req-3","targetId":"missing"}', errCtx);
  assert.deepEqual(statusCalls[2], {
    key: 'pigma-nav-tree',
    payload: { requestId: 'req-3', ok: false, error: 'Target entry not found' },
  });
});
