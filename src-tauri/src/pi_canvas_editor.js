// Runs inside Ligma's bundled Figwright runner, never in the Pi WebView
function makePiCanvas(current, ready) {
  const fail = error => ({ ok: false, error });
  function file(key) {
    if (location.origin !== 'https://www.figma.com'
      || !['design', 'file'].includes(location.pathname.split('/')[1])
      || location.pathname.split('/')[2] !== key || !ready()) return null;
    try {
      const api = current();
      return api?.fileKey === key && api.editorType === 'figma' ? api : null;
    } catch {
      return null;
    }
  }
  const jobs = new Map();
  const cancelled = new Set();
  const creators = new Map([
    ['frame', 'createFrame'], ['section', 'createSection'],
    ['rectangle', 'createRectangle'], ['text', 'createText'],
  ]);
  const fields = new Set(['kind', 'ref', 'nodeId', 'parentId', 'parentRef',
    'name', 'x', 'y', 'width', 'height', 'fill', 'text', 'fontSize', 'cornerRadius']);
  const containers = new Set(['PAGE', 'FRAME', 'SECTION', 'COMPONENT']);
  const inter = { family: 'Inter', style: 'Regular' };
  const has = (obj, key) => Object.hasOwn(obj, key);
  const validId = value => typeof value === 'string' && /^[0-9]+:[0-9]+$/.test(value);
  const validRef = value => typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(value);
  const textError = '画布操作的字段或数值无效，未写入。';

  function target(request) {
    if (cancelled.has(request.turn) || Date.now() >= request.until) throw Error('画布操作已停止或超时。');
    const api = file(request.fileKey);
    if (!api || performance.timeOrigin !== request.epoch) throw Error('原文件已关闭、重新加载或不可用，已停止写入。');
    const page = api.root.children.find(node => node.id === request.pageId && !node.removed);
    if (!page) throw Error('原目标页面已失效，已停止写入。');
    if (request.operation === 'apply' && api.mode !== 'default') throw Error('原目标文件不可写。');
    return { api, page };
  }

  function inPage(node, page) {
    for (let cursor = node, depth = 0; cursor && depth < 128 && !cursor.removed; cursor = cursor.parent, depth++) {
      if (cursor.type === 'PAGE') return cursor.id === page.id;
    }
    return false;
  }

  function describe(page) {
    let budget = 96;
    const nodes = (entries, depth) => {
      const result = [];
      for (const n of entries) {
        if (budget-- <= 0) break;
        const row = { id: n.id, name: n.name, type: n.type, x: n.x, y: n.y, width: n.width, height: n.height };
        if (n.type === 'TEXT') row.text = String(n.characters).slice(0, 500);
        if (n.children && depth > 0) row.children = nodes(n.children, depth - 1);
        result.push(row);
      }
      return result;
    };
    return { ok: true, page: { id: page.id, name: page.name }, nodes: nodes(page.children, 2), bounded: true };
  }

  function validate(ops) {
    if (!Array.isArray(ops) || ops.length === 0 || ops.length > 32) throw Error(textError);
    const refs = new Map();
    for (const op of ops) {
      if (!op || typeof op !== 'object' || Object.keys(op).some(key => !fields.has(key))) throw Error(textError);
      if (!creators.has(op.kind) && op.kind !== 'update') throw Error('此版本不支持该写入类型。');
      if (op.kind === 'update') {
        if (!validId(op.nodeId) || has(op, 'ref') || has(op, 'parentRef') || has(op, 'parentId')
          || !Object.keys(op).some(key => key !== 'kind' && key !== 'nodeId')) throw Error(textError);
      } else if (has(op, 'nodeId') || has(op, 'parentRef') && has(op, 'parentId')) {
        throw Error(textError);
      }
      if (has(op, 'parentId') && !validId(op.parentId)) throw Error(textError);
      if (has(op, 'parentRef') && !['section', 'frame'].includes(refs.get(op.parentRef))) throw Error(textError);
      if (has(op, 'ref')) {
        if (!validRef(op.ref) || refs.has(op.ref)) throw Error(textError);
        refs.set(op.ref, op.kind);
      }
      if (has(op, 'name') && (typeof op.name !== 'string' || !op.name.trim() || op.name.length > 120)) throw Error(textError);
      if (has(op, 'text') && ((op.kind !== 'text' && op.kind !== 'update')
        || typeof op.text !== 'string' || op.text.length > 4000)) throw Error(textError);
      if (has(op, 'fill') && (typeof op.fill !== 'string' || !/^#[0-9a-f]{6}$/i.test(op.fill))) throw Error(textError);
      for (const [key, min, max] of [['x', -1e5, 1e5], ['y', -1e5, 1e5], ['width', 1, 8192],
        ['height', 1, 8192], ['fontSize', 1, 512], ['cornerRadius', 0, 4096]]) {
        if (has(op, key) && (!Number.isFinite(op[key]) || op[key] < min || op[key] > max)) throw Error(textError);
      }
    }
  }

  function change(node, op) {
    if (op.name !== undefined) node.name = op.name;
    if (op.x !== undefined) node.x = op.x;
    if (op.y !== undefined) node.y = op.y;
    if (op.width !== undefined || op.height !== undefined) node.resize(op.width ?? node.width, op.height ?? node.height);
    if (op.fill !== undefined) {
      const color = {};
      ['r', 'g', 'b'].forEach((channel, i) => { color[channel] = parseInt(op.fill.slice(1 + i * 2, 3 + i * 2), 16) / 255; });
      node.fills = [{ type: 'SOLID', color }];
    }
    if (op.cornerRadius !== undefined) node.cornerRadius = op.cornerRadius;
    if (op.fontSize !== undefined) node.fontSize = op.fontSize;
    if (op.text !== undefined) node.characters = op.text;
  }

  async function apply(request, api, page) {
    const operations = request.operations;
    validate(operations);
    const existing = new Map();
    const ids = new Set(operations.flatMap(op => [op.parentId, op.nodeId]).filter(Boolean));
    for (const id of ids) {
      const node = await api.getNodeByIdAsync(id);
      if (!inPage(node, page)) throw Error('图层或父容器不在原目标页面，未写入。');
      existing.set(id, node);
    }
    if (operations.some(op => op.kind === 'text')) await api.loadFontAsync(inter);
    for (const op of operations) {
      if (op.parentId && !containers.has(existing.get(op.parentId).type)) throw Error('指定的图层不能作为父容器。');
      if (op.kind === 'update') {
        const node = existing.get(op.nodeId);
        if (node.type === 'PAGE') throw Error('不能修改页面本身。');
        if ((has(op, 'width') || has(op, 'height')) && typeof node.resize !== 'function'
          || has(op, 'fill') && !('fills' in node)
          || has(op, 'cornerRadius') && !('cornerRadius' in node)) throw Error('图层不支持指定的属性，未写入。');
        if (has(op, 'text') || has(op, 'fontSize')) {
          if (node.type !== 'TEXT' || typeof node.fontName !== 'object') throw Error('仅支持单一字体文本的修改。');
          await api.loadFontAsync(node.fontName);
        }
      } else if ((has(op, 'fontSize') && op.kind !== 'text')
        || has(op, 'cornerRadius') && !['frame', 'rectangle'].includes(op.kind)) {
        throw Error(textError);
      }
    }

    // Resolve all async reads and fonts first, then check the target again before any mutation
    const refs = new Map();
    const confirmed = [];
    for (const op of operations) {
      let current;
      try {
        current = target(request);
        if (current.api !== api || current.page.id !== page.id) throw Error('目标已变化，已停止写入。');
        const bound = op.kind === 'update' ? existing.get(op.nodeId) : op.parentId
          ? existing.get(op.parentId) : op.parentRef ? refs.get(op.parentRef) : current.page;
        if (!inPage(bound, current.page)) throw Error('原目标图层已移走或失效，已停止写入。');
        let node = bound;
        try {
          if (op.kind !== 'update') {
            // Figma creates into currentPage; reparent synchronously before yielding to the editor
            node = api[creators.get(op.kind)]();
            bound.appendChild(node);
            if (op.kind === 'text') node.fontName = inter;
          }
          change(node, op);
        } catch (error) {
          let unknown = true;
          if (node !== bound) {
            try { node.remove(); unknown = false; } catch { /* The renderer cannot confirm rollback */ }
          }
          return { ...fail('画布拒绝该项修改，已停止后续写入。'), confirmed, unknown };
        }
        if (op.ref) refs.set(op.ref, node);
        confirmed.push({ id: node.id, name: node.name, kind: op.kind });
      } catch (error) {
        return { ...fail(String(error.message)), confirmed };
      }
    }
    return { ok: true, page: { id: page.id, name: page.name }, confirmed };
  }

  async function run(request) {
    const { api, page } = target(request);
    await page.loadAsync?.();
    const live = target(request);
    if (request.operation === 'read') return describe(live.page);
    if (request.operation === 'apply' && live.api === api) return apply(request, api, live.page);
    return fail('未知画布操作。');
  }

  return {
    start(id, request) {
      for (const [key, job] of jobs) if (job.until + 30000 < Date.now()) jobs.delete(key);
      if (jobs.has(id) || jobs.size >= 16) return false;
      const job = { until: request.until, result: null };
      jobs.set(id, job);
      run(request).then(result => { job.result = result; }, error => {
        job.result = fail(error instanceof Error ? error.message : '原生 Figwright 操作失败。');
      });
      return true;
    },
    take(id) {
      const result = jobs.get(id)?.result;
      if (result) jobs.delete(id);
      return result ?? null;
    },
    cancel(turn) {
      cancelled.add(turn);
      if (cancelled.size > 64) cancelled.delete(cancelled.values().next().value);
    },
    busy: () => [...jobs.values()].some(job => job.result === null && job.until > Date.now()),
    snapshot(key) {
      const api = file(key);
      if (!api) return fail('原生 Figwright 无法读取目标 Design 文件，请确认文件已加载且可访问。');
      try {
        const page = node => ({ id: node.id, name: node.name });
        const pages = api.root.children;
        if (pages.length > 1000) return fail('页面过多，无法安全核对目标。');
        return {
          ok: true, epoch: performance.timeOrigin, fileName: api.root.name,
          currentPage: page(api.currentPage), pages: pages.map(page), writable: api.mode === 'default',
        };
      } catch {
        return fail('原生 Figwright 无法读取目标 Design 文件。');
      }
    },
  };
}
