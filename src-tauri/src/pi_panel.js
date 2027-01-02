(() => {
  if (self !== top || location.protocol !== 'https:' ||
      !/(^|\.)figma\.com$/.test(location.hostname) || !/^\/(design|file)\//.test(location.pathname)) return;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STYLE_ID = 'pigma-pi-indicator-style';
  const WIDTH_KEY = 'pigma-pi-width';
  const MIN_WIDTH = 260;
  const MAX_WIDTH = 640;
  const DEFAULT_WIDTH = MAX_WIDTH;
  const BTN_GAP = 8;
  const BTN_DEFAULT_SIZE = 32;
  const HELP_SELECTORS = [
    'button[data-testid="help-widget-button"]',
    'button[aria-label="Help and resources"]',
    'button[aria-label="Help"]',
    '[class*="help_widget"] button',
  ];
  const signal = (action, bounds = []) => {
    window.open(`https://pi-panel.ligma.invalid/${action}${bounds.length ? '?' + bounds.join(',') : ''}`, '_blank', 'noopener');
  };

  const clampWidth = value => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(value)));
  let preferredWidth = DEFAULT_WIDTH;
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(saved) && saved >= MIN_WIDTH && saved <= MAX_WIDTH) {
      preferredWidth = Math.round(saved);
    }
  } catch {}

  const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      @keyframes pigma-pi-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      button[data-pigma-pi-btn] {
        position: fixed;
        z-index: 2147483000;
        width: 32px;
        height: 32px;
        display: grid;
        place-items: center;
        border: 0;
        border-radius: 9999px;
        background: var(--color-bg, #ffffff);
        color: var(--color-text, rgba(0, 0, 0, 0.9));
        box-shadow: var(--elevation-300, 0 2px 7px rgba(0, 0, 0, 0.15), 0 0 0 0.5px rgba(0, 0, 0, 0.08));
        font: 600 16px system-ui;
        cursor: pointer;
        padding: 0;
        user-select: none;
        transition: background-color 120ms ease, box-shadow 120ms ease, color 120ms ease, opacity 150ms ease, transform 150ms ease;
      }
      button[data-pigma-pi-btn][data-pigma-pi-hidden="true"] {
        opacity: 0 !important;
        transform: scale(0.85) !important;
        pointer-events: none !important;
      }
      [data-pigma-pi-hidden-help="true"] {
        opacity: 0 !important;
        transform: scale(0.85) !important;
        pointer-events: none !important;
        transition: opacity 150ms ease, transform 150ms ease !important;
      }
      [data-pigma-pi-restoring-help="true"] {
        transition: opacity 150ms ease, transform 150ms ease !important;
      }
      button[data-pigma-pi-btn]:hover {
        background: var(--color-bg-hover, #f5f5f5);
      }
      button[data-pigma-pi-btn][aria-pressed="true"] {
        color: var(--color-text-brand, #0d99ff);
        box-shadow: 0 0 0 1.5px var(--color-bg-brand, #0d99ff), var(--elevation-300, 0 2px 7px rgba(0, 0, 0, 0.15));
      }
      button[data-pigma-pi-btn] .pigma-pi-glyph {
        line-height: 1;
        position: relative;
        z-index: 1;
        transform: translateY(-0.5px);
      }
      button[data-pigma-pi-btn] .pigma-pi-ring {
        position: absolute;
        inset: 1px;
        width: calc(100% - 2px);
        height: calc(100% - 2px);
        pointer-events: none;
        opacity: 0;
        transition: opacity 160ms ease;
      }
      button[data-pigma-pi-btn][data-pi-running="true"] .pigma-pi-ring {
        opacity: 1;
      }
      button[data-pigma-pi-btn][data-pi-running="true"] .pigma-pi-arc {
        transform-origin: 15px 15px;
        animation: pigma-pi-spin 1.1s linear infinite;
      }
      button[data-pigma-pi-btn] .pigma-pi-dot {
        position: absolute;
        top: 0;
        right: 0;
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: var(--color-bg-danger, #f24822);
        box-shadow: 0 0 0 1.5px var(--color-bg, #ffffff);
        pointer-events: none;
        opacity: 0;
        transform: scale(0.6);
        transition: opacity 140ms ease, transform 140ms ease;
        z-index: 2;
      }
      button[data-pigma-pi-btn][data-pi-unread="true"] .pigma-pi-dot {
        opacity: 1;
        transform: scale(1);
      }
      div[data-pigma-pi-resizer] {
        position: fixed;
        z-index: 2147483000;
        width: 6px;
        cursor: ew-resize;
        display: none;
        touch-action: none;
      }
      div[data-pigma-pi-resizer]::after {
        content: '';
        position: absolute;
        top: 0;
        bottom: 0;
        left: 2px;
        width: 2px;
        background: transparent;
        transition: background-color 120ms ease;
      }
      div[data-pigma-pi-resizer]:hover::after,
      div[data-pigma-pi-resizer][data-dragging="true"]::after {
        background: var(--color-bg-brand, #0d99ff);
      }
      [data-pigma-pi-pick-hud] {
        position: fixed;
        top: 12px;
        transform: translateX(-50%);
        z-index: 2147483001;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 5px 4px 10px;
        border-radius: 16px;
        white-space: nowrap;
        background: var(--color-bg, white);
        color: var(--color-text, #202020);
        box-shadow: var(--elevation-300, 0 2px 12px #0003);
        font: 12px system-ui;
      }
      [data-pigma-pi-pick-hud] button {
        padding: 5px 8px;
        border: 0;
        border-radius: 10px;
        background: transparent;
        color: inherit;
        cursor: pointer;
        font: inherit;
      }
      [data-pigma-pi-pick-hud] button:hover { background: var(--color-bg-hover, #8882); }
      [data-pigma-pi-pick-hud] .pigma-pi-pick-finish { background: #0d79db; color: white; }
      [data-pigma-pi-pick-hud] .pigma-pi-pick-finish:hover { background: #0966bc; }
      .pigma-pi-pick-notice {
        position: absolute;
        top: calc(100% + 4px);
        left: 50%;
        transform: translateX(-50%);
        width: max-content;
        max-width: min(290px, 90vw);
        padding: 5px 8px;
        border-radius: 8px;
        background: inherit;
        box-shadow: inherit;
        white-space: normal;
        pointer-events: none;
      }
      [data-pigma-pi-collapsing="true"] {
        transition: transform 200ms cubic-bezier(0.2, 0, 0, 1),
                    opacity 180ms ease,
                    visibility 200ms linear !important;
        will-change: transform, opacity;
      }
      [data-pigma-pi-collapsed="true"] {
        transform: translateX(100%) !important;
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }
      @media (prefers-reduced-motion: reduce) {
        button[data-pigma-pi-btn][data-pi-running="true"] .pigma-pi-arc {
          animation: none;
        }
        button[data-pigma-pi-btn] .pigma-pi-ring,
        button[data-pigma-pi-btn] .pigma-pi-dot,
        button[data-pigma-pi-btn],
        button[data-pigma-pi-btn][data-pigma-pi-hidden="true"],
        [data-pigma-pi-hidden-help="true"],
        [data-pigma-pi-restoring-help="true"],
        div[data-pigma-pi-resizer]::after,
        [data-pigma-pi-collapsing="true"],
        [data-pigma-pi-collapsed="true"] {
          transition: none !important;
        }
      }
    `;
    (document.head ?? document.documentElement).append(style);
  };

  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('data-pigma-pi-btn', '');
  button.setAttribute('aria-label', 'Pi');
  button.setAttribute('aria-pressed', 'false');
  button.setAttribute('aria-busy', 'false');
  button.dataset.piRunning = 'false';
  button.dataset.piUnread = 'false';
  button.title = 'Pi（Ctrl+`）';

  const glyph = document.createElement('span');
  glyph.className = 'pigma-pi-glyph';
  glyph.textContent = 'π';

  const ring = document.createElementNS(SVG_NS, 'svg');
  ring.setAttribute('class', 'pigma-pi-ring');
  ring.setAttribute('viewBox', '0 0 30 30');
  ring.setAttribute('fill', 'none');
  ring.setAttribute('aria-hidden', 'true');
  const track = document.createElementNS(SVG_NS, 'circle');
  track.setAttribute('cx', '15');
  track.setAttribute('cy', '15');
  track.setAttribute('r', '13.5');
  track.setAttribute('stroke', 'var(--color-bg-brand, #0d99ff)');
  track.setAttribute('stroke-opacity', '0.18');
  track.setAttribute('stroke-width', '1.5');
  const arc = document.createElementNS(SVG_NS, 'circle');
  arc.setAttribute('class', 'pigma-pi-arc');
  arc.setAttribute('cx', '15');
  arc.setAttribute('cy', '15');
  arc.setAttribute('r', '13.5');
  arc.setAttribute('stroke', 'var(--color-bg-brand, #0d99ff)');
  arc.setAttribute('stroke-width', '1.5');
  arc.setAttribute('stroke-linecap', 'round');
  arc.setAttribute('stroke-dasharray', '22 63');
  ring.append(track, arc);

  const dot = document.createElement('span');
  dot.className = 'pigma-pi-dot';
  dot.setAttribute('aria-hidden', 'true');

  button.append(ring, glyph, dot);

  const resizer = document.createElement('div');
  resizer.setAttribute('data-pigma-pi-resizer', '');
  resizer.setAttribute('aria-hidden', 'true');

  const applyIndicator = state => {
    const running = Boolean(state?.running);
    const unread = Boolean(state?.unread);
    button.dataset.piRunning = running ? 'true' : 'false';
    button.dataset.piUnread = unread ? 'true' : 'false';
    button.setAttribute('aria-busy', running ? 'true' : 'false');
    button.title = running ? 'Pi（运行中，Ctrl+`）' : unread ? 'Pi（有未读结果，Ctrl+`）' : 'Pi（Ctrl+`）';
  };
  window.__pigmaPiStatus = applyIndicator;

  let open = false;
  let last = '';
  let frame = 0;
  let watched = [];
  let synced = false;
  let dragging = false;
  let dragAnchorRight = 0;
  let collapsedPanel = null;
  let collapsedByPi = false;
  let coexisting = false;
  let savedPanelStyles = null;
  let panelAnimTimer = 0;
  let hiddenHelpBtn = null;
  let helpAnimTimer = 0;

  const prefersReducedMotion = () => {
    try {
      return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  };

  const clearPanelAnimTimer = () => {
    if (panelAnimTimer) {
      clearTimeout(panelAnimTimer);
      panelAnimTimer = 0;
    }
  };

  const clearHelpAnimTimer = () => {
    if (helpAnimTimer) {
      clearTimeout(helpAnimTimer);
      helpAnimTimer = 0;
    }
  };

  const hideFloatingButtons = helpBtn => {
    clearHelpAnimTimer();
    button.setAttribute('data-pigma-pi-hidden', 'true');
    button.setAttribute('aria-hidden', 'true');
    button.tabIndex = -1;
    if (hiddenHelpBtn && hiddenHelpBtn !== helpBtn) {
      hiddenHelpBtn.removeAttribute('data-pigma-pi-hidden-help');
      hiddenHelpBtn.removeAttribute('data-pigma-pi-restoring-help');
      hiddenHelpBtn = null;
    }
    if (helpBtn && helpBtn.isConnected) {
      hiddenHelpBtn = helpBtn;
      helpBtn.removeAttribute('data-pigma-pi-restoring-help');
      helpBtn.setAttribute('data-pigma-pi-hidden-help', 'true');
    }
  };

  const restoreFloatingButtons = () => {
    clearHelpAnimTimer();
    button.removeAttribute('data-pigma-pi-hidden');
    button.removeAttribute('aria-hidden');
    button.tabIndex = 0;
    const el = hiddenHelpBtn;
    hiddenHelpBtn = null;
    if (!el) return;
    if (!el.isConnected || prefersReducedMotion()) {
      el.removeAttribute('data-pigma-pi-hidden-help');
      el.removeAttribute('data-pigma-pi-restoring-help');
      return;
    }
    el.setAttribute('data-pigma-pi-restoring-help', 'true');
    void el.offsetWidth;
    el.removeAttribute('data-pigma-pi-hidden-help');
    helpAnimTimer = setTimeout(() => {
      helpAnimTimer = 0;
      el.removeAttribute('data-pigma-pi-restoring-help');
    }, 180);
  };

  const capturePanelStyles = el => ({
    transform: el.style.transform,
    opacity: el.style.opacity,
    visibility: el.style.visibility,
    pointerEvents: el.style.pointerEvents,
  });

  const restorePanelStyles = (el, saved) => {
    if (!el || !saved) return;
    el.style.transform = saved.transform;
    el.style.opacity = saved.opacity;
    el.style.visibility = saved.visibility;
    el.style.pointerEvents = saved.pointerEvents;
  };

  const collapseRightPanel = panel => {
    if (!panel || !panel.isConnected) return;
    const rect = panel.getBoundingClientRect();
    if (rect.width <= 0) return;
    clearPanelAnimTimer();
    collapsedPanel = panel;
    collapsedByPi = true;
    coexisting = false;
    savedPanelStyles = capturePanelStyles(panel);
    const reduced = prefersReducedMotion();
    if (!reduced) {
      panel.setAttribute('data-pigma-pi-collapsing', 'true');
      // Force layout so the browser transitions cleanly off-screen
      void panel.offsetWidth;
    }
    panel.setAttribute('data-pigma-pi-collapsed', 'true');
    if (reduced) {
      panel.removeAttribute('data-pigma-pi-collapsing');
      return;
    }
    panelAnimTimer = setTimeout(() => {
      panelAnimTimer = 0;
      if (collapsedPanel === panel && collapsedByPi) {
        panel.removeAttribute('data-pigma-pi-collapsing');
      }
    }, 220);
  };

  const restoreRightPanel = ({ preserveCoexist = false } = {}) => {
    clearPanelAnimTimer();
    const panel = collapsedPanel;
    const saved = savedPanelStyles;
    const shouldRestore = collapsedByPi && panel && panel.isConnected;
    collapsedPanel = null;
    collapsedByPi = false;
    if (!preserveCoexist) coexisting = false;
    savedPanelStyles = null;
    if (!shouldRestore) {
      if (panel) {
        panel.removeAttribute('data-pigma-pi-collapsed');
        panel.removeAttribute('data-pigma-pi-collapsing');
        restorePanelStyles(panel, saved);
      }
      return;
    }
    const reduced = prefersReducedMotion();
    if (reduced) {
      panel.removeAttribute('data-pigma-pi-collapsed');
      panel.removeAttribute('data-pigma-pi-collapsing');
      restorePanelStyles(panel, saved);
      return;
    }
    panel.setAttribute('data-pigma-pi-collapsing', 'true');
    void panel.offsetWidth;
    panel.removeAttribute('data-pigma-pi-collapsed');
    panelAnimTimer = setTimeout(() => {
      panelAnimTimer = 0;
      panel.removeAttribute('data-pigma-pi-collapsing');
      restorePanelStyles(panel, saved);
    }, 220);
  };

  const releaseCollapsedForCoexist = (notify = true) => {
    clearPanelAnimTimer();
    const panel = collapsedPanel;
    const saved = savedPanelStyles;
    if (panel) {
      panel.removeAttribute('data-pigma-pi-collapsed');
      panel.removeAttribute('data-pigma-pi-collapsing');
      restorePanelStyles(panel, saved);
    }
    collapsedPanel = null;
    collapsedByPi = false;
    coexisting = true;
    savedPanelStyles = null;
    if (notify) signal('coexist', [1]);
  };

  const observeSize = new ResizeObserver(() => schedule());

  const visible = node => {
    if (!node || !node.isConnected) return false;
    if (typeof node.checkVisibility === 'function') {
      if (!node.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    }
    const r = node.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const editorReady = () => {
    for (const sel of ['[data-testid="properties-panel"]', '[data-testid="navigation-bar"]', 'canvas']) {
      if (visible(document.querySelector(sel))) return true;
    }
    return false;
  };

  const findHelpButton = () => {
    if (hiddenHelpBtn && hiddenHelpBtn.isConnected && hiddenHelpBtn.hasAttribute('data-pigma-pi-hidden-help')) {
      return hiddenHelpBtn;
    }
    for (const selector of HELP_SELECTORS) {
      for (const el of document.querySelectorAll(selector)) {
        if (el !== button && (el.hasAttribute('data-pigma-pi-hidden-help') || visible(el))) return el;
      }
    }
    let best = null;
    let bestScore = Infinity;
    for (const el of document.querySelectorAll('button')) {
      if (el === button || !visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 24 || r.width > 44 || r.height < 24 || r.height > 44 || Math.abs(r.width - r.height) > 4) continue;
      if (r.right < innerWidth - 48 || r.right > innerWidth + 2 || r.bottom < innerHeight - 48 || r.bottom > innerHeight + 2) continue;
      const score = Math.abs(innerWidth - r.right) + Math.abs(innerHeight - r.bottom);
      if (score < bestScore) {
        best = el;
        bestScore = score;
      }
    }
    return best;
  };

  const findRightPanel = () => {
    const isRightColumn = r =>
      r.width >= 160 && r.width <= innerWidth * 0.45 && r.height >= 140 && r.right >= innerWidth - 16;
    let panel = document.querySelector('[data-testid="properties-panel"]');
    if (!panel || !visible(panel) || !isRightColumn(panel.getBoundingClientRect())) {
      panel = null;
      if (typeof document.elementsFromPoint === 'function') {
        const probeYs = [Math.floor(innerHeight / 2), Math.max(0, Math.floor(innerHeight - 24))];
        for (const probeY of probeYs) {
          const hits = document.elementsFromPoint(Math.max(0, innerWidth - 10), probeY);
          for (const hit of hits) {
            for (let cur = hit; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
              if (!visible(cur)) continue;
              const r = cur.getBoundingClientRect();
              if (isRightColumn(r) && r.height >= innerHeight - 80) {
                panel = cur;
                break;
              }
            }
            if (panel) break;
          }
          if (panel) break;
        }
      }
    }
    if (!panel) return null;
    // Climb to the outermost full-height right sidebar container so no background strip remains
    let node = panel;
    let rect = node.getBoundingClientRect();
    for (let parent = node.parentElement; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
      const next = parent.getBoundingClientRect();
      if (
        next.width > innerWidth * 0.45 ||
        next.right < innerWidth - 16 ||
        next.left < rect.left - 24 ||
        next.left > rect.left + 8 ||
        next.height < rect.height - 2
      ) {
        break;
      }
      node = parent;
      rect = next;
    }
    return node;
  };

  const leftSidebarRight = () => {
    let right = 0;
    for (const sel of ['[data-testid="navigation-bar"]', '[data-testid="left-panel-body"]']) {
      const el = document.querySelector(sel);
      if (!el || !visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left <= 160 && r.right <= innerWidth * 0.5) {
        right = Math.max(right, Math.ceil(r.right));
      }
    }
    return right;
  };

  const setStyle = (el, prop, value) => {
    if (el.style[prop] !== value) el.style[prop] = value;
  };

  const positionButton = helpBtn => {
    let size = BTN_DEFAULT_SIZE;
    let left = Math.max(8, Math.round(innerWidth - 16 - size));
    let top = Math.max(8, Math.round(innerHeight - 16 - size));
    if (helpBtn) {
      const hr = helpBtn.getBoundingClientRect();
      size = Math.round(Math.min(Math.max(hr.height, 28), 40));
      left = Math.max(8, Math.round(hr.left - size - BTN_GAP));
      top = Math.max(8, Math.round(hr.top + (hr.height - size) / 2));
    }
    setStyle(button, 'width', `${size}px`);
    setStyle(button, 'height', `${size}px`);
    setStyle(button, 'left', `${left}px`);
    setStyle(button, 'top', `${top}px`);
    return { left, top, right: left + size, bottom: top + size, width: size, height: size };
  };

  let pick = null;
  const syncResizer = bounds => {
    if (pick && bounds) {
      const left = leftSidebarRight();
      const available = Math.max(0, bounds[0] - left);
      const canvasRight = pick.collapsed ? dragAnchorRight : bounds[0];
      setStyle(pick.hud, 'left', `${Math.max(135, Math.min(innerWidth - 135, (left + canvasRight) / 2))}px`);
      if (available !== pick.available) {
        pick.available = available;
        signal('pick_layout', [pick.id, available]);
      }
    }
    if (!open || !bounds || pick?.collapsed) {
      setStyle(resizer, 'display', 'none');
      return;
    }
    const [x, y, , h] = bounds;
    setStyle(resizer, 'display', 'block');
    setStyle(resizer, 'left', `${Math.max(0, x - 3)}px`);
    setStyle(resizer, 'top', `${y}px`);
    setStyle(resizer, 'height', `${h}px`);
  };

  const detach = ({ preserveCoexist = true } = {}) => {
    if (!open) return;
    open = false;
    last = '';
    dragging = false;
    resizer.dataset.dragging = 'false';
    syncResizer(null);
    observeSize.disconnect();
    watched = [];
    button.setAttribute('aria-pressed', 'false');
    restoreFloatingButtons();
    restoreRightPanel({ preserveCoexist });
  };

  const stop = () => {
    if (!open) return;
    detach({ preserveCoexist: false });
    signal('hide');
  };

  const watchNodes = nodes => {
    const next = nodes.filter(Boolean);
    if (next.length === watched.length && next.every((n, i) => n === watched[i])) return;
    observeSize.disconnect();
    watched = next;
    for (const node of watched) observeSize.observe(node);
  };

  const measure = (rightPanel, _btnRect, ignoreRightPanel = false) => {
    const hasRightPanel = Boolean(rightPanel) && !ignoreRightPanel;
    const rpRect = hasRightPanel ? rightPanel.getBoundingClientRect() : null;
    const anchorRight = hasRightPanel ? Math.floor(rpRect.left) : Math.floor(innerWidth);
    const y = 0;
    const leftBound = leftSidebarRight();
    const maxWidth = Math.min(MAX_WIDTH, Math.floor(innerWidth * 0.6), Math.max(200, anchorRight - leftBound));
    const width = Math.max(200, Math.min(preferredWidth, maxWidth));
    const x = Math.max(0, anchorRight - width);
    const bottom = Math.floor(innerHeight);
    const height = bottom - y;
    if (width < 200 || width > 640 || height < 140 || x + width > innerWidth) return null;
    dragAnchorRight = anchorRight;
    return [x, y, width, height];
  };

  const update = () => {
    frame = 0;
    const helpBtn = findHelpButton();
    if (!helpBtn && !editorReady()) {
      button.remove();
      resizer.remove();
      stop();
      return;
    }
    ensureStyle();
    if (document.body && button.parentElement !== document.body) {
      document.body.append(button);
      if (!synced) {
        synced = true;
        signal('status');
      }
    }
    if (document.body && resizer.parentElement !== document.body) {
      document.body.append(resizer);
    }
    const btnRect = positionButton(helpBtn);
    const rightPanel = findRightPanel();
    watchNodes([helpBtn, rightPanel]);
    if (!open) {
      syncResizer(null);
      return;
    }
    if (helpBtn && !helpBtn.hasAttribute('data-pigma-pi-hidden-help')) {
      hideFloatingButtons(helpBtn);
    }
    // Allow coexistence if the user manually reopens the Properties Panel while Pi is open
    if (collapsedByPi && !coexisting) {
      if (rightPanel && (rightPanel !== collapsedPanel || !rightPanel.hasAttribute('data-pigma-pi-collapsed'))) {
        releaseCollapsedForCoexist();
      }
    }
    const effectiveRightPanel = collapsedByPi ? null : rightPanel;
    const bounds = measure(effectiveRightPanel, btnRect, collapsedByPi);
    if (!bounds) {
      stop();
      return;
    }
    syncResizer(bounds);
    if (bounds.join(',') !== last) {
      last = bounds.join(',');
      signal('place', bounds);
    }
  };

  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  const openPanel = (action = 'open', { preserveCoexist = false } = {}) => {
    const helpBtn = findHelpButton();
    if (!helpBtn && !editorReady()) return false;
    ensureStyle();
    if (document.body && button.parentElement !== document.body) document.body.append(button);
    if (document.body && resizer.parentElement !== document.body) document.body.append(resizer);
    const btnRect = positionButton(helpBtn);
    const rightPanel = findRightPanel();
    const shouldCollapse = Boolean(rightPanel) && !(preserveCoexist && coexisting);
    const bounds = measure(shouldCollapse ? null : rightPanel, btnRect, shouldCollapse);
    if (!bounds) return false;
    open = true;
    last = bounds.join(',');
    button.setAttribute('aria-pressed', 'true');
    hideFloatingButtons(helpBtn);
    if (shouldCollapse) {
      collapseRightPanel(rightPanel);
    } else if (!preserveCoexist) {
      coexisting = false;
    }
    watchNodes([helpBtn, rightPanel]);
    syncResizer(bounds);
    signal(action, bounds);
    return true;
  };

  const toggle = () => {
    if (open) {
      stop();
      return;
    }
    openPanel('open', { preserveCoexist: false });
  };

  const openSelection = () => {
    openPanel('open_selection', { preserveCoexist: open });
  };

  const stopPick = id => {
    if (!pick || pick.id !== id) return;
    const { hud, api, capture } = pick;
    pick = null;
    api?.off?.('selectionchange', capture);
    api?.off?.('currentpagechange', capture);
    hud.remove();
    schedule();
  };

  const startPick = (id, fileKey) => {
    if (!open || document.hidden || location.pathname.split('/')[2] !== fileKey || !window.__ligmaMcp) {
      signal('pick_cancel', [id]);
      return;
    }
    if (pick) stopPick(pick.id);
    const hud = document.createElement('div');
    hud.setAttribute('data-pigma-pi-pick-hud', '');
    hud.setAttribute('role', 'group');
    hud.setAttribute('aria-label', '从画布选择');
    const label = document.createElement('span');
    label.textContent = '正在从画布选择（已选 0 项）';
    const makeAction = (text, action) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = text;
      btn.addEventListener('click', () => signal(action, [id]));
      return btn;
    };
    const finish = makeAction('✓ 完成选择', 'pick_finish');
    finish.className = 'pigma-pi-pick-finish';
    const notice = document.createElement('span');
    notice.className = 'pigma-pi-pick-notice';
    notice.setAttribute('role', 'status');
    notice.hidden = true;
    notice.textContent = '已锁定前 30 个图层，如需整体处理请直接选外层父画框';
    hud.append(label, finish, makeAction('取消', 'pick_cancel'), notice);
    const api = window.figma;
    const samples = [];
    let seen = '';
    const capture = () => {
      if (document.hidden || location.pathname.split('/')[2] !== fileKey) return false;
      let enrich;
      const raw = window.__ligmaMcp?.selection(fileKey, callback => { enrich = callback; });
      if (!raw) return false;
      if (raw === seen) return true;
      const snapshot = JSON.parse(raw);
      if (snapshot.status !== 'ok') return false;
      seen = raw;
      // Keep the final native selection of each page visit, in visit order
      if (samples.at(-1)?.snapshot.pageId === snapshot.pageId) samples.pop();
      const sample = { snapshot, pending: Boolean(enrich), deadline: Date.now() + 5000 };
      samples.push(sample);
      enrich?.().then(value => {
        sample.snapshot = value;
        sample.pending = false;
      });
      return true;
    };
    if (!capture()) {
      signal('pick_cancel', [id]);
      return;
    }
    pick = { id, hud, label, notice, api, capture, samples, collapsed: false };
    api?.on?.('selectionchange', capture);
    api?.on?.('currentpagechange', capture);
    document.body.append(hud);
    schedule();
  };

  window.__pigmaPiPickStart = startPick;
  window.__pigmaPiPickStop = stopPick;
  window.__pigmaPiPickRead = id => {
    if (!pick || pick.id !== id || !pick.capture()) return null;
    const now = Date.now();
    if (pick.samples.some(sample => sample.pending && sample.deadline <= now)) return null;
    if (pick.samples.some(sample => sample.pending)) return 'pending';
    return JSON.stringify(pick.samples.splice(0).map(sample => sample.snapshot));
  };
  window.__pigmaPiPickLayout = (id, collapsed) => {
    if (pick?.id !== id) return;
    pick.collapsed = collapsed;
    schedule();
  };
  window.__pigmaPiPickCount = (id, count, limited) => {
    if (pick?.id !== id) return;
    const text = `正在从画布选择（已选 ${count} 项）`;
    if (pick.label.textContent !== text) pick.label.textContent = text;
    if (pick.notice.hidden === limited) pick.notice.hidden = !limited;
  };

  const restore = (opts = {}) => {
    const wantCoexist = typeof opts?.coexist === 'boolean' ? opts.coexist : coexisting;
    if (open) {
      schedule();
      return true;
    }
    coexisting = wantCoexist;
    return openPanel('restore', { preserveCoexist: wantCoexist });
  };

  const toggleProperties = () => {
    if (!open) return false;
    const helpBtn = findHelpButton();
    const btnRect = positionButton(helpBtn);
    if (collapsedByPi) {
      releaseCollapsedForCoexist(true);
      const rightPanel = findRightPanel();
      watchNodes([helpBtn, rightPanel]);
      const bounds = measure(rightPanel, btnRect, false);
      if (bounds) {
        syncResizer(bounds);
        if (bounds.join(',') !== last) {
          last = bounds.join(',');
          signal('place', bounds);
        }
      }
      return true;
    }
    const rightPanel = findRightPanel();
    if (rightPanel) {
      collapseRightPanel(rightPanel);
    } else {
      coexisting = false;
    }
    signal('coexist', [0]);
    watchNodes([helpBtn, rightPanel]);
    const bounds = measure(null, btnRect, true);
    if (bounds) {
      syncResizer(bounds);
      if (bounds.join(',') !== last) {
        last = bounds.join(',');
        signal('place', bounds);
      }
    }
    return true;
  };

  window.__pigmaPiToggle = toggle;
  window.__pigmaPiHide = stop;
  window.__pigmaPiRestore = restore;
  window.__pigmaPiToggleProperties = toggleProperties;
  window.__pigmaPiState = () => ({ open, collapsedByPi, coexisting });

  button.addEventListener('click', event => {
    if (!event.isTrusted) return;
    toggle();
  });

  document.addEventListener('keydown', event => {
    if (!event.ctrlKey || event.altKey || event.metaKey) return;
    const isBackquote = event.code === 'Backquote' || event.key === '`' || event.key === '~';
    if (pick && (isBackquote && event.shiftKey || event.key === 'Enter' && !event.shiftKey)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) signal('pick_finish', [pick.id]);
      return;
    }
    if (event.repeat || !isBackquote) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.shiftKey) {
      openSelection();
    } else {
      toggle();
    }
  }, true);

  resizer.addEventListener('pointerdown', event => {
    if (!open || event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    resizer.dataset.dragging = 'true';
    resizer.setPointerCapture?.(event.pointerId);
  });

  resizer.addEventListener('pointermove', event => {
    if (!dragging || !open) return;
    const nextWidth = clampWidth(dragAnchorRight - event.clientX);
    if (nextWidth === preferredWidth) return;
    preferredWidth = nextWidth;
    const helpBtn = findHelpButton();
    const btnRect = positionButton(helpBtn);
    const bounds = measure(collapsedByPi ? null : findRightPanel(), btnRect, collapsedByPi);
    if (!bounds) return;
    syncResizer(bounds);
    if (bounds.join(',') !== last) {
      last = bounds.join(',');
      signal('place', bounds);
    }
  });

  const endDrag = event => {
    if (!dragging) return;
    dragging = false;
    resizer.dataset.dragging = 'false';
    if (event?.pointerId != null) {
      try { resizer.releasePointerCapture?.(event.pointerId); } catch {}
    }
    try { localStorage.setItem(WIDTH_KEY, String(preferredWidth)); } catch {}
  };
  resizer.addEventListener('pointerup', endDrag);
  resizer.addEventListener('pointercancel', endDrag);
  resizer.addEventListener('dblclick', event => {
    if (!open) return;
    event.preventDefault?.();
    dragging = false;
    resizer.dataset.dragging = 'false';
    preferredWidth = DEFAULT_WIDTH;
    try { localStorage.setItem(WIDTH_KEY, String(preferredWidth)); } catch {}
    const helpBtn = findHelpButton();
    const btnRect = positionButton(helpBtn);
    const bounds = measure(collapsedByPi ? null : findRightPanel(), btnRect, collapsedByPi);
    if (!bounds) return;
    syncResizer(bounds);
    if (bounds.join(',') !== last) {
      last = bounds.join(',');
      signal('place', bounds);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (pick) stopPick(pick.id);
      detach({ preserveCoexist: true });
    } else {
      signal('status');
    }
  });
  window.addEventListener('resize', schedule);
  new MutationObserver(records => {
    for (const r of records) {
      if (r.target === button || r.target === resizer || button.contains(r.target)) continue;
      schedule();
      return;
    }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  schedule();
})();
