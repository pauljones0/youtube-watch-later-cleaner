const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadBridge({ fetchImpl, ytcfg } = {}) {
  const listeners = [];
  const pendingFetches = [];
  const window = {
    ytcfg: ytcfg || { data_: { INNERTUBE_API_KEY: 'k', INNERTUBE_CONTEXT: { client: {} } } },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    postMessage(data) { queueMicrotask(() => listeners.forEach(fn => fn({ source: window, data }))); },
    fetch: fetchImpl || (async (url, options) => {
      pendingFetches.push({ url, options });
      return { status: 200, text: async () => '{"ok":true}' };
    })
  };
  const context = vm.createContext({
    window, document: {
      addEventListener() {},
      querySelector() { return { data: { setVideoId: 'row1', videoId: 'vid1' } }; }
    },
    CSS: { escape: value => value },
    AbortController, setInterval() { return 1; }, queueMicrotask, console,
    fetch: (...args) => window.fetch(...args)
  });
  context.globalThis = context;
  vm.runInContext(fs.readFileSync(require.resolve('../page-bridge.js'), 'utf8'), context);
  const request = (type, payload = {}) => new Promise((resolve, reject) => {
    const id = `t-${Math.random()}`;
    const onMessage = event => {
      if (event.data?.dir === 'response' && event.data.id === id) {
        listeners.splice(listeners.indexOf(onMessage), 1);
        if (event.data.error) reject(new Error(event.data.error.message));
        else resolve(event.data.result);
      }
    };
    listeners.push(onMessage);
    window.postMessage({ source: 'youtube-watch-later-cleaner', dir: 'request', id, type, ...payload });
  });
  return { window, request, pendingFetches, listeners };
}

test('MAIN-world bridge returns cloned ytcfg and playlist node data', async () => {
  const bridge = loadBridge();
  const config = await bridge.request('config');
  assert.equal(config.INNERTUBE_API_KEY, 'k');
  const data = await bridge.request('nodeData', { ref: 'abc' });
  assert.equal(data.setVideoId, 'row1');
});

test('MAIN-world bridge fetch uses page credentials and can be aborted', async () => {
  let abortSeen = false;
  const bridge = loadBridge({
    fetchImpl: (url, options) => new Promise((_, reject) => {
      options.signal.addEventListener('abort', () => {
        abortSeen = true;
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      });
    })
  });
  const pending = bridge.request('fetch', {
    requestId: 'r1', url: 'https://www.youtube.com/youtubei/v1/browse', headers: {}, body: '{}'
  });
  await new Promise(r => setImmediate(r));
  await bridge.request('abort', { requestId: 'r1' });
  await assert.rejects(pending, /Aborted/);
  assert.equal(abortSeen, true);
});
