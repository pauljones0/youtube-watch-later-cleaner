/* Real Chrome MV3 integration test against a local synthetic YouTube page.
 * Usage: node tests/chrome_test.mjs
 * Does not access a real YouTube account.
 */
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = `<!doctype html><html><body><main></main><script>
window.ytcfg={data_:{INNERTUBE_API_KEY:'fake',INNERTUBE_CONTEXT:{client:{}},SESSION_INDEX:2,DELEGATED_SESSION_ID:'brand'}};
document.cookie='SAPISID=fake; path=/';
window.backend=[{id:'a',percent:90},{id:'b',percent:10},{id:'c',percent:100}];
window.fetch=async (url,options)=>{
  const body=JSON.parse(options.body);
  if(options.headers['X-Goog-AuthUser']!=='2'||options.headers['X-Goog-PageId']!=='brand')return new Response('{}',{status:403});
  if(url.includes('edit_playlist')){
    const ids=body.actions.map(a=>a.setVideoId); backend=backend.filter(v=>!ids.includes(v.id));
    return new Response('{"status":"STATUS_SUCCEEDED"}');
  }
  const items=backend.map(v=>({playlistVideoRenderer:{setVideoId:v.id,videoId:v.id,title:{simpleText:v.id},shortBylineText:{runs:[{text:'Tech'}]},thumbnailOverlays:[{thumbnailOverlayResumePlaybackRenderer:{percentDurationWatched:v.percent}}]}}));
  return new Response(JSON.stringify({contents:{playlistVideoListRenderer:{contents:items}}}));
};
</script></body></html>`;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function connect(url) {
  const ws = new WebSocket(url);
  const pending = new Map();
  const listeners = [];
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else listeners.forEach(fn => fn(msg));
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve); ws.addEventListener('error', reject);
  });
  let seq = 0;
  return {
    ready,
    on: fn => listeners.push(fn),
    send(method, params = {}) {
      const id = ++seq;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    close: () => ws.close()
  };
}

const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(HTML);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const stage = await mkdtemp(path.join(tmpdir(), 'wlc-chrome-ext-'));
const profile = await mkdtemp(path.join(tmpdir(), 'wlc-chrome-profile-'));
await mkdir(path.join(stage, 'icons'), { recursive: true });
for (const file of ['cleaner-core.js', 'content.js', 'page-bridge.js', 'popup.html', 'popup.js']) {
  await cp(path.join(ROOT, file), path.join(stage, file));
}
for (const size of [16, 32, 48, 128]) {
  await cp(path.join(ROOT, `icons/icon${size}.png`), path.join(stage, `icons/icon${size}.png`));
}
const manifest = JSON.parse(await readFile(path.join(ROOT, 'manifest.json'), 'utf8'));
delete manifest.browser_specific_settings;
manifest.host_permissions = ['http://127.0.0.1/*'];
manifest.content_scripts = [
  { matches: ['http://127.0.0.1/*'], js: ['page-bridge.js'], world: 'MAIN', run_at: 'document_start' },
  { matches: ['http://127.0.0.1/*'], js: ['cleaner-core.js', 'content.js'] }
];
await writeFile(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2));
const core = (await readFile(path.join(stage, 'cleaner-core.js'), 'utf8'))
  .replace("['www.youtube.com', 'youtube.com']", "['www.youtube.com', 'youtube.com', '127.0.0.1']");
await writeFile(path.join(stage, 'cleaner-core.js'), core);

const chromeBin = process.env.CHROME_BIN || '/opt/google/chrome/chrome';
const debugPort = 9333;
const chrome = spawn(chromeBin, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
  '--enable-unsafe-extension-debugging',
  `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`,
  'about:blank'
], { stdio: 'ignore' });

let browserWs, pageWs;
try {
  let version;
  for (let i = 0; i < 50; i++) {
    try { version = await fetch(`http://127.0.0.1:${debugPort}/json/version`).then(r => r.json()); break; }
    catch (_) { await sleep(100); }
  }
  if (!version) throw new Error('Chrome debugging port did not start');

  browserWs = connect(version.webSocketDebuggerUrl);
  await browserWs.ready;
  const loaded = await browserWs.send('Extensions.loadUnpacked', { path: stage });
  if (!loaded?.id) throw new Error('Chrome did not load the unpacked extension');

  const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then(r => r.json());
  const pageTarget = targets.find(t => t.type === 'page') || targets[0];
  pageWs = connect(pageTarget.webSocketDebuggerUrl);
  await pageWs.ready;
  const contexts = [];
  pageWs.on(msg => { if (msg.method === 'Runtime.executionContextCreated') contexts.push(msg.params.context); });
  await pageWs.send('Page.enable');
  await pageWs.send('Runtime.enable');
  await pageWs.send('Page.navigate', { url: `http://127.0.0.1:${port}/playlist?list=WL` });
  await sleep(1000);

  async function evaluate(expression, contextId) {
    const result = await pageWs.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluate failed');
    return result.result.value;
  }
  async function isolatedContext() {
    for (const context of contexts) {
      try { if (await evaluate('Boolean(globalThis.WatchLaterCleaner)', context.id)) return context.id; }
      catch (_) {}
    }
    return null;
  }

  let contextId = null;
  for (let i = 0; i < 40; i++) {
    contextId = await isolatedContext();
    if (contextId) break;
    await sleep(250);
  }
  if (!contextId) {
    const bridge = await evaluate('Boolean(window.__wlcPageBridge)');
    throw new Error('Content script did not load in Chrome; MAIN bridge=' + bridge);
  }

  const start = await evaluate('WatchLaterCleaner.start(80)', contextId);
  if (!start?.accepted) throw new Error('Chrome start was not accepted: ' + JSON.stringify(start));
  await evaluate('WatchLaterCleaner.task', contextId);
  const state = await evaluate('WatchLaterCleaner.state', contextId);
  const remaining = await evaluate('window.backend.map(v => v.id)');
  if (state.phase !== 'done' || state.count !== 2 || remaining.join(',') !== 'b') {
    throw new Error('Chrome filtered run failed: ' + JSON.stringify({ state, remaining }));
  }
  const manifestVersion = await evaluate('chrome.runtime.getManifest().version', contextId);
  console.log(JSON.stringify({ ok: true, extensionId: loaded.id, state, remaining, manifestVersion }, null, 2));
} finally {
  try { pageWs?.close(); } catch (_) {}
  try { browserWs?.close(); } catch (_) {}
  chrome.kill('SIGTERM');
  await Promise.race([new Promise(r => chrome.on('exit', r)), sleep(2000)]);
  server.close();
  await rm(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
