const LIMIT = 30;
export const LIMIT_NOTICE = '已锁定前 30 个图层，如需整体处理请直接选外层父画框';

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalize(data) {
  const selection = (Array.isArray(data.selection) ? data.selection : [])
    .filter(item => item && clean(item.id))
    .map(item => ({
      ...item,
      id: clean(item.id),
      name: clean(item.name),
      type: clean(item.type),
      width: Number.isFinite(item.width) ? item.width : 0,
      height: Number.isFinite(item.height) ? item.height : 0,
    }));
  const context = {};
  for (const field of ['fileKey', 'fileName', 'pageId', 'pageName']) {
    if (clean(data[field])) context[field] = clean(data[field]);
  }
  const selectionCount = Number.isFinite(data.selectionCount) ? Math.max(0, Math.floor(data.selectionCount)) : selection.length;
  return { ...context, selectionCount, selection };
}

function signature(ctx) {
  return JSON.stringify([ctx.fileKey, ctx.pageId, ctx.selectionCount, ctx.selection.map(node => node.id)]);
}

function scopeSignature(ctx) {
  return JSON.stringify([ctx.fileKey, ctx.selection.map(node => [
    node.id, node.owningInstanceId, node.mainComponentId, node.isRemoteComponent,
  ])]);
}

function editableMain(node) {
  return Boolean(node.owningInstanceId && node.mainComponentId && node.isRemoteComponent === false);
}

function sourceOf(data) {
  return Number.isInteger(data.tabId) && clean(data.fileKey) ? { tabId: data.tabId, fileKey: clean(data.fileKey) } : null;
}

function sameSource(a, b) {
  return a?.tabId === b?.tabId && a?.fileKey === b?.fileKey;
}

function staged(ctx, base, removed, baseTruncated = false) {
  const nodes = new Map(base.map(node => [node.id, node]));
  for (const node of ctx.selection) {
    if (!nodes.has(node.id) && !removed.has(node.id)) {
      nodes.set(node.id, { ...node, pageId: node.pageId || ctx.pageId, pageName: node.pageName || ctx.pageName });
    }
  }
  const truncated = (baseTruncated && nodes.size >= LIMIT)
    || nodes.size + Math.max(0, ctx.selectionCount - ctx.selection.length) > LIMIT;
  const selection = [...nodes.values()].slice(0, LIMIT);
  const context = { ...ctx, selectionCount: selection.length, selection };
  if (selection.some(node => node.pageId !== ctx.pageId)) {
    delete context.pageId;
    delete context.pageName;
  }
  return { context, truncated };
}

export class SelectionChip {
  #source = null;
  #live = normalize({});
  #dismissed = null;
  #locked = null;
  #pick = null;
  #mainSelection = null;

  get source() { return this.#source; }

  update(data) {
    const source = sourceOf(data);
    if (!sameSource(source, this.#source)) {
      this.#dismissed = null;
      this.#pick = null;
    }
    this.#source = source;
    this.#live = normalize(data);
    if (data.forceShow || this.#dismissed !== signature(this.#live)) this.#dismissed = null;
    if (data.lock && source && !this.#pick) this.pin();
    this.#resetChangedScope();
  }

  #resetChangedScope() {
    const { context, mode } = this.view();
    if (mode !== 'picking' && (!context || scopeSignature(context) !== this.#mainSelection)) {
      this.#mainSelection = null;
    }
  }

  componentScope() {
    const { context, mode } = this.view();
    if (!context || mode === 'picking') return null;
    const local = context.selection.filter(editableMain);
    if (!local.length) return null;
    const page = this.#live.pageId;
    const counts = new Map(local.map(node => [node.mainComponentId, null]));
    for (const sample of [context, this.#live]) {
      for (const node of sample.selection) {
        if ((node.pageId || sample.pageId) === page && counts.has(node.mainComponentId)
            && Number.isInteger(node.samePageInstanceCount)) {
          counts.set(node.mainComponentId, node.samePageInstanceCount);
        }
      }
    }
    const values = [...counts.values()];
    return {
      main: this.#mainSelection === scopeSignature(context),
      count: values.includes(null) ? null : values.reduce((sum, count) => sum + count, 0),
    };
  }

  toggleComponentScope() {
    const scope = this.componentScope();
    if (scope) this.#mainSelection = scope.main ? null : scopeSignature(this.view().context);
  }

  view() {
    if (this.#pick) return { ...this.#pick.output, mode: 'picking', requestId: this.#pick.requestId, finishing: this.#pick.finishing };
    if (this.#locked && sameSource(this.#locked.source, this.#source)) return { ...this.#locked, mode: 'locked' };
    const context = this.#live.selectionCount && this.#dismissed !== signature(this.#live) ? this.#live : null;
    return { context, mode: 'live', truncated: false };
  }

  context() {
    const { context, mode } = this.view();
    if (mode === 'picking' || !context?.selectionCount) return null;
    if (!context.selection.some(node => node.owningInstanceId || node.type === 'INSTANCE')) return context;
    return { ...context, scope: this.componentScope()?.main ? 'main_component' : 'instance_only' };
  }

  pin() {
    if (!this.#source || this.#pick) return;
    this.#locked = this.#live.selectionCount ? { source: this.#source, ...staged(this.#live, [], new Set()) } : null;
  }

  dismiss() {
    if (this.view().mode === 'locked') this.#locked = null;
    this.#dismissed = signature(this.#live);
    this.#mainSelection = null;
  }

  start(requestId) {
    if (!this.#source || this.#pick) return false;
    const view = this.view();
    const base = view.mode === 'locked' ? view.context.selection : [];
    const baseTruncated = view.mode === 'locked' && view.truncated;
    const removed = new Set();
    this.#pick = {
      requestId, source: this.#source, base, baseTruncated, removed, current: this.#live,
      preLive: this.#live, preDismissed: this.#dismissed,
      output: staged(this.#live, base, removed, baseTruncated), finishing: false, sampled: false,
    };
    return true;
  }

  requestFinish() {
    if (!this.#pick || this.#pick.finishing) return null;
    this.#pick.finishing = true;
    return this.#pick.requestId;
  }

  sample({ requestId, samples }) {
    const pick = this.#pick;
    if (pick?.requestId !== requestId) return false;
    for (const data of samples || []) {
      if (!sameSource(sourceOf(data), pick.source)) continue;
      const next = normalize(data);
      if (pick.current.pageId !== next.pageId) {
        if (pick.sampled) {
          pick.base = pick.output.context.selection;
          pick.baseTruncated = pick.output.truncated;
        }
        pick.removed.clear();
      } else {
        const ids = new Set(next.selection.map(node => node.id));
        for (const id of pick.removed) if (!ids.has(id)) pick.removed.delete(id);
      }
      pick.current = next;
      pick.sampled = true;
      pick.output = staged(next, pick.base, pick.removed, pick.baseTruncated);
    }
    return true;
  }

  end(data) {
    if (!this.sample(data)) return false;
    const pick = this.#pick;
    if (data.ok) {
      this.#locked = pick.output.context.selectionCount ? { source: pick.source, ...pick.output } : null;
      this.#live = pick.current;
      this.#dismissed = this.#locked ? null : signature(this.#live);
    } else {
      this.#live = pick.preLive;
      this.#dismissed = pick.preDismissed;
    }
    this.#pick = null;
    this.#resetChangedScope();
    return true;
  }

  remove(id) {
    const view = this.view();
    if (!view.context) return;
    if (this.#pick) {
      this.#pick.base = this.#pick.base.filter(node => node.id !== id);
      this.#pick.removed.add(id);
      const pick = this.#pick;
      pick.output = staged(pick.current, pick.base, pick.removed, pick.baseTruncated);
      return;
    }
    const context = { ...view.context, selection: view.context.selection.filter(node => node.id !== id) };
    context.selectionCount = context.selection.length;
    if (context.selectionCount) this.#locked = { source: this.#source, context, truncated: false };
    else this.dismiss();
    this.#resetChangedScope();
  }

  sent(context) {
    if (!context) return;
    if (this.#locked?.context.selection === context.selection) this.#locked = null;
    if (this.#mainSelection === scopeSignature(context)) this.#mainSelection = null;
  }
}
