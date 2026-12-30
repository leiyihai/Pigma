const builtins = [
  { name: 'compact', description: '压缩上下文，可附聚焦说明' },
  { name: 'new', description: '开启新会话', immediate: true },
  { name: 'clear', description: '开启新会话（/new 别名）', immediate: true },
  { name: 'name', description: '重命名当前会话' },
].map(entry => ({ ...entry, scope: 'builtin' }));

const labels = { project: '项目', global: '全局', builtin: '内置' };
const rank = item => item.scope === 'builtin' ? 1 : item.scope === 'project' && item.source === 'skill' ? 0 : 2;

function matchScore(name, query) {
  if (!query) return 0;
  const full = name.toLowerCase();
  const short = full.replace(/^skill:/, '');
  if (short === query || full === query) return 0;
  if (short.startsWith(query) || full.startsWith(query)) return 1;
  if (short.includes(query) || full.includes(query)) return 2;
  let index = 0;
  for (const ch of short) if (ch === query[index]) index++;
  return index === query.length ? 3 : -1;
}

export function matchCommands(entries, query) {
  const builtinNames = new Set(builtins.map(entry => entry.name));
  return [...builtins, ...entries.filter(entry => !builtinNames.has(entry.name))]
    .map(entry => ({ entry, score: matchScore(entry.name, query.toLowerCase()) }))
    .filter(({ score }) => score >= 0)
    .sort((a, b) => a.score - b.score || rank(a.entry) - rank(b.entry))
    .map(({ entry }) => entry);
}

// Pi only dispatches slash commands at the beginning of a prompt, not in its prose
export function readBuiltin(text) {
  const match = /^\/(new|clear|compact|name)(?:\s+([\s\S]*))?$/.exec(text);
  return match ? { name: match[1], arg: (match[2] || '').trim() } : null;
}

export class SlashMenu {
  constructor(input, list, { doc, onLoad, onSelect }) {
    Object.assign(this, { input, list, doc, onLoad, onSelect, locked: false, entries: [], loaded: false });
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-autocomplete', 'list');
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
    this.locked = locked;
    if (locked) this.close();
  }

  invalidate() {
    this.entries = [];
    this.requestId = null;
    this.loaded = false;
    this.close();
  }

  update(data) {
    if (this.requestId !== data.requestId) return;
    this.requestId = null;
    this.loaded = data.ok;
    this.entries = data.commands || [];
    if (!this.list.hidden) this.render(this.query);
  }

  refresh() {
    const value = this.input.value;
    const start = this.input.selectionStart;
    const end = this.input.selectionEnd;
    if (this.locked || start === null || end === null || start !== end) {
      this.close();
      return;
    }
    const beforeCursor = value.slice(0, start);
    const match = /^\/([^\s]*)$/.exec(beforeCursor);
    if (!match) {
      this.close();
      return;
    }
    this.query = match[1];
    this.tokenEnd = start;
    this.list.hidden = false;
    if (!this.loaded && !this.requestId) this.requestId = this.onLoad();
    this.render(this.query);
  }

  isOpen() {
    return Boolean(this.list && !this.list.hidden);
  }

  close() {
    this.list.hidden = true;
    this.input.removeAttribute('aria-activedescendant');
  }

  render(query) {
    this.matches = matchCommands(this.entries, query);
    this.options = this.matches.map((entry, index) => {
      const option = this.doc.createElement('button');
      option.type = 'button';
      option.tabIndex = -1;
      option.className = 'pi-slash-option';
      option.id = `pi-slash-${index}`;
      option.setAttribute('role', 'option');
      option.title = entry.description || '';
      const name = this.doc.createElement('span');
      name.textContent = `/${entry.name}`;
      const badge = this.doc.createElement('small');
      badge.textContent = labels[entry.scope] || labels.global;
      option.append(name, badge);
      option.addEventListener('mousedown', event => event.preventDefault());
      option.addEventListener('click', event => { if (event.isTrusted) this.choose(index); });
      return option;
    });
    if (this.options.length === 0) {
      const empty = this.doc.createElement('div');
      empty.className = 'pi-slash-empty';
      empty.textContent = this.requestId ? '正在加载 Pi 指令…' : this.loaded ? '没有匹配的指令' : 'Pi 指令暂不可用';
      this.list.replaceChildren(empty);
    } else {
      this.list.replaceChildren(...this.options);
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
    else this.input.removeAttribute('aria-activedescendant');
  }

  choose(index) {
    if (this.locked || this.list.hidden || !this.matches[index]) return;
    const end = typeof this.tokenEnd === 'number' ? this.tokenEnd : this.input.value.length;
    this.close();
    this.onSelect(this.matches[index], { start: 0, end });
  }

  keydown(event) {
    if (this.list.hidden || !event.isTrusted || event.isComposing || event.keyCode === 229
      || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === 'Escape') {
      this.close();
    } else if (this.options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      this.mark((this.active + step + this.options.length) % this.options.length);
      this.options[this.active].scrollIntoView({ block: 'nearest' });
    } else if (this.options.length && (event.key === 'Enter' || event.key === 'Tab')) {
      this.choose(this.active);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
}
