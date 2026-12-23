(() => {
  if (self !== top || location.protocol !== 'https:' ||
      !/(^|\.)figma\.com$/.test(location.hostname) || !/^\/(design|file)\//.test(location.pathname)) return;
  const railSelector = '[data-testid="navigation-bar"]';
  const maxPanelTop = 160;
  const railGap = 8;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STYLE_ID = 'pigma-pi-indicator-style';
  const signal = (action, bounds = []) => {
    window.open(`https://pi-panel.ligma.invalid/${action}${bounds.length ? '?' + bounds.join(',') : ''}`, '_blank', 'noopener');
  };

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
        position: relative;
        width: 32px;
        height: 32px;
        flex: none;
        margin: auto auto 4px;
        display: grid;
        place-items: center;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--color-text, currentColor);
        font: 600 17px system-ui;
        cursor: pointer;
        padding: 0;
      }
      button[data-pigma-pi-btn] .pigma-pi-glyph {
        line-height: 1;
        position: relative;
        z-index: 1;
      }
      button[data-pigma-pi-btn] .pigma-pi-ring {
        position: absolute;
        inset: 2px;
        width: 28px;
        height: 28px;
        pointer-events: none;
        opacity: 0;
        transition: opacity 160ms ease;
      }
      button[data-pigma-pi-btn][data-pi-running="true"] .pigma-pi-ring {
        opacity: 1;
      }
      button[data-pigma-pi-btn][data-pi-running="true"] .pigma-pi-arc {
        transform-origin: 14px 14px;
        animation: pigma-pi-spin 1.1s linear infinite;
      }
      button[data-pigma-pi-btn] .pigma-pi-dot {
        position: absolute;
        top: 4px;
        right: 4px;
        width: 6px;
        height: 6px;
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
      @media (prefers-reduced-motion: reduce) {
        button[data-pigma-pi-btn][data-pi-running="true"] .pigma-pi-arc {
          animation: none;
        }
        button[data-pigma-pi-btn] .pigma-pi-ring,
        button[data-pigma-pi-btn] .pigma-pi-dot {
          transition: none;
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
  button.title = 'Pi';

  const glyph = document.createElement('span');
  glyph.className = 'pigma-pi-glyph';
  glyph.textContent = 'π';

  const ring = document.createElementNS(SVG_NS, 'svg');
  ring.setAttribute('class', 'pigma-pi-ring');
  ring.setAttribute('viewBox', '0 0 28 28');
  ring.setAttribute('fill', 'none');
  ring.setAttribute('aria-hidden', 'true');
  const track = document.createElementNS(SVG_NS, 'circle');
  track.setAttribute('cx', '14');
  track.setAttribute('cy', '14');
  track.setAttribute('r', '12');
  track.setAttribute('stroke', 'var(--color-bg-brand, #0d99ff)');
  track.setAttribute('stroke-opacity', '0.18');
  track.setAttribute('stroke-width', '1.5');
  const arc = document.createElementNS(SVG_NS, 'circle');
  arc.setAttribute('class', 'pigma-pi-arc');
  arc.setAttribute('cx', '14');
  arc.setAttribute('cy', '14');
  arc.setAttribute('r', '12');
  arc.setAttribute('stroke', 'var(--color-bg-brand, #0d99ff)');
  arc.setAttribute('stroke-width', '1.5');
  arc.setAttribute('stroke-linecap', 'round');
  arc.setAttribute('stroke-dasharray', '20 56');
  ring.append(track, arc);

  const dot = document.createElement('span');
  dot.className = 'pigma-pi-dot';
  dot.setAttribute('aria-hidden', 'true');

  button.append(ring, glyph, dot);

  const applyIndicator = state => {
    const running = Boolean(state?.running);
    const unread = Boolean(state?.unread);
    button.dataset.piRunning = running ? 'true' : 'false';
    button.dataset.piUnread = unread ? 'true' : 'false';
    button.setAttribute('aria-busy', running ? 'true' : 'false');
    button.title = running ? 'Pi（运行中）' : unread ? 'Pi（有未读结果）' : 'Pi';
  };
  window.__pigmaPiStatus = applyIndicator;

  let open = false;
  let last = '';
  let frame = 0;
  let watched = [];
  let synced = false;
  const observeSize = new ResizeObserver(() => schedule());
  const stop = () => {
    if (!open) return;
    open = false;
    last = '';
    observeSize.disconnect();
    watched = [];
    button.setAttribute('aria-pressed', 'false');
    button.style.background = 'transparent';
    signal('hide');
  };
  const visible = node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const fileRegion = (body, nav) => {
    let node = body;
    let rect = node.getBoundingClientRect();
    if (Math.abs(rect.left - nav.right) > railGap || rect.width < 180 || rect.width > 580 || rect.height < 140) return;
    // Include the File sidebar header if it stays within the same edges
    for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const next = parent.getBoundingClientRect();
      if (Math.abs(next.left - rect.left) > 1 || Math.abs(next.right - rect.right) > 1 ||
          next.top < nav.top - 1 || next.bottom > nav.bottom + 1) break;
      node = parent;
      rect = next;
    }
    return node;
  };
  const boundedRect = (rect, nav) => {
    // Round inwards; never cover the rail or cross the measured right edge
    const x = Math.ceil(Math.max(rect.left, nav.right));
    const y = Math.ceil(Math.max(0, rect.top));
    const width = Math.floor(rect.right) - x;
    const height = Math.floor(Math.min(rect.bottom, nav.bottom, innerHeight)) - y;
    if (x < 20 || x > 128 || y > maxPanelTop || width < 180 || width > 580 || height < 140 || x + width > innerWidth / 2) return;
    return [x, y, width, height];
  };
  const adjacentRegion = (rail, nav, knownThread) => {
    const bottom = Math.min(nav.bottom, innerHeight);
    // Start just below the lowest allowed header and just beyond the allowed rail gap
    const top = maxPanelTop + 1;
    const nearX = nav.right + railGap + 2;
    if (nearX < 0 || nearX >= innerWidth / 2 || bottom <= top + 2) return;
    const rows = [top, (top + bottom) / 2, bottom - 2];
    const hitsAt = (x, y) => document.elementsFromPoint(x, y).filter(visible);
    const nearRail = rows.map(y => hitsAt(nearX, y));
    if (nearRail.some(stack => !stack.length)) return;
    const frames = new Map();
    const columnBounds = node => {
      if (frames.has(node)) return frames.get(node);
      const r = node.getBoundingClientRect();
      const bounds = !node.contains(rail) && r.left >= nav.right - 1 && r.left <= nav.right + railGap &&
        r.top >= nav.top - 1 && Math.abs(r.bottom - bottom) <= 1 && visible(node) && boundedRect(r, nav);
      frames.set(node, bounds);
      return bounds;
    };
    let region = knownThread;
    let bounds = region && columnBounds(region);
    if (!region) {
      for (let node = nearRail[0][0]; node && node !== document.body; node = node.parentElement) {
        const next = columnBounds(node);
        if (!next || nearRail.some(([hit]) => !node.contains(hit))) continue;
        // Prefer the tightest frame; wider ancestors or conflicting edges are ambiguous
        if (bounds && (next[0] !== bounds[0] || next[2] !== bounds[2])) return;
        region ??= node;
        bounds ??= next;
      }
    }
    if (!region || !bounds) return;
    const [x, , width] = bounds;
    let rightInset = 0;
    if (knownThread) {
      // The live editor's native resize target covers a few pixels of the thread edge
      // Keep it interactive; only this recognized target can clip the rightmost strip
      for (const y of rows) {
        let inset = 0;
        for (; inset < 8; inset++) {
          const [hit] = hitsAt(x + width - 1 - inset, y);
          if (hit && region.contains(hit)) break;
          if (hit?.getAttribute('data-testid') !== 'leftPanelContainer.resizablePanel') return;
        }
        if (inset === 8) return;
        rightInset = Math.max(rightInset, inset);
      }
    }
    const stacks = [...nearRail, ...rows.flatMap(y => [hitsAt(x + width / 2, y), hitsAt(x + width - 1 - rightInset, y)])];
    for (const [hit, ...behind] of stacks) {
      if (!hit || !region.contains(hit)) return;
      // Reject another bounded region even when it is behind the visible one
      for (let node of behind) {
        while (node && !region.contains(node) && !node.contains(region)) {
          if (columnBounds(node)) return;
          node = node.parentElement;
        }
      }
    }
    return { node: region, rightInset };
  };
  const measure = rail => {
    if (!rail || !visible(rail)) return;
    const nav = rail.getBoundingClientRect();
    if (nav.width <= 0 || nav.height < 140) return;
    const body = document.querySelector('[data-testid="left-panel-body"]');
    const threads = body && visible(body) ? [] : [...document.querySelectorAll('[data-testid="assistant-thread-view"]')].filter(visible);
    if (threads.length > 1) return;
    const [thread] = threads;
    const measured = body && visible(body) ? { node: fileRegion(body, nav), rightInset: 0 } : adjacentRegion(rail, nav, thread);
    if (!measured?.node) return;
    const { node, rightInset } = measured;
    const rect = node.getBoundingClientRect();
    let bounds = boundedRect(rect, nav);
    if (!bounds) return;
    let header;
    if (thread) {
      // The real Agents editor has a 1px decorative wrapper around its thread
      // Pair that measured thread with its own toolbar, not the file/plan heading above it
      const matches = [...document.querySelectorAll('[data-testid="canvas-action-panel-header"]')].filter(el => {
        if (!visible(el)) return false;
        const r = el.getBoundingClientRect();
        return Math.abs(r.left - rect.left) <= 1 && Math.abs(r.right - rect.right) <= 1 &&
          Math.abs(r.bottom - rect.top) <= 1 && r.height > 0 && r.top >= nav.top - 1 &&
          el.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2));
      });
      if (matches.length !== 1) return;
      [header] = matches;
      const r = header.getBoundingClientRect();
      bounds = boundedRect({ left: Math.max(rect.left, r.left), right: Math.min(rect.right - rightInset, r.right),
        top: r.top, bottom: rect.bottom }, nav);
      if (!bounds) return;
    }
    if (watched[0] !== rail || watched[1] !== node || watched[2] !== header) {
      observeSize.disconnect();
      watched = [rail, node, header];
      observeSize.observe(rail);
      observeSize.observe(node);
      if (header) observeSize.observe(header);
    }
    return bounds;
  };
  const update = () => {
    frame = 0;
    const rails = [...document.querySelectorAll(railSelector)].filter(visible);
    if (rails.length !== 1) {
      button.remove();
      stop();
      return;
    }
    ensureStyle();
    const [rail] = rails;
    const bottom = rail.querySelector('[data-testid="navigation-bar-bottom-section"]') ?? rail;
    if (button.parentElement !== bottom) {
      bottom.append(button);
      if (!synced) {
        synced = true;
        signal('status');
      }
    }
    if (!open) return;
    const bounds = measure(rail);
    if (!bounds) {
      stop();
      return;
    }
    if (bounds.join(',') !== last) {
      last = bounds.join(',');
      signal('place', bounds);
    }
  };
  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  button.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const bounds = measure(button.closest(railSelector));
    if (!bounds) return;
    open = true;
    last = bounds.join(',');
    button.setAttribute('aria-pressed', 'true');
    button.style.background = 'var(--color-bg-selected, rgba(127, 127, 127, .2))';
    signal('open', bounds);
  });
  document.addEventListener('click', event => {
    if (event.target.closest?.(railSelector) && !button.contains(event.target)) stop();
  }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  window.addEventListener('resize', schedule);
  new MutationObserver(schedule).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
})();
