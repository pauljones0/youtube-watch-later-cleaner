const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const C = require('../cleaner-core.js');

function harness() {
  let listener, scanHandler = async () => [];
  const config = { INNERTUBE_API_KEY: 'test', INNERTUBE_CONTEXT: { client: {} }, SESSION_INDEX: 0 };
  C.Cleaner.prototype.ready = async run => { run.identity = 'test'; };
  C.Cleaner.prototype.scan = async function (run) { return scanHandler(run, this); };
  const context = vm.createContext({ WLCCore: C, console, AbortController, TextEncoder, URL, crypto: globalThis.crypto,
    setTimeout, clearTimeout, location: { href: 'https://www.youtube.com/playlist?list=WL' },
    window: { ytcfg: { data_: config }, addEventListener() {} },
    document: { cookie: 'SAPISID=test', addEventListener() {} },
    browser: {
      runtime: { getManifest: () => ({ version: '3.2.0' }), sendMessage: async () => {},
        onMessage: { addListener(fn) { listener = fn; } } },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    } });
  const source = fs.readFileSync(require.resolve('../content.js'), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf('  function navigation()')) + 'globalThis.estimateForTest = estimate;})();', context);
  context.WatchLaterCleaner.a.onState = () => {};
  return { context, cleaner: context.WatchLaterCleaner, estimate: context.estimateForTest,
    setScan: fn => { scanHandler = fn; }, command: message => listener(message) };
}

test('estimate returns rule-specific counts and example matches', async () => {
  const h = harness();
  h.setScan(async () => [
    { setVideoId: 'a', title: 'Camera Review', channel: 'Tech', watchedPercent: 0 },
    { setVideoId: 'b', title: 'Cooking', channel: 'Food', watchedPercent: 100 }
  ]);
  const result = await h.estimate(90, { rule: 'match', titlePattern: 'camera' });
  assert.equal(result.total, 2); assert.equal(result.matching, 1);
  assert.equal(result.examples.length, 1); assert.equal(result.examples[0].title, 'Camera Review');
  assert.equal(result.examples[0].channel, 'Tech');
});

test('estimate rejects while cleaning is running', async () => {
  const h = harness(); h.cleaner.state.running = true;
  await assert.rejects(h.estimate(90, { rule: 'watched' }), error => error.code === 'busy');
});

test('Start aborts an outstanding preview before accepting a run', async () => {
  const h = harness(); let previewController;
  h.setScan(async (run, cleaner) => {
    if (cleaner === h.cleaner) return [];
    previewController = run.controller;
    return new Promise((_, reject) => run.controller.signal.addEventListener('abort', () => reject(new C.Failure('Stopped.', 'cancelled')), { once: true }));
  });
  const preview = h.estimate(90, { rule: 'watched' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(previewController.signal.aborted, false);
  const response = await h.command({ command: 'start', threshold: 90, rule: 'watched' });
  assert.equal(response.accepted, true); assert.equal(previewController.signal.aborted, true);
  await assert.rejects(preview, error => error.code === 'cancelled');
  await h.cleaner.stop();
});
