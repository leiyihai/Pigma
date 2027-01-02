// Project-owned generated-image preview and explicit Figma insert card,
// plus shared Ligma-themed right-click context menu for conversation images.
// Kept strictly separate from third-party assistant-ui message components (`thread.js`)
// so only project-owned controls can request target confirmation, canvas insertion,
// clipboard copy, or native shell drag via the isolated WebView2 host channel.

function base64ToBlobUrl(base64, mimeType = 'image/png') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

function makeButton(label, className, doc, onTrustedClick) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  btn.setAttribute('aria-label', label);
  btn.addEventListener('click', event => {
    if (event?.isTrusted && !doc.hidden) {
      onTrustedClick();
    }
  });
  return btn;
}

export class ContextMenu {
  constructor({ doc = typeof document !== 'undefined' ? document : null, container = null } = {}) {
    const resolvedDoc = typeof doc?.createElement === 'function'
      ? doc
      : (typeof document !== 'undefined' ? document : null);
    this.doc = resolvedDoc;
    this.container = container || resolvedDoc?.body || null;
    this.el = null;
    if (resolvedDoc && typeof resolvedDoc.createElement === 'function' && this.container) {
      const menu = resolvedDoc.createElement('div');
      menu.className = 'pi-context-menu';
      menu.setAttribute('role', 'menu');
      menu.hidden = true;
      this.container.append(menu);
      this.el = menu;

      if (typeof doc?.addEventListener === 'function') {
        doc.addEventListener('pointerdown', event => {
          if (this.el.hidden) return;
          if (!this.el.contains?.(event?.target)) {
            this.close();
          }
        });
        doc.addEventListener('click', event => {
          if (this.el.hidden) return;
          if (!this.el.contains?.(event?.target)) {
            this.close();
          }
        });
        doc.addEventListener('keydown', event => {
          if (event?.key === 'Escape' && !this.el.hidden) {
            this.close();
          }
        });
      }
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('blur', () => this.close());
      }
    }
  }

  open(clientX, clientY, items) {
    if (!this.el || !this.doc || !Array.isArray(items) || items.length === 0) return;
    const doc = this.doc;
    const nodes = items.map(item => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'pi-context-menu-item';
      btn.setAttribute('role', 'menuitem');
      btn.setAttribute('aria-label', item.label);
      btn.textContent = item.label;
      btn.disabled = Boolean(item.disabled);
      btn.addEventListener('click', event => {
        if (btn.disabled) return;
        if (item.requireTrusted && (!event?.isTrusted || doc.hidden)) return;
        this.close();
        item.onSelect?.();
      });
      return btn;
    });
    this.el.replaceChildren(...nodes);
    this.el.hidden = false;

    // Position and clamp strictly within the panel viewport so narrow sidebars never clip the menu.
    const margin = 4;
    const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 306;
    const vh = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 640;
    this.el.style.left = `${Math.max(margin, clientX ?? 0)}px`;
    this.el.style.top = `${Math.max(margin, clientY ?? 0)}px`;
    const rect = typeof this.el.getBoundingClientRect === 'function'
      ? this.el.getBoundingClientRect()
      : { width: 140, height: items.length * 30 + 8 };
    const maxLeft = Math.max(margin, vw - (rect.width || 140) - margin);
    const maxTop = Math.max(margin, vh - (rect.height || 96) - margin);
    const clampedX = Math.min(Math.max(margin, clientX ?? margin), maxLeft);
    const clampedY = Math.min(Math.max(margin, clientY ?? margin), maxTop);
    this.el.style.left = `${Math.round(clampedX)}px`;
    this.el.style.top = `${Math.round(clampedY)}px`;
  }

  close() {
    if (!this.el) return;
    this.el.hidden = true;
  }
}

export class ImageCardController {
  constructor({
    host = null,
    channel = 'pi-chat',
    doc = typeof document !== 'undefined' ? document : null,
    onPreview = null,
    onOriginal = null,
    onContextMenu = null,
    onContinueEdit = null,
  } = {}) {
    this.host = host ?? null;
    this.channel = channel;
    this.doc = doc;
    this.onPreview = typeof onPreview === 'function' ? onPreview : null;
    this.onOriginal = onOriginal;
    this.onContextMenu = typeof onContextMenu === 'function' ? onContextMenu : null;
    this.onContinueEdit = typeof onContinueEdit === 'function' ? onContinueEdit : null;
    this.cards = new Map();
    this.blobUrls = new Set();
    this.activeTicket = null;
    this.busy = false;
    this.nextRequestSeq = 0;
    this.pendingCopyWaiters = new Map();
  }

  nextRequestId(prefix) {
    return `${prefix}-${++this.nextRequestSeq}`;
  }

  post(fields) {
    if (!this.host) return false;
    this.host.postMessage(JSON.stringify({ channel: this.channel, ...fields }));
    return true;
  }

  setAllInsertBusy(busy) {
    this.busy = Boolean(busy);
    for (const entry of this.cards.values()) {
      if (entry.insertBtn) entry.insertBtn.disabled = this.busy;
      entry.confirmBtn.disabled = this.busy;
      entry.cancelBtn.disabled = this.busy;
    }
  }

  dismissPrompt(entry) {
    if (!entry) return;
    entry.ticket = null;
    entry.confirmBox.hidden = true;
    entry.targetLabel.textContent = '';
  }

  dismissAllPrompts({ cancelActive = false } = {}) {
    if (cancelActive && this.activeTicket !== null) {
      this.post({ cmd: 'cancel_generated_insert', ticket: this.activeTicket });
    }
    this.activeTicket = null;
    for (const entry of this.cards.values()) {
      this.dismissPrompt(entry);
    }
  }

  setCardStatus(entry, text, isError = false) {
    if (!entry) return;
    entry.status.textContent = text;
    entry.status.dataset.error = isError ? 'true' : 'false';
  }

  proposeInsert(imageId) {
    const entry = this.cards.get(imageId);
    if (!entry || this.busy) return false;
    this.dismissAllPrompts({ cancelActive: true });
    if (!this.host) {
      this.setCardStatus(entry, '当前环境不可回贴，可使用「复制图片」。', true);
      return false;
    }
    this.setAllInsertBusy(true);
    this.setCardStatus(entry, '正在确认当前页面目标…', false);
    this.post({
      cmd: 'propose_generated_insert',
      requestId: this.nextRequestId('insert-prop'),
      imageId,
    });
    return true;
  }

  copyImage(imageId) {
    const entry = this.cards.get(imageId) ?? null;
    if (!this.host) {
      if (entry) this.setCardStatus(entry, '当前环境不可复制图片。', true);
      return Promise.resolve({ ok: false, text: '当前环境不可复制图片。' });
    }
    const requestId = this.nextRequestId('img-copy');
    if (entry) this.setCardStatus(entry, '正在复制图片…', false);
    const promise = new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pendingCopyWaiters.delete(requestId);
        resolve({ ok: false, text: '复制图片超时。' });
      }, 4000);
      this.pendingCopyWaiters.set(requestId, result => {
        clearTimeout(timer);
        this.pendingCopyWaiters.delete(requestId);
        resolve(result);
      });
    });
    this.post({
      cmd: 'copy_generated_image',
      requestId,
      imageId,
    });
    return promise;
  }

  startDrag(imageId) {
    if (!this.cards.has(imageId)) return false;
    return this.post({
      cmd: 'start_generated_image_drag',
      imageId,
    });
  }

  viewImage(imageId) {
    const entry = this.cards.get(imageId);
    if (!entry) return;
    const requestId = entry.original && this.host ? this.nextRequestId('view-original') : null;
    this.onPreview?.(entry.blobUrl, 'Pi 生成图预览', { imageId, requestId });
    if (requestId) this.post({ cmd: 'open_generated_original', requestId, imageId });
  }

  saveImage(imageId) {
    if (this.cards.get(imageId)?.original) {
      this.post({ cmd: 'save_generated_image', requestId: this.nextRequestId('save-image'), imageId });
    }
  }

  continueEdit(imageId) {
    if (!this.cards.has(imageId)) return false;
    this.onContinueEdit?.(imageId);
    return true;
  }

  setOriginal(entry, original) {
    if (!entry) return;
    entry.original = original;
    const preview = Number.isFinite(entry.width) && Number.isFinite(entry.height)
      ? `${entry.width} × ${entry.height} · PNG` : 'PNG';
    entry.meta.textContent = original?.available
      ? `原图 ${original.width} × ${original.height} · 聊天预览 ${preview}`
      : `仅有预览 · ${preview}`;
    if (original && entry.actionsBar && !entry.saveBtn && this.doc) {
      entry.saveBtn = makeButton('保存', 'pi-image-card-action-btn', this.doc, () => {
        this.saveImage(entry.imageId);
      });
      entry.actionsBar.append(entry.saveBtn);
    }
  }

  renderCard(container, { imageId, width, height, mimeType = 'image/png', data, original }) {
    if (!container || !imageId || !data || !this.doc) return null;
    const existing = this.cards.get(imageId);
    if (existing) {
      if (existing.card.parentNode !== container) {
        container.append(existing.card);
      }
      return existing.card;
    }

    const doc = this.doc;
    const card = doc.createElement('section');
    card.className = 'pi-image-card';
    card.dataset.imageId = String(imageId);
    card.setAttribute('aria-label', 'Pi 生成图');

    const blobUrl = base64ToBlobUrl(data, mimeType || 'image/png');
    this.blobUrls.add(blobUrl);

    const previewBtn = doc.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'pi-image-card-preview-btn';
    previewBtn.setAttribute('aria-label', '放大预览生成图');
    previewBtn.setAttribute('title', '点击查看大图 · 拖拽到画布 · 右键更多操作');

    const preview = doc.createElement('img');
    preview.className = 'pi-image-card-preview';
    preview.alt = 'Pi 生成图预览';
    preview.src = blobUrl;
    preview.draggable = false;
    previewBtn.append(preview);

    const preventNativeDrag = event => event.preventDefault?.();
    previewBtn.addEventListener('dragstart', preventNativeDrag);
    preview.addEventListener('dragstart', preventNativeDrag);

    let dragState = null;
    let suppressNextClick = false;
    const clearDrag = () => { dragState = null; };
    previewBtn.addEventListener('pointerdown', event => {
      if (!event?.isTrusted || event.button !== 0 || doc.hidden) return;
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX ?? 0,
        startY: event.clientY ?? 0,
      };
    });
    previewBtn.addEventListener('pointermove', event => {
      if (!dragState) return;
      if (event.pointerId !== undefined && dragState.pointerId !== undefined && event.pointerId !== dragState.pointerId) {
        return;
      }
      if (event.buttons !== undefined && (event.buttons & 1) === 0) {
        clearDrag();
        return;
      }
      const dx = (event.clientX ?? 0) - dragState.startX;
      const dy = (event.clientY ?? 0) - dragState.startY;
      if (Math.hypot(dx, dy) >= 6) {
        clearDrag();
        suppressNextClick = true;
        this.startDrag(imageId);
      }
    });
    previewBtn.addEventListener('pointerup', clearDrag);
    previewBtn.addEventListener('pointercancel', clearDrag);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', clearDrag);
    }

    previewBtn.addEventListener('click', () => {
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      this.viewImage(imageId);
    });

    const media = doc.createElement('div');
    media.className = 'pi-image-card-media';
    const continueBtn = doc.createElement('button');
    continueBtn.type = 'button';
    continueBtn.className = 'pi-image-card-overlay-btn';
    continueBtn.textContent = '继续改';
    continueBtn.setAttribute('aria-label', '基于此图继续改');
    continueBtn.setAttribute('title', '基于此图继续改');
    continueBtn.addEventListener('pointerdown', event => {
      event?.stopPropagation?.();
    });
    continueBtn.addEventListener('click', event => {
      event?.stopPropagation?.();
      if (event?.isTrusted && !doc.hidden) {
        this.continueEdit(imageId);
      }
    });
    media.append(previewBtn, continueBtn);

    const meta = doc.createElement('div');
    meta.className = 'pi-image-card-meta';
    meta.setAttribute('title', '点击查看大图 · 拖拽到画布 · 右键更多操作');

    const actionsBar = doc.createElement('div');
    actionsBar.className = 'pi-image-card-actions';

    const insertBtn = makeButton('插入画布', 'pi-image-card-action-btn pi-image-card-action-primary', doc, () => {
      this.proposeInsert(imageId);
    });
    insertBtn.disabled = this.busy;

    const copyBtn = makeButton('复制', 'pi-image-card-action-btn', doc, () => {
      void this.copyImage(imageId);
    });

    const continueActionBtn = makeButton('继续改', 'pi-image-card-action-btn', doc, () => {
      this.continueEdit(imageId);
    });

    actionsBar.append(insertBtn, copyBtn, continueActionBtn);

    const confirmBox = doc.createElement('div');
    confirmBox.className = 'pi-image-card-confirm';
    confirmBox.hidden = true;

    const targetLabel = doc.createElement('p');
    targetLabel.className = 'pi-image-card-target';

    const confirmActions = doc.createElement('div');
    confirmActions.className = 'pi-image-card-confirm-actions';

    const status = doc.createElement('p');
    status.className = 'pi-image-card-status';
    status.setAttribute('role', 'status');
    status.dataset.error = 'false';

    const entry = {
      imageId,
      blobUrl,
      width,
      height,
      card,
      previewBtn,
      preview,
      meta,
      actionsBar,
      insertBtn,
      saveBtn: null,
      confirmBox,
      targetLabel,
      confirmBtn: null,
      cancelBtn: null,
      status,
      ticket: null,
    };
    this.setOriginal(entry, original);

    entry.confirmBtn = makeButton('确认插入', 'pi-image-card-btn pi-image-card-confirm-btn', doc, () => {
      if (this.busy || entry.ticket === null) return;
      const ticket = entry.ticket;
      this.dismissAllPrompts({ cancelActive: false });
      this.setAllInsertBusy(true);
      this.setCardStatus(entry, '正在插入当前页面…', false);
      this.post({
        cmd: 'confirm_generated_insert',
        requestId: this.nextRequestId('insert-conf'),
        imageId,
        ticket,
      });
    });

    entry.cancelBtn = makeButton('取消', 'pi-image-card-btn pi-image-card-cancel-btn', doc, () => {
      if (entry.ticket === null) return;
      const ticket = entry.ticket;
      this.dismissAllPrompts({ cancelActive: false });
      this.post({ cmd: 'cancel_generated_insert', ticket });
      this.setCardStatus(entry, '已取消。', false);
    });

    entry.confirmBtn.disabled = this.busy;
    entry.cancelBtn.disabled = this.busy;

    card.addEventListener('contextmenu', event => {
      this.onContextMenu?.(event, {
        imageId,
        src: blobUrl,
        alt: 'Pi 生成图预览',
        original: entry.original,
        busy: this.busy,
      });
    });

    confirmActions.append(entry.confirmBtn, entry.cancelBtn);
    confirmBox.append(targetLabel, confirmActions);
    card.append(media, meta, actionsBar, confirmBox, status);

    this.cards.set(imageId, entry);
    container.hidden = false;
    container.append(card);
    return card;
  }

  handleHostEvent(data) {
    if (!data) return false;
    const entry = this.cards.get(data.imageId) ?? null;

    if (data.event === 'generated_insert_confirm') {
      this.setAllInsertBusy(false);
      this.dismissAllPrompts({ cancelActive: false });
      if (!entry || !data.target) return false;
      const t = data.target;
      entry.ticket = data.ticket;
      this.activeTicket = data.ticket;
      entry.targetLabel.textContent =
        `文件「${t.fileName}」 / 页面「${t.pageName}」 · 页签 ${data.tab} · 文件键 ${t.fileKey} · 页面 ID ${t.pageId}`;
      entry.confirmBox.hidden = false;
      this.setCardStatus(entry, '', false);
      return true;
    }

    if (data.event === 'generated_insert_status') {
      this.setAllInsertBusy(false);
      this.dismissAllPrompts({ cancelActive: false });
      if (!entry) return false;
      this.setCardStatus(entry, data.text || '', !data.ok);
      return true;
    }

    if (data.event === 'generated_original_result') {
      if (!entry) return false;
      if (data.original) this.setOriginal(entry, data.original);
      if (data.text) this.setCardStatus(entry, data.text, data.ok === false);
      if (data.requestId?.startsWith('view-original')) this.onOriginal?.(data);
      return true;
    }

    if (data.event === 'generated_copy_result') {
      if (data.original) this.setOriginal(entry, data.original);
      const ok = Boolean(data.ok);
      const text = data.text || (ok ? '已复制图片，可手动粘贴。' : '复制图片失败。');
      if (data.requestId && this.pendingCopyWaiters.has(data.requestId)) {
        this.pendingCopyWaiters.get(data.requestId)({ ok, text, original: data.original || undefined });
      }
      if (!entry) return false;
      this.setCardStatus(entry, text, !ok);
      return true;
    }

    return false;
  }

  removeCard(imageId) {
    const entry = this.cards.get(imageId);
    if (!entry) return false;
    if (entry.ticket !== null && this.activeTicket === entry.ticket) {
      this.activeTicket = null;
    }
    const parent = entry.card.parentNode;
    entry.card.remove?.();
    if (parent && parent.children?.length === 0) {
      parent.hidden = true;
    }
    this.cards.delete(imageId);
    if (this.blobUrls.delete(entry.blobUrl)) {
      URL.revokeObjectURL?.(entry.blobUrl);
    }
    return true;
  }

  resetInteractionState() {
    this.dismissAllPrompts({ cancelActive: false });
    this.setAllInsertBusy(false);
  }

  clear() {
    this.dismissAllPrompts({ cancelActive: false });
    this.busy = false;
    for (const resolve of this.pendingCopyWaiters.values()) {
      resolve({ ok: false, text: '会话已重置。' });
    }
    this.pendingCopyWaiters.clear();
    for (const entry of this.cards.values()) {
      entry.card.remove?.();
    }
    this.cards.clear();
    for (const url of this.blobUrls) {
      URL.revokeObjectURL?.(url);
    }
    this.blobUrls.clear();
  }
}
