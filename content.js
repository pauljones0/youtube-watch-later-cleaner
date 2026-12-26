/* Cross-browser/console adapter. YouTube owns its DOM and internal list model. */
(() => {
  'use strict';
  if (globalThis.WatchLaterCleaner) return;
  const C = globalThis.WLCCore;
  const extension = (typeof browser !== 'undefined' && browser?.runtime) ? browser
    : (typeof chrome !== 'undefined' && chrome?.runtime) ? chrome : null;
  const BRIDGE_SOURCE = 'youtube-watch-later-cleaner';
  const VERSION = extension?.runtime.getManifest().version || '3.3.0-console';
  const LAST_RUN_KEY = 'cleanerLastRun';
  let overlay = null, popupVisible = false, saving = Promise.resolve();
  let cachedPageConfig = null, bridgeSeq = 0;
  const logs = [], bridgePending = new Map();
  function log(...args) {
    const message = args.map(v => String(v ?? '')).join(' ');
    logs.push({ time: Date.now(), message }); if (logs.length > 300) logs.shift();
    console.log('[WLC]', message);
  }
  function pageRealm() {
    try { if (window.ytcfg) return true; } catch (_) {}
    return !extension;
  }
  function clone(value) {
    try { return JSON.parse(JSON.stringify(value ?? null)); }
    catch (_) { return null; }
  }
  function onBridgeMessage(event) {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== BRIDGE_SOURCE) return;
    if (msg.dir === 'event' && msg.type === 'config') { cachedPageConfig = msg.config || null; return; }
    if (msg.dir !== 'response' || !bridgePending.has(msg.id)) return;
    const pending = bridgePending.get(msg.id); bridgePending.delete(msg.id);
    if (msg.error) pending.reject(new Error(msg.error.message || 'Page bridge request failed.'));
    else pending.resolve(msg.result);
  }
  if (extension && typeof window.addEventListener === 'function') window.addEventListener('message', onBridgeMessage);
  function bridgeCall(type, payload = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = `wlc-${++bridgeSeq}-${Date.now()}`;
      const timer = setTimeout(() => {
        if (!bridgePending.has(id)) return;
        bridgePending.delete(id); reject(new Error('YouTube page bridge timed out.'));
      }, timeoutMs);
      bridgePending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); }
      });
      window.postMessage({ source: BRIDGE_SOURCE, dir: 'request', id, type, ...payload }, '*');
    });
  }
  function refreshConfig() {
    if (pageRealm() || !extension) return;
    bridgeCall('config', {}, 3000).then(config => { if (config) cachedPageConfig = config; }).catch(() => {});
  }
  function config() {
    if (pageRealm()) {
      try { return clone(window.ytcfg?.data_ || null); }
      catch (_) { return null; }
    }
    if (!cachedPageConfig) refreshConfig();
    return cachedPageConfig;
  }
  async function directRequest(path, headers, body, signal) {
    const controller = new AbortController();
    const options = { method: 'POST', headers, body: JSON.stringify(body), credentials: 'include', signal: controller.signal };
    let timer, abort;
    const interrupted = new Promise((_, reject) => {
      abort = () => { controller.abort(); reject(new C.Failure('Stopped.', 'cancelled')); };
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => { controller.abort(); reject(new C.Failure('YouTube request timed out.', 'timeout')); }, 15000);
    });
    try {
      const operation = (async () => {
        const response = await fetch(new URL(path, 'https://www.youtube.com').href, options);
        const text = String(await response.text());
        if (response.status < 200 || response.status >= 300) throw new C.Failure(`YouTube API returned HTTP ${response.status}.`, 'http', response.status);
        try { return JSON.parse(text); }
        catch (_) { throw new C.Failure('YouTube returned invalid JSON.', 'json'); }
      })();
      return await Promise.race([operation, interrupted]);
    } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
  }
  async function bridgedRequest(path, headers, body, signal) {
    const requestId = `wlc-fetch-${++bridgeSeq}-${Date.now()}`;
    let timer, abort;
    const interrupted = new Promise((_, reject) => {
      abort = () => {
        bridgeCall('abort', { requestId }, 3000).catch(() => {}).finally(() => {
          reject(new C.Failure('Stopped.', 'cancelled'));
        });
      };
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => {
        bridgeCall('abort', { requestId }, 3000).catch(() => {}).finally(() => {
          reject(new C.Failure('YouTube request timed out.', 'timeout'));
        });
      }, 15000);
    });
    try {
      const operation = (async () => {
        const response = await bridgeCall('fetch', {
          requestId, url: new URL(path, 'https://www.youtube.com').href, headers, body: JSON.stringify(body)
        });
        const text = String(response?.text ?? '');
        if (response.status < 200 || response.status >= 300) throw new C.Failure(`YouTube API returned HTTP ${response.status}.`, 'http', response.status);
        try { return JSON.parse(text); }
        catch (_) { throw new C.Failure('YouTube returned invalid JSON.', 'json'); }
      })();
      return await Promise.race([operation, interrupted]);
    } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
  }
  async function request(path, headers, body, signal) {
    C.check(signal);
    return pageRealm() ? directRequest(path, headers, body, signal) : bridgedRequest(path, headers, body, signal);
  }
  function makeOverlay() {
    if (overlay) return;
    const host = document.createElement('div');
    host.id = 'wlc-overlay-host';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `<style>
      :host { all:initial; position:fixed; bottom:20px; right:20px; z-index:2147483647; }
      section { max-width:340px; background:#181818; color:#fafafa; border:1px solid #555;
        border-radius:12px; padding:16px; font:14px/1.5 system-ui,sans-serif; box-shadow:0 4px 20px #0006; }
      p { margin:0 0 10px } button { cursor:pointer; padding:6px 12px; margin-right:8px; }
    </style><section aria-live="polite"><p></p><button id="stop">Stop</button><button id="refresh">Refresh playlist</button><button id="close">Dismiss</button></section>`;
    overlay = { host, text: shadow.querySelector('p'), stop: shadow.querySelector('#stop'), refresh: shadow.querySelector('#refresh') };
    overlay.stop.addEventListener('click', () => cleaner.stop());
    overlay.refresh.addEventListener('click', () => { if (!cleaner.state.running && C.isWatchLater(location.href)) location.reload(); });
    shadow.querySelector('#close').addEventListener('click', () => { if (!cleaner.state.running) { host.remove(); overlay = null; } });
    (document.body || document.documentElement).appendChild(host);
  }
  function render(state) {
    if (state.phase === 'idle') return;
    makeOverlay();
    overlay.host.style.display = popupVisible ? 'none' : 'block';
    overlay.text.textContent = `${state.message}${state.running ? ` Confirmed API removals: ${state.count}; UI rows removed: ${state.observed}.` : ''}`;
    overlay.stop.hidden = !state.running; overlay.stop.disabled = state.phase === 'stopping';
    overlay.refresh.hidden = state.running;
  }
  function saveRun(state) {
    if (!extension || state.running || !state.runId) return;
    const snapshot = { version: VERSION, state: { ...state }, logs: logs.slice(), savedAt: Date.now() };
    saving = saving.catch(() => {}).then(() => extension.storage.local.set({ [LAST_RUN_KEY]: snapshot }));
    saving.catch(error => log('Could not save diagnostics:', error.message));
  }
  async function nodeData(node) {
    try {
      const direct = node?.data || node?.__data?.data;
      if (direct) return clone(direct);
    } catch (_) {}
    if (pageRealm() || !node?.setAttribute) return null;
    const ref = `wlc-${++bridgeSeq}`;
    node.setAttribute('data-wlc-ref', ref);
    try { return await bridgeCall('nodeData', { ref }, 3000); }
    catch (_) { return null; }
    finally { try { node.removeAttribute('data-wlc-ref'); } catch (_) {} }
  }
  async function rowInfo(row) {
    // Read a cloned copy of the row identity; never write page-model objects.
    let data;
    try { data = await nodeData(row); } catch (_) {}
    const href = row.querySelector('a#video-title[href], a#thumbnail[href]')?.href;
    let videoId = data?.videoId || null;
    try { videoId ||= new URL(href).searchParams.get('v'); } catch (_) {}
    const progress = row.querySelector('ytd-thumbnail-overlay-resume-playback-renderer #progress');
    const match = (progress?.style.width || '').match(/([\d.]+)%/);
    const key = data?.setVideoId || videoId || row;
    return { key, setVideoId: data?.setVideoId || null, videoId, watchedPercent: C.watchedPercent(match?.[1] || 0) };
  }
  async function menuData(node) {
    try { return await nodeData(node); } catch (_) { return null; }
  }
  function removalMatches(data, info) {
    if (!data || typeof data !== 'object') return false;
    const endpoint = data.serviceEndpoint?.playlistEditEndpoint || data.navigationEndpoint?.playlistEditEndpoint || data.playlistEditEndpoint;
    return endpoint?.playlistId === 'WL' && Array.isArray(endpoint.actions) && endpoint.actions.length === 1 && endpoint.actions.every(a => a.action === 'ACTION_REMOVE_VIDEO'
      && ((info.setVideoId && a.setVideoId === info.setVideoId) || (!a.setVideoId && info.videoId && a.removedVideoId === info.videoId)));
  }
  function visible(node) { return !!(node && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden'); }
  async function until(test, control, ms = 3000) {
    for (let elapsed = 0; elapsed < ms; elapsed += 100) {
      control.guard(); const value = await test(); if (value) return value;
      await C.delay(100, control.signal);
    }
    return null;
  }
  async function removeRow(row, info, control) {
    control.guard();
    const button = row.querySelector('#menu button'); if (!button) return false;
    // Close old menus before opening this row's menu.
    document.body.click();
    await C.delay(100, control.signal); control.guard();
    if (!row.isConnected) return false;
    button.click();
    const option = await until(async () => {
      for (const menu of document.querySelectorAll('ytd-menu-popup-renderer')) {
        if (!visible(menu)) continue;
        for (const item of menu.querySelectorAll('ytd-menu-service-item-renderer, [role="menuitem"]')) {
          if (visible(item) && removalMatches(await menuData(item), info)) return item;
        }
      }
      return null;
    }, control);
    control.guard();
    if (!option || !row.isConnected) { document.body.click(); return false; }
    control.onMutation();
    option.click();
    const gone = await until(() => !row.isConnected, control, 5000);
    if (!gone) { document.body.click(); throw new C.Failure('Page removal outcome is unknown. Refresh to verify.', 'uncertain'); }
    return !!gone;
  }
  async function fallback(control) {
    let failed = 0, idle = 0; const processed = new Set();
    while (idle < 5) {
      control.guard();
      const rows = [...document.querySelectorAll('ytd-playlist-video-renderer')];
      let next = null;
      for (const row of rows) {
        const info = await rowInfo(row);
        if (!processed.has(info.key)) { next = { row, info }; break; }
      }
      if (next) {
        idle = 0; processed.add(next.info.key);
        if (control.selectedIds ? !control.selectedIds.has(next.info.setVideoId) : next.info.watchedPercent < control.threshold) continue;
        next.row.scrollIntoView({ block: 'center' });
        await C.delay(150, control.signal); control.guard();
        if (await removeRow(next.row, next.info, control)) control.onRemoved(); else failed++;
        await C.delay(400, control.signal); continue;
      }
      const before = rows.length;
      rows.at(-1)?.scrollIntoView({ block: 'end' });
      window.scrollBy(0, Math.max(600, window.innerHeight));
      await C.delay(1500, control.signal); control.guard();
      if (document.querySelectorAll('ytd-playlist-video-renderer').length > before) idle = 0; else idle++;
    }
    // The core verifies via a full API scan; DOM exhaustion alone never proves completion.
    return { failed, incomplete: false };
  }
  const cleaner = new C.Cleaner({ url: () => location.href, config, cookies: () => document.cookie, request, fallback, log,
    onState: state => { render(state); saveRun(state); extension?.runtime.sendMessage({ type: 'state', state }).catch(() => {}); } });
  globalThis.WatchLaterCleaner = cleaner;
  let previewController = null;
  async function estimate(threshold, selection = {}) {
    if (cleaner.state.running) throw new C.Failure('Cleaning is running.', 'busy');
    previewController?.abort();
    const preview = new C.Cleaner({ url: () => location.href, config, cookies: () => document.cookie, request });
    const run = { controller: new AbortController(), identity: null };
    previewController = run.controller; preview.run = run;
    await preview.ready(run);
    const videos = await preview.scan(run), targets = C.selectTargets(videos, C.percent(threshold), selection);
    const result = { total: videos.length, matching: targets.length };
    if (selection.rule === 'match') result.examples = targets.slice(0, 2).map(v => ({ title: v.title, channel: v.channel }));
    return result;
  }
  async function diagnostics() {
    await saving.catch(() => {});
    if (cleaner.state.runId) return { version: VERSION, state: cleaner.state, logs: logs.slice() };
    return extension ? (await extension.storage.local.get(LAST_RUN_KEY))[LAST_RUN_KEY] || null : null;
  }
  if (extension) {
    refreshConfig();
    extension.runtime.onMessage.addListener(message => {
      switch (message.command) {
        case 'status': return Promise.resolve({ ...cleaner.state });
        case 'start': previewController?.abort(); return Promise.resolve(cleaner.start(message.threshold, {
          rule: message.rule, oldestCount: message.oldestCount, keepNewestCount: message.keepNewestCount,
          titlePattern: message.titlePattern, channelPattern: message.channelPattern, confirmDeleteAll: message.confirmDeleteAll
        }));
        case 'estimate': return estimate(message.threshold, message);
        case 'stop': return cleaner.stop();
        case 'getLogs': return diagnostics();
        case 'setPopupVisible':
          popupVisible = !!message.visible;
          if (!popupVisible) previewController?.abort();
          render(cleaner.state); return Promise.resolve({ ok: true });
        default: return undefined;
      }
    });
  }
  function navigation() {
    if (!cleaner.state.running) return;
    try { cleaner.guard(cleaner.run); } catch (_) { cleaner.stop(); }
  }
  document.addEventListener('yt-navigate-start', () => { previewController?.abort(); if (cleaner.state.running) cleaner.stop(); });
  document.addEventListener('yt-navigate-finish', navigation);
  window.addEventListener('popstate', navigation);
  window.addEventListener('pagehide', () => { if (cleaner.state.running) cleaner.stop(); });
  // Also catches account changes that do not emit a YouTube navigation event.
  setInterval(navigation, 500);
  log(`Loaded v${VERSION}`);
})();
