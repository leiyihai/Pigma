export class WorkspaceBar {
  constructor(root, { doc, onOpen, onAction }) {
    this.button = root.querySelector('[data-role="workspace-btn"]');
    this.label = root.querySelector('[data-role="workspace-label"]');
    this.popover = root.querySelector('[data-role="workspace-popover"]');
    this.entries = [];
    this.doc = doc;
    this.onAction = onAction;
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

  buttonFor(label, action, className = 'pi-session-item') {
    const button = this.doc.createElement('button');
    button.className = className;
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', event => {
      if (event.isTrusted && !this.button.disabled) action();
    });
    return button;
  }

  render() {
    const list = this.doc.createElement('div');
    list.className = 'pi-session-list';
    list.setAttribute('aria-label', '最近项目工作区');
    for (const entry of this.entries) {
      const item = this.buttonFor('', () => this.onAction('switch_workspace', { key: entry.key }));
      item.dataset.current = String(entry.current);
      item.disabled = entry.current;
      item.title = entry.path;
      const name = this.doc.createElement('span');
      name.className = 'pi-session-item-title';
      name.textContent = entry.current ? `● ${entry.name}` : entry.name;
      const path = this.doc.createElement('span');
      path.className = 'pi-session-item-meta';
      path.textContent = entry.path;
      item.append(name, path);
      list.append(item);
    }
    const actions = this.doc.createElement('div');
    actions.className = 'pi-workspace-actions';
    actions.append(
      this.buttonFor('选择已有目录…', () => this.onAction('choose_workspace', {})),
      this.buttonFor('新建空项目…', () => this.showCreate()),
    );
    const hint = this.doc.createElement('div');
    hint.className = 'pi-workspace-hint';
    hint.textContent = '仅选择信任的目录。Pi 会加载其中的项目技能和扩展';
    this.popover.replaceChildren(list, actions, hint);
  }

  showCreate() {
    const input = this.doc.createElement('input');
    input.className = 'pi-session-search';
    input.maxLength = 120;
    input.placeholder = '输入项目文件夹名称';
    input.setAttribute('aria-label', '项目文件夹名称');
    const choose = this.buttonFor('选择上级目录并新建…', () => {
      if (input.value.trim()) this.onAction('create_workspace', { name: input.value.trim() });
    });
    choose.disabled = true;
    input.addEventListener('input', () => { choose.disabled = !input.value.trim(); });
    input.addEventListener('keydown', event => {
      if (event.isTrusted && !event.isComposing && event.key === 'Enter' && input.value.trim()) {
        event.preventDefault();
        this.onAction('create_workspace', { name: input.value.trim() });
      }
    });
    this.popover.replaceChildren(input, choose, this.buttonFor('返回', () => this.render()));
    input.focus();
  }
}
