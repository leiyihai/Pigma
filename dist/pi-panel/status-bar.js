// Modular status bar, searchable model/thinking picker, and session details popover for #99
// Uses pure DOM APIs only (never innerHTML) and strictly renders unknown values as "—"

const UNKNOWN = '—';
const SVG_NS = 'http://www.w3.org/2000/svg';
const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = +(2 * Math.PI * RING_RADIUS).toFixed(2);
const USAGE_RING_RADIUS = 6;
const USAGE_RING_CIRCUMFERENCE = +(2 * Math.PI * USAGE_RING_RADIUS).toFixed(2);

const THINKING_LABELS = new Map([
  ['off', '关闭'],
  ['minimal', '最低'],
  ['low', '低'],
  ['medium', '中'],
  ['high', '高'],
  ['xhigh', '极高'],
  ['max', '最大'],
]);

function svgEl(tag, attrs = {}) {
  const el = typeof document !== 'undefined' && typeof document.createElementNS === 'function'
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

function createUsageRingIcon(remainingPercent) {
  const clamped = isFiniteNumber(remainingPercent) ? Math.min(100, Math.max(0, remainingPercent)) : 0;
  const level = clamped > 40 ? 'good' : clamped >= 15 ? 'warn' : 'low';
  const offset = isFiniteNumber(remainingPercent)
    ? +(USAGE_RING_CIRCUMFERENCE * (1 - clamped / 100)).toFixed(2)
    : USAGE_RING_CIRCUMFERENCE;
  const svg = svgEl('svg', {
    class: 'pi-usage-ring',
    width: 16,
    height: 16,
    viewBox: '0 0 16 16',
    fill: 'none',
    'data-level': level,
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl('circle', {
      cx: 8,
      cy: 8,
      r: USAGE_RING_RADIUS,
      stroke: 'currentColor',
      'stroke-opacity': '0.18',
      'stroke-width': '2',
    }),
    svgEl('circle', {
      cx: 8,
      cy: 8,
      r: USAGE_RING_RADIUS,
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-dasharray': USAGE_RING_CIRCUMFERENCE,
      'stroke-dashoffset': offset,
      transform: 'rotate(-90 8 8)',
    }),
  );
  return svg;
}

function createChevronDownIcon() {
  const svg = svgEl('svg', {
    class: 'pi-trigger-chevron',
    width: 10,
    height: 10,
    viewBox: '0 0 12 12',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl('path', {
    d: 'M3 4.5L6 7.5L9 4.5',
    stroke: 'currentColor',
    'stroke-width': '1.4',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

function createRefreshIcon() {
  const svg = svgEl('svg', {
    class: 'pi-popover-icon',
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl('path', {
      d: 'M12.5 8a4.5 4.5 0 1 1-1.32-3.18L12.8 6.4',
      stroke: 'currentColor',
      'stroke-width': '1.45',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
    svgEl('path', {
      d: 'M12.8 3.2v3.2H9.6',
      stroke: 'currentColor',
      'stroke-width': '1.45',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createCheckIcon(size = 13) {
  const svg = svgEl('svg', {
    class: 'pi-check-icon',
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl('path', {
    d: 'M3.5 8.4L6.6 11.4L12.6 4.8',
    stroke: 'currentColor',
    'stroke-width': '1.7',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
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

export function formatThinkingLevel(level) {
  const key = typeof level === 'string' ? level.trim().toLowerCase() : '';
  if (!key) return UNKNOWN;
  return THINKING_LABELS.get(key) || String(level).trim();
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

function formatCompactCount(tokens) {
  if (!isFiniteNumber(tokens) || tokens < 0) return UNKNOWN;
  if (tokens === 0) return '0';
  return formatContextWindow(tokens);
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

function formatShortSessionId(sessionId) {
  const id = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : '';
  if (!id) return '';
  return id.length > 8 ? id.slice(0, 8) : id;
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

function formatUsageWindowTitle(window) {
  if (!window || typeof window !== 'object') return '限额';
  if (window.kind === 'weekly') return '每周限额';
  if (window.kind === 'monthly') return '每月限额';
  if (isFiniteNumber(window.windowMinutes) && window.windowMinutes > 0) {
    const minutes = window.windowMinutes;
    if (Math.abs(minutes % 60) < 0.001) return `${Math.round(minutes / 60)} 小时限额`;
    return `${Math.round(minutes)} 分钟限额`;
  }
  const label = typeof window.label === 'string' ? window.label.trim() : '';
  const lower = label.toLowerCase();
  if (lower === '5h') return '5 小时限额';
  if (lower === '1w') return '每周限额';
  if (lower === '1m') return '每月限额';
  return label ? `${label} 限额` : '限额';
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

export function formatRelativeReset(resetsAt, nowMs = Date.now()) {
  if (!isFiniteNumber(resetsAt) || resetsAt <= 0) return '';
  const resetMs = resetsAt * 1000;
  const reset = new Date(resetMs);
  if (Number.isNaN(reset.getTime())) return '';
  const diffMs = resetMs - nowMs;
  if (diffMs <= 0) return '已过重置时间，待刷新';
  const totalMinutes = Math.floor(diffMs / 60000);
  if (totalMinutes < 1) return '不到 1 分钟后重置';
  if (totalMinutes < 60) return `${totalMinutes} 分钟后重置`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remMinutes > 0
      ? `${totalHours} 小时 ${remMinutes} 分钟后重置`
      : `${totalHours} 小时后重置`;
  }
  if (totalHours < 48) {
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    return remHours > 0
      ? `${days} 天 ${remHours} 小时后重置`
      : `${days} 天后重置`;
  }
  const pad = value => String(value).padStart(2, '0');
  return `重置 ${pad(reset.getMonth() + 1)}/${pad(reset.getDate())} ${pad(reset.getHours())}:${pad(reset.getMinutes())}`;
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
  if (text !== undefined && text !== null && text !== '') {
    btn.textContent = text;
  }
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

    this._buildDom();
    this._bindGlobalDismiss();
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
    pickerTitle.className = 'pi-popover-title';
    pickerTitle.textContent = '模型';
    this.refreshButton = makeButton('pi-popover-icon-btn', 'picker-refresh', '刷新模型列表');
    this.refreshButton.setAttribute('title', '刷新模型列表');
    this.refreshButton.replaceChildren(createRefreshIcon());
    this.refreshButton.addEventListener('click', () => {
      if (this.isLocked()) return;
      this.callbacks.onOpenPicker?.();
    });
    pickerHeader.append(pickerTitle, this.refreshButton);

    this.searchInput = document.createElement('input');
    this.searchInput.type = 'search';
    this.searchInput.className = 'pi-model-search';
    this.searchInput.setAttribute('data-role', 'model-search');
    this.searchInput.setAttribute('aria-label', '搜索模型');
    this.searchInput.setAttribute('data-prominent', 'false');
    this.searchInput.placeholder = '搜索模型…';
    this.searchInput.addEventListener('input', () => {
      this.searchQuery = this.searchInput.value;
      this._syncSearchProminence();
      this._renderModelList();
    });

    this.modelListEl = document.createElement('div');
    this.modelListEl.className = 'pi-model-list';
    this.modelListEl.setAttribute('data-role', 'model-list');

    const thinkingSection = document.createElement('div');
    thinkingSection.className = 'pi-thinking-section';
    const thinkingHeading = document.createElement('div');
    thinkingHeading.className = 'pi-section-label';
    thinkingHeading.textContent = '思考力度';
    this.thinkingChipsEl = document.createElement('div');
    this.thinkingChipsEl.className = 'pi-thinking-chips';
    this.thinkingChipsEl.setAttribute('data-role', 'thinking-levels');
    thinkingSection.append(thinkingHeading, this.thinkingChipsEl);

    this.pickerPopover.append(pickerHeader, this.searchInput, this.modelListEl, thinkingSection);

    // 2. Context window & subscription usage popover
    this.detailsPopover = document.createElement('div');
    this.detailsPopover.className = 'pi-status-popover pi-details-popover';
    this.detailsPopover.setAttribute('data-role', 'details-popover');
    this.detailsPopover.hidden = true;

    const ctxSection = document.createElement('div');
    ctxSection.className = 'pi-details-section pi-ctx-section';
    ctxSection.setAttribute('data-role', 'context-section');

    const ctxTitle = document.createElement('div');
    ctxTitle.className = 'pi-section-label';
    ctxTitle.textContent = '上下文窗口';

    const ctxHeader = document.createElement('div');
    ctxHeader.className = 'pi-ctx-header';
    this.ctxPercentEl = document.createElement('strong');
    this.ctxPercentEl.className = 'pi-ctx-percent';
    this.ctxPercentEl.setAttribute('data-role', 'context-percent');
    this.ctxPercentEl.textContent = `已用 ${UNKNOWN}`;
    this.ctxTokensEl = document.createElement('span');
    this.ctxTokensEl.className = 'pi-ctx-tokens';
    this.ctxTokensEl.setAttribute('data-role', 'context-tokens');
    this.ctxTokensEl.textContent = `${UNKNOWN} / ${UNKNOWN} 个 token`;
    ctxHeader.append(this.ctxPercentEl, this.ctxTokensEl);

    this.ctxBarEl = document.createElement('div');
    this.ctxBarEl.className = 'pi-ctx-bar';
    this.ctxBarEl.setAttribute('data-role', 'context-progress');
    this.ctxBarEl.setAttribute('role', 'progressbar');
    this.ctxBarEl.setAttribute('aria-valuemin', '0');
    this.ctxBarEl.setAttribute('aria-valuemax', '100');
    this.ctxBarEl.setAttribute('aria-valuenow', '0');
    this.ctxSegInput = document.createElement('div');
    this.ctxSegInput.className = 'pi-ctx-seg pi-ctx-seg-input';
    this.ctxSegInput.setAttribute('data-role', 'context-seg-input');
    this.ctxSegCache = document.createElement('div');
    this.ctxSegCache.className = 'pi-ctx-seg pi-ctx-seg-cache';
    this.ctxSegCache.setAttribute('data-role', 'context-seg-cache');
    this.ctxBarEl.append(this.ctxSegInput, this.ctxSegCache);

    this.ctxLegendEl = document.createElement('div');
    this.ctxLegendEl.className = 'pi-ctx-legend';
    this.ctxLegendEl.setAttribute('data-role', 'context-legend');

    const makeLegendRow = (dotClass, labelText, valRole) => {
      const row = document.createElement('div');
      row.className = 'pi-ctx-legend-row';
      const left = document.createElement('span');
      left.className = 'pi-ctx-legend-label';
      const dot = document.createElement('span');
      dot.className = `pi-ctx-dot ${dotClass}`;
      dot.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = labelText;
      left.append(dot, label);
      const right = document.createElement('span');
      right.className = 'pi-ctx-legend-right';
      const val = document.createElement('span');
      val.className = 'pi-ctx-legend-val';
      val.setAttribute('data-role', valRole);
      val.textContent = UNKNOWN;
      right.append(val);
      row.append(left, right);
      return { row, right, val };
    };

    const inputRow = makeLegendRow('pi-ctx-dot-input', '对话与输入', 'ctx-input-val');
    const cacheRow = makeLegendRow('pi-ctx-dot-cache', '缓存读取', 'ctx-cache-val');
    this.ctxCacheHitEl = document.createElement('span');
    this.ctxCacheHitEl.className = 'pi-ctx-cache-hit';
    this.ctxCacheHitEl.setAttribute('data-role', 'ctx-cache-hit');
    this.ctxCacheHitEl.hidden = true;
    cacheRow.right.append(this.ctxCacheHitEl);
    const availRow = makeLegendRow('pi-ctx-dot-avail', '可用', 'ctx-avail-val');

    this.ctxInputVal = inputRow.val;
    this.ctxCacheVal = cacheRow.val;
    this.ctxAvailVal = availRow.val;
    this.ctxLegendEl.append(inputRow.row, cacheRow.row, availRow.row);

    ctxSection.append(ctxTitle, ctxHeader, this.ctxBarEl, this.ctxLegendEl);

    const detailsDivider = document.createElement('div');
    detailsDivider.className = 'pi-popover-divider';
    detailsDivider.setAttribute('aria-hidden', 'true');

    this.usageDetailsSlot = document.createElement('div');
    this.usageDetailsSlot.className = 'pi-details-section pi-usage-details';
    this.usageDetailsSlot.setAttribute('data-role', 'usage-details');

    const usageHeader = document.createElement('div');
    usageHeader.className = 'pi-usage-header';
    const usageTitle = document.createElement('div');
    usageTitle.className = 'pi-section-label';
    usageTitle.textContent = '用量';
    this.usageProviderEl = document.createElement('span');
    this.usageProviderEl.className = 'pi-usage-provider';
    this.usageProviderEl.setAttribute('data-role', 'usage-provider');
    this.usageProviderEl.textContent = '订阅额度';
    usageHeader.append(usageTitle, this.usageProviderEl);

    this.usageListEl = document.createElement('div');
    this.usageListEl.className = 'pi-usage-list';
    this.usageListEl.setAttribute('data-role', 'usage-list');
    this.usageDetailsSlot.append(usageHeader, this.usageListEl);

    this.detailsFooterEl = document.createElement('div');
    this.detailsFooterEl.className = 'pi-details-footer';
    this.detailsFooterEl.setAttribute('data-role', 'details-footer');
    this.detailsFooterEl.textContent = UNKNOWN;

    this.detailsPopover.append(ctxSection, detailsDivider, this.usageDetailsSlot, this.detailsFooterEl);

    // 3. Compact controls & context ring trigger
    this.footer = document.createElement('div');
    this.footer.className = 'pi-status-footer';
    this.footer.setAttribute('data-role', 'status-footer');

    this.modelTrigger = makeButton('pi-status-btn pi-status-model', 'model-trigger', '切换模型');
    this.modelTrigger.setAttribute('aria-expanded', 'false');
    this.modelTriggerLabel = document.createElement('span');
    this.modelTriggerLabel.className = 'pi-trigger-label';
    this.modelTriggerLabel.textContent = UNKNOWN;
    this.modelTrigger.append(this.modelTriggerLabel, createChevronDownIcon());
    this.modelTrigger.addEventListener('click', () => this.togglePicker());

    this.thinkingTrigger = makeButton('pi-status-btn pi-status-thinking', 'thinking-trigger', '切换思考力度');
    this.thinkingTrigger.setAttribute('aria-expanded', 'false');
    this.thinkingTrigger.setAttribute('title', `推理档位：${UNKNOWN}（Shift+Tab 切换）`);
    this.thinkingTriggerLabel = document.createElement('span');
    this.thinkingTriggerLabel.className = 'pi-trigger-label';
    this.thinkingTriggerLabel.textContent = UNKNOWN;
    this.thinkingTrigger.append(this.thinkingTriggerLabel, createChevronDownIcon());
    this.thinkingTrigger.addEventListener('click', () => this.togglePicker());

    this.contextSummaryEl = makeButton('pi-status-btn pi-context-ring-btn', 'context-summary', '会话与额度详情');
    this.contextSummaryEl.setAttribute('aria-expanded', 'false');
    this.contextSummaryEl.setAttribute('title', `上下文 ${UNKNOWN}`);
    this.contextSummaryEl.addEventListener('click', () => this.toggleDetails());

    const workspaceBtn = this.callbacks.workspaceButton || null;
    const workspacePopover = this.callbacks.workspacePopover || null;
    const statusSlot = this.callbacks.statusSlot || null;
    if (this.callbacks.controlsSlot) {
      this.callbacks.controlsSlot.replaceChildren(
        this.modelTrigger,
        this.thinkingTrigger,
        ...(workspaceBtn ? [workspaceBtn] : []),
      );
      if (statusSlot) {
        statusSlot.replaceChildren(this.contextSummaryEl);
      } else {
        this.callbacks.controlsSlot.append(this.contextSummaryEl);
      }
      this.root.replaceChildren(
        this.pickerPopover,
        this.detailsPopover,
        ...(workspacePopover ? [workspacePopover] : []),
      );
    } else {
      this.footer.append(
        ...(workspaceBtn ? [workspaceBtn] : []),
        this.modelTrigger,
        this.thinkingTrigger,
        this.contextSummaryEl,
      );
      this.root.replaceChildren(
        this.pickerPopover,
        this.detailsPopover,
        ...(workspacePopover ? [workspacePopover] : []),
        this.footer,
      );
    }
  }

  _bindGlobalDismiss() {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    document.addEventListener('pointerdown', event => {
      const target = event?.target;
      if (this.pickerOpen) {
        const insidePicker = this.pickerPopover.contains?.(target)
          || this.modelTrigger.contains?.(target)
          || this.thinkingTrigger.contains?.(target);
        if (!insidePicker) this.closePicker();
      }
      if (this.detailsOpen) {
        const insideDetails = this.detailsPopover.contains?.(target)
          || this.contextSummaryEl.contains?.(target);
        if (!insideDetails) this.closeDetails();
      }
    });
    document.addEventListener('keydown', event => {
      if (event?.key !== 'Escape') return;
      if (this.pickerOpen) {
        this.closePicker();
        this.modelTrigger.focus?.();
      } else if (this.detailsOpen) {
        this.closeDetails();
        this.contextSummaryEl.focus?.();
      }
    });
  }

  _syncSearchProminence() {
    const prominent = this.status.availableModels.length > 6 || this.searchQuery.trim().length > 0;
    this.searchInput.setAttribute('data-prominent', prominent ? 'true' : 'false');
    return prominent;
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
      this.closePicker();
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
    if (this._syncSearchProminence()) {
      this.searchInput.focus?.();
    }
  }

  closePicker() {
    this.pickerOpen = false;
    this.pickerPopover.hidden = true;
    this._renderFooter();
  }

  togglePicker() {
    if (this.isLocked()) return;
    if (this.pickerOpen) {
      this.closePicker();
    } else {
      this.openPicker();
    }
  }

  cycleThinkingLevel() {
    if (this.isLocked()) return false;
    const levels = Array.isArray(this.status.availableThinkingLevels)
      ? this.status.availableThinkingLevels
      : [];
    if (levels.length <= 1) return false;
    const currentIdx = levels.indexOf(this.status.thinkingLevel);
    const nextLevel = levels[(currentIdx + 1) % levels.length];
    this.callbacks.onSelectThinkingLevel?.(nextLevel);
    return true;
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
    this._syncSearchProminence();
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
    const thinkingLabel = formatThinkingLevel(this.status.thinkingLevel);
    this.modelTriggerLabel.textContent = modelLabel;
    this.modelTrigger.setAttribute('title', `当前模型：${modelLabel}`);
    this.modelTrigger.setAttribute('aria-expanded', this.pickerOpen ? 'true' : 'false');
    this.modelTrigger.setAttribute('data-open', this.pickerOpen ? 'true' : 'false');
    this.thinkingTriggerLabel.textContent = thinkingLabel;
    this.thinkingTrigger.setAttribute('title', `推理档位：${thinkingLabel}（Shift+Tab 切换）`);
    this.thinkingTrigger.setAttribute('aria-expanded', this.pickerOpen ? 'true' : 'false');
    this.thinkingTrigger.setAttribute('data-open', this.pickerOpen ? 'true' : 'false');
    this._renderContextSummary();
    this.contextSummaryEl.setAttribute('aria-expanded', this.detailsOpen ? 'true' : 'false');
    this.contextSummaryEl.setAttribute('data-open', this.detailsOpen ? 'true' : 'false');
  }

  _renderContextSummary() {
    const ctx = this.status.stats?.contextUsage;
    const hasCtx = Boolean(ctx && isFiniteNumber(ctx.percent) && isFiniteNumber(ctx.contextWindow) && ctx.contextWindow > 0);
    const ctxText = hasCtx
      ? `上下文 ${formatPercent(ctx.percent)}% / ${formatContextWindow(ctx.contextWindow)}`
      : `上下文 ${UNKNOWN}`;
    const chosen = pickSummaryWindows(
      this.status.usage,
      this.status.modelChangedAtMs,
      this.status.model,
    );
    const usageText = chosen.length > 0
      ? chosen.map(w => `${formatUsageWindowLabel(w)}剩 ${formatUsagePercent(w.remainingPercent)}%`).join(' · ')
      : '';
    const tooltip = usageText ? `${ctxText} · ${usageText}` : ctxText;
    this.contextSummaryEl.replaceChildren(createContextRingIcon(hasCtx ? ctx.percent : null));
    this.contextSummaryEl.setAttribute('title', tooltip);
    this.contextSummaryEl.setAttribute('aria-label', tooltip);
    this.contextSummaryEl.setAttribute('data-high', hasCtx && ctx.percent >= 80 ? 'true' : 'false');
  }

  _renderDetails() {
    const s = this.status;
    const ctx = s.stats?.contextUsage;
    const tokens = s.stats?.tokens;
    const win = isFiniteNumber(ctx?.contextWindow) && ctx.contextWindow > 0
      ? ctx.contextWindow
      : (isFiniteNumber(s.model?.contextWindow) && s.model.contextWindow > 0 ? s.model.contextWindow : null);
    const hasPct = isFiniteNumber(ctx?.percent);
    const clampedPct = hasPct ? Math.min(100, Math.max(0, ctx.percent)) : 0;

    let usedTokens = null;
    if (isFiniteNumber(ctx?.tokens) && ctx.tokens >= 0) {
      usedTokens = ctx.tokens;
    } else if (hasPct && win) {
      usedTokens = Math.round((clampedPct / 100) * win);
    } else if (isFiniteNumber(tokens?.total) && tokens.total >= 0) {
      usedTokens = tokens.total;
    }
    const availTokens = win && isFiniteNumber(usedTokens)
      ? Math.max(0, Math.round(win - usedTokens))
      : null;

    this.ctxPercentEl.textContent = hasPct ? `已用 ${formatPercent(clampedPct)}%` : `已用 ${UNKNOWN}`;
    this.ctxTokensEl.textContent = `${formatCompactCount(usedTokens)} / ${formatContextWindow(win)} 个 token`;
    this.ctxBarEl.setAttribute('aria-valuenow', String(Math.round(clampedPct)));

    const inputCount = isFiniteNumber(tokens?.input) && tokens.input >= 0 ? tokens.input : null;
    const cacheReadCount = isFiniteNumber(tokens?.cacheRead) && tokens.cacheRead >= 0 ? tokens.cacheRead : null;
    let inputPct = clampedPct;
    let cachePct = 0;
    if (clampedPct > 0 && inputCount !== null && cacheReadCount !== null && (inputCount + cacheReadCount) > 0) {
      const sum = inputCount + cacheReadCount;
      inputPct = +(clampedPct * (inputCount / sum)).toFixed(2);
      cachePct = +(clampedPct - inputPct).toFixed(2);
    }
    this.ctxSegInput.style.width = `${inputPct}%`;
    this.ctxSegCache.style.width = `${cachePct}%`;

    this.ctxInputVal.textContent = formatCompactCount(inputCount);
    this.ctxCacheVal.textContent = formatCompactCount(cacheReadCount);
    const cacheHit = computeCacheHitRatio(tokens);
    if (cacheHit !== UNKNOWN) {
      this.ctxCacheHitEl.textContent = `命中 ${cacheHit}`;
      this.ctxCacheHitEl.hidden = false;
    } else {
      this.ctxCacheHitEl.textContent = '';
      this.ctxCacheHitEl.hidden = true;
    }
    this.ctxAvailVal.textContent = formatCompactCount(availTokens);

    this._renderUsageDetails();

    const footerParts = [];
    if (typeof s.gitBranch === 'string' && s.gitBranch.trim()) footerParts.push(s.gitBranch.trim());
    const costText = formatCost(s.stats?.cost);
    if (costText !== UNKNOWN) footerParts.push(costText);
    const shortId = formatShortSessionId(s.sessionId);
    if (shortId) footerParts.push(shortId);
    this.detailsFooterEl.textContent = footerParts.length > 0 ? footerParts.join(' · ') : UNKNOWN;
  }

  _renderUsageDetails() {
    const usage = this.status.usage;
    const stale = usageIsStale(usage, this.status.modelChangedAtMs, this.status.model);
    const windows = !stale ? usageWindows(usage) : [];
    const provider = !stale && windows.length > 0 && typeof usage?.providerId === 'string' && usage.providerId.trim()
      ? usage.providerId.trim()
      : '订阅额度';
    this.usageProviderEl.textContent = provider;

    if (windows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pi-picker-empty';
      empty.textContent = USAGE_UNAVAILABLE;
      this.usageListEl.replaceChildren(empty);
      return;
    }

    const rows = windows.map(w => {
      const row = document.createElement('div');
      row.className = 'pi-usage-row';
      row.setAttribute('data-role', 'usage-row');

      const left = document.createElement('div');
      left.className = 'pi-usage-row-left';
      const title = document.createElement('span');
      title.className = 'pi-usage-window-title';
      title.textContent = formatUsageWindowTitle(w);
      left.append(title);
      const resetText = formatRelativeReset(w.resetsAt);
      if (resetText) {
        const sub = document.createElement('span');
        sub.className = 'pi-usage-reset';
        sub.textContent = resetText;
        left.append(sub);
      }

      const right = document.createElement('div');
      right.className = 'pi-usage-row-right';
      const pct = document.createElement('span');
      pct.className = 'pi-usage-pct';
      pct.textContent = `剩余 ${formatUsagePercent(w.remainingPercent)}%`;
      right.append(pct, createUsageRingIcon(w.remainingPercent));

      row.append(left, right);
      return row;
    });
    this.usageListEl.replaceChildren(...rows);
  }

  _renderPicker() {
    this._syncSearchProminence();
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
      );
      btn.setAttribute('data-provider', option.provider);
      btn.setAttribute('data-model-id', option.id);
      btn.setAttribute('data-selected', selected ? 'true' : 'false');
      btn.disabled = locked;

      const nameEl = document.createElement('span');
      nameEl.className = 'pi-model-name';
      nameEl.textContent = option.id;

      const metaEl = document.createElement('span');
      metaEl.className = 'pi-model-meta';
      const badgeEl = document.createElement('span');
      badgeEl.className = 'pi-model-provider';
      badgeEl.textContent = option.provider;
      metaEl.append(badgeEl);
      if (selected) {
        metaEl.append(createCheckIcon(13));
      }

      btn.append(nameEl, metaEl);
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
      const label = formatThinkingLevel(level);
      const btn = makeButton(
        'pi-thinking-chip',
        'thinking-option',
        `思考力度 ${label}`,
      );
      btn.setAttribute('data-level', level);
      btn.setAttribute('data-selected', selected ? 'true' : 'false');
      btn.disabled = locked;

      if (selected) {
        btn.append(createCheckIcon(11));
      }
      const textEl = document.createElement('span');
      textEl.className = 'pi-thinking-chip-label';
      textEl.textContent = label;
      btn.append(textEl);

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
    if (this.refreshButton) this.refreshButton.disabled = locked;
    for (const btn of this.modelListEl.querySelectorAll('button[data-role="model-option"]')) {
      btn.disabled = locked;
    }
    for (const btn of this.thinkingChipsEl.querySelectorAll('button[data-role="thinking-option"]')) {
      btn.disabled = locked;
    }
  }
}
