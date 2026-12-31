(() => {
  if (self !== top || location.protocol !== 'https:' ||
      !/(^|\.)figma\.com$/.test(location.hostname) || !/^\/(design|file)\//.test(location.pathname)) return;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STYLE_ID = 'pigma-pi-indicator-style';
  const WIDTH_KEY = 'pigma-pi-width';
  const DEFAULT_WIDTH = 360;
  const MIN_WIDTH = 260;
  const MAX_WIDTH = 580;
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
        transition: background-color 120ms ease, box-shadow 120ms ease, color 120ms ease;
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
      [data-pigma-pi-collapsing="true"] {
        transition: width 200ms cubic-bezier(0.2, 0, 0, 1),
                    min-width 200ms cubic-bezier(0.2, 0, 0, 1),
                    max-width 200ms cubic-bezier(0.2, 0, 0, 1),
                    opacity 180ms ease !important;
        overflow: hidden !important;
      }
      [data-pigma-pi-collapsed="true"] {
        width: 0 !important;
        min-width: 0 !important;
        max-width: 0 !important;
        opacity: 0 !important;
        overflow: hidden !important;
        pointer-events: none !important;
      }
      @media (prefers-reduced-motion: reduce) {
        button[data-pigma-pi-btn][data-pi-running="true"] .pigma-pi-arc {
          animation: none;
        }
        button[data-pigma-pi-btn] .pigma-pi-ring,
        button[data-pigma-pi-btn] .pigma-pi-dot,
        button[data-pigma-pi-btn],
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
  let collapsedWidth = 0;
  let savedPanelStyles = null;
  let panelAnimTimer = 0;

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

  const capturePanelStyles = el => ({
    width: el.style.width,
    minWidth: el.style.minWidth,
    maxWidth: el.style.maxWidth,
    opacity: el.style.opacity,
    overflow: el.style.overflow,
    pointerEvents: el.style.pointerEvents,
  });

  const restorePanelStyles = (el, saved) => {
    if (!el || !saved) return;
    el.style.width = saved.width;
    el.style.minWidth = saved.minWidth;
    el.style.maxWidth = saved.maxWidth;
    el.style.opacity = saved.opacity;
    el.style.overflow = saved.overflow;
    el.style.pointerEvents = saved.pointerEvents;
  };

  const collapseRightPanel = panel => {
    if (!panel || !panel.isConnected) return;
    const rect = panel.getBoundingClientRect();
    const width = Math.max(0, Math.round(rect.width));
    if (width <= 0) return;
    clearPanelAnimTimer();
    collapsedPanel = panel;
    collapsedByPi = true;
    coexisting = false;
    collapsedWidth = width;
    savedPanelStyles = capturePanelStyles(panel);
    const reduced = prefersReducedMotion();
    if (!reduced) {
      panel.setAttribute('data-pigma-pi-collapsing', 'true');
      panel.style.width = `${width}px`;
      panel.style.minWidth = `${width}px`;
      panel.style.maxWidth = `${width}px`;
      panel.style.opacity = '1';
      // Force layout so the browser transitions from the current width to 0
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

  const restoreRightPanel = () => {
    clearPanelAnimTimer();
    const panel = collapsedPanel;
    const saved = savedPanelStyles;
    const width = collapsedWidth;
    const shouldRestore = collapsedByPi && panel && panel.isConnected;
    collapsedPanel = null;
    collapsedByPi = false;
    coexisting = false;
    collapsedWidth = 0;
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
    panel.removeAttribute('data-pigma-pi-collapsed');
    if (reduced) {
      panel.removeAttribute('data-pigma-pi-collapsing');
      restorePanelStyles(panel, saved);
      return;
    }
    panel.setAttribute('data-pigma-pi-collapsing', 'true');
    panel.style.width = `${width}px`;
    panel.style.minWidth = `${width}px`;
    panel.style.maxWidth = `${width}px`;
    panel.style.opacity = '1';
    panelAnimTimer = setTimeout(() => {
      panelAnimTimer = 0;
      panel.removeAttribute('data-pigma-pi-collapsing');
      restorePanelStyles(panel, saved);
    }, 220);
  };

  const releaseCollapsedForCoexist = () => {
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
    collapsedWidth = 0;
    savedPanelStyles = null;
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
    for (const selector of HELP_SELECTORS) {
      for (const el of document.querySelectorAll(selector)) {
        if (el !== button && visible(el)) return el;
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
      r.width >= 160 && r.width <= innerWidth * 0.45 && r.height >= 140 && r.right >= innerWidth - 8;
    let panel = document.querySelector('[data-testid="properties-panel"]');
    if (!panel || !visible(panel) || !isRightColumn(panel.getBoundingClientRect())) {
      panel = null;
      if (typeof document.elementsFromPoint === 'function') {
        const hits = document.elementsFromPoint(Math.max(0, innerWidth - 10), Math.floor(innerHeight / 2));
        for (const hit of hits) {
          for (let cur = hit; cur && cur !== document.body; cur = cur.parentElement) {
            if (!visible(cur)) continue;
            const r = cur.getBoundingClientRect();
            if (isRightColumn(r) && r.height >= innerHeight - 80) {
              panel = cur;
              break;
            }
          }
          if (panel) break;
        }
      }
    }
    if (!panel) return null;
    let node = panel;
    let rect = node.getBoundingClientRect();
    for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const next = parent.getBoundingClientRect();
      if (Math.abs(next.left - rect.left) > 2 || next.right < innerWidth - 8 || next.width > innerWidth * 0.45) break;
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

  const syncResizer = bounds => {
    if (!open || !bounds) {
      setStyle(resizer, 'display', 'none');
      return;
    }
    const [x, y, , h] = bounds;
    setStyle(resizer, 'display', 'block');
    setStyle(resizer, 'left', `${Math.max(0, x - 3)}px`);
    setStyle(resizer, 'top', `${y}px`);
    setStyle(resizer, 'height', `${h}px`);
  };

  const stop = () => {
    if (!open) return;
    open = false;
    last = '';
    dragging = false;
    resizer.dataset.dragging = 'false';
    syncResizer(null);
    observeSize.disconnect();
    watched = [];
    button.setAttribute('aria-pressed', 'false');
    restoreRightPanel();
    signal('hide');
  };

  const watchNodes = nodes => {
    const next = nodes.filter(Boolean);
    if (next.length === watched.length && next.every((n, i) => n === watched[i])) return;
    observeSize.disconnect();
    watched = next;
    for (const node of watched) observeSize.observe(node);
  };

  const measure = (rightPanel, btnRect, ignoreRightPanel = false) => {
    const hasRightPanel = Boolean(rightPanel) && !ignoreRightPanel;
    const rpRect = hasRightPanel ? rightPanel.getBoundingClientRect() : null;
    const anchorRight = hasRightPanel ? Math.floor(rpRect.left) : Math.floor(innerWidth);
    const y = 0;
    const leftBound = leftSidebarRight();
    const maxWidth = Math.min(MAX_WIDTH, Math.floor(innerWidth * 0.6), Math.max(200, anchorRight - leftBound));
    const width = Math.max(200, Math.min(preferredWidth, maxWidth));
    const x = Math.max(0, anchorRight - width);
    let bottom = Math.floor(innerHeight);
    if (btnRect && btnRect.left < anchorRight && btnRect.right > x) {
      bottom = Math.min(bottom, Math.floor(btnRect.top) - BTN_GAP);
    }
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

  const toggle = () => {
    if (open) {
      stop();
      return;
    }
    const helpBtn = findHelpButton();
    if (!helpBtn && !editorReady()) return;
    ensureStyle();
    if (document.body && button.parentElement !== document.body) document.body.append(button);
    if (document.body && resizer.parentElement !== document.body) document.body.append(resizer);
    const btnRect = positionButton(helpBtn);
    const rightPanel = findRightPanel();
    const bounds = measure(rightPanel, btnRect, Boolean(rightPanel));
    if (!bounds) return;
    open = true;
    last = bounds.join(',');
    button.setAttribute('aria-pressed', 'true');
    if (rightPanel) collapseRightPanel(rightPanel);
    watchNodes([helpBtn, rightPanel]);
    syncResizer(bounds);
    signal('open', bounds);
  };
  window.__pigmaPiToggle = toggle;
  window.__pigmaPiHide = stop;
  window.__pigmaPiState = () => ({ open, collapsedByPi, coexisting });

  button.addEventListener('click', event => {
    if (!event.isTrusted) return;
    toggle();
  });

  document.addEventListener('keydown', event => {
    if (event.repeat || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
    if (event.code !== 'Backquote' && event.key !== '`') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    toggle();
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

  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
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
