// Top header session bar: current session name, inline rename, and isolated history session popover
// Uses pure DOM APIs and createElementNS SVG icons only (never innerHTML)

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_TITLE = '新会话';

function svgEl(doc, tag, attrs = {}) {
  const globalDoc = typeof document !== 'undefined' ? document : null;
  const el = typeof doc?.createElementNS === 'function'
    ? doc.createElementNS(SVG_NS, tag)
    : typeof globalDoc?.createElementNS === 'function'
      ? globalDoc.createElementNS(SVG_NS, tag)
      : (typeof doc?.createElement === 'function' ? doc : globalDoc).createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function createEditIcon(doc, size = 12) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-header-icon',
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'path', {
      d: 'M11.4 2.6a1.4 1.4 0 0 1 2 2L6 12l-2.8.8.8-2.8 7.4-7.4Z',
      stroke: 'currentColor',
      'stroke-width': '1.35',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createChevronDownIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-trigger-chevron',
    width: 10,
    height: 10,
    viewBox: '0 0 12 12',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl(doc, 'path', {
    d: 'M3 4.5L6 7.5L9 4.5',
    stroke: 'currentColor',
    'stroke-width': '1.4',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

function createCheckIcon(doc, size = 14) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-check-icon pi-session-item-check',
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl(doc, 'path', {
    d: 'M3.5 8.4L6.6 11.4L12.6 4.8',
    stroke: 'currentColor',
    'stroke-width': '1.7',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

function createPinIcon(doc, pinned = false) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-session-action-icon pi-session-pin-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: pinned ? 'currentColor' : 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'path', {
      d: 'M9.8 2.4L13.6 6.2L12.4 7.4L11.2 6.8L8.4 9.6L8.8 11.4L7.8 12.4L5.6 10.2L2.8 13L5.6 10.2L3.6 8.2L4.6 7.2L6.4 7.6L9.2 4.8L8.6 3.6L9.8 2.4Z',
      stroke: 'currentColor',
      'stroke-width': '1.25',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createTrashIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-session-action-icon pi-session-trash-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'path', {
      d: 'M3.2 4.5h9.6M6.2 4.5V3.3c0-.45.35-.8.8-.8h2c.45 0 .8.35.8.8v1.2M4.8 4.5l.6 8.1c.04.5.45.9.95.9h3.3c.5 0 .91-.4.95-.9l.6-8.1',
      stroke: 'currentColor',
      'stroke-width': '1.25',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createHistoryIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-header-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'path', {
      d: 'M3.1 6.2A5.5 5.5 0 1 1 2.7 9.6',
      stroke: 'currentColor',
      'stroke-width': '1.35',
      'stroke-linecap': 'round',
    }),
    svgEl(doc, 'path', {
      d: 'M2.5 3.4v2.9h2.9',
      stroke: 'currentColor',
      'stroke-width': '1.35',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
    svgEl(doc, 'path', {
      d: 'M8 5.2V8l2 1.2',
      stroke: 'currentColor',
      'stroke-width': '1.35',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createNewSessionIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-header-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'path', {
      d: 'M8 3.2v9.6M3.2 8h9.6',
      stroke: 'currentColor',
      'stroke-width': '1.5',
      'stroke-linecap': 'round',
    }),
  );
  return svg;
}

function compactPreview(raw, maxChars = 48) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…`;
}

function formatSessionTime(updatedAtMs) {
  if (typeof updatedAtMs !== 'number' || !Number.isFinite(updatedAtMs) || updatedAtMs <= 0) {
    return '';
  }
  const d = new Date(updatedAtMs);
  if (Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export class SessionBar {
  constructor(headerRoot, options = {}) {
    this.root = headerRoot;
    this.doc = options.doc || (typeof document !== 'undefined' ? document : null);
    this.onOpenHistory = typeof options.onOpenHistory === 'function' ? options.onOpenHistory : null;
    this.onRenameSession = typeof options.onRenameSession === 'function' ? options.onRenameSession : null;
    this.onSelectSession = typeof options.onSelectSession === 'function' ? options.onSelectSession : null;
    this.onPinSession = typeof options.onPinSession === 'function' ? options.onPinSession : null;
    this.onDeleteSession = typeof options.onDeleteSession === 'function' ? options.onDeleteSession : null;
    this.onInvalidRename = typeof options.onInvalidRename === 'function' ? options.onInvalidRename : null;

    this.titleBtn = headerRoot.querySelector('[data-role="session-title"]') || headerRoot.querySelector('.pi-session-title');
    this.titleTextEl = this.titleBtn?.querySelector?.('[data-role="session-title-text"]') || null;
    this.chevronEl = this.titleBtn?.querySelector?.('.pi-session-chevron') || null;
    this.renameBtn = headerRoot.querySelector('[data-role="session-rename-btn"]') || headerRoot.querySelector('.pi-session-rename-btn');
    this.renameInput = headerRoot.querySelector('[data-role="session-rename-input"]') || headerRoot.querySelector('.pi-session-rename-input');
    this.historyBtn = headerRoot.querySelector('[data-role="history-btn"]') || headerRoot.querySelector('.pi-history-btn');
    this.newSessionBtn = headerRoot.querySelector('.pi-new-session');
    this.popover = headerRoot.querySelector('[data-role="session-popover"]') || headerRoot.querySelector('.pi-session-popover');
    this.popoverRenameBtn = null;

    this.sessionName = null;
    this.sessionId = null;
    this.fallbackPreview = null;
    this.sessions = [];
    this.searchQuery = '';
    this.popoverOpen = false;
    this.renaming = false;
    this.cancellingRename = false;
    this.disabled = false;
    this.confirmingDeleteKey = null;
    this.searchInput = null;
    this.listEl = null;

    this._initIcons();
    this._buildPopover();
    this._bindEvents();
    this._renderTitle();
    this._renderList();
  }

  _initIcons() {
    if (!this.doc) return;
    if (this.chevronEl) {
      this.chevronEl.replaceChildren(createChevronDownIcon(this.doc));
    }
    if (this.renameBtn && this.renameBtn.children.length === 0) {
      this.renameBtn.replaceChildren(createEditIcon(this.doc));
    }
    if (this.historyBtn && this.historyBtn.children.length === 0) {
      this.historyBtn.replaceChildren(createHistoryIcon(this.doc));
    }
    if (
      this.newSessionBtn &&
      this.newSessionBtn.className.split(/\s+/).includes('pi-icon-btn') &&
      this.newSessionBtn.children.length === 0
    ) {
      this.newSessionBtn.replaceChildren(createNewSessionIcon(this.doc));
    }
  }

  _buildPopover() {
    if (!this.popover || !this.doc) return;
    const doc = this.doc;

    const header = doc.createElement('div');
    header.className = 'pi-popover-header';
    const title = doc.createElement('strong');
    title.className = 'pi-popover-title';
    title.textContent = '历史会话';
    const renameCurrentBtn = doc.createElement('button');
    renameCurrentBtn.type = 'button';
    renameCurrentBtn.className = 'pi-popover-icon-btn pi-session-popover-rename';
    renameCurrentBtn.setAttribute('data-role', 'popover-rename');
    renameCurrentBtn.setAttribute('title', '重命名当前会话');
    renameCurrentBtn.setAttribute('aria-label', '重命名当前会话');
    renameCurrentBtn.replaceChildren(createEditIcon(doc, 13));
    renameCurrentBtn.addEventListener('click', () => this.startRename());
    this.popoverRenameBtn = renameCurrentBtn;
    header.append(title, renameCurrentBtn);

    const search = doc.createElement('input');
    search.type = 'search';
    search.className = 'pi-session-search';
    search.setAttribute('data-role', 'session-search');
    search.setAttribute('aria-label', '搜索历史会话');
    search.placeholder = '搜索会话名称或内容…';
    search.addEventListener('input', () => {
      this.searchQuery = search.value;
      this._renderList();
    });
    this.searchInput = search;

    const list = doc.createElement('div');
    list.className = 'pi-session-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', '历史会话列表');
    this.listEl = list;

    this.popover.replaceChildren(header, search, list);
  }

  _bindEvents() {
    if (this.historyBtn) {
      this.titleBtn?.addEventListener('click', () => this.startRename());
      this.historyBtn.addEventListener('click', () => {
        if (this.popoverOpen) {
          this.closePopover();
        } else {
          this.openPopover();
        }
      });
    } else {
      this.titleBtn?.addEventListener('click', () => {
        if (this.popoverOpen) {
          this.closePopover();
        } else {
          this.openPopover();
        }
      });
      this.titleBtn?.addEventListener('dblclick', event => {
        event?.preventDefault?.();
        this.startRename();
      });
    }
    this.renameBtn?.addEventListener('click', () => this.startRename());

    this.renameInput?.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault?.();
        this.commitRename();
      } else if (event.key === 'Escape') {
        event.preventDefault?.();
        event.stopPropagation?.();
        this.cancelRename();
      }
    });

    this.renameInput?.addEventListener('blur', () => {
      if (!this.renaming || this.cancellingRename) return;
      const trimmed = String(this.renameInput.value ?? '').replace(/[\r\n]+/g, ' ').trim();
      const prev = this.sessionName || '';
      if (trimmed && trimmed !== prev) {
        this.commitRename();
      } else {
        this.cancelRename();
      }
    });

    if (this.doc && typeof this.doc.addEventListener === 'function') {
      this.doc.addEventListener('pointerdown', event => {
        if (!this.popoverOpen) return;
        if (!this.root.contains?.(event?.target)) {
          this.closePopover();
          return;
        }
        if (this.confirmingDeleteKey !== null && !event?.target?.closest?.('[data-action="delete"]')) {
          this.confirmingDeleteKey = null;
          this._renderList();
        }
      });
    }
  }

  getDisplayTitle() {
    if (this.sessionName) return this.sessionName;
    if (this.fallbackPreview) return this.fallbackPreview;
    return DEFAULT_TITLE;
  }

  _renderTitle() {
    if (!this.titleBtn) return;
    const label = this.getDisplayTitle();
    if (this.titleTextEl) {
      this.titleTextEl.textContent = label;
    } else {
      this.titleBtn.textContent = label;
    }
    const hint = this.historyBtn
      ? `${label}（点击重命名会话）`
      : `${label}（点击切换历史会话，双击重命名）`;
    this.titleBtn.setAttribute('title', this.disabled ? label : hint);
  }

  setDisabled(disabled) {
    this.disabled = Boolean(disabled);
    if (this.disabled && this.renaming) {
      this.cancelRename();
    }
    if (this.titleBtn && this.historyBtn) this.titleBtn.disabled = this.disabled;
    if (this.renameBtn) this.renameBtn.disabled = this.disabled;
    if (this.popoverRenameBtn) this.popoverRenameBtn.disabled = this.disabled;
    this._renderTitle();
    this._renderList();
  }

  updateCurrentSession({ sessionId, sessionName, fallbackPreview } = {}) {
    if (sessionId !== undefined) {
      this.sessionId = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;
    }
    if (sessionName !== undefined) {
      this.sessionName = typeof sessionName === 'string' && sessionName.trim() ? sessionName.trim() : null;
    }
    if (fallbackPreview !== undefined) {
      const cleaned = compactPreview(fallbackPreview);
      this.fallbackPreview = cleaned || null;
    }
    this._renderTitle();
  }

  setFallbackPreviewIfEmpty(text) {
    if (this.fallbackPreview) return;
    const cleaned = compactPreview(text);
    if (cleaned) {
      this.fallbackPreview = cleaned;
      this._renderTitle();
    }
  }

  resetForNewSession() {
    if (this.renaming) this.cancelRename();
    this.closePopover();
    this.sessionId = null;
    this.sessionName = null;
    this.fallbackPreview = null;
    this._renderTitle();
  }

  startRename() {
    if (this.disabled || !this.renameInput || this.renaming) return;
    this.closePopover();
    this.renaming = true;
    this.cancellingRename = false;
    if (this.titleBtn) this.titleBtn.hidden = true;
    if (this.renameBtn) this.renameBtn.hidden = true;
    this.renameInput.hidden = false;
    this.renameInput.value = this.sessionName || '';
    this.renameInput.focus?.();
    this.renameInput.select?.();
  }

  cancelRename() {
    if (!this.renaming) return;
    this.cancellingRename = true;
    this.renaming = false;
    if (this.renameInput) this.renameInput.hidden = true;
    if (this.titleBtn) this.titleBtn.hidden = false;
    if (this.renameBtn) this.renameBtn.hidden = false;
    this._renderTitle();
    this.cancellingRename = false;
  }

  commitRename() {
    if (!this.renaming || !this.renameInput) return;
    if (this.disabled) {
      this.cancelRename();
      return;
    }
    const trimmed = String(this.renameInput.value ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!trimmed) {
      this.onInvalidRename?.('会话名称不能为空。');
      this.cancelRename();
      return;
    }
    if (trimmed === (this.sessionName || '')) {
      this.cancelRename();
      return;
    }
    this.cancelRename();
    this.onRenameSession?.(trimmed);
  }

  openPopover() {
    if (!this.popover) return;
    if (this.renaming) this.cancelRename();
    this.popoverOpen = true;
    this.confirmingDeleteKey = null;
    this.popover.hidden = false;
    const trigger = this.historyBtn || this.titleBtn;
    trigger?.setAttribute('aria-expanded', 'true');
    if (trigger) trigger.dataset.open = 'true';
    this.searchQuery = '';
    if (this.searchInput) this.searchInput.value = '';
    this._renderList();
    this.onOpenHistory?.();
  }

  closePopover() {
    if (!this.popover) return;
    this.popoverOpen = false;
    this.confirmingDeleteKey = null;
    this.popover.hidden = true;
    const trigger = this.historyBtn || this.titleBtn;
    trigger?.setAttribute('aria-expanded', 'false');
    if (trigger) trigger.dataset.open = 'false';
  }

  updateSessions(sessions) {
    this.sessions = Array.isArray(sessions) ? sessions : [];
    if (
      this.confirmingDeleteKey !== null &&
      !this.sessions.some(item => item?.key === this.confirmingDeleteKey)
    ) {
      this.confirmingDeleteKey = null;
    }
    this._renderList();
  }

  _renderList() {
    if (!this.listEl || !this.doc) return;
    const doc = this.doc;
    const q = this.searchQuery.trim().toLowerCase();
    const filtered = q
      ? this.sessions.filter(item => {
          const name = String(item?.name ?? '').toLowerCase();
          const preview = String(item?.preview ?? '').toLowerCase();
          const id = String(item?.id ?? '').toLowerCase();
          return name.includes(q) || preview.includes(q) || id.includes(q);
        })
      : this.sessions;

    if (filtered.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'pi-picker-empty';
      empty.textContent = q ? '未找到匹配会话' : '暂无历史会话';
      this.listEl.replaceChildren(empty);
      return;
    }

    const nodes = filtered.map(item => {
      const row = doc.createElement('div');
      row.className = 'pi-session-item';
      row.setAttribute('role', 'option');
      row.tabIndex = this.disabled && !item.isCurrent ? -1 : 0;
      row.dataset.sessionKey = String(item.key ?? '');
      row.dataset.current = item.isCurrent ? 'true' : 'false';
      row.dataset.pinned = item.pinned ? 'true' : 'false';
      row.setAttribute('aria-selected', item.isCurrent ? 'true' : 'false');
      if (this.disabled && !item.isCurrent) {
        row.setAttribute('aria-disabled', 'true');
      }

      const main = doc.createElement('div');
      main.className = 'pi-session-item-main';

      const topRow = doc.createElement('div');
      topRow.className = 'pi-session-item-top';
      if (item.isCurrent) {
        topRow.append(createCheckIcon(doc, 14));
      }
      const label = doc.createElement('span');
      label.className = 'pi-session-item-title';
      const shortId = typeof item.id === 'string' && item.id.length > 8 ? item.id.slice(0, 8) : (item.id || '');
      const titleText =
        (typeof item.name === 'string' && item.name.trim()) ||
        (typeof item.preview === 'string' && item.preview.trim()) ||
        shortId ||
        '未命名会话';
      label.textContent = titleText;
      topRow.append(label);

      const meta = doc.createElement('div');
      meta.className = 'pi-session-item-meta';
      const count = Number.isFinite(item.messageCount) ? item.messageCount : 0;
      const timeText = formatSessionTime(item.updatedAtMs);
      meta.textContent = timeText ? `${count} 条消息 · ${timeText}` : `${count} 条消息`;

      main.append(topRow, meta);

      const actions = doc.createElement('div');
      actions.className = 'pi-session-item-actions';

      const pinBtn = doc.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'pi-session-action-btn pi-session-pin-btn';
      pinBtn.setAttribute('data-action', 'pin');
      pinBtn.dataset.pinned = item.pinned ? 'true' : 'false';
      pinBtn.setAttribute('title', item.pinned ? '取消置顶' : '置顶');
      pinBtn.setAttribute('aria-label', item.pinned ? '取消置顶' : '置顶');
      pinBtn.replaceChildren(createPinIcon(doc, Boolean(item.pinned)));
      pinBtn.disabled = Boolean(this.disabled);
      pinBtn.addEventListener('click', event => {
        event?.stopPropagation?.();
        event?.preventDefault?.();
        if (this.disabled) return;
        if (this.confirmingDeleteKey !== null) {
          this.confirmingDeleteKey = null;
          this._renderList();
        }
        this.onPinSession?.(item.key, !item.pinned);
      });

      const isConfirming = this.confirmingDeleteKey === item.key;
      const deleteBtn = doc.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'pi-session-action-btn pi-session-delete-btn';
      deleteBtn.setAttribute('data-action', 'delete');
      deleteBtn.dataset.confirming = isConfirming ? 'true' : 'false';
      deleteBtn.setAttribute('title', isConfirming ? '确认删除' : '删除');
      deleteBtn.setAttribute('aria-label', isConfirming ? '确认删除' : '删除');
      if (isConfirming) {
        deleteBtn.textContent = '确认删除';
      } else {
        deleteBtn.replaceChildren(createTrashIcon(doc));
      }
      deleteBtn.disabled = Boolean(this.disabled);
      deleteBtn.addEventListener('click', event => {
        event?.stopPropagation?.();
        event?.preventDefault?.();
        if (this.disabled) return;
        if (this.confirmingDeleteKey === item.key) {
          this.confirmingDeleteKey = null;
          this._renderList();
          this.onDeleteSession?.(item.key);
        } else {
          this.confirmingDeleteKey = item.key;
          this._renderList();
        }
      });

      actions.append(pinBtn, deleteBtn);
      row.append(main, actions);

      row.addEventListener('click', () => {
        if (this.confirmingDeleteKey !== null) {
          this.confirmingDeleteKey = null;
          this._renderList();
        }
        if (item.isCurrent) {
          this.closePopover();
          return;
        }
        if (this.disabled) return;
        this.closePopover();
        this.onSelectSession?.(item.key);
      });
      return row;
    });

    this.listEl.replaceChildren(...nodes);
  }
}
