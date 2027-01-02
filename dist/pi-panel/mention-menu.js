// Workspace file picker triggered by typing `@<query>` in the Pi composer

function rankFile(path, query) {
  const lower = path.toLowerCase();
  if (!query || lower === query) return 0;
  return lower.startsWith(query) ? 1 : 2;
}

export class MentionMenu {
  constructor(input, list, { doc, onLoad, onSelect }) {
    Object.assign(this, {
      input,
      list,
      doc,
      onLoad,
      onSelect,
      locked: false,
      files: [],
      workspaceSelected: false,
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
    this.close();
  }

  update(data) {
    if (this.requestId === null || data?.requestId !== this.requestId) return;
    this.requestId = null;
    this.workspaceSelected = data.workspaceSelected === true;
    const query = this.query.toLowerCase();
    this.files = data.ok && Array.isArray(data.files)
      ? data.files.filter(path => typeof path === 'string' && path)
        .sort((a, b) => rankFile(a, query) - rankFile(b, query))
        .slice(0, 12)
      : [];
    this.render();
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
    const needsSearch = this.list.hidden || this.query !== query;
    this.query = query;
    this.tokenStart = start - query.length - 1;
    this.tokenEnd = start;
    if (needsSearch) {
      this.list.hidden = false;
      this.files = [];
      this.requestId = this.onLoad(this.query);
      this.render();
    }
  }

  isOpen() {
    return Boolean(this.list && !this.list.hidden);
  }

  close() {
    this.list.hidden = true;
    this.requestId = null;
    if (this.input.getAttribute?.('aria-activedescendant')?.startsWith('pi-mention-')) {
      this.input.removeAttribute('aria-activedescendant');
    }
  }

  render() {
    this.matches = this.files;
    this.options = [];
    if (this.matches.length === 0) {
      const empty = this.doc.createElement('div');
      empty.className = 'pi-mention-empty';
      empty.textContent = this.requestId ? '正在搜索工作区文件…'
        : this.workspaceSelected ? '没有匹配的工作区文件' : '请先选择工作区';
      this.list.replaceChildren(empty);
    } else {
      const heading = this.doc.createElement('div');
      heading.className = 'pi-mention-group-label';
      heading.setAttribute('role', 'presentation');
      heading.textContent = '文件';
      this.options = this.matches.map((path, index) => {
        const option = this.doc.createElement('button');
        option.type = 'button';
        option.tabIndex = -1;
        option.className = 'pi-mention-option';
        option.id = `pi-mention-${index}`;
        option.setAttribute('role', 'option');

        const main = this.doc.createElement('span');
        main.className = 'pi-mention-main';
        main.textContent = path;
        option.append(main);
        option.addEventListener('mousedown', event => event.preventDefault?.());
        option.addEventListener('click', event => {
          if (event?.isTrusted !== false) this.choose(index);
        });
        return option;
      });
      this.list.replaceChildren(heading, ...this.options);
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
    const replacement = `@文件:${this.matches[index]} `;
    this.close();
    this.onSelect?.({ start: this.tokenStart, end: this.tokenEnd, replacement });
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
