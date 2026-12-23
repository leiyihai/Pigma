const draft = document.querySelector('textarea');
const attachments = document.querySelector('ul');
const status = document.querySelector('.pi-composer [role="status"]') || document.querySelector('[role="status"]');
const hint = status.textContent;
const IDLE_MESSAGES = new Set(['', hint, '就绪']);
const entries = [];
const listeners = new Set();

const notifyChange = () => {
  for (const listener of listeners) listener();
};

const setStatus = (text, isError = false) => {
  const normalized = String(text ?? '');
  status.textContent = normalized;
  status.dataset.error = isError ? 'true' : 'false';
  status.dataset.idle = (!isError && IDLE_MESSAGES.has(normalized.trim())) ? 'true' : 'false';
};
status.dataset.idle = 'true';

draft.addEventListener('input', notifyChange);

draft.addEventListener('paste', event => {
  const images = Array.from(event.clipboardData?.files ?? []).filter(file => file.type === 'image/png');
  if (!images.length) return;
  event.preventDefault();
  setStatus(hint, false);
  for (const image of images) {
    if (image.size > 16 * 1024 * 1024 || attachments.childElementCount >= 4) {
      setStatus('最多保留 4 张参考图，每张不超过 16 MiB', true);
      break;
    }
    const item = document.createElement('li');
    const preview = document.createElement('img');
    const remove = document.createElement('button');
    const url = URL.createObjectURL(image);
    const entry = { file: image, url, item };
    entries.push(entry);
    preview.alt = '参考 PNG 预览';
    preview.src = url;
    remove.type = 'button';
    remove.textContent = '移除';
    remove.setAttribute('aria-label', '移除参考 PNG');
    const discard = () => {
      const idx = entries.indexOf(entry);
      if (idx >= 0) entries.splice(idx, 1);
      URL.revokeObjectURL(url);
      item.remove();
      notifyChange();
    };
    preview.addEventListener('error', () => {
      discard();
      setStatus('无法预览这张 PNG', true);
    }, { once: true });
    remove.addEventListener('click', () => {
      discard();
      setStatus(hint, false);
      draft.focus();
    });
    item.append(preview, remove);
    attachments.append(item);
    notifyChange();
  }
});

window.MyFigmaPiDraft = {
  getDraftText: () => draft.value,
  getAttachments: () => entries.map(({ file, url }) => ({ file, url })),
  clearDraft: () => {
    draft.value = '';
    while (entries.length > 0) {
      const entry = entries.pop();
      URL.revokeObjectURL(entry.url);
      entry.item.remove();
    }
    notifyChange();
  },
  setStatus,
  onChange: cb => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
};

// No drops or default navigation to dropped files in the local webview
for (const type of ['dragover', 'drop']) document.addEventListener(type, event => event.preventDefault());
