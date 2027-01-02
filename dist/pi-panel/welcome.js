const SVG_NS = 'http://www.w3.org/2000/svg';

const QUICK_CARDS = [
  {
    title: '原生生图 / 精修',
    description: '生成新图或基于参考图局部精修',
    prompt: '请基于当前需求生成一张原生图片（或按参考图精修），说明目标构图、尺寸与风格：',
  },
  {
    title: '检查或修改当前 Figma 选区',
    description: '排查布局层级并给出或应用调整',
    prompt: '请检查当前 Figma 选区的布局、层级与样式问题，并说明建议的修改方案：',
  },
  {
    title: '分析附件文档 / 策划表',
    description: '提取需求要点、字段与待确认项',
    prompt: '请阅读我附加的文档或策划表，提炼关键信息、需求点与需要确认的问题：',
  },
];

function svgEl(doc, tag, attrs = {}) {
  const el = typeof doc?.createElementNS === 'function'
    ? doc.createElementNS(SVG_NS, tag)
    : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function createPiMark(doc) {
  const svg = svgEl(doc, 'svg', {
    class: 'pi-welcome-icon',
    width: 24,
    height: 24,
    viewBox: '0 0 24 24',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    svgEl(doc, 'path', {
      d: 'M5 7h14M9.2 7v9.2c0 .9-.4 1.6-1.2 2M15 7v8.2c0 1.4.7 2.2 1.8 2.2',
      stroke: 'currentColor',
      'stroke-width': '1.9',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

function workspaceBasename(value) {
  const raw = String(value || '').trim().replace(/[\\/]+$/, '');
  if (!raw) return '';
  const parts = raw.split(/[\\/]/);
  return parts[parts.length - 1] || raw;
}

export class WelcomeView {
  constructor(root, { doc, onSelectPrompt }) {
    this.root = root;
    this.doc = doc;
    this.onSelectPrompt = typeof onSelectPrompt === 'function' ? onSelectPrompt : () => {};
    this.workspaceName = '';
    this.render();
  }

  render() {
    const hero = this.doc.createElement('div');
    hero.className = 'pi-welcome-hero';

    const mark = this.doc.createElement('div');
    mark.className = 'pi-welcome-mark';
    mark.append(createPiMark(this.doc));

    const title = this.doc.createElement('h2');
    title.className = 'pi-welcome-title';
    title.textContent = 'Pi 助手';

    const workspace = this.doc.createElement('p');
    workspace.className = 'pi-welcome-workspace';
    this.workspaceEl = workspace;
    this.updateWorkspaceLabel();

    hero.append(mark, title, workspace);

    const grid = this.doc.createElement('div');
    grid.className = 'pi-welcome-cards';
    this.selectionCard = null;
    for (let i = 0; i < QUICK_CARDS.length; i++) {
      const card = QUICK_CARDS[i];
      const state = { prompt: card.prompt };
      const btn = this.doc.createElement('button');
      btn.type = 'button';
      btn.className = 'pi-welcome-card';
      const label = this.doc.createElement('span');
      label.className = 'pi-welcome-card-title';
      label.textContent = card.title;
      const desc = this.doc.createElement('span');
      desc.className = 'pi-welcome-card-desc';
      desc.textContent = card.description;
      btn.append(label, desc);
      btn.addEventListener('click', () => this.onSelectPrompt(state.prompt));
      if (i === 1) {
        this.selectionCard = { btn, titleEl: label, descEl: desc, state };
      }
      grid.append(btn);
    }

    const recent = this.doc.createElement('div');
    recent.className = 'pi-welcome-recent';
    recent.hidden = true;
    this.recentEl = recent;

    this.root.replaceChildren(hero, grid, recent);
  }

  updateWorkspaceLabel() {
    if (!this.workspaceEl) return;
    this.workspaceEl.textContent = this.workspaceName ? `工作区 · ${this.workspaceName}` : '未选择项目工作区';
  }

  setWorkspaceName(raw) {
    const name = workspaceBasename(raw);
    if (!name) return;
    this.workspaceName = name;
    this.updateWorkspaceLabel();
  }

  setSelectionContext(selection) {
    if (!this.selectionCard) return;
    const count = typeof selection?.selectionCount === 'number' ? selection.selectionCount : 0;
    const items = Array.isArray(selection?.selection) ? selection.selection : [];
    const firstName = typeof items[0]?.name === 'string' ? items[0].name.trim() : '';
    const fallback = QUICK_CARDS[1];
    if (count <= 0) {
      this.selectionCard.titleEl.textContent = fallback.title;
      this.selectionCard.descEl.textContent = fallback.description;
      this.selectionCard.state.prompt = fallback.prompt;
      return;
    }
    if (count === 1 && firstName) {
      this.selectionCard.titleEl.textContent = `检查或修改「${firstName}」`;
      this.selectionCard.descEl.textContent = '基于当前选中图层排查布局、层级与样式';
      this.selectionCard.state.prompt = `请检查当前选中的 Figma 图层「${firstName}」的布局、层级与样式问题，并说明建议的修改方案：`;
    } else {
      const preview = items.map(item => String(item?.name || '').trim()).filter(Boolean).slice(0, 2).join('、');
      this.selectionCard.titleEl.textContent = `检查或修改选中的 ${count} 个图层`;
      this.selectionCard.descEl.textContent = preview
        ? `当前已选：${preview}${count > 2 ? ' 等' : ''}`
        : '基于当前选中图层排查布局、层级与样式';
      this.selectionCard.state.prompt = `请检查当前选中的 ${count} 个 Figma 图层${preview ? `（${preview}${count > 2 ? ' 等' : ''}）` : ''}的布局、层级与样式问题，并说明建议的修改方案：`;
    }
  }

  setRecentSessions(sessions, onSelectSession) {
    if (!this.recentEl) return;
    const list = Array.isArray(sessions)
      ? sessions.filter(item => item && !item.isCurrent && item.key).slice(0, 2)
      : [];
    if (list.length === 0) {
      this.recentEl.hidden = true;
      this.recentEl.replaceChildren();
      return;
    }
    const label = this.doc.createElement('span');
    label.className = 'pi-welcome-recent-label';
    label.textContent = '最近会话';

    const itemsWrap = this.doc.createElement('div');
    itemsWrap.className = 'pi-welcome-recent-list';
    for (const session of list) {
      const btn = this.doc.createElement('button');
      btn.type = 'button';
      btn.className = 'pi-welcome-recent-item';
      const name = String(session.name || session.preview || session.id || '未命名会话').trim();
      btn.textContent = name;
      btn.title = name;
      btn.addEventListener('click', () => {
        if (typeof onSelectSession === 'function') {
          onSelectSession(session.key);
        }
      });
      itemsWrap.append(btn);
    }

    this.recentEl.replaceChildren(label, itemsWrap);
    this.recentEl.hidden = false;
  }

  setVisible(visible) {
    this.root.hidden = !visible;
  }
}
