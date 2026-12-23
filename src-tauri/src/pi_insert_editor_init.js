(() => {
  const wv = window.chrome?.webview;
  if (!wv || window !== window.top) return;
  let buf = null, view = null, id = null;
  wv.addEventListener('sharedbufferreceived', (event) => {
    const data = event.additionalData;
    if (!data || data.kind !== 'myfigma-pi-insert-gate' || typeof data.id !== 'string') return;
    const next = event.getBuffer();
    if (!next || next.byteLength < 8) return;
    if (buf && buf !== next) {
      try { wv.releaseBuffer(buf); } catch {}
    }
    buf = next;
    view = new DataView(buf);
    id = data.id;
  });
  Object.defineProperty(window, '__myfigmaPiGate', {
    value: Object.freeze({
      id: () => id,
      matches: (expectedId, lo, hi) =>
        !!view && id === expectedId &&
        view.getBigUint64(0, true) === ((BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0)),
    }),
    configurable: false,
    writable: false,
  });
})();
