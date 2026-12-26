/* MAIN-world bridge. Isolated content scripts cannot read YouTube page objects. */
(() => {
  'use strict';
  if (globalThis.__wlcPageBridge) return;
  globalThis.__wlcPageBridge = true;
  const SOURCE = 'youtube-watch-later-cleaner';
  const pending = new Map();
  const aborted = new Set();

  function clone(value) {
    try { return JSON.parse(JSON.stringify(value ?? null)); }
    catch (_) { return null; }
  }
  function reply(id, payload) {
    window.postMessage({ source: SOURCE, dir: 'response', id, ...payload }, '*');
  }
  function publishConfig() {
    window.postMessage({ source: SOURCE, dir: 'event', type: 'config', config: clone(window.ytcfg?.data_ || null) }, '*');
  }
  function nodeData(ref) {
    if (!ref) return null;
    const node = document.querySelector(`[data-wlc-ref="${CSS.escape(ref)}"]`);
    if (!node) return null;
    return clone(node.data || node.__data?.data || null);
  }

  window.addEventListener('message', event => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== SOURCE || msg.dir !== 'request') return;
    try {
      if (msg.type === 'config') {
        const config = clone(window.ytcfg?.data_ || null);
        reply(msg.id, { result: config });
        publishConfig();
        return;
      }
      if (msg.type === 'nodeData') {
        reply(msg.id, { result: nodeData(msg.ref) });
        return;
      }
      if (msg.type === 'abort') {
        aborted.add(msg.requestId);
        pending.get(msg.requestId)?.abort();
        reply(msg.id, { result: true });
        return;
      }
      if (msg.type === 'fetch') {
        if (aborted.has(msg.requestId)) {
          reply(msg.id, { error: { name: 'AbortError', message: 'Aborted' } });
          return;
        }
        const controller = new AbortController();
        pending.set(msg.requestId, controller);
        window.fetch(msg.url, {
          method: 'POST',
          headers: msg.headers,
          body: msg.body,
          credentials: 'include',
          signal: controller.signal
        }).then(async response => {
          reply(msg.id, { result: { status: response.status, text: String(await response.text()) } });
        }).catch(error => {
          reply(msg.id, { error: { name: error?.name || 'Error', message: String(error?.message || error) } });
        }).finally(() => pending.delete(msg.requestId));
        return;
      }
      reply(msg.id, { error: { message: 'Unknown bridge request.' } });
    } catch (error) {
      reply(msg.id, { error: { message: String(error?.message || error) } });
    }
  });

  publishConfig();
  document.addEventListener('yt-navigate-finish', publishConfig);
  setInterval(publishConfig, 1000);
})();
