// Context mention menu triggered by typing `@<query>` in the Pi composer

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(doc, tag, attrs = {}) {
  const el = typeof doc?.createElementNS === 'function'
    ? doc.createElementNS(SVG_NS, tag)
    : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function createLayerTypeIcon(doc, rawType) {
  const type = String(rawType || '').trim().toUpperCase();
  const wrap = doc.createElement('span');
  wrap.className = 'pi-mention-type-icon';
  wrap.dataset.layerType = type || 'LAYER';
  wrap.setAttribute('aria-hidden', 'true');

  const svg = svgEl(doc, 'svg', {
    width: 12,
    height: 12,
    viewBox: '0 0 12 12',
    fill: 'none',
    'aria-hidden': 'true',
  });

  if (type === 'FRAME' || type === 'SECTION') {
    svg.append(svgEl(doc, 'path', {
      d: 'M3.5 1.5v9M8.5 1.5v9M1.5 3.5h9M1.5 8.5h9',
      stroke: 'currentColor',
      'stroke-width': '1.2',
      'stroke-linecap': 'round',
    }));
  } else if (type === 'TEXT') {
    svg.append(svgEl(doc, 'path', {
      d: 'M2.5 2.5h7M6 2.5v7M4.2 9.5h3.6',
      stroke: 'currentColor',
      'stroke-width': '1.2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }));
  } else if (type === 'COMPONENT' || type === 'COMPONENT_SET') {
    svg.append(
      svgEl(doc, 'path', { d: 'M6 1.5L7.6 3.1L6 4.7L4.4 3.1Z', fill: 'currentColor' }),
      svgEl(doc, 'path', { d: 'M6 7.3L7.6 8.9L6 10.5L4.4 8.9Z', fill: 'currentColor' }),
      svgEl(doc, 'path', { d: 'M3.1 4.4L4.7 6L3.1 7.6L1.5 6Z', fill: 'currentColor' }),
      svgEl(doc, 'path', { d: 'M8.9 4.4L10.5 6L8.9 7.6L7.3 6Z', fill: 'currentColor' }),
    );
  } else if (type === 'INSTANCE') {
    svg.append(svgEl(doc, 'path', {
      d: 'M6 1.75L10.25 6L6 10.25L1.75 6Z',
      stroke: 'currentColor',
      'stroke-width': '1.2',
      'stroke-linejoin': 'round',
    }));
  } else if (type === 'ELLIPSE') {
    svg.append(svgEl(doc, 'circle', {
      cx: 6,
      cy: 6,
      r: 4,
      stroke: 'currentColor',
      'stroke-width': '1.2',
    }));
  } else if (type === 'RECTANGLE') {
    svg.append(svgEl(doc, 'rect', {
      x: 2,
      y: 2.5,
      width: 8,
      height: 7,
      rx: 1.2,
      stroke: 'currentColor',
      'stroke-width': '1.2',
    }));
  } else if (type === 'VECTOR') {
    svg.append(svgEl(doc, 'path', {
      d: 'M2.2 9.2L5.8 2.4L9.8 8.8Z',
      stroke: 'currentColor',
      'stroke-width': '1.2',
      'stroke-linejoin': 'round',
    }));
  } else {
    svg.append(svgEl(doc, 'path', {
      d: 'M1.8 4.4L6 2L10.2 4.4L6 6.8ZM1.8 7.6L6 10L10.2 7.6',
      stroke: 'currentColor',
      'stroke-width': '1.15',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }));
  }

  wrap.append(svg);
  return wrap;
}

export function formatMentionToken(item) {
  if (!item || typeof item !== 'object') return '';
  if (item.category === 'selection') return '@选区 ';
  if (item.category === 'layer') {
    const label = (item.name || item.id || '图层').trim();
    return `@图层:${label}(${item.id}) `;
  }
  if (item.category === 'file') {
    return `@文件:${item.path} `;
  }
  return '';
}

function scoreText(text, query) {
  if (!query) return 0;
  const lower = String(text || '').toLowerCase();
  if (!lower) return -1;
  if (lower === query) return 0;
  if (lower.startsWith(query)) return 1;
  if (lower.includes(query)) return 2;
  let idx = 0;
  for (const ch of lower) {
    if (ch === query[idx]) idx++;
  }
  return idx === query.length ? 3 : -1;
}

export function matchMentionTargets({ layers = [], files = [], selectionSummary = '' }, query = '') {
  const q = String(query || '').trim().toLowerCase();
  const groups = [];

  const selItem = {
    category: 'selection',
    label: '@选区',
    description: selectionSummary || '引用当前画布选区',
  };
  const selScore = !q
    ? 0
    : Math.min(
        ...[scoreText('选区', q), scoreText('selection', q), scoreText(selectionSummary, q)].filter(s => s >= 0),
        Infinity,
      );
  if (selScore < Infinity) {
    groups.push({ category: 'selection', title: '选区', items: [selItem] });
  }

  const matchedLayers = [];
  for (const raw of Array.isArray(layers) ? layers : []) {
    if (!raw || typeof raw !== 'object' || !raw.id) continue;
    const item = {
      category: 'layer',
      id: String(raw.id),
      name: String(raw.name || raw.id),
      type: String(raw.type || ''),
      ...(typeof raw.width === 'number' ? { width: raw.width } : {}),
      ...(typeof raw.height === 'number' ? { height: raw.height } : {}),
    };
    const scores = !q
      ? [0]
      : [
          scoreText(item.name, q),
          scoreText(item.id, q),
          scoreText(item.type, q),
          scoreText('图层', q),
          scoreText('layer', q),
        ].filter(s => s >= 0);
    if (scores.length > 0) {
      matchedLayers.push({ item, score: Math.min(...scores) });
    }
  }
  if (matchedLayers.length > 0) {
    matchedLayers.sort((a, b) => a.score - b.score);
    groups.push({
      category: 'layer',
      title: '图层',
      items: matchedLayers.slice(0, 12).map(x => x.item),
    });
  }

  const matchedFiles = [];
  for (const raw of Array.isArray(files) ? files : []) {
    const filePath = typeof raw === 'string' ? raw.trim() : '';
    if (!filePath) continue;
    const item = { category: 'file', path: filePath };
    const scores = !q
      ? [0]
      : [
          scoreText(filePath, q),
          scoreText('文件', q),
          scoreText('file', q),
        ].filter(s => s >= 0);
    if (scores.length > 0) {
      matchedFiles.push({ item, score: Math.min(...scores) });
    }
  }
  if (matchedFiles.length > 0) {
    matchedFiles.sort((a, b) => a.score - b.score);
    groups.push({
      category: 'file',
      title: '文件',
      items: matchedFiles.slice(0, 12).map(x => x.item),
    });
  }

  return groups;
}

export class MentionMenu {
  constructor(input, list, { doc, onLoad = null, onSelect, getSelectionSummary = null }) {
    Object.assign(this, {
      input,
      list,
      doc,
      onLoad,
      onSelect,
      getSelectionSummary,
      locked: false,
      layers: [],
      files: [],
      loaded: false,
      requestId: null,
      query: '',
      tokenStart: 0,
      tokenEnd: 0,
      matches: [],
      options: [],
      active: 0,
    });
    input.addEventListener('input', event => { if (!event.isComposing) this.refresh(); });
    input.addEventListener('compositionend', () => this.refresh());
    input.addEventListener('blur', () => this.close());
    input.addEventListener('click', () => this.refresh());
    input.addEventListener('keyup', event => {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) this.refresh();
    });
    input.addEventListener('keydown', event => this.keydown(event));
  }

  setDisabled(locked) {
    this.locked = Boolean(locked);
    if (this.locked) this.close();
  }

  invalidate() {
    this.layers = [];
    this.files = [];
    this.requestId = null;
    this.loaded = false;
    this.close();
  }

  update(data) {
    if (!data || typeof data !== 'object') return;
    if (this.requestId !== null && data.requestId && this.requestId !== data.requestId) return;
    this.requestId = null;
    this.loaded = Boolean(data.ok);
    if (Array.isArray(data.layers)) this.layers = data.layers;
    if (Array.isArray(data.files)) this.files = data.files;
    if (!this.list.hidden) this.render(this.query);
  }

  refresh() {
    const value = String(this.input.value ?? '');
    const start = this.input.selectionStart;
    const end = this.input.selectionEnd;
    if (this.locked || start === null || end === null || start !== end) {
      this.close();
      return;
    }
    const beforeCursor = value.slice(0, start);
    const match = /(?:^|\s)@([^\s]*)$/.exec(beforeCursor);
    if (!match) {
      this.close();
      return;
    }
    const query = match[1];
    this.query = query;
    this.tokenStart = start - query.length - 1;
    this.tokenEnd = start;
    const wasOpen = !this.list.hidden;
    this.list.hidden = false;
    if ((!wasOpen || !this.loaded) && !this.requestId && typeof this.onLoad === 'function') {
      this.requestId = this.onLoad(this.query);
    }
    this.render(this.query);
  }

  isOpen() {
    return Boolean(this.list && !this.list.hidden);
  }

  close() {
    this.list.hidden = true;
    if (this.input.getAttribute?.('aria-activedescendant')?.startsWith('pi-mention-')) {
      this.input.removeAttribute('aria-activedescendant');
    }
  }

  render(query) {
    const selectionSummary = typeof this.getSelectionSummary === 'function'
      ? String(this.getSelectionSummary() || '')
      : '';
    const groups = matchMentionTargets({
      layers: this.layers,
      files: this.files,
      selectionSummary,
    }, query);

    this.matches = [];
    this.options = [];
    const nodes = [];

    for (const group of groups) {
      const heading = this.doc.createElement('div');
      heading.className = 'pi-mention-group-label';
      heading.setAttribute('role', 'presentation');
      heading.textContent = group.title;
      nodes.push(heading);

      for (const item of group.items) {
        const index = this.matches.length;
        this.matches.push(item);

        const option = this.doc.createElement('button');
        option.type = 'button';
        option.tabIndex = -1;
        option.className = 'pi-mention-option';
        option.id = `pi-mention-${index}`;
        option.dataset.category = item.category;
        option.setAttribute('role', 'option');

        const main = this.doc.createElement('span');
        main.className = 'pi-mention-main';

        if (item.category === 'selection') {
          main.textContent = '@选区';
          const meta = this.doc.createElement('small');
          meta.className = 'pi-mention-meta';
          meta.textContent = item.description;
          option.append(main, meta);
        } else if (item.category === 'layer') {
          const typeIcon = createLayerTypeIcon(this.doc, item.type);
          main.textContent = item.name;
          const tail = this.doc.createElement('span');
          tail.className = 'pi-mention-tail';
          if (item.type) {
            const badge = this.doc.createElement('span');
            badge.className = 'pi-mention-badge';
            badge.textContent = item.type;
            tail.append(badge);
          }
          const idEl = this.doc.createElement('small');
          idEl.className = 'pi-mention-id';
          idEl.textContent = item.id;
          tail.append(idEl);
          option.append(typeIcon, main, tail);
        } else {
          main.textContent = item.path;
          const badge = this.doc.createElement('small');
          badge.className = 'pi-mention-meta';
          badge.textContent = '文件';
          option.append(main, badge);
        }

        option.addEventListener('mousedown', event => event.preventDefault?.());
        option.addEventListener('click', event => {
          if (event?.isTrusted !== false) this.choose(index);
        });
        this.options.push(option);
        nodes.push(option);
      }
    }

    if (this.options.length === 0) {
      const empty = this.doc.createElement('div');
      empty.className = 'pi-mention-empty';
      empty.textContent = this.requestId ? '正在加载可引用上下文…' : '没有匹配的引用对象';
      this.list.replaceChildren(empty);
    } else {
      this.list.replaceChildren(...nodes);
    }
    this.mark(0);
  }

  mark(index) {
    this.active = index;
    for (let i = 0; i < this.options.length; i++) {
      this.options[i].setAttribute('aria-selected', String(i === index));
    }
    const option = this.options[index];
    if (option) this.input.setAttribute('aria-activedescendant', option.id);
    else if (this.input.getAttribute?.('aria-activedescendant')?.startsWith('pi-mention-')) {
      this.input.removeAttribute('aria-activedescendant');
    }
  }

  choose(index) {
    if (this.locked || this.list.hidden || !this.matches[index]) return;
    const item = this.matches[index];
    const start = typeof this.tokenStart === 'number' ? this.tokenStart : 0;
    const end = typeof this.tokenEnd === 'number' ? this.tokenEnd : String(this.input.value ?? '').length;
    const replacement = formatMentionToken(item);
    this.close();
    this.onSelect?.(item, { start, end, replacement });
  }

  keydown(event) {
    if (this.list.hidden || event.isTrusted === false || event.isComposing || event.keyCode === 229
      || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === 'Escape') {
      this.close();
    } else if (this.options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      this.mark((this.active + step + this.options.length) % this.options.length);
      this.options[this.active].scrollIntoView?.({ block: 'nearest' });
    } else if (this.options.length && (event.key === 'Enter' || event.key === 'Tab')) {
      this.choose(this.active);
    } else {
      return;
    }
    event.preventDefault?.();
    event.stopPropagation?.();
  }
}
