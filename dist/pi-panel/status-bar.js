// Modular status bar, searchable model/thinking picker, and session details popover for #99.
// Uses pure DOM APIs only (never innerHTML) and strictly renders unknown values as "—".

const UNKNOWN = '—';
const SVG_NS = 'http://www.w3.org/2000/svg';
const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = +(2 * Math.PI * RING_RADIUS).toFixed(2);

function svgEl(tag, attrs = {}) {
  const el = typeof document.createElementNS === 'function'
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function createContextRingIcon(percent) {
  const svg = svgEl('svg', {
    class: 'pi-status-icon pi-context-ring',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  const track = svgEl('circle', {
    cx: 8,
    cy: 8,
    r: RING_RADIUS,
    stroke: 'currentColor',
    'stroke-opacity': '0.22',
    'stroke-width': '1.8',
  });
  const clamped = isFiniteNumber(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  const offset = isFiniteNumber(percent)
    ? +(RING_CIRCUMFERENCE * (1 - clamped / 100)).toFixed(2)
    : RING_CIRCUMFERENCE;
  const arc = svgEl('circle', {
    cx: 8,
    cy: 8,
    r: RING_RADIUS,
    stroke: 'currentColor',
    'stroke-width': '1.8',
    'stroke-linecap': 'round',
    'stroke-dasharray': RING_CIRCUMFERENCE,
    'stroke-dashoffset': offset,
    transform: 'rotate(-90 8 8)',
  });
  svg.append(track, arc);
  return svg;
}

function createClockIcon() {
  const svg = svgEl('svg', {
    class: 'pi-status-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl('circle', { cx: 8, cy: 8, r: 5.5, stroke: 'currentColor', 'stroke-width': '1.4' }),
    svgEl('path', {
      d: 'M8 5v3.2l2.2 1.3',
      stroke: 'currentColor',
      'stroke-width': '1.4',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createCalendarIcon() {
  const svg = svgEl('svg', {
    class: 'pi-status-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl('rect', {
      x: 2.5,
      y: 3.5,
      width: 11,
      height: 10,
      rx: 2,
      stroke: 'currentColor',
      'stroke-width': '1.4',
    }),
    svgEl('path', {
      d: 'M2.5 6.8h11M5.5 2.2v2.2M10.5 2.2v2.2',
      stroke: 'currentColor',
      'stroke-width': '1.4',
      'stroke-linecap': 'round',
    }),
  );
  return svg;
}

function createQuotaUnavailableIcon() {
  const svg = svgEl('svg', {
    class: 'pi-status-icon pi-status-icon-muted',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl('circle', {
      cx: 8,
      cy: 8,
      r: 5.5,
      stroke: 'currentColor',
      'stroke-opacity': '0.55',
      'stroke-width': '1.4',
    }),
    svgEl('path', {
      d: 'M3.8 12.2L12.2 3.8',
      stroke: 'currentColor',
      'stroke-width': '1.4',
      'stroke-linecap': 'round',
    }),
  );
  return svg;
}

function createInfoIcon() {
  const svg = svgEl('svg', {
    class: 'pi-status-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl('circle', { cx: 8, cy: 8, r: 5.75, stroke: 'currentColor', 'stroke-width': '1.35' }),
    svgEl('path', {
      d: 'M8 7.2v3.6',
      stroke: 'currentColor',
      'stroke-width': '1.45',
      'stroke-linecap': 'round',
    }),
    svgEl('circle', { cx: 8, cy: 5.1, r: 0.85, fill: 'currentColor' }),
  );
  return svg;
}

function pickSummaryWindows(usage, modelChangedAtMs = null, model = null) {
  if (!usage || usageIsStale(usage, modelChangedAtMs, model)) return [];
  const windows = usageWindows(usage);
  if (windows.length === 0) return [];
  const shortWindow = windows.find(w => w.kind === 'hourly' || w.kind === 'rolling' || w.kind === 'quota');
  const weeklyWindow = windows.find(w => w.kind === 'weekly');
  const chosen = [];
  if (shortWindow) chosen.push(shortWindow);
  if (weeklyWindow) chosen.push(weeklyWindow);
  if (chosen.length === 0) chosen.push(...windows.slice(0, 2));
  return chosen;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function formatPercent(value) {
  if (!isFiniteNumber(value)) return UNKNOWN;
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1);
}

export function formatContextWindow(tokens) {
  if (!isFiniteNumber(tokens) || tokens <= 0) return UNKNOWN;
  if (tokens >= 1_000_000) {
    const m = Math.round((tokens / 1_000_000) * 10) / 10;
    return `${Number.isInteger(m) ? m.toFixed(0) : m.toFixed(1)}M`;
  }
  if (tokens >= 1000) {
    const k = Math.round((tokens / 1000) * 10) / 10;
    return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return String(Math.round(tokens));
}

export function formatContextSummary(contextUsage) {
  if (!contextUsage || !isFiniteNumber(contextUsage.percent) || !isFiniteNumber(contextUsage.contextWindow) || contextUsage.contextWindow <= 0) {
    return `上下文 ${UNKNOWN}`;
  }
  return `上下文 ${formatPercent(contextUsage.percent)}% / ${formatContextWindow(contextUsage.contextWindow)}`;
}

export function formatTokenCount(value) {
  if (!isFiniteNumber(value)) return UNKNOWN;
  return String(Math.round(value));
}

export function formatCost(cost) {
  if (!isFiniteNumber(cost)) return UNKNOWN;
  return `$${cost.toFixed(4)}`;
}

export function computeCacheHitRatio(tokens) {
  if (!tokens) return UNKNOWN;
  const { input, cacheRead, cacheWrite } = tokens;
  if (!isFiniteNumber(input) || !isFiniteNumber(cacheRead) || !isFiniteNumber(cacheWrite)) {
    return UNKNOWN;
  }
  const denom = input + cacheRead + cacheWrite;
  if (denom <= 0) return UNKNOWN;
  return `${formatPercent((cacheRead / denom) * 100)}%`;
}

export function filterModels(models, query) {
  const list = Array.isArray(models) ? models : [];
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return list;
  return list.filter(m => {
    const id = String(m?.id ?? '').toLowerCase();
    const name = String(m?.name ?? '').toLowerCase();
    const provider = String(m?.provider ?? '').toLowerCase();
    return id.includes(q) || name.includes(q) || provider.includes(q);
  });
}

function formatSessionLabel(sessionName, sessionId) {
  const name = typeof sessionName === 'string' && sessionName.trim() ? sessionName.trim() : '';
  const id = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : '';
  const shortId = id.length > 8 ? id.slice(0, 8) : id;
  if (name && shortId) return `${name}（${shortId}）`;
  if (name) return name;
  if (shortId) return shortId;
  return UNKNOWN;
}

function formatTokensSummary(tokens) {
  if (!tokens) return UNKNOWN;
  const fields = [tokens.input, tokens.output, tokens.cacheRead, tokens.cacheWrite, tokens.total];
  if (!fields.some(isFiniteNumber)) return UNKNOWN;
  return `输入 ${formatTokenCount(tokens.input)} · 输出 ${formatTokenCount(tokens.output)} · 缓存读 ${formatTokenCount(tokens.cacheRead)} · 缓存写 ${formatTokenCount(tokens.cacheWrite)} · 总计 ${formatTokenCount(tokens.total)}`;
}

function formatContextDetail(contextUsage, modelContextWindow) {
  const win = contextUsage?.contextWindow ?? modelContextWindow ?? null;
  if (isFiniteNumber(contextUsage?.percent) && isFiniteNumber(win) && win > 0) {
    return `${formatPercent(contextUsage.percent)}% / ${formatContextWindow(win)}`;
  }
  if (isFiniteNumber(win) && win > 0) {
    return formatContextWindow(win);
  }
  return UNKNOWN;
}

const USAGE_UNAVAILABLE = '额度不可用';

export function formatUsagePercent(value) {
  if (!isFiniteNumber(value)) return UNKNOWN;
  const clamped = Math.min(100, Math.max(0, value));
  const rounded = Math.round((clamped + Number.EPSILON) * 10) / 10;
  return Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1);
}

export function formatUsageWindowLabel(window) {
  if (!window || typeof window !== 'object') return '额度';
  if (window.kind === 'weekly') return '7 天';
  if (window.kind === 'monthly') return '30 天';
  if (isFiniteNumber(window.windowMinutes) && window.windowMinutes > 0) {
    const minutes = window.windowMinutes;
    if (Math.abs(minutes % 60) < 0.001) return `${Math.round(minutes / 60)} 小时`;
    return `${Math.round(minutes)} 分钟`;
  }
  const label = typeof window.label === 'string' ? window.label.trim() : '';
  const lower = label.toLowerCase();
  if (lower === '5h') return '5 小时';
  if (lower === '1w') return '7 天';
  if (lower === '1m') return '30 天';
  return label || '额度';
}

function usageWindows(usage) {
  if (!usage || !usage.available || !Array.isArray(usage.windows)) return [];
  return usage.windows.filter(w => w && typeof w === 'object'
    && isFiniteNumber(w.remainingPercent) && isFiniteNumber(w.usedPercent));
}

export function usageModelMatches(usage, model = null) {
  let tagged = '';
  if (typeof usage?.model === 'string') {
    tagged = usage.model.trim();
  } else if (usage?.model && typeof usage.model === 'object') {
    const p = typeof usage.model.provider === 'string' ? usage.model.provider.trim() : '';
    const i = typeof usage.model.id === 'string' ? usage.model.id.trim() : '';
    if (p && i) tagged = `${p}/${i}`;
  }
  if (!tagged) return true;
  const provider = typeof model?.provider === 'string' ? model.provider.trim() : '';
  const id = typeof model?.id === 'string' ? model.id.trim() : '';
  if (!provider || !id) return true;
  return tagged === `${provider}/${id}`;
}

export function usageIsStale(usage, modelChangedAtMs, model = null) {
  if (!usage || !usage.available) return false;
  if (!usageModelMatches(usage, model)) return true;
  if (!isFiniteNumber(modelChangedAtMs)) return false;
  const publishedAt = Number(usage.publishedAtMs);
  const capturedAt = Number(usage.capturedAt);
  const observedAt = usage.publishedAtMs !== undefined && Number.isFinite(publishedAt)
    ? publishedAt
    : capturedAt;
  return Number.isFinite(observedAt) && observedAt < modelChangedAtMs;
}

export function formatUsageSummary(usage, modelChangedAtMs = null, model = null) {
  const chosen = pickSummaryWindows(usage, modelChangedAtMs, model);
  if (chosen.length === 0) return USAGE_UNAVAILABLE;
  return chosen
    .map(w => `${formatUsageWindowLabel(w)}剩 ${formatUsagePercent(w.remainingPercent)}%`)
    .join(' · ');
}

function formatUsageReset(resetsAt) {
  if (!isFiniteNumber(resetsAt) || resetsAt <= 0) return '';
  const reset = new Date(resetsAt * 1000);
  if (Number.isNaN(reset.getTime())) return '';
  if (reset.getTime() <= Date.now()) return ' · 已过重置时间，待刷新';
  const pad = value => String(value).padStart(2, '0');
  return ` · 重置 ${pad(reset.getMonth() + 1)}/${pad(reset.getDate())} ${pad(reset.getHours())}:${pad(reset.getMinutes())}`;
}

export function formatUsageDetailsLines(usage, modelChangedAtMs = null, model = null) {
  if (!usage || usageIsStale(usage, modelChangedAtMs, model)) return ['订阅额度：额度不可用'];
  const windows = usageWindows(usage);
  if (windows.length === 0) return ['订阅额度：额度不可用'];
  const provider = typeof usage.providerId === 'string' && usage.providerId.trim()
    ? usage.providerId.trim()
    : '未知供应商';
  const lines = [`订阅额度：${provider}`];
  for (const w of windows) {
    lines.push(`${formatUsageWindowLabel(w)}：剩 ${formatUsagePercent(w.remainingPercent)}%（已用 ${formatUsagePercent(w.usedPercent)}%）${formatUsageReset(w.resetsAt)}`);
  }
  const captured = Number(usage.capturedAt);
  if (Number.isFinite(captured) && captured > 0) {
    const date = new Date(captured);
    if (!Number.isNaN(date.getTime())) {
      const pad = value => String(value).padStart(2, '0');
      lines.push(`额度更新时间：${pad(date.getHours())}:${pad(date.getMinutes())}`);
    }
  }
  return lines;
}

export function formatUsageDetails(usage, modelChangedAtMs = null, model = null) {
  return formatUsageDetailsLines(usage, modelChangedAtMs, model).join('\n');
}

function makeButton(className, role, ariaLabel, text) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  if (role) btn.setAttribute('data-role', role);
  if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
  btn.textContent = text;
  return btn;
}

export class StatusBar {
  constructor(root, callbacks = {}) {
    this.root = root;
    this.callbacks = callbacks;
    this.status = {
      workspace: null,
      gitBranch: null,
      model: null,
      thinkingLevel: null,
      sessionId: null,
      sessionFile: null,
      sessionName: null,
      availableModels: [],
      availableThinkingLevels: [],
      stats: null,
      modelChangedAtMs: null,
      usage: null,
    };
    this.interaction = { busy: false, sending: false, switching: false };
    this.searchQuery = '';
    this.pickerOpen = false;
    this.detailsOpen = false;
    this.detailFields = new Map();

    this._buildDom();
    this._renderAll();
  }

  _buildDom() {
    // 1. Model & thinking level picker popover
    this.pickerPopover = document.createElement('div');
    this.pickerPopover.className = 'pi-status-popover pi-model-picker';
    this.pickerPopover.setAttribute('data-role', 'model-picker');
    this.pickerPopover.hidden = true;

    const pickerHeader = document.createElement('div');
    pickerHeader.className = 'pi-popover-header';
    const pickerTitle = document.createElement('strong');
    pickerTitle.textContent = '模型与推理档位';
    const pickerClose = makeButton('pi-popover-close', 'picker-close', '关闭模型选择', '关闭');
    pickerClose.addEventListener('click', () => this.closePicker());
    pickerHeader.append(pickerTitle, pickerClose);

    this.searchInput = document.createElement('input');
    this.searchInput.type = 'search';
    this.searchInput.className = 'pi-model-search';
    this.searchInput.setAttribute('data-role', 'model-search');
    this.searchInput.setAttribute('aria-label', '搜索模型');
    this.searchInput.placeholder = '搜索模型 ID / 名称 / 提供商';
    this.searchInput.addEventListener('input', () => {
      this.searchQuery = this.searchInput.value;
      this._renderModelList();
    });

    this.modelListEl = document.createElement('div');
    this.modelListEl.className = 'pi-model-list';
    this.modelListEl.setAttribute('data-role', 'model-list');

    const thinkingSection = document.createElement('div');
    thinkingSection.className = 'pi-thinking-section';
    const thinkingHeading = document.createElement('div');
    thinkingHeading.className = 'pi-section-label';
    thinkingHeading.textContent = '推理档位';
    this.thinkingChipsEl = document.createElement('div');
    this.thinkingChipsEl.className = 'pi-thinking-chips';
    this.thinkingChipsEl.setAttribute('data-role', 'thinking-levels');
    thinkingSection.append(thinkingHeading, this.thinkingChipsEl);

    this.pickerPopover.append(pickerHeader, this.searchInput, this.modelListEl, thinkingSection);

    // 2. Session details popover
    this.detailsPopover = document.createElement('div');
    this.detailsPopover.className = 'pi-status-popover pi-details-popover';
    this.detailsPopover.setAttribute('data-role', 'details-popover');
    this.detailsPopover.hidden = true;

    const detailsHeader = document.createElement('div');
    detailsHeader.className = 'pi-popover-header';
    const detailsTitle = document.createElement('strong');
    detailsTitle.textContent = '会话详情';
    const detailsClose = makeButton('pi-popover-close', 'details-close', '关闭会话详情', '关闭');
    detailsClose.addEventListener('click', () => this.closeDetails());
    detailsHeader.append(detailsTitle, detailsClose);

    const detailsList = document.createElement('dl');
    detailsList.className = 'pi-details-list';
    const rows = [
      ['workspace', '工作区'],
      ['gitBranch', 'Git 分支'],
      ['session', '会话'],
      ['model', '模型与推理'],
      ['tokens', 'Token'],
      ['cacheHit', '缓存命中率'],
      ['cost', '估算费用'],
      ['contextWindow', '上下文窗口'],
    ];
    for (const [key, label] of rows) {
      const row = document.createElement('div');
      row.className = 'pi-detail-row';
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.setAttribute('data-field', key);
      dd.textContent = UNKNOWN;
      row.append(dt, dd);
      detailsList.append(row);
      this.detailFields.set(key, dd);
    }

    // Reserved slot for #100 subscription usage details
    this.usageDetailsSlot = document.createElement('div');
    this.usageDetailsSlot.className = 'pi-usage-details';
    this.usageDetailsSlot.setAttribute('data-role', 'usage-details');

    this.detailsPopover.append(detailsHeader, detailsList, this.usageDetailsSlot);

    // 3. Compact footer
    this.footer = document.createElement('div');
    this.footer.className = 'pi-status-footer';
    this.footer.setAttribute('data-role', 'status-footer');

    this.modelTrigger = makeButton('pi-status-btn pi-status-model', 'model-trigger', '切换模型', UNKNOWN);
    this.modelTrigger.addEventListener('click', () => this.togglePicker());

    this.thinkingTrigger = makeButton('pi-status-btn pi-status-thinking', 'thinking-trigger', '切换推理档位', UNKNOWN);
    this.thinkingTrigger.setAttribute('title', `推理档位：${UNKNOWN}`);
    this.thinkingTrigger.addEventListener('click', () => this.togglePicker());

    const bindDetailsToggle = el => {
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.addEventListener('click', () => this.toggleDetails());
      el.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault?.();
          this.toggleDetails();
        }
      });
    };

    this.contextSummaryEl = document.createElement('span');
    this.contextSummaryEl.className = 'pi-status-meta pi-status-context';
    this.contextSummaryEl.setAttribute('data-role', 'context-summary');
    bindDetailsToggle(this.contextSummaryEl);

    // #100 subscription usage compact summary
    this.usageSummarySlot = document.createElement('span');
    this.usageSummarySlot.className = 'pi-status-meta pi-status-usage';
    this.usageSummarySlot.setAttribute('data-role', 'usage-summary');
    bindDetailsToggle(this.usageSummarySlot);

    this.detailsToggle = makeButton('pi-status-btn pi-status-details', 'details-toggle', '详情', '');
    this.detailsToggle.setAttribute('title', '会话与额度详情');
    this.detailsToggle.setAttribute('aria-expanded', 'false');
    this.detailsToggle.replaceChildren(createInfoIcon());
    this.detailsToggle.addEventListener('click', () => this.toggleDetails());

    const workspaceBtn = this.callbacks.workspaceButton || null;
    const workspacePopover = this.callbacks.workspacePopover || null;
    if (this.callbacks.controlsSlot) {
      this.callbacks.controlsSlot.replaceChildren(this.modelTrigger, this.thinkingTrigger);
      this.footer.append(
        ...(workspaceBtn ? [workspaceBtn] : []),
        this.contextSummaryEl,
        this.usageSummarySlot,
        this.detailsToggle,
      );
    } else {
      this.footer.append(
        ...(workspaceBtn ? [workspaceBtn] : []),
        this.modelTrigger,
        this.thinkingTrigger,
        this.contextSummaryEl,
        this.usageSummarySlot,
        this.detailsToggle,
      );
    }

    this.root.replaceChildren(
      this.pickerPopover,
      this.detailsPopover,
      ...(workspacePopover ? [workspacePopover] : []),
      this.footer,
    );
  }

  isLocked() {
    return Boolean(this.interaction.busy || this.interaction.sending || this.interaction.switching);
  }

  getStatus() {
    return this.status;
  }

  updateStatus(nextStatus) {
    if (!nextStatus || typeof nextStatus !== 'object') return;
    // Native status refreshes and quota events can share the UI queue out of order
    if (nextStatus.usageRevision < this.status.usageRevision) {
      const { usage, usageRevision, modelChangedAtMs } = this.status;
      nextStatus = { ...nextStatus, usage, usageRevision, modelChangedAtMs };
    }
    this.status = {
      ...this.status,
      ...nextStatus,
      availableModels: Array.isArray(nextStatus.availableModels)
        ? nextStatus.availableModels
        : this.status.availableModels,
      availableThinkingLevels: Array.isArray(nextStatus.availableThinkingLevels)
        ? nextStatus.availableThinkingLevels
        : this.status.availableThinkingLevels,
    };
    this._renderAll();
  }

  setInteractionState(next) {
    this.interaction = {
      busy: Boolean(next?.busy),
      sending: Boolean(next?.sending),
      switching: Boolean(next?.switching),
    };
    if (this.isLocked() && this.pickerOpen) {
      this.pickerOpen = false;
      this.pickerPopover.hidden = true;
    }
    this._renderLockState();
  }

  openPicker() {
    if (this.isLocked()) return;
    this.callbacks.onBeforeOpen?.();
    this.detailsOpen = false;
    this.detailsPopover.hidden = true;
    this.pickerOpen = true;
    this.pickerPopover.hidden = false;
    this._renderFooter();
    this._renderPicker();
    this.callbacks.onOpenPicker?.();
    this.searchInput.focus();
  }

  closePicker() {
    this.pickerOpen = false;
    this.pickerPopover.hidden = true;
  }

  togglePicker() {
    if (this.isLocked()) return;
    if (this.pickerOpen) {
      this.closePicker();
    } else {
      this.openPicker();
    }
  }

  openDetails() {
    this.callbacks.onBeforeOpen?.();
    this.pickerOpen = false;
    this.pickerPopover.hidden = true;
    this.detailsOpen = true;
    this.detailsPopover.hidden = false;
    this._renderFooter();
    this._renderDetails();
    this.callbacks.onToggleDetails?.(true);
  }

  closeDetails() {
    this.detailsOpen = false;
    this.detailsPopover.hidden = true;
    this._renderFooter();
    this.callbacks.onToggleDetails?.(false);
  }

  toggleDetails() {
    if (this.detailsOpen) {
      this.closeDetails();
    } else {
      this.openDetails();
    }
  }

  setSearchQuery(query) {
    this.searchQuery = String(query ?? '');
    this.searchInput.value = this.searchQuery;
    this._renderModelList();
  }

  _renderAll() {
    this._renderFooter();
    this._renderDetails();
    this._renderPicker();
    this._renderLockState();
  }

  _renderFooter() {
    const modelLabel = this.status.model?.id || this.status.model?.name || UNKNOWN;
    const thinkingLabel = this.status.thinkingLevel || UNKNOWN;
    this.modelTrigger.textContent = modelLabel;
    this.modelTrigger.setAttribute('title', `当前模型：${modelLabel}`);
    this.thinkingTrigger.textContent = thinkingLabel;
    this.thinkingTrigger.setAttribute('title', `推理档位：${thinkingLabel}`);
    this._renderContextSummary();
    this._renderUsageSummary();
    this.detailsToggle.setAttribute('aria-expanded', this.detailsOpen ? 'true' : 'false');
    this.detailsToggle.setAttribute('data-open', this.detailsOpen ? 'true' : 'false');
  }

  _renderContextSummary() {
    const ctx = this.status.stats?.contextUsage;
    const hasCtx = Boolean(ctx && isFiniteNumber(ctx.percent) && isFiniteNumber(ctx.contextWindow) && ctx.contextWindow > 0);
    const pctText = hasCtx ? `${formatPercent(ctx.percent)}%` : UNKNOWN;
    const winText = hasCtx ? formatContextWindow(ctx.contextWindow) : null;
    const valEl = document.createElement('span');
    valEl.className = 'pi-status-val';
    valEl.textContent = pctText;
    this.contextSummaryEl.replaceChildren(
      createContextRingIcon(hasCtx ? ctx.percent : null),
      valEl,
    );
    this.contextSummaryEl.setAttribute('title', hasCtx ? `上下文：${pctText} / ${winText}` : `上下文：${UNKNOWN}`);
    this.contextSummaryEl.setAttribute('aria-label', hasCtx ? `上下文 ${pctText} / ${winText}` : `上下文 ${UNKNOWN}`);
  }

  _renderUsageSummary() {
    const chosen = pickSummaryWindows(
      this.status.usage,
      this.status.modelChangedAtMs,
      this.status.model,
    );
    if (chosen.length === 0) {
      const valEl = document.createElement('span');
      valEl.className = 'pi-status-val';
      valEl.textContent = UNKNOWN;
      this.usageSummarySlot.replaceChildren(createQuotaUnavailableIcon(), valEl);
      this.usageSummarySlot.setAttribute('title', USAGE_UNAVAILABLE);
      this.usageSummarySlot.setAttribute('aria-label', USAGE_UNAVAILABLE);
      this.usageSummarySlot.setAttribute('data-state', 'unavailable');
      return;
    }
    const chips = chosen.map(w => {
      const chip = document.createElement('span');
      chip.className = 'pi-usage-chip';
      chip.setAttribute('data-window-kind', String(w.kind || 'quota'));
      const isCalendar = w.kind === 'weekly' || w.kind === 'monthly';
      const icon = isCalendar ? createCalendarIcon() : createClockIcon();
      const val = document.createElement('span');
      val.className = 'pi-status-val';
      const pct = `${formatUsagePercent(w.remainingPercent)}%`;
      val.textContent = pct;
      const tip = `${formatUsageWindowLabel(w)}剩 ${pct}${formatUsageReset(w.resetsAt)}`;
      chip.setAttribute('title', tip);
      chip.append(icon, val);
      return chip;
    });
    const summaryLabel = formatUsageSummary(
      this.status.usage,
      this.status.modelChangedAtMs,
      this.status.model,
    );
    this.usageSummarySlot.replaceChildren(...chips);
    this.usageSummarySlot.setAttribute('title', summaryLabel);
    this.usageSummarySlot.setAttribute('aria-label', summaryLabel);
    this.usageSummarySlot.setAttribute('data-state', 'ready');
  }

  _renderDetails() {
    const s = this.status;
    const modelLabel = s.model?.id || s.model?.name || UNKNOWN;
    const thinkingLabel = s.thinkingLevel || UNKNOWN;
    const modelDetail = s.model || s.thinkingLevel ? `${modelLabel} · 推理 ${thinkingLabel}` : UNKNOWN;

    this.detailFields.get('workspace').textContent = s.workspace || UNKNOWN;
    this.detailFields.get('gitBranch').textContent = s.gitBranch || UNKNOWN;
    this.detailFields.get('session').textContent = formatSessionLabel(s.sessionName, s.sessionId);
    this.detailFields.get('model').textContent = modelDetail;
    this.detailFields.get('tokens').textContent = formatTokensSummary(s.stats?.tokens);
    this.detailFields.get('cacheHit').textContent = computeCacheHitRatio(s.stats?.tokens);
    this.detailFields.get('cost').textContent = formatCost(s.stats?.cost);
    this.detailFields.get('contextWindow').textContent = formatContextDetail(
      s.stats?.contextUsage,
      s.model?.contextWindow,
    );
    this._renderUsageDetails();
  }

  _renderUsageDetails() {
    const lines = formatUsageDetailsLines(
      this.status.usage,
      this.status.modelChangedAtMs,
      this.status.model,
    );
    const nodes = lines.map((line, index) => {
      const el = document.createElement('div');
      el.className = index === 0 ? 'pi-usage-title' : 'pi-usage-line';
      el.textContent = line;
      return el;
    });
    this.usageDetailsSlot.replaceChildren(...nodes);
  }

  _renderPicker() {
    this._renderModelList();
    this._renderThinkingChips();
  }

  _renderModelList() {
    const models = this.status.availableModels;
    const filtered = filterModels(models, this.searchQuery);
    const locked = this.isLocked();
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pi-picker-empty';
      empty.textContent = models.length === 0 ? '暂无可用模型' : '没有匹配的模型';
      this.modelListEl.replaceChildren(empty);
      return;
    }
    const nodes = filtered.map(option => {
      const selected = Boolean(
        this.status.model &&
        this.status.model.provider === option.provider &&
        this.status.model.id === option.id,
      );
      const btn = makeButton(
        'pi-model-option',
        'model-option',
        `${option.id} (${option.provider})`,
        `${selected ? '● ' : ''}${option.id} · ${option.provider}`,
      );
      btn.setAttribute('data-provider', option.provider);
      btn.setAttribute('data-model-id', option.id);
      btn.setAttribute('data-selected', selected ? 'true' : 'false');
      btn.disabled = locked;
      btn.addEventListener('click', () => {
        if (this.isLocked()) return;
        this.callbacks.onSelectModel?.(option.provider, option.id);
      });
      return btn;
    });
    this.modelListEl.replaceChildren(...nodes);
  }

  _renderThinkingChips() {
    const levels = this.status.availableThinkingLevels;
    const locked = this.isLocked();
    if (!levels || levels.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'pi-picker-empty';
      empty.textContent = UNKNOWN;
      this.thinkingChipsEl.replaceChildren(empty);
      return;
    }
    const nodes = levels.map(level => {
      const selected = this.status.thinkingLevel === level;
      const btn = makeButton(
        'pi-thinking-chip',
        'thinking-option',
        `推理档位 ${level}`,
        `${selected ? '● ' : ''}${level}`,
      );
      btn.setAttribute('data-level', level);
      btn.setAttribute('data-selected', selected ? 'true' : 'false');
      btn.disabled = locked;
      btn.addEventListener('click', () => {
        if (this.isLocked()) return;
        this.callbacks.onSelectThinkingLevel?.(level);
      });
      return btn;
    });
    this.thinkingChipsEl.replaceChildren(...nodes);
  }

  _renderLockState() {
    const locked = this.isLocked();
    this.modelTrigger.disabled = locked;
    this.thinkingTrigger.disabled = locked;
    for (const btn of this.modelListEl.querySelectorAll('button[data-role="model-option"]')) {
      btn.disabled = locked;
    }
    for (const btn of this.thinkingChipsEl.querySelectorAll('button[data-role="thinking-option"]')) {
      btn.disabled = locked;
    }
  }
}
