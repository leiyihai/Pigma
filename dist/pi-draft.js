const draft = document.querySelector('textarea');
const composerBox = document.querySelector('.pi-composer-box');
const attachments = document.querySelector('.pi-composer-box ul');
const dropOverlay = document.querySelector('[data-role="drop-overlay"]');
const status = document.querySelector('.pi-composer [role="status"]') || document.querySelector('[role="status"]');
const hint = status.textContent;
const IDLE_MESSAGES = new Set(['', hint, '就绪']);
const MIN_DRAFT_HEIGHT = 28;
const MAX_DRAFT_HEIGHT = 168;
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_FILES = 6;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

const IMAGE_MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const FILE_MIME_BY_EXT = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  rtf: 'application/rtf',
  log: 'text/plain',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  json: 'application/json',
  jsonc: 'application/json',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  toml: 'application/toml',
  xml: 'application/xml',
  ini: 'text/plain',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  ts: 'text/typescript',
  tsx: 'text/typescript',
  jsx: 'text/javascript',
  py: 'text/x-python',
  sql: 'application/sql',
  svg: 'image/svg+xml',
};

const imageEntries = [];
const fileEntries = [];
const listeners = new Set();
let clipboardFilesRequester = null;
let imagePreviewer = null;

const SVG_NS = 'http://www.w3.org/2000/svg';

const createRemoveIcon = () => {
  const make = (tag, attrs) => {
    const el = typeof document.createElementNS === 'function'
      ? document.createElementNS(SVG_NS, tag)
      : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  };
  const svg = make('svg', {
    class: 'pi-thumb-remove-icon',
    width: 10,
    height: 10,
    viewBox: '0 0 12 12',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.append(make('path', {
    d: 'M3 3L9 9M9 3L3 9',
    stroke: 'currentColor',
    'stroke-width': '1.6',
    'stroke-linecap': 'round',
  }));
  return svg;
};

const notifyChange = () => {
  for (const listener of listeners) listener();
};

let sessionStatusTimer = null;
const setStatus = (text, isError = false) => {
  if (sessionStatusTimer !== null) clearTimeout(sessionStatusTimer);
  sessionStatusTimer = null;
  const normalized = String(text ?? '');
  status.textContent = normalized;
  status.dataset.error = isError ? 'true' : 'false';
  status.dataset.idle = (!isError && IDLE_MESSAGES.has(normalized.trim())) ? 'true' : 'false';
  if (!isError && normalized === '已切换历史会话') {
    sessionStatusTimer = setTimeout(() => setStatus(''), 2000);
  }
};
status.dataset.idle = 'true';

const fileExtension = name => {
  const raw = String(name || '').trim();
  const dot = raw.lastIndexOf('.');
  if (dot <= 0 || dot === raw.length - 1) return '';
  return raw.slice(dot + 1).toLowerCase();
};

const formatSize = bytes => {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 100 * 1024 ? 0 : 1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const classifyFile = file => {
  const name = String(file?.name || '');
  const ext = fileExtension(name);
  const rawMime = String(file?.type || '').toLowerCase();
  if (ALLOWED_IMAGE_MIMES.has(rawMime)) {
    return { kind: 'image', mimeType: rawMime, ext: ext || rawMime.slice(6) };
  }
  if (ext && IMAGE_MIME_BY_EXT[ext]) {
    return { kind: 'image', mimeType: IMAGE_MIME_BY_EXT[ext], ext };
  }
  if (ext && FILE_MIME_BY_EXT[ext]) {
    return { kind: 'file', mimeType: rawMime || FILE_MIME_BY_EXT[ext], ext };
  }
  if (rawMime.startsWith('text/')) {
    return { kind: 'file', mimeType: rawMime, ext: ext || 'txt' };
  }
  return null;
};

const base64ToBlob = (base64, mimeType) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
};

const addImageEntry = ({ file, mimeType, dataBase64 = null, continueEditId = null }) => {
  if (file.size > MAX_IMAGE_BYTES || imageEntries.length >= MAX_IMAGES) {
    setStatus('最多保留 4 张参考图，每张不超过 16 MiB', true);
    return false;
  }
  const item = document.createElement('li');
  item.className = 'pi-image-thumb';
  item.dataset.attachmentKind = 'image';
  const preview = document.createElement('img');
  const remove = document.createElement('button');
  const url = URL.createObjectURL(file);
  const entry = { file, url, item, mimeType, dataBase64, continueEditId };
  imageEntries.push(entry);
  preview.alt = '参考图预览';
  preview.src = url;
  preview.className = 'pi-image-thumb-preview';
  preview.title = '点击查看大图';
  remove.type = 'button';
  remove.className = 'pi-image-thumb-remove';
  remove.setAttribute('aria-label', '移除参考图');
  remove.setAttribute('title', '移除参考图');
  remove.append(createRemoveIcon());
  const discard = () => {
    const idx = imageEntries.indexOf(entry);
    if (idx >= 0) imageEntries.splice(idx, 1);
    URL.revokeObjectURL(url);
    item.remove();
    notifyChange();
  };
  preview.addEventListener('error', () => {
    discard();
    setStatus('无法预览这张图片', true);
  }, { once: true });
  preview.addEventListener('click', () => {
    imagePreviewer?.({
      url: entry.url,
      mimeType: entry.mimeType,
      base64: entry.dataBase64,
    });
  });
  remove.addEventListener('click', event => {
    event?.stopPropagation?.();
    discard();
    setStatus(hint, false);
    draft.focus();
  });
  item.append(preview, remove);
  attachments.append(item);
  notifyChange();
  return true;
};

const addDocumentEntry = ({ file, name, size, ext, mimeType, dataBase64 = null }) => {
  if (size > MAX_FILE_BYTES || fileEntries.length >= MAX_FILES) {
    setStatus('最多附加 6 个文档文件，单个不超过 20 MiB', true);
    return false;
  }
  const displayName = name || file?.name || `附件.${ext || 'txt'}`;
  const badgeText = (ext || '文件').toUpperCase().slice(0, 6);
  const item = document.createElement('li');
  item.className = 'pi-file-chip';
  item.dataset.attachmentKind = 'file';

  const badge = document.createElement('span');
  badge.className = 'pi-file-badge';
  badge.textContent = badgeText;

  const meta = document.createElement('span');
  meta.className = 'pi-file-meta';
  const nameSpan = document.createElement('span');
  nameSpan.className = 'pi-file-name';
  nameSpan.textContent = displayName;
  nameSpan.title = displayName;
  const sizeSpan = document.createElement('span');
  sizeSpan.className = 'pi-file-size';
  sizeSpan.textContent = formatSize(size);
  meta.append(nameSpan, sizeSpan);

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = '移除';
  remove.setAttribute('aria-label', `移除附件 ${displayName}`);

  const entry = { file, name: displayName, size, ext: ext || '', mimeType, dataBase64, item };
  fileEntries.push(entry);

  remove.addEventListener('click', () => {
    const idx = fileEntries.indexOf(entry);
    if (idx >= 0) fileEntries.splice(idx, 1);
    item.remove();
    setStatus(hint, false);
    notifyChange();
    draft.focus();
  });

  item.append(badge, meta, remove);
  attachments.append(item);
  notifyChange();
  return true;
};

const ingestFileList = files => {
  if (!files || !files.length) return 0;
  let added = 0;
  const unsupported = [];
  for (const file of files) {
    const info = classifyFile(file);
    if (!info) {
      unsupported.push(file.name || file.type || '未知文件');
      continue;
    }
    if (info.kind === 'image') {
      if (addImageEntry({ file, mimeType: info.mimeType })) added += 1;
    } else if (addDocumentEntry({
      file,
      name: file.name,
      size: file.size,
      ext: info.ext,
      mimeType: info.mimeType,
    })) {
      added += 1;
    }
  }
  if (unsupported.length > 0 && added === 0) {
    setStatus(`不支持的文件格式：${unsupported.slice(0, 2).join('、')}`, true);
  } else if (unsupported.length > 0) {
    setStatus(`已附加 ${added} 项，跳过不支持的文件：${unsupported[0]}`, true);
  } else if (added > 0) {
    setStatus(hint, false);
  }
  return added;
};

const addExternalAttachments = items => {
  if (!Array.isArray(items) || items.length === 0) return 0;
  let added = 0;
  for (const item of items) {
    if (!item?.data) continue;
    if (item.kind === 'image') {
      const mimeType = ALLOWED_IMAGE_MIMES.has(item.mimeType) ? item.mimeType : 'image/png';
      const blob = base64ToBlob(item.data, mimeType);
      if (addImageEntry({
        file: blob,
        mimeType,
        dataBase64: item.data,
        continueEditId: item.continueEditId ?? null,
      })) added += 1;
    } else if (item.kind === 'file') {
      const name = String(item.name || '附件.txt');
      const ext = fileExtension(name);
      const mimeType = item.mimeType || FILE_MIME_BY_EXT[ext] || 'application/octet-stream';
      const size = Number.isFinite(item.size) ? item.size : Math.floor((item.data.length * 3) / 4);
      if (addDocumentEntry({ file: null, name, size, ext, mimeType, dataBase64: item.data })) added += 1;
    }
  }
  if (added > 0) setStatus(hint, false);
  return added;
};

const syncDraftHeight = () => {
  if (!draft?.style) return;
  draft.style.height = 'auto';
  const rawHeight = Number(draft.scrollHeight);
  const measured = Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : MIN_DRAFT_HEIGHT;
  const clamped = Math.min(Math.max(measured, MIN_DRAFT_HEIGHT), MAX_DRAFT_HEIGHT);
  draft.style.height = `${clamped}px`;
  draft.style.overflowY = measured > MAX_DRAFT_HEIGHT ? 'auto' : 'hidden';
};
syncDraftHeight();

draft.addEventListener('input', () => {
  syncDraftHeight();
  notifyChange();
});

draft.addEventListener('paste', event => {
  const files = Array.from(event.clipboardData?.files ?? []);
  if (files.length > 0) {
    event.preventDefault();
    ingestFileList(files);
    return;
  }
  const plainText = event.clipboardData?.getData?.('text/plain') ?? '';
  if (!plainText && typeof clipboardFilesRequester === 'function') {
    // WebView2 can omit non-image CF_HDROP files from clipboardData.files; ask the native host
    void clipboardFilesRequester().then(res => {
      if (!res) return;
      if (Array.isArray(res.items) && res.items.length > 0) {
        addExternalAttachments(res.items);
      }
      if (res.error) {
        setStatus(res.error, true);
      }
    });
  }
});

// Prevent browser navigation on dropped files and allow dropping files anywhere in the panel
let dragDepth = 0;
const setDragOver = active => {
  if (composerBox) composerBox.dataset.dragOver = active ? 'true' : 'false';
  if (dropOverlay) dropOverlay.hidden = !active;
};
const hasFileTransfer = event => Boolean(event?.dataTransfer?.types?.includes?.('Files'));

document.addEventListener('dragenter', event => {
  if (!hasFileTransfer(event)) return;
  event.preventDefault();
  dragDepth += 1;
  setDragOver(true);
});

document.addEventListener('dragover', event => {
  event.preventDefault();
  if (!hasFileTransfer(event)) return;
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  setDragOver(true);
});

document.addEventListener('dragleave', event => {
  if (!hasFileTransfer(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) setDragOver(false);
});

document.addEventListener('drop', event => {
  event.preventDefault();
  dragDepth = 0;
  setDragOver(false);
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length > 0) ingestFileList(files);
});

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('blur', () => {
    dragDepth = 0;
    setDragOver(false);
  });
}

window.MyFigmaPiDraft = {
  getDraftText: () => draft.value,
  getRemainingImageSlots: () => MAX_IMAGES - imageEntries.length,
  getAttachments: () => imageEntries.map(({ file, url, mimeType, dataBase64, continueEditId }) => ({
    file, url, mimeType, dataBase64, continueEditId,
  })),
  getFileAttachments: () => fileEntries.map(({ file, name, size, ext, mimeType, dataBase64 }) => ({
    file, name, size, ext, mimeType, dataBase64,
  })),
  addExternalAttachments,
  _setClipboardFilesRequester: fn => {
    clipboardFilesRequester = typeof fn === 'function' ? fn : null;
  },
  _setImagePreviewer: fn => {
    imagePreviewer = typeof fn === 'function' ? fn : null;
  },
  clearDraft: () => {
    draft.value = '';
    while (imageEntries.length > 0) {
      const entry = imageEntries.pop();
      URL.revokeObjectURL(entry.url);
      entry.item.remove();
    }
    while (fileEntries.length > 0) {
      const entry = fileEntries.pop();
      entry.item.remove();
    }
    syncDraftHeight();
    notifyChange();
  },
  syncHeight: syncDraftHeight,
  setStatus,
  onChange: cb => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
};
