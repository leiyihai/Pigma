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

function createFolderIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-workspace-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl(doc, 'path', {
    d: 'M2.25 4.25A1.5 1.5 0 0 1 3.75 2.75h2.7l1.3 1.5h4.5a1.5 1.5 0 0 1 1.5 1.5v5.75a1.5 1.5 0 0 1-1.5 1.5h-8.5a1.5 1.5 0 0 1-1.5-1.5v-7.25Z',
    stroke: 'currentColor',
    'stroke-width': '1.3',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

function createFolderOpenIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-workspace-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'path', {
      d: 'M2.25 4.25A1.5 1.5 0 0 1 3.75 2.75h2.5l1.25 1.4h4.25a1.25 1.25 0 0 1 1.25 1.25v1.1',
      stroke: 'currentColor',
      'stroke-width': '1.3',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
    svgEl(doc, 'path', {
      d: 'M2.25 11.75L3.6 6.75h10.15l-1.35 5a1.25 1.25 0 0 1-1.2.95H3.45a1.2 1.2 0 0 1-1.2-.95Z',
      stroke: 'currentColor',
      'stroke-width': '1.3',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function createPlusIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-workspace-icon',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl(doc, 'path', {
    d: 'M8 3.25v9.5M3.25 8h9.5',
    stroke: 'currentColor',
    'stroke-width': '1.5',
    'stroke-linecap': 'round',
  }));
  return svg;
}

function createCheckIcon(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-check-icon',
    width: 13,
    height: 13,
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

export class WorkspaceBar {
  constructor(root, { doc, onOpen, onAction }) {
    this.button = root.querySelector('[data-role="workspace-btn"]');
    this.label = root.querySelector('[data-role="workspace-label"]');
    this.popover = root.querySelector('[data-role="workspace-popover"]');
    this.entries = [];
    this.doc = doc;
    this.onAction = onAction;

    // Replace raw text chevron with crisp SVG chevron while keeping label element intact
    if (this.button && this.label) {
      this.button.replaceChildren(this.label, createChevronDownIcon(doc));
    }

    this.button.addEventListener('click', event => {
      if (!event.isTrusted || this.button.disabled) return;
      if (!this.popover.hidden) {
        this.close();
        return;
      }
      onOpen();
      this.render();
      this.popover.hidden = false;
      this.button.setAttribute('aria-expanded', 'true');
    });
    doc.addEventListener('pointerdown', event => {
      if (!this.popover.hidden && !this.popover.contains(event.target) && !this.button.contains(event.target)) this.close();
    });
    doc.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !this.popover.hidden) {
        this.close();
        this.button.focus();
      }
    });
  }

  setDisabled(disabled) {
    this.button.disabled = disabled;
    if (disabled) this.close();
  }

  update(entries) {
    this.entries = entries;
    const current = entries.find(entry => entry.current);
    this.label.textContent = current?.name || '工作区';
    this.button.title = current?.path || '项目工作区';
    this.button.setAttribute('aria-label', current ? `项目工作区：${current.name}` : '项目工作区');
    if (!this.popover.hidden) this.render();
  }

  close() {
    this.popover.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }

  buttonFor(label, action, className = 'pi-workspace-row') {
    const button = this.doc.createElement('button');
    button.className = className;
    button.type = 'button';
    if (label) button.textContent = label;
    button.addEventListener('click', event => {
      if (event.isTrusted && !this.button.disabled) action();
    });
    return button;
  }

  actionButtonFor(label, iconSvg, action) {
    const button = this.buttonFor('', action, 'pi-workspace-action');
    const text = this.doc.createElement('span');
    text.textContent = label;
    button.append(iconSvg, text);
    return button;
  }

  render() {
    const header = this.doc.createElement('div');
    header.className = 'pi-popover-header';
    const title = this.doc.createElement('strong');
    title.className = 'pi-popover-title';
    title.textContent = '工作区';
    header.append(title);

    const list = this.doc.createElement('div');
    list.className = 'pi-workspace-list';
    list.setAttribute('aria-label', '最近项目工作区');
    for (const entry of this.entries) {
      const item = this.buttonFor('', () => this.onAction('switch_workspace', { key: entry.key }), 'pi-workspace-row');
      item.dataset.current = String(Boolean(entry.current));
      item.disabled = Boolean(entry.current);
      item.title = entry.path;

      const body = this.doc.createElement('span');
      body.className = 'pi-workspace-row-body';
      const name = this.doc.createElement('span');
      name.className = 'pi-workspace-row-name';
      name.textContent = entry.name;
      const path = this.doc.createElement('span');
      path.className = 'pi-workspace-row-path';
      path.textContent = entry.path;
      body.append(name, path);

      item.append(createFolderIcon(this.doc), body);
      if (entry.current) {
        item.append(createCheckIcon(this.doc));
      }
      list.append(item);
    }

    const actions = this.doc.createElement('div');
    actions.className = 'pi-workspace-actions';
    actions.append(
      this.actionButtonFor('打开文件夹…', createFolderOpenIcon(this.doc), () => this.onAction('choose_workspace', {})),
      this.actionButtonFor('新建工作区…', createPlusIcon(this.doc), () => this.showCreate()),
    );

    const hint = this.doc.createElement('div');
    hint.className = 'pi-workspace-hint';
    hint.textContent = '仅选择信任的目录。Pi 会加载其中的项目技能和扩展';
    this.popover.replaceChildren(header, list, actions, hint);
  }

  showCreate() {
    const header = this.doc.createElement('div');
    header.className = 'pi-popover-header';
    const title = this.doc.createElement('strong');
    title.className = 'pi-popover-title';
    title.textContent = '新建工作区';
    header.append(title);

    const input = this.doc.createElement('input');
    input.className = 'pi-model-search';
    input.setAttribute('data-prominent', 'true');
    input.maxLength = 120;
    input.placeholder = '输入项目文件夹名称';
    input.setAttribute('aria-label', '项目文件夹名称');
    const choose = this.buttonFor('选择上级目录并新建…', () => {
      if (input.value.trim()) this.onAction('create_workspace', { name: input.value.trim() });
    }, 'pi-workspace-action');
    choose.disabled = true;
    input.addEventListener('input', () => { choose.disabled = !input.value.trim(); });
    input.addEventListener('keydown', event => {
      if (event.isTrusted && !event.isComposing && event.key === 'Enter' && input.value.trim()) {
        event.preventDefault();
        this.onAction('create_workspace', { name: input.value.trim() });
      }
    });
    const back = this.buttonFor('返回', () => this.render(), 'pi-workspace-action');
    this.popover.replaceChildren(header, input, choose, back);
    input.focus();
  }
}
