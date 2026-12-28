const { test } = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const C = require('../cleaner-core.js');
async function popup({ reject = false, threshold = 80, statusReply, estimateReply, stored } = {}) {
  const storedResult = stored !== undefined ? stored : { cleanerSettings: { sliderThreshold: threshold, advancedOpen: true } };
  const elements = {}, sent = [], timers = []; let ready, receive, refresh; let statusReads = 0;
  let state = { documentId: 'doc1', revision: 0, phase: 'idle', running: false, count: 0, observed: 0, remaining: null };
  function element(id) { return elements[id] ||= { hidden: false, disabled: false, textContent: '', value: '', style: {}, listeners: {}, attributes: {},
    classList: { add() {}, remove() {}, toggle() {} }, setAttribute(name, value) { this.attributes[name] = value; }, addEventListener(event, fn) { this.listeners[event] = fn; } }; }
  const context = vm.createContext({ WLCCore: C, console, navigator: {}, clearTimeout() {}, setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    window: { addEventListener() {} }, document: { getElementById: element, addEventListener(event, fn) { ready = fn; } },
    browser: { storage: { local: { get: async () => storedResult, set: async () => {} } },
      runtime: { getManifest: () => ({ version: '3.3.1' }), getURL: path => `moz-extension://test/${path}`, onMessage: { addListener(fn) { receive = fn; } } },
      tabs: { onUpdated: { addListener(fn) { refresh = () => fn(1, { status: 'complete' }); } }, onActivated: { addListener() {} },
        query: async () => [{ id: 1, url: 'https://www.youtube.com/playlist?list=WL' }],
        create: async ({ url }) => { sent.push({ command: 'createTab', url }); },
        sendMessage: async (id, message) => {
          sent.push(message);
          if (message.command === 'status') return statusReply ? statusReply({ ...state }, ++statusReads) : { ...state };
          if (message.command === 'estimate') return estimateReply ? estimateReply(message) : { ok: true };
          if (message.command === 'start') {
            if (reject) return { accepted: false, message: 'Please sign in.', state };
            state = { ...state, revision: state.revision + 1, runId: 1, running: true, phase: 'scanning', message: 'Scanning…', threshold: message.threshold };
            receive({ type: 'state', state }, { tab: { id } }); return { accepted: true, state };
          }
          if (message.command === 'stop') {
            state = { ...state, revision: state.revision + 1, running: false, phase: 'stopped', message: 'Stopped.', count: 7 };
            receive({ type: 'state', state }, { tab: { id } }); return { accepted: true, state };
          }
          return { ok: true };
        } } } });
  vm.runInContext(fs.readFileSync(require.resolve('../popup.js'), 'utf8'), context);
  await ready();return { elements, sent, receive, refresh, timers };
}
test('closing Advanced preserves the selected deletion filter', async () => {
  const { elements: e, sent } = await popup();
  e.advancedToggle.listeners.click(); await e.actionButton.listeners.click();
  assert.equal(sent.find(m => m.command === 'start').threshold, 80);
});
test('Stop acknowledges settled state and re-enables Start with final count', async () => {
  const { elements: e } = await popup();await e.actionButton.listeners.click();await e.actionButton.listeners.click();
  assert.equal(e.actionButton.disabled, false);assert.equal(e.actionButton.textContent, 'Start Cleaning');assert.equal(e.count.textContent, '7');
});
test('foreign-tab and older-run messages cannot overwrite the active run', async () => {
  const { elements: e, receive } = await popup();await e.actionButton.listeners.click();
  receive({ type: 'state', state: { runId: 99, phase: 'done', count: 999, observed: 0 } }, { tab: { id: 99 } });
  receive({ type: 'state', state: { runId: 0, phase: 'done', count: 888, observed: 0 } }, { tab: { id: 1 } });
  assert.equal(e.actionButton.textContent, 'Stop');assert.equal(e.count.textContent, '0');
});
test('an unknown playlist count keeps Start available instead of claiming empty', async () => {
  const { elements: e } = await popup();assert.equal(e.actionButton.disabled, false);assert.equal(e.actionButton.textContent, 'Start Cleaning');
  assert.match(e.status.textContent, /Ready/);
});
test('fresh installs default to a safe watched threshold, never delete-all', async () => {
  const { elements: e, sent } = await popup({ stored: {} });
  assert.equal(e.progressThreshold.value, C.DEFAULT_THRESHOLD);
  assert.equal(e.progressThresholdValue.textContent, `${C.DEFAULT_THRESHOLD}%`);
  await e.actionButton.listeners.click();
  assert.equal(sent.find(m => m.command === 'start').threshold, C.DEFAULT_THRESHOLD);
});
test('starting at 0% requires a confirming second click', async () => {
  const { elements: e, sent } = await popup({ threshold: 0 });
  await e.actionButton.listeners.click();
  assert.equal(sent.some(m => m.command === 'start'), false);
  assert.match(e.status.textContent, /all/i);
  await e.actionButton.listeners.click();
  const start = sent.find(m => m.command === 'start');
  assert.equal(start.threshold, 0);
  assert.equal(start.confirmDeleteAll, true);
});
test('a rejected Start keeps the rejection visible and never enters Running', async () => {
  const { elements: e } = await popup({ reject: true });await e.actionButton.listeners.click();
  assert.equal(e.status.textContent, 'Please sign in.');assert.equal(e.actionButton.textContent, 'Start Cleaning');assert.equal(e.actionButton.disabled, false);
});

test('a delayed post-command status cannot overwrite a newer terminal event', async () => {
  let release;
  const p = await popup({ statusReply: (snapshot, n) => n === 2 ? new Promise(r => release = () => r(snapshot)) : snapshot });
  const click = p.elements.actionButton.listeners.click();
  await new Promise(r => setImmediate(r));
  p.receive({ type: 'state', state: { documentId: 'doc1', revision: 5, runId: 1, phase: 'stopped', running: false, count: 3, observed: 0, message: 'Stopped.' } }, { tab: { id: 1 } });
  release(); await click;
  assert.equal(p.elements.actionButton.textContent, 'Start Cleaning');
  assert.equal(p.elements.count.textContent, '3');
});
test('new documents reset run ordering and delayed old-document events trigger a fresh status read', async () => {
  let doc = 'doc1';
  const p = await popup({ statusReply: snapshot => ({ ...snapshot, documentId: doc, revision: 0, runId: undefined, running: false, phase: 'idle' }) });
  await p.elements.actionButton.listeners.click();
  doc = 'doc2'; p.refresh(); await new Promise(r => setImmediate(r));
  assert.equal(p.elements.actionButton.textContent, 'Start Cleaning');
  p.receive({ type: 'state', state: { documentId: 'doc1', revision: 99, runId: 99, running: true, phase: 'removing' } }, { tab: { id: 1 } });
  await new Promise(r => setImmediate(r));
  assert.equal(p.elements.actionButton.textContent, 'Start Cleaning');
});
test('saved oldest mode sends its exact count and does not trigger the 0% delete-all prompt', async () => {
  const { elements: e, sent } = await popup({ stored: { cleanerSettings: {
    sliderThreshold: 0, advancedOpen: true, cleanupMode: 'oldest', oldestCount: 4900
  } } });
  assert.equal(e.cleanupMode.value, 'oldest'); assert.equal(e.oldestCount.value, 4900);
  await e.actionButton.listeners.click();
  const start = sent.find(m => m.command === 'start');
  assert.equal(start.oldestCount, 4900); assert.equal(start.confirmDeleteAll, false);
});
test('switching to oldest mode uses the entered count and preserves the watched setting', async () => {
  const { elements: e, sent } = await popup({ threshold: 75 });
  e.cleanupMode.value = 'oldest'; e.cleanupMode.listeners.change();
  e.oldestCount.value = ''; e.oldestCount.listeners.input();
  assert.equal(e.oldestCount.value, '');
  e.oldestCount.value = '4900'; e.oldestCount.listeners.input();
  await e.actionButton.listeners.click();
  const start = sent.find(m => m.command === 'start');
  assert.equal(start.threshold, 75); assert.equal(start.oldestCount, 4900);
});
test('keep-newest mode sends its retention count without enabling another rule', async () => {
  const { elements: e, sent } = await popup({ stored: { cleanerSettings: {
    sliderThreshold: 0, advancedOpen: true, cleanupMode: 'keepNewest', keepNewestCount: 100
  } } });
  assert.equal(e.keepNewestCount.value, 100);
  await e.actionButton.listeners.click();
  const start = sent.find(m => m.command === 'start');
  assert.equal(start.rule, 'keepNewest'); assert.equal(start.keepNewestCount, 100);
  assert.equal(start.oldestCount, null); assert.equal(start.titlePattern, null);
});
test('fuzzy mode sends title and channel patterns together', async () => {
  const { elements: e, sent } = await popup({ stored: { cleanerSettings: {
    sliderThreshold: 90, advancedOpen: true, cleanupMode: 'match',
    titlePattern: 'unbox|review', channelPattern: '^Tech'
  } } });
  assert.equal(e.titlePattern.value, 'unbox|review'); assert.equal(e.channelPattern.value, '^Tech');
  await e.actionButton.listeners.click();
  const start = sent.find(m => m.command === 'start');
  assert.equal(start.rule, 'match'); assert.equal(start.titlePattern, 'unbox|review');
  assert.equal(start.channelPattern, '^Tech'); assert.equal(start.keepNewestCount, null);
});
test('an invalid regex stays visible and cannot start a run', async () => {
  const { elements: e, sent } = await popup({ stored: { cleanerSettings: {
    advancedOpen: true, cleanupMode: 'match', titlePattern: '[', channelPattern: ''
  } } });
  await e.actionButton.listeners.click();
  assert.equal(sent.some(m => m.command === 'start'), false);
  assert.match(e.status.textContent, /Invalid title JavaScript regex/);
  assert.match(e.status.className, /warning/);
  assert.equal(e.titlePattern.attributes['aria-invalid'], 'true');
  assert.equal(e.channelPattern.attributes['aria-invalid'], 'false');
});
test('fuzzy preview debounces typing and shows example matches', async () => {
  const p = await popup({ stored: { cleanerSettings: {
    advancedOpen: true, cleanupMode: 'match', titlePattern: 'camera', channelPattern: '^Tech'
  } }, estimateReply: message => {
    assert.equal(message.rule, 'match');
    return { total: 5000, matching: 2, examples: [
      { title: 'Camera Review', channel: 'Tech Reviews' },
      { title: 'Camera Unboxing', channel: 'Tech Daily' }
    ] };
  } });
  assert.match(p.elements.status.textContent, /title \/camera\//);
  assert.match(p.elements.status.textContent, /channel \/\^Tech\//);
  const timer = p.timers.at(-1);
  assert.equal(timer.ms, 600);
  await timer.fn();
  assert.match(p.elements.advancedHelp.textContent, /2 of 5,000 videos match/);
  assert.match(p.elements.advancedHelp.textContent, /Camera Review/);
  assert.match(p.elements.advancedHelp.textContent, /Tech Daily/);
});
test('Escape dismisses the regex tooltip without changing settings', async () => {
  const { elements: e } = await popup({ stored: { cleanerSettings: {
    advancedOpen: true, cleanupMode: 'match', titlePattern: 'camera'
  } } });
  let blurred = false, prevented = false;
  e.regexHelp.blur = () => { blurred = true; };
  e.regexHelp.listeners.keydown({ key: 'Escape', preventDefault: () => { prevented = true; }, currentTarget: e.regexHelp });
  assert.equal(blurred, true); assert.equal(prevented, true);
});
test('a core full-selection confirmation arms the next click for any rule', async () => {
  const p = await popup({ stored: { cleanerSettings: { advancedOpen: true, cleanupMode: 'match', titlePattern: '.' } } });
  p.receive({ type: 'state', state: { documentId: 'doc1', revision: 5, runId: 1, phase: 'confirmation', running: false,
    count: 0, matching: 2, total: 2, rule: 'match', message: 'All 2 videos are selected. Confirm delete-all to continue.' } }, { tab: { id: 1 } });
  assert.equal(p.elements.actionButton.textContent, 'Confirm: Delete ALL?');
  await p.elements.actionButton.listeners.click();
  const start = p.sent.find(m => m.command === 'start');
  assert.equal(start.rule, 'match'); assert.equal(start.confirmDeleteAll, true);
});
test('invalid visible counts cannot start and are not replaced with another value', async () => {
  const p = await popup({ stored: { cleanerSettings: { advancedOpen: true, cleanupMode: 'keepNewest', keepNewestCount: 100 } } });
  p.elements.keepNewestCount.value = ''; p.elements.keepNewestCount.listeners.input();
  assert.equal(p.elements.keepNewestCount.value, '');
  assert.match(p.elements.status.textContent, /whole number/);
  assert.equal(p.elements.keepNewestCount.attributes['aria-invalid'], 'true');
  await p.elements.actionButton.listeners.click();
  assert.equal(p.sent.some(m => m.command === 'start'), false);
});
test('settled previews survive count changes and provide collapsed counts', async () => {
  const p = await popup({ stored: { cleanerSettings: {
    advancedOpen: true, cleanupMode: 'keepNewest', keepNewestCount: 100
  } }, estimateReply: () => ({ total: 5000, matching: 4900 }) });
  await p.timers.at(-1).fn();
  p.elements.keepNewestCount.listeners.change();
  assert.match(p.elements.advancedHelp.textContent, /4,900 of 5,000 videos/);
  p.elements.advancedToggle.listeners.click();
  assert.match(p.elements.status.textContent, /Selects 4,900 of 5,000 videos/);
});
test('Firefox review link opens the Mozilla Add-ons listing', async () => {
  const { elements: e, sent } = await popup();
  await e.reviewLink.listeners.click({ preventDefault() {} });
  assert.equal(sent.find(m => m.command === 'createTab').url, 'https://addons.mozilla.org/firefox/addon/youtube-watch-later-cleaner/');
});
test('Chrome popup APIs boot without the Firefox browser namespace', async () => {
  const elements = {}; let ready;
  function element(id) { return elements[id] ||= { hidden: false, disabled: false, textContent: '', value: '', style: {}, listeners: {}, attributes: {},
    classList: { add() {}, remove() {}, toggle() {} }, setAttribute(name, value) { this.attributes[name] = value; }, addEventListener(event, fn) { this.listeners[event] = fn; } }; }
  const created = [];
  const context = vm.createContext({ WLCCore: C, console, navigator: { userAgent: 'Chrome' }, clearTimeout() {}, setTimeout() { return 1; },
    window: { addEventListener() {} }, document: { getElementById: element, addEventListener(event, fn) { ready = fn; } },
    chrome: { storage: { local: { get: async () => ({}), set: async () => {} } },
      runtime: { getManifest: () => ({ version: '3.3.1' }), getURL: path => `chrome-extension://test/${path}`, onMessage: { addListener() {} } },
      tabs: { onUpdated: { addListener() {} }, onActivated: { addListener() {} },
        query: async () => [{ id: 1, url: 'https://www.youtube.com/playlist?list=WL' }],
        sendMessage: async () => ({ documentId: 'doc1', revision: 0, phase: 'idle', running: false, count: 0, observed: 0 }),
        create: async ({ url }) => { created.push(url); } } } });
  vm.runInContext(fs.readFileSync(require.resolve('../popup.js'), 'utf8'), context);
  await ready();
  await elements.reviewLink.listeners.click({ preventDefault() {} });
  assert.equal(created[0], 'https://chromewebstore.google.com/detail/phonbnjiejmlghiaehdljknghcdccgam/reviews');
  assert.equal(elements.actionButton.textContent, 'Start Cleaning');
});
test('preview failures remain visible instead of reverting to generic help', async () => {
  const p = await popup({ estimateReply: () => { throw new Error('Authentication expired'); } });
  await p.timers.at(-1).fn();
  assert.match(p.elements.status.textContent, /Preview failed: Authentication expired/);
  assert.match(p.elements.advancedHelp.textContent, /Preview failed/);
  p.elements.advancedToggle.listeners.click();
  assert.match(p.elements.status.textContent, /Preview failed/);
});
