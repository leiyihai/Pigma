// Minimal message thread components adapted from assistant-ui (MIT License).
// Upstream: https://github.com/assistant-ui/assistant-ui
// Commit: 4d93430197e23774607467338fd778818fc8e085
// Sources: examples/with-pi/components/assistant-ui/elements/thread.tsx,
//          packages/ui/src/components/react/assistant-ui/elements/markdown-text.tsx
// Copyright (c) 2026 AgentbaseAI Inc. See THIRD_PARTY_NOTICES.txt.
//
// Zero external dependencies; DOM-only rendering (never uses innerHTML on model output).

import { renderSafeMarkdown } from './markdown.js';
export { renderSafeMarkdown };

const BOTTOM_THRESHOLD_PX = 24;
const MAX_TOOL_ARGS_CHARS = 800;
const MAX_TOOL_DETAIL_CHARS = 1800;
const MAX_REASONING_CHARS = 6000;

function base64ToBlobUrl(base64, mimeType = 'image/png') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function truncateSafeText(raw, maxChars) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n…（已截断，共 ${text.length} 字符）`;
}

export class ThreadViewport {
  constructor(rootEl, options = {}) {
    this.root = rootEl;
    this.viewport = rootEl.querySelector('.aui-thread-viewport');
    this.scrollButton = rootEl.querySelector('.aui-thread-scroll-to-bottom');
    this.onCopy = typeof options.onCopy === 'function' ? options.onCopy : null;
    this.onCopyImage = typeof options.onCopyImage === 'function' ? options.onCopyImage : null;
    this.onImageDragStart = typeof options.onImageDragStart === 'function' ? options.onImageDragStart : null;
    this.onImageContextMenu = typeof options.onImageContextMenu === 'function' ? options.onImageContextMenu : null;
    this.pinnedToBottom = true;
    this.disclosurePaused = false;
    this.assistantEntries = new Map();
    this.blobUrls = new Set();
    this.lastLightboxCopyAt = 0;
    this.lightbox = this.createLightbox();

    this.viewport.addEventListener('scroll', () => {
      const distance = this.viewport.scrollHeight - this.viewport.scrollTop - this.viewport.clientHeight;
      if (distance > BOTTOM_THRESHOLD_PX) {
        this.pinnedToBottom = false;
      } else {
        // Reaching the bottom manually re-enables follow even after a tool/reasoning disclosure paused it.
        this.pinnedToBottom = true;
      }
      this.disclosurePaused = false;
      this.updateScrollButton();
    });

    this.viewport.addEventListener('click', event => {
      const summary = event?.target?.closest?.('summary');
      if (summary && summary.parentElement?.tagName === 'DETAILS') {
        // Pause immediately before the browser's async `toggle` task fires.
        this.pinnedToBottom = false;
        this.disclosurePaused = true;
      }
    }, true);

    this.viewport.addEventListener('toggle', event => {
      // Pausing auto-scroll when the user toggles a tool/reasoning <details> keeps reading rock-solid.
      const target = event?.target;
      if (target && target.tagName && target.tagName !== 'DETAILS') return;
      this.pinnedToBottom = false;
      this.disclosurePaused = target ? Boolean(target.open) : true;
      this.updateScrollButton();
    }, true);

    this.scrollButton?.addEventListener('click', () => {
      this.scrollToBottom(true);
    });

    const keyTarget = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
      ? window
      : (typeof document !== 'undefined' && typeof document.addEventListener === 'function' ? document : null);
    if (keyTarget) {
      keyTarget.addEventListener('keydown', event => {
        if (this.lightbox.overlay.hidden) return;
        if (event.key === 'Escape') {
          event.preventDefault?.();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          this.closeImagePreview();
          return;
        }
        const key = String(event.key || '').toLowerCase();
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === 'c') {
          const selected = typeof window !== 'undefined' ? window.getSelection?.()?.toString?.() : '';
          if (selected) return;
          event.preventDefault?.();
          event.stopPropagation?.();
          void this.copyLightboxImage();
        }
      }, true);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('copy', event => {
        if (this.lightbox.overlay.hidden) return;
        const selected = typeof window !== 'undefined' ? window.getSelection?.()?.toString?.() : '';
        if (selected) return;
        event.preventDefault?.();
        void this.copyLightboxImage();
      });
    }
  }

  createLightbox() {
    const overlay = document.createElement('div');
    overlay.className = 'aui-image-lightbox';
    overlay.hidden = true;
    overlay.tabIndex = -1;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '图片预览');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aui-image-lightbox-close';
    closeBtn.textContent = '关闭';
    closeBtn.setAttribute('aria-label', '关闭预览');
    closeBtn.addEventListener('click', () => this.closeImagePreview());

    const zoom = document.createElement('button');
    zoom.type = 'button';
    zoom.className = 'aui-image-lightbox-close';
    zoom.textContent = '实际大小';
    zoom.setAttribute('aria-pressed', 'false');
    zoom.addEventListener('click', () => this.setPreviewZoom(overlay.dataset.zoom !== 'actual'));
    const actions = document.createElement('div');
    actions.className = 'aui-image-lightbox-actions';
    actions.append(zoom, closeBtn);

    const region = document.createElement('div');
    region.className = 'aui-image-lightbox-region';
    const img = document.createElement('img');
    img.className = 'aui-image-lightbox-img';
    img.alt = '图片放大预览';
    img.draggable = false;

    const hint = document.createElement('div');
    hint.className = 'aui-image-lightbox-hint';
    hint.textContent = 'Ctrl+C 复制图片 · Esc 关闭';

    const toast = document.createElement('div');
    toast.className = 'aui-image-lightbox-toast';
    toast.setAttribute('aria-live', 'polite');
    toast.hidden = true;

    overlay.addEventListener('click', event => {
      if (event.target === overlay) this.closeImagePreview();
    });

    region.append(img);
    overlay.append(actions, region, hint, toast);
    this.root.append(overlay);
    return { overlay, img, zoom, region, closeBtn, hint, toast, meta: null, originalUrl: null, toastTimer: null };
  }

  showLightboxToast(text, isError = false) {
    if (!this.lightbox?.toast) return;
    if (this.lightbox.toastTimer) {
      clearTimeout(this.lightbox.toastTimer);
      this.lightbox.toastTimer = null;
    }
    this.lightbox.toast.textContent = text;
    this.lightbox.toast.dataset.error = isError ? 'true' : 'false';
    this.lightbox.toast.hidden = !text;
    if (text) {
      this.lightbox.toastTimer = setTimeout(() => {
        this.lightbox.toast.hidden = true;
        this.lightbox.toastTimer = null;
      }, 2400);
    }
  }

  async copyLightboxImage() {
    if (this.lightbox.overlay.hidden || !this.onCopyImage || !this.lightbox.meta) return;
    const now = Date.now();
    if (now - this.lastLightboxCopyAt < 120) return;
    this.lastLightboxCopyAt = now;
    try {
      const res = await this.onCopyImage(this.lightbox.meta);
      if (this.lightbox.overlay.hidden) return;
      if (res && res.ok) {
        this.showLightboxToast(res.original && res.text ? res.text : '已复制图片，可在画布按 Ctrl+V 粘贴', false);
      } else {
        this.showLightboxToast(res?.text || '复制图片失败。', true);
      }
    } catch {
      if (!this.lightbox.overlay.hidden) {
        this.showLightboxToast('复制图片失败。', true);
      }
    }
  }

  setPreviewZoom(actual) {
    const { overlay, zoom, region } = this.lightbox;
    overlay.dataset.zoom = actual ? 'actual' : 'fit';
    zoom.textContent = actual ? '适应窗口' : '实际大小';
    zoom.setAttribute('aria-pressed', String(actual));
    region.scrollLeft = 0;
    region.scrollTop = 0;
  }

  setOriginalPreview(data) {
    if (this.lightbox.overlay.hidden || this.lightbox.meta?.requestId !== data.requestId) return;
    if (!data.image?.data) {
      this.showLightboxToast('原图不可用，仅有预览。', true);
      return;
    }
    try {
      const nextUrl = base64ToBlobUrl(data.image.data, data.image.mimeType);
      if (this.lightbox.originalUrl) URL.revokeObjectURL(this.lightbox.originalUrl);
      this.lightbox.originalUrl = nextUrl;
      this.lightbox.img.src = nextUrl;
      this.lightbox.hint.textContent = '原图 · Ctrl+C 复制图片 · Esc 关闭';
    } catch {
      this.showLightboxToast('原图无法显示，仅有预览。', true);
    }
  }

  isImagePreviewOpen() {
    return Boolean(this.lightbox?.overlay && !this.lightbox.overlay.hidden);
  }

  openImagePreview(src, alt = '图片放大预览', meta = null) {
    this.closeImagePreview();
    this.setPreviewZoom(false);
    this.lightbox.hint.textContent = 'Ctrl+C 复制图片 · Esc 关闭';
    this.lightbox.img.src = src;
    this.lightbox.img.alt = alt;
    this.lightbox.meta = meta;
    this.lastLightboxCopyAt = 0;
    this.showLightboxToast('', false);
    this.lightbox.overlay.hidden = false;
    this.lightbox.closeBtn.focus?.();
  }

  closeImagePreview() {
    if (this.lightbox.toastTimer) {
      clearTimeout(this.lightbox.toastTimer);
      this.lightbox.toastTimer = null;
    }
    this.lightbox.toast.hidden = true;
    this.lightbox.toast.textContent = '';
    this.lightbox.meta = null;
    this.lastLightboxCopyAt = 0;
    this.lightbox.overlay.hidden = true;
    this.lightbox.img.src = '';
    if (this.lightbox.originalUrl) URL.revokeObjectURL(this.lightbox.originalUrl);
    this.lightbox.originalUrl = null;
  }

  createPreviewableImage(src, alt, buttonLabel, meta = null) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aui-message-image-btn';
    btn.setAttribute('aria-label', buttonLabel);
    btn.setAttribute('title', '点击查看大图 · 拖拽到画布 · 右键更多操作');

    const el = document.createElement('img');
    el.alt = alt;
    el.className = 'aui-message-image';
    el.src = src;
    el.draggable = false;

    const preventNativeDrag = event => event.preventDefault?.();
    btn.addEventListener('dragstart', preventNativeDrag);
    el.addEventListener('dragstart', preventNativeDrag);

    let dragState = null;
    let suppressNextClick = false;
    const clearDrag = () => { dragState = null; };
    btn.addEventListener('pointerdown', event => {
      if (!event?.isTrusted || event.button !== 0) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX ?? 0,
        startY: event.clientY ?? 0,
      };
    });
    btn.addEventListener('pointermove', event => {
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
        if (meta && this.onImageDragStart) {
          this.onImageDragStart(meta);
        }
      }
    });
    btn.addEventListener('pointerup', clearDrag);
    btn.addEventListener('pointercancel', clearDrag);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', clearDrag);
    }

    btn.append(el);
    btn.addEventListener('click', () => {
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      this.openImagePreview(src, alt, meta);
    });
    btn.addEventListener('contextmenu', event => {
      if (this.onImageContextMenu) {
        this.onImageContextMenu(event, { src, alt, ...(meta || {}) });
      }
    });
    return btn;
  }

  updateScrollButton() {
    if (!this.scrollButton) return;
    const hasOverflow = this.viewport.scrollHeight - this.viewport.clientHeight > BOTTOM_THRESHOLD_PX;
    this.scrollButton.hidden = !hasOverflow || this.pinnedToBottom;
  }

  scrollToBottom(force = false) {
    if (force) {
      this.pinnedToBottom = true;
      this.disclosurePaused = false;
    }
    if (this.pinnedToBottom) {
      this.viewport.scrollTop = this.viewport.scrollHeight;
    }
    this.updateScrollButton();
  }

  createBlobUrlFromBase64(base64, mimeType = 'image/png') {
    const url = base64ToBlobUrl(base64, mimeType);
    this.blobUrls.add(url);
    return url;
  }

  renderMarkdownInto(container, text) {
    renderSafeMarkdown(container, text, this.onCopy ? { onCopy: this.onCopy } : {});
  }

  appendUserMessage({ text, images = [], files = [] }) {
    const article = document.createElement('article');
    article.className = 'aui-user-message';
    article.setAttribute('aria-label', '用户消息');

    if (images.length > 0) {
      const gallery = document.createElement('div');
      gallery.className = 'aui-user-attachments';
      for (const img of images) {
        const url = this.createBlobUrlFromBase64(img.data, img.mimeType || 'image/png');
        gallery.append(this.createPreviewableImage(url, '已发送参考图', '放大预览参考图', { base64: img.data }));
      }
      article.append(gallery);
    }

    if (files.length > 0) {
      const list = document.createElement('div');
      list.className = 'aui-user-files';
      for (const file of files) {
        const pill = document.createElement('span');
        pill.className = 'aui-user-file-pill';
        const badge = document.createElement('span');
        badge.className = 'aui-user-file-badge';
        const ext = (file.ext || String(file.name || '').split('.').pop() || '文件').toUpperCase().slice(0, 6);
        badge.textContent = ext;
        const meta = document.createElement('span');
        meta.className = 'aui-user-file-meta';
        const nameEl = document.createElement('span');
        nameEl.className = 'aui-user-file-name';
        nameEl.textContent = String(file.name || '附件');
        nameEl.title = nameEl.textContent;
        meta.append(nameEl);
        if (Number.isFinite(file.size) && file.size > 0) {
          const sizeEl = document.createElement('span');
          sizeEl.className = 'aui-user-file-size';
          sizeEl.textContent = file.size < 1024
            ? `${file.size} B`
            : file.size < 1024 * 1024
              ? `${(file.size / 1024).toFixed(file.size >= 100 * 1024 ? 0 : 1)} KB`
              : `${(file.size / (1024 * 1024)).toFixed(1)} MB`;
          meta.append(sizeEl);
        }
        pill.append(badge, meta);
        list.append(pill);
      }
      article.append(list);
    }

    if (text && text.length > 0) {
      const bubble = document.createElement('div');
      bubble.className = 'aui-user-message-content';
      bubble.textContent = text;
      article.append(bubble);
    }

    this.viewport.append(article);
    this.scrollToBottom(true);
    return article;
  }

  ensureAssistantMessage(messageId) {
    const key = String(messageId);
    const existing = this.assistantEntries.get(key);
    if (existing) return existing;

    const article = document.createElement('article');
    article.className = 'aui-assistant-message';
    article.dataset.messageId = key;
    article.dataset.streaming = 'true';
    article.setAttribute('aria-label', 'Pi 回复');

    const reasoningGroup = document.createElement('div');
    reasoningGroup.className = 'aui-reasoning-group';
    reasoningGroup.hidden = true;
    const reasoningDetails = document.createElement('details');
    reasoningDetails.className = 'aui-reasoning-details';
    const reasoningSummary = document.createElement('summary');
    reasoningSummary.className = 'aui-reasoning-summary';
    reasoningSummary.textContent = '思考过程';
    const reasoningBody = document.createElement('div');
    reasoningBody.className = 'aui-reasoning-body';
    reasoningDetails.append(reasoningSummary, reasoningBody);
    reasoningGroup.append(reasoningDetails);

    const toolGroup = document.createElement('div');
    toolGroup.className = 'aui-tool-group';
    toolGroup.hidden = true;
    const toolDetails = document.createElement('details');
    toolDetails.className = 'aui-tool-details';
    const toolSummary = document.createElement('summary');
    toolSummary.className = 'aui-tool-summary';
    toolSummary.textContent = '工具过程';
    const toolList = document.createElement('ul');
    toolList.className = 'aui-tool-list';
    toolDetails.append(toolSummary, toolList);
    toolGroup.append(toolDetails);

    const content = document.createElement('div');
    content.className = 'aui-assistant-content';

    const imagesWrap = document.createElement('div');
    imagesWrap.className = 'aui-assistant-images';
    imagesWrap.hidden = true;

    const resultsSlot = document.createElement('div');
    resultsSlot.className = 'aui-assistant-results';
    resultsSlot.hidden = true;

    const streamingIndicator = document.createElement('span');
    streamingIndicator.className = 'aui-streaming-indicator';
    streamingIndicator.textContent = '●';
    streamingIndicator.setAttribute('aria-label', '正在生成');

    const errorBox = document.createElement('div');
    errorBox.className = 'aui-message-error';
    errorBox.hidden = true;

    const abortedNote = document.createElement('div');
    abortedNote.className = 'aui-message-aborted';
    abortedNote.textContent = '已停止';
    abortedNote.hidden = true;

    article.append(reasoningGroup, toolGroup, content, imagesWrap, resultsSlot, streamingIndicator, abortedNote, errorBox);
    this.viewport.append(article);

    const entry = {
      article,
      reasoningGroup,
      reasoningBody,
      toolGroup,
      toolSummary,
      toolList,
      content,
      imagesWrap,
      resultsSlot,
      streamingIndicator,
      abortedNote,
      errorBox,
      text: '',
      thinking: '',
      tools: new Map(),
    };
    this.assistantEntries.set(key, entry);
    this.scrollToBottom();
    return entry;
  }

  appendAssistantTextDelta(messageId, delta) {
    const entry = this.ensureAssistantMessage(messageId);
    entry.text += delta;
    this.renderMarkdownInto(entry.content, entry.text);
    this.scrollToBottom();
  }

  appendAssistantThinkingDelta(messageId, delta) {
    const entry = this.ensureAssistantMessage(messageId);
    entry.thinking += delta;
    entry.reasoningBody.textContent = truncateSafeText(entry.thinking, MAX_REASONING_CHARS);
    entry.reasoningGroup.hidden = !entry.thinking.trim();
    this.scrollToBottom();
  }

  upsertToolEvent(messageId, { id, name, status, args, detail, durationMs, isError }) {
    const entry = this.ensureAssistantMessage(messageId ?? this.lastAssistantId() ?? 'tool');
    const toolKey = id || name || `tool-${entry.tools.size + 1}`;
    let tool = entry.tools.get(toolKey);
    const now = Date.now();
    if (!tool) {
      const li = document.createElement('li');
      li.className = 'aui-tool-item';
      const title = document.createElement('div');
      title.className = 'aui-tool-title';
      const argsBox = document.createElement('pre');
      argsBox.className = 'aui-tool-args';
      argsBox.hidden = true;
      const output = document.createElement('pre');
      output.className = 'aui-tool-detail';
      output.hidden = true;
      li.append(title, argsBox, output);
      entry.toolList.append(li);
      tool = {
        li,
        title,
        argsBox,
        output,
        name: name || '工具',
        status: status || '运行中',
        isError: false,
        startedAt: now,
        durationMs: null,
      };
      entry.tools.set(toolKey, tool);
    }

    if (name) tool.name = name;
    if (status) tool.status = status;
    if (typeof isError === 'boolean') tool.isError = isError;
    if (typeof durationMs === 'number' && Number.isFinite(durationMs)) {
      tool.durationMs = durationMs;
    } else if ((status === '完成' || status === '失败') && tool.durationMs === null && tool.startedAt) {
      const elapsed = now - tool.startedAt;
      if (elapsed > 0) tool.durationMs = elapsed;
    }

    const dur = formatDuration(tool.durationMs);
    const statusLabel = dur ? `${tool.status} · ${dur}` : tool.status;
    tool.title.textContent = `${tool.name} · ${statusLabel}`;
    tool.li.dataset.error = tool.isError ? 'true' : 'false';

    if (typeof args === 'string' && args.trim()) {
      tool.argsBox.textContent = `参数：${truncateSafeText(args, MAX_TOOL_ARGS_CHARS)}`;
      tool.argsBox.hidden = false;
    }
    if (typeof detail === 'string' && detail.trim()) {
      tool.output.textContent = truncateSafeText(detail, MAX_TOOL_DETAIL_CHARS);
      tool.output.hidden = false;
    }

    entry.toolGroup.hidden = false;
    const count = entry.tools.size;
    entry.toolSummary.textContent = count > 1
      ? `${tool.name} · ${statusLabel}（共 ${count} 项）`
      : `${tool.name} · ${statusLabel}`;
    this.scrollToBottom();
  }

  finishAssistantMessage(messageId, { text, thinking, stopReason, errorMessage, images = [] }) {
    const entry = this.ensureAssistantMessage(messageId);
    if (typeof text === 'string' && text.length > 0) {
      entry.text = text;
      this.renderMarkdownInto(entry.content, entry.text);
    }
    if (typeof thinking === 'string' && thinking.length > 0) {
      entry.thinking = thinking;
      entry.reasoningBody.textContent = truncateSafeText(entry.thinking, MAX_REASONING_CHARS);
      entry.reasoningGroup.hidden = false;
    }
    if (Array.isArray(images) && images.length > 0) {
      entry.imagesWrap.replaceChildren();
      for (const img of images) {
        if (!img?.data) continue;
        const url = this.createBlobUrlFromBase64(img.data, img.mimeType || 'image/png');
        entry.imagesWrap.append(this.createPreviewableImage(url, 'Pi 返回图片', '放大预览生成图片', { base64: img.data }));
      }
      entry.imagesWrap.hidden = false;
    }
    if (stopReason === 'aborted') {
      entry.article.dataset.aborted = 'true';
      entry.abortedNote.hidden = false;
    } else if (stopReason === 'error' || errorMessage) {
      entry.errorBox.textContent = errorMessage || '模型返回错误。';
      entry.errorBox.hidden = false;
    }
    entry.article.dataset.streaming = 'false';
    entry.streamingIndicator.hidden = true;
    this.scrollToBottom();
  }

  settleAll({ aborted = false } = {}) {
    for (const entry of this.assistantEntries.values()) {
      const wasStreaming = entry.article.dataset.streaming === 'true';
      entry.article.dataset.streaming = 'false';
      entry.streamingIndicator.hidden = true;
      if (aborted && wasStreaming) {
        entry.article.dataset.aborted = 'true';
        entry.abortedNote.hidden = false;
      }
    }
    this.updateScrollButton();
  }

  clear() {
    this.closeImagePreview();
    for (const url of this.blobUrls) {
      URL.revokeObjectURL?.(url);
    }
    this.blobUrls.clear();
    this.assistantEntries.clear();
    this.viewport.replaceChildren();
    this.pinnedToBottom = true;
    this.viewport.scrollTop = 0;
    this.updateScrollButton();
  }

  attachResultElement(messageId, element) {
    if (!element) return;
    const entry = this.ensureAssistantMessage(messageId ?? this.lastAssistantId() ?? 'result');
    const prevParent = element.parentNode ?? element.parentElement ?? null;
    if (prevParent && prevParent !== entry.resultsSlot) {
      element.remove?.();
      if (prevParent.className?.split(/\s+/).includes('aui-assistant-results') && prevParent.children.length === 0) {
        prevParent.hidden = true;
      }
    }
    if (element.parentNode !== entry.resultsSlot) {
      entry.resultsSlot.append(element);
    }
    entry.resultsSlot.hidden = false;
    this.scrollToBottom();
  }

  lastAssistantId() {
    let last = null;
    for (const key of this.assistantEntries.keys()) last = key;
    return last;
  }
}
