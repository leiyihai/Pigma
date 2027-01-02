const STEP_STATES = new Set(['pending', 'in_progress', 'done', 'skipped', 'failed']);
const STEP_LABELS = {
  pending: '待办', in_progress: '进行中', done: '完成', skipped: '已跳过', failed: '失败', unfinished: '未完成',
};
const ACTION_LABELS = {
  canvas_read: '读取画布', canvas_edit: '编辑画布', file_ops: '处理文件', shell: '运行命令',
  image_gen: '生成图片', other: '执行操作',
};

export function normalizeSteps(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(item => {
    if (!item || typeof item.title !== 'string' || !item.title.trim()) return [];
    return [{ title: item.title.trim(), status: STEP_STATES.has(item.status) ? item.status : 'pending' }];
  });
}

export function readRecordedSteps(args) {
  try {
    const raw = typeof args === 'string' ? JSON.parse(args) : args;
    return Array.isArray(raw?.steps) ? normalizeSteps(raw.steps) : null;
  } catch {
    return null;
  }
}

export function isToolPending(tool) {
  return tool.status === '准备执行' || tool.status === '运行中';
}

export function mergeToolProgress(tool, event) {
  const terminal = event.status === '完成' || event.status === '失败' || event.isError === true;
  const failed = event.isError === true || event.status === '失败';
  if (tool.durationMs === null && typeof event.durationMs === 'number' && Number.isFinite(event.durationMs) && event.durationMs >= 0) {
    tool.durationMs = event.durationMs;
  }
  if ((tool.terminal && !terminal) || (tool.isError && !failed)) return false;
  if (event.name) tool.name = event.name;
  if (event.status && !(tool.status === '运行中' && event.status === '准备执行')) tool.status = event.status;
  if (failed) tool.isError = true;
  if (tool.isError) tool.status = '失败';
  if (terminal) tool.terminal = true;
  return true;
}

function previewSteps(steps) {
  if (steps.length <= 3) return steps;
  const active = steps.findIndex(step => step.status === 'in_progress');
  const pending = steps.findIndex(step => step.status === 'pending');
  const index = active >= 0 ? active : pending;
  if (index < 0) return steps.slice(-3);
  const done = steps.slice(0, index).findLast(step => step.status === 'done');
  const next = steps.slice(index + 1).find(step => step.status === 'pending' || step.status === 'in_progress');
  return [done, steps[index], next].filter(Boolean);
}

function toolGroups(tools, isLive) {
  const groups = [];
  for (const tool of tools) {
    const key = tool.category.key;
    const group = groups.at(-1)?.key === key ? groups.at(-1) : { key, count: 0, failed: 0, pending: 0 };
    if (!group.count) groups.push(group);
    group.count++;
    if (tool.isError) group.failed++;
    else if (isToolPending(tool) || tool.status === '未完成') group.pending++;
  }
  return groups.map(group => ({
    title: ACTION_LABELS[group.key] || ACTION_LABELS.other,
    status: group.failed ? 'failed' : group.pending ? (isLive ? 'in_progress' : 'unfinished') : 'done',
    detail: [`${group.count} 次`, group.failed ? `${group.failed} 次失败` : '',
      group.pending && !isLive ? `${group.pending} 次未完成` : ''].filter(Boolean).join(' · '),
  }));
}

function formatTime(ms) {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec} 秒`;
  return `${Math.floor(sec / 60)} 分${sec % 60 ? ` ${sec % 60} 秒` : ''}`;
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function setAttr(el, name, value) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

export class ExecutionTimeline {
  constructor(doc, { id, historical, createStepIcon, onToggle }) {
    this.doc = doc;
    this.createStepIcon = createStepIcon;
    this.historical = historical;
    this.tools = new Map();
    this.steps = [];
    this.rows = [];
    this.startedAt = null;
    this.elapsed = null;
    this.phase = 'running';
    this.suspended = false;
    this.waiting = false;
    this.failed = false;
    this.stopped = false;
    this.hasRecords = false;
    this.userExpanded = null;
    this.showAll = false;
    this.timer = null;

    const root = doc.createElement('div');
    root.className = 'aui-execution';
    root.hidden = true;
    this.root = root;
    const summary = doc.createElement('button');
    summary.type = 'button';
    summary.className = 'aui-execution-summary';
    summary.setAttribute('aria-controls', `${id}-body`);
    this.summary = summary;
    const icon = doc.createElement('span');
    icon.className = 'aui-execution-leading';
    icon.setAttribute('aria-hidden', 'true');
    this.title = doc.createElement('span');
    this.title.className = 'aui-execution-title';
    this.counter = doc.createElement('span');
    this.counter.className = 'aui-execution-counter';
    this.warning = doc.createElement('span');
    this.warning.className = 'aui-execution-warning';
    this.time = doc.createElement('span');
    this.time.className = 'aui-execution-time';
    this.time.setAttribute('aria-live', 'off');
    this.chevron = doc.createElement('span');
    this.chevron.className = 'aui-execution-chevron';
    this.chevron.setAttribute('aria-hidden', 'true');
    summary.append(icon, this.title, this.counter, this.warning, this.time, this.chevron);
    this.body = doc.createElement('div');
    this.body.setAttribute('id', `${id}-body`);
    this.body.className = 'aui-execution-body';
    this.list = doc.createElement('ul');
    this.list.className = 'aui-execution-list';
    this.more = doc.createElement('button');
    this.more.type = 'button';
    this.more.className = 'aui-execution-more';
    this.more.setAttribute('aria-controls', `${id}-steps`);
    this.list.setAttribute('id', `${id}-steps`);
    this.records = doc.createElement('details');
    this.records.className = 'aui-tool-details aui-execution-records';
    const recordSummary = doc.createElement('summary');
    recordSummary.textContent = '详细执行记录';
    this.reasoning = doc.createElement('div');
    this.reasoning.className = 'aui-execution-reasoning';
    this.toolList = doc.createElement('ul');
    this.toolList.className = 'aui-tool-list';
    this.records.append(recordSummary, this.reasoning, this.toolList);
    this.body.append(this.list, this.more, this.records);
    this.feedback = doc.createElement('p');
    this.feedback.className = 'aui-execution-feedback';
    root.append(summary, this.feedback, this.body);
    summary.addEventListener('click', () => {
      if (!this.expandable) return;
      onToggle(() => {
        this.userExpanded = !this.expanded;
        this.render();
      });
    });
    this.more.addEventListener('click', () => {
      onToggle(() => {
        this.showAll = !this.showAll;
        this.userExpanded = true;
        this.render();
      });
    });
  }

  markActivity() {
    if (!this.historical && this.phase === 'running') this.startedAt ??= Date.now();
  }

  setSteps(steps) {
    this.steps = steps;
    if (steps.length) this.markActivity();
  }

  finish(result = null) {
    if (this.phase !== 'running') return;
    this.phase = result || (this.stopped ? 'aborted' : this.failed ? 'failed' : 'finished');
    if (this.startedAt !== null) this.elapsed = Date.now() - this.startedAt;
    this.stopTimer();
  }

  stopTimer() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  render() {
    const live = !this.historical && this.phase === 'running' && !this.suspended;
    const steps = this.steps;
    const visibleTools = [...this.tools.values()].filter(tool => !tool.control);
    const toolFailures = [...this.tools.values()].filter(tool => tool.isError).length;
    const done = steps.filter(step => step.status === 'done').length;
    const stepFailures = steps.filter(step => step.status === 'failed').length;
    const skipped = steps.filter(step => step.status === 'skipped').length;
    const unfinished = steps.length - done - skipped - stepFailures;
    const exception = (this.phase !== 'running' && this.phase !== 'finished') || this.failed;
    const running = visibleTools.findLast(isToolPending);
    const activeStep = steps.find(step => step.status === 'in_progress');
    const meaningful = steps.length || visibleTools.length || toolFailures || exception;
    const warning = stepFailures ? `${stepFailures} 步失败` : toolFailures ? `有 ${toolFailures} 次操作失败` : '';
    this.root.hidden = !(meaningful || (live && this.waiting));
    this.root.dataset.phase = this.phase;
    this.root.dataset.live = String(live);
    this.root.dataset.warning = String(Boolean(warning || (exception && this.phase !== 'aborted')));
    this.expandable = Boolean(meaningful && (steps.length || visibleTools.length || this.hasRecords));
    this.expanded = this.expandable && (this.userExpanded ?? Boolean(live && steps.length));
    setAttr(this.summary, 'aria-expanded', String(this.expanded));
    this.summary.disabled = !this.expandable;
    this.chevron.hidden = !this.expandable;
    this.body.hidden = !this.expanded;
    this.records.hidden = !this.hasRecords;
    const feedback = this.phase === 'interrupted' ? 'Pi 进程已退出，已保留执行记录'
      : this.phase === 'failed' || (this.failed && this.phase === 'running')
        ? (this.errorRecord ? '未能完成回复，可在执行记录中查看原因' : '未能完成回复') : '';
    this.feedback.hidden = !feedback;
    setText(this.feedback, feedback);

    let title;
    if (exception) {
      title = { aborted: '已停止', interrupted: '执行中断' }[this.phase] || '执行失败';
    } else if (live) {
      title = activeStep ? `正在${activeStep.title.replace(/^正在\s*/, '')}`
        : running?.action || (visibleTools.length ? '正在整理回复…' : steps.length ? '正在处理任务…' : '正在思考…');
    } else if (this.phase === 'running') {
      title = '执行记录';
    } else if (steps.length) {
      title = `已完成 ${done}/${steps.length} 步`;
    } else if (visibleTools.length) {
      title = `执行了 ${visibleTools.length} 次操作`;
    } else {
      title = '执行记录';
    }
    setText(this.title, title);
    setAttr(this.summary, 'title', [title, warning].filter(Boolean).join(' · '));
    const count = this.phase === 'running' && !exception && steps.length ? `${done}/${steps.length} 步`
      : !live ? [skipped ? `${skipped} 步跳过` : '', unfinished ? `${unfinished} 步未完成` : ''].filter(Boolean).join(' · ') : '';
    setText(this.counter, count);
    this.counter.hidden = !count;
    setText(this.warning, warning);
    this.warning.hidden = !warning;
    const updateTime = () => {
      const ms = live && this.startedAt !== null ? Date.now() - this.startedAt : this.elapsed;
      this.time.hidden = ms === null || ms < 1000;
      if (!this.time.hidden) setText(this.time, `${live ? '' : '用时 '}${formatTime(ms)}`);
    };
    updateTime();
    if (live && this.startedAt !== null && !this.root.hidden) {
      if (this.timer === null) {
        this.timer = setInterval(updateTime, 1000);
        this.timer?.unref?.();
      }
    } else {
      this.stopTimer();
    }
    if (this.expanded) {
      const rows = steps.length ? (live && !this.showAll ? previewSteps(steps) : steps)
        .map(step => step.status === 'in_progress' && !live ? { ...step, status: 'unfinished' } : step)
        : toolGroups(visibleTools, live);
      this.renderRows(rows, Boolean(steps.length));
      this.more.hidden = !live || steps.length <= 3;
      if (this.more.hidden && this.doc.activeElement === this.more) this.summary.focus();
      setAttr(this.more, 'aria-expanded', String(this.showAll));
      setText(this.more, this.showAll ? '只看当前进度' : `查看全部 ${steps.length} 步`);
    }
  }

  renderRows(rows, explicit) {
    this.list.hidden = rows.length === 0;
    while (this.rows.length > rows.length) this.rows.pop().el.remove();
    rows.forEach(({ title, status, detail }, i) => {
      if (!this.rows[i]) {
        const el = this.doc.createElement('li');
        el.className = 'aui-execution-row';
        const icon = this.doc.createElement('span');
        icon.className = 'aui-execution-step-icon';
        const label = this.doc.createElement('span');
        label.className = 'aui-execution-step-title';
        const meta = this.doc.createElement('span');
        meta.className = 'aui-execution-step-meta';
        el.append(icon, label, meta);
        this.list.append(el);
        this.rows[i] = { el, icon, label, meta };
      }
      const row = this.rows[i];
      if (row.el.dataset.status !== status) {
        row.icon.replaceChildren(this.createStepIcon(status));
        row.el.dataset.status = status;
      }
      setText(row.label, title);
      setText(row.meta, detail || (explicit ? STEP_LABELS[status] : ''));
    });
  }
}
