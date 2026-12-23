(() => {
  // Injected only in the acceptance sibling. No fetch, remote frame, or
  // Tauri IPC is used, and the controls need a native enable response.
  const host = window.chrome?.webview;
  if (!host || window !== window.top || location.href !== 'http://tauri.localhost/pi-draft.html') return;
  const send = (action, fields) => host.postMessage(JSON.stringify({ action, ...fields }));
  let card, open, preview, insert, copy, prompt, label, confirm, cancel, status;
  let ticket = null;
  const button = (text, action) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = text;
    element.setAttribute('aria-label', text);
    element.addEventListener('click', event => { if (event.isTrusted && !document.hidden) action(); });
    return element;
  };
  const clear = () => { ticket = null; prompt.hidden = true; };
  const busy = (text) => { insert.disabled = true; copy.disabled = true; status.textContent = text; };
  host.addEventListener('message', ({ data }) => {
    if (data?.kind === 'enabled' && !card) {
      card = document.createElement('section');
      card.className = 'pi-insert';
      card.setAttribute('aria-label', '验收测试结果');
      open = button('打开测试结果', () => send('preview'));
      preview = document.createElement('img');
      preview.alt = '内置验收 PNG';
      preview.width = 24;
      preview.height = 24;
      preview.hidden = true;
      insert = button('插入当前页面', () => { clear(); busy('正在确认目标…'); send('propose'); });
      copy = button('复制图片', () => send('copy'));
      insert.hidden = copy.hidden = true;
      prompt = document.createElement('div');
      prompt.hidden = true;
      label = document.createElement('p');
      confirm = button('确认插入', () => {
        if (ticket === null) return;
        const current = ticket;
        clear();
        busy('正在插入…');
        send('confirm', { ticket: current });
      });
      cancel = button('取消', () => {
        if (ticket === null) return;
        const current = ticket;
        send('cancel', { ticket: current });
        clear();
        status.textContent = '已取消。';
      });
      prompt.append(label, confirm, cancel);
      status = document.createElement('p');
      status.setAttribute('role', 'status');
      card.append(open, preview, insert, copy, prompt, status);
      document.querySelector('main').append(card);
    } else if (card && data?.kind === 'preview' && !preview.src) {
      preview.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data.png), c => c.charCodeAt(0))], { type: 'image/png' }));
      open.hidden = true;
      preview.hidden = insert.hidden = copy.hidden = false;
    } else if (card && data?.kind === 'confirm') {
      insert.disabled = copy.disabled = false;
      status.textContent = '';
      ticket = data.ticket;
      label.textContent = `文件「${data.target.fileName}」 / 页面「${data.target.pageName}」 · 页签 ${data.tab} · 文件键 ${data.target.fileKey} · 页面 ID ${data.target.pageId}`;
      prompt.hidden = false;
    } else if (card && data?.kind === 'status') {
      insert.disabled = copy.disabled = false;
      status.textContent = data.text;
    }
  });
  const ready = () => { if (!card && !document.hidden && document.querySelector('main')) send('ready'); };
  document.addEventListener('DOMContentLoaded', ready, { once: true });
  document.addEventListener('visibilitychange', ready);
})();
