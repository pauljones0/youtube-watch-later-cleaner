document.addEventListener('DOMContentLoaded', async () => {
  'use strict';
  const ext = (typeof browser !== 'undefined' && browser?.runtime) ? browser : chrome;
  const C = globalThis.WLCCore, $ = id => document.getElementById(id);
  const REVIEW_URLS = {
    firefox: 'https://addons.mozilla.org/firefox/addon/youtube-watch-later-cleaner/',
    // Fixed store ID: unpacked development builds get a different random extension ID.
    chrome: 'https://chromewebstore.google.com/detail/phonbnjiejmlghiaehdljknghcdccgam/reviews'
  };
  function reviewUrl() {
    try {
      if (String(ext.runtime.getURL('')).startsWith('moz-extension:')) return REVIEW_URLS.firefox;
    } catch (_) {}
    if (typeof navigator !== 'undefined' && /Firefox\//.test(navigator.userAgent || '')) return REVIEW_URLS.firefox;
    return REVIEW_URLS.chrome;
  }
  const action = $('actionButton'), status = $('status');
  let tab = null, state = null, mode = 'loading', busy = false, sequence = 0, previewSequence = 0, previewTimer;
  let eventVersion = 0, commandEpoch = 0, settingsWarning = false, deleteAllArmed = false, lastPreview = null, previewError = '';
  const DEFAULT_THRESHOLD = C.DEFAULT_THRESHOLD ?? 90;
  const RULES = ['watched', 'oldest', 'keepNewest', 'match'];
  let settings = { sliderThreshold: DEFAULT_THRESHOLD, advancedOpen: false, cleanupMode: 'watched', oldestCount: 100,
    keepNewestCount: 100, titlePattern: '', channelPattern: '' };
  const setStatus = (text, kind = '') => {
    if (status.textContent !== text) status.textContent = text;
    const className = `status-bar ${kind}`;
    if (status.className !== className) status.className = className;
  };
  const shortText = (value, limit = 32) => String(value).length > limit ? `${String(value).slice(0, limit - 1)}…` : String(value);
  function selectionOptions() {
    return { rule: settings.cleanupMode,
      oldestCount: settings.cleanupMode === 'oldest' ? settings.oldestCount : null,
      keepNewestCount: settings.cleanupMode === 'keepNewest' ? settings.keepNewestCount : null,
      titlePattern: settings.cleanupMode === 'match' ? settings.titlePattern : null,
      channelPattern: settings.cleanupMode === 'match' ? settings.channelPattern : null };
  }
  function previewSignature() { return JSON.stringify({ threshold: settings.sliderThreshold, ...selectionOptions() }); }
  function cachedPreview() { return lastPreview?.signature === previewSignature() ? lastPreview : null; }
  function countValidation() {
    const id = settings.cleanupMode === 'oldest' ? 'oldestCount' : settings.cleanupMode === 'keepNewest' ? 'keepNewestCount' : null;
    return id && !Number.isFinite(C.videoCount($(id).value)) ? 'Enter a whole number from 1 to 5,000.' : '';
  }
  function ruleValidation() { return countValidation() || matchValidation(); }
  function matchValidation() {
    if (settings.cleanupMode !== 'match') return '';
    if (!settings.titlePattern.trim() && !settings.channelPattern.trim()) return 'Enter a title pattern, a channel pattern, or both.';
    for (const [field, value] of [['title', settings.titlePattern], ['channel', settings.channelPattern]]) {
      if (!value.trim()) continue;
      try { new RegExp(value, 'i'); }
      catch (error) { return `Invalid ${field} JavaScript regex: ${error.message}`; }
    }
    return '';
  }
  function invalidPatternField(id) {
    if (settings.cleanupMode !== 'match') return false;
    if (!settings.titlePattern.trim() && !settings.channelPattern.trim()) return true;
    const value = settings[id].trim();
    if (!value) return false;
    try { new RegExp(value, 'i'); return false; }
    catch (_) { return true; }
  }
  function settingsUI(syncFields = true) {
    $('cleanupMode').value = settings.cleanupMode;
    $('progressThreshold').value = settings.sliderThreshold;
    $('progressThresholdValue').textContent = `${settings.sliderThreshold}%`;
    if (syncFields) {
      $('oldestCount').value = settings.oldestCount;
      $('keepNewestCount').value = settings.keepNewestCount;
      $('titlePattern').value = settings.titlePattern;
      $('channelPattern').value = settings.channelPattern;
    }
    for (const [id, rule] of [['watchFilter', 'watched'], ['oldestFilter', 'oldest'], ['keepNewestFilter', 'keepNewest'], ['matchFilter', 'match']]) {
      $(id).classList.toggle('hidden', settings.cleanupMode !== rule);
    }
    $('advancedPanel').classList.toggle('hidden', !settings.advancedOpen);
    $('advancedToggle').classList.toggle('expanded', settings.advancedOpen);
    $('advancedToggle').setAttribute('aria-expanded', String(settings.advancedOpen));
    for (const id of ['titlePattern', 'channelPattern']) $(id).setAttribute('aria-invalid', String(invalidPatternField(id)));
    for (const id of ['oldestCount', 'keepNewestCount']) {
      const active = settings.cleanupMode === 'oldest' && id === 'oldestCount' || settings.cleanupMode === 'keepNewest' && id === 'keepNewestCount';
      $(id).setAttribute('aria-invalid', String(active && !Number.isFinite(C.videoCount($(id).value))));
    }
    const invalid = ruleValidation(), preview = cachedPreview();
    $('advancedHelp').textContent = invalid || previewError || preview?.text || ({
      oldest: `Remove up to ${settings.oldestCount.toLocaleString()} videos by date added. Oldest-first sorting is applied and verified automatically.`,
      keepNewest: `Keep the ${settings.keepNewestCount.toLocaleString()} newest videos and remove all older entries. Oldest-first sorting is applied and verified automatically.`,
      match: 'Case-insensitive JavaScript regex. If both patterns are entered, both must match. Leave either field blank to match only the other.'
    }[settings.cleanupMode] || (settings.sliderThreshold > 0
      ? `Only videos watched at least ${settings.sliderThreshold}% will be removed, even when this panel is closed.`
      : 'All videos will be removed. Starting at 0% asks for confirmation first.'));
  }
  function readyText() {
    const invalid = ruleValidation();
    if (invalid) return invalid;
    let summary;
    if (settings.cleanupMode === 'oldest') summary = `Remove up to ${settings.oldestCount.toLocaleString()} videos by date added. Oldest-first sorting is applied automatically.`;
    else if (settings.cleanupMode === 'keepNewest') summary = `Keep the ${settings.keepNewestCount.toLocaleString()} newest videos and remove older entries. Oldest-first sorting is applied automatically.`;
    else if (settings.cleanupMode === 'match') {
      const parts = [settings.titlePattern && `title /${shortText(settings.titlePattern)}/`, settings.channelPattern && `channel /${shortText(settings.channelPattern)}/`].filter(Boolean);
      summary = `Remove matches for ${parts.join(' and ')}.`;
    } else summary = settings.sliderThreshold ? `Remove videos watched at least ${settings.sliderThreshold}%.` : 'Remove ALL Watch Later videos (asks for confirmation).';
    const preview = cachedPreview();
    return !settings.advancedOpen && preview ? `${summary} Selects ${preview.matching.toLocaleString()} of ${preview.total.toLocaleString()} videos.` : summary;
  }
  function settingsChanged() {
    deleteAllArmed = false;
    if (state?.phase === 'confirmation') { state = { ...state, phase: 'idle', runId: null }; render(state); }
    else if (state && !state.runId) render(state);
  }
  function render(next) {
    state = next;
    mode = next.running ? 'stop' : 'start';
    action.classList.remove('hidden'); action.className = next.running ? 'state-stop' : 'state-start';
    action.textContent = next.running ? (next.phase === 'stopping' ? 'Stopping…' : 'Stop') : 'Start Cleaning';
    if (next.phase === 'confirmation') { deleteAllArmed = true; action.textContent = 'Confirm: Delete ALL?'; }
    action.disabled = busy || next.phase === 'stopping';
    for (const id of ['cleanupMode', 'progressThreshold', 'oldestCount', 'keepNewestCount', 'titlePattern', 'channelPattern']) $(id).disabled = next.running;
    $('emptyState').classList.toggle('hidden', !(next.phase === 'done' && next.remaining === 0));
    const showCount = next.runId != null;
    $('progress').classList.toggle('hidden', !showCount);
    $('count').textContent = (next.count || 0).toLocaleString();
    $('progressLabel').textContent = 'API removals';
    $('totalLabel').textContent = next.observed ? `${next.observed.toLocaleString()} UI rows removed` : next.matching != null ? `of ${next.matching.toLocaleString()} selected` : '';
    $('progressBar').style.width = next.matching > 0 ? `${Math.min(100, next.count / next.matching * 100)}%` : '0%';
    $('eta').textContent = next.observed ? 'UI changes are verified before reporting completion.' : '';
    const kind = !next.runId && ruleValidation() || next.phase === 'confirmation' ? 'warning'
      : next.phase === 'error' ? 'error' : ['stopped', 'stopping'].includes(next.phase) ? 'warning' : 'success';
    setStatus(next.runId ? next.message : ruleValidation() ? readyText() : `Ready. ${readyText()}`, kind);
    if (!next.runId && previewError) setStatus(previewError, 'warning');
    if (!next.runId && settingsWarning) setStatus('Saved settings could not be loaded. Check the removal rule before starting.', 'warning');
    if (next.phase === 'done') $('reviewLink').classList.add('highlight');
    $('refreshButton').hidden = next.running || !next.runId;
  }
  function accept(next) {
    if (!next) return false;
    if (state && state.documentId === next.documentId && ((next.revision ?? 0) < (state.revision ?? 0) || (next.runId ?? 0) < (state.runId ?? 0))) return false;
    render(next); return true;
  }
  async function ensure(target) {
    try { return await ext.tabs.sendMessage(target.id, { command: 'status' }); }
    catch (error) {
      if (!/receiving end|establish connection|matching message handler/i.test(String(error.message))) throw error;
      await ext.scripting.executeScript({ target: { tabId: target.id }, files: ['page-bridge.js'], world: 'MAIN' });
      await ext.scripting.executeScript({ target: { tabId: target.id }, files: ['cleaner-core.js', 'content.js'] });
      return ext.tabs.sendMessage(target.id, { command: 'status' });
    }
  }
  async function refresh() {
    const seq = ++sequence;
    ++commandEpoch; busy = false; mode = 'loading'; action.disabled = true;
    ++previewSequence; clearTimeout(previewTimer); deleteAllArmed = false; lastPreview = null; previewError = '';
    try {
      const [current] = await ext.tabs.query({ active: true, currentWindow: true });
      if (seq !== sequence) return;
      if (tab?.id !== current?.id) state = null;
      tab = current; mode = 'loading'; action.disabled = true;
      if (!tab || !C.isWatchLater(tab.url)) {
        mode = 'nav'; state = null;
        action.className = 'state-nav'; action.textContent = 'Go to Watch Later'; action.disabled = !tab;
        $('progress').classList.add('hidden'); $('emptyState').classList.add('hidden'); $('refreshButton').hidden = true;
        setStatus('Open your Watch Later playlist.', 'warning'); return;
      }
      const target = tab, version = eventVersion, result = await ensure(target);
      if (seq !== sequence || target.id !== tab?.id) return;
      if (version === eventVersion) accept(result);
      ext.tabs.sendMessage(tab.id, { command: 'setPopupVisible', visible: true }).catch(() => {});
      if (!state?.running) preview();
    } catch (error) {
      if (seq !== sequence) return;
      mode = 'retry'; action.disabled = false; action.textContent = 'Retry connection';
      setStatus(`Could not connect to YouTube: ${error.message}`, 'error');
    }
  }
  function preview() {
    const requestID = ++previewSequence; clearTimeout(previewTimer);
    if (!tab || !C.isWatchLater(tab.url) || state?.running) return;
    const target = tab, threshold = settings.sliderThreshold, rule = settings.cleanupMode;
    previewError = '';
    const invalid = ruleValidation();
    if (invalid) { $('advancedHelp').textContent = invalid; return; }
    $('advancedHelp').textContent = 'Checking the playlist… Your removal rule stays active when Advanced is closed.';
    previewTimer = setTimeout(async () => {
      try {
        const result = await ext.tabs.sendMessage(target.id, { command: 'estimate', threshold, ...selectionOptions() });
        if (requestID !== previewSequence || target.id !== tab?.id || state?.running) return;
        const count = `${result.matching.toLocaleString()} of ${result.total.toLocaleString()} videos`;
        const examples = rule === 'match' && result.examples?.length
          ? `\nExamples: ${result.examples.map(v => `“${shortText(v.title || 'Untitled', 48)}” — ${shortText(v.channel || 'Unknown channel', 24)}`).join('; ')}` : '';
        const text = rule === 'oldest'
          ? `${count} selected. Oldest-first sorting is applied and verified when you start.`
          : rule === 'keepNewest'
            ? `${count} selected. The ${settings.keepNewestCount.toLocaleString()} newest entries are kept; the playlist is scanned again when you start.`
            : rule === 'match'
              ? `${count} match the title/channel regex. The playlist is scanned again when you start.${examples}`
              : `${count} currently match. The playlist is scanned again when you start.`;
        lastPreview = { signature: previewSignature(), text, total: result.total, matching: result.matching };
        $('advancedHelp').textContent = text;
      } catch (error) {
        if (requestID !== previewSequence) return;
        lastPreview = null;
        const message = `Preview failed: ${error?.message || String(error)}`;
        previewError = message;
        $('advancedHelp').textContent = message; setStatus(message, 'warning');
      }
    }, rule === 'match' ? 600 : 250);
  }
  function saveSettings() { ext.storage.local.set({ cleanerSettings: settings }).catch(error => setStatus(`Could not save settings: ${error.message}`, 'warning')); }
  $('regexHelp').addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.blur(); }
  });
  $('advancedToggle').addEventListener('click', () => {
    settings.advancedOpen = !settings.advancedOpen; settingsUI(); saveSettings();
    if (state && !state.runId) render(state);
  });
  $('cleanupMode').addEventListener('change', () => {
    settings.cleanupMode = RULES.includes($('cleanupMode').value) ? $('cleanupMode').value : 'watched';
    settingsUI(); saveSettings(); preview(); settingsChanged();
  });
  for (const id of ['oldestCount', 'keepNewestCount']) {
    $(id).addEventListener('input', () => {
      const count = C.videoCount($(id).value);
      if (Number.isFinite(count)) settings[id] = count;
      settingsUI(false); preview(); settingsChanged();
    });
    $(id).addEventListener('change', () => { if (!countValidation()) saveSettings(); });
  }
  for (const id of ['titlePattern', 'channelPattern']) {
    $(id).addEventListener('input', () => {
      settings[id] = $(id).value;
      settingsUI(false); preview(); settingsChanged();
    });
    $(id).addEventListener('change', saveSettings);
  }
  $('progressThreshold').addEventListener('input', () => {
    settings.sliderThreshold = C.percent($('progressThreshold').value);
    settingsUI(); preview(); settingsChanged();
  });
  $('progressThreshold').addEventListener('change', saveSettings);
  action.addEventListener('click', async () => {
    if (busy || !tab) return;
    if (mode === 'nav') { await ext.tabs.update(tab.id, { url: 'https://www.youtube.com/playlist?list=WL' }); return; }
    if (mode === 'retry') { refresh(); return; }
    if (!['start', 'stop'].includes(mode)) return;
    const invalid = mode === 'start' ? ruleValidation() : '';
    if (invalid) { setStatus(invalid, 'warning'); return; }
    if (mode === 'start' && settings.cleanupMode === 'watched' && settings.sliderThreshold === 0 && !deleteAllArmed) {
      deleteAllArmed = true;
      action.textContent = 'Confirm: Delete ALL?';
      setStatus('This will remove ALL Watch Later videos. Click again to confirm, or raise the percentage to keep unwatched videos.', 'warning');
      return;
    }
    const confirmedDeleteAll = deleteAllArmed;
    deleteAllArmed = false;
    busy = true; action.disabled = true; ++previewSequence; clearTimeout(previewTimer);
    const target = tab, command = mode, seq = sequence, epoch = ++commandEpoch;
    try {
      const response = await ext.tabs.sendMessage(target.id, { command, threshold: settings.sliderThreshold,
        ...selectionOptions(), confirmDeleteAll: confirmedDeleteAll });
      if (seq !== sequence || target.id !== tab?.id) return;
      busy = false;
      if (!response?.accepted) {
        if (response?.state) accept(response.state);
        setStatus(response?.message || 'The command was not accepted.', 'error'); return;
      }
      // Obtain current state: Start may have completed or failed since its acknowledgment.
      const version = eventVersion;
      const result = await ext.tabs.sendMessage(target.id, { command: 'status' });
      if (seq === sequence && target.id === tab?.id && version === eventVersion) accept(result);
    } catch (error) { if (seq === sequence) { busy = false; action.disabled = false; setStatus(error.message, 'error'); } }
    finally { if (epoch === commandEpoch) { busy = false; if (state?.phase !== 'stopping') action.disabled = false; } }
  });
  $('refreshButton').addEventListener('click', async () => { if (tab && !state?.running) await ext.tabs.reload(tab.id); });
  $('reviewLink').addEventListener('click', event => { event.preventDefault(); ext.tabs.create({ url: reviewUrl() }); });
  $('bugReport').addEventListener('click', async () => {
    try {
      let report;
      try { report = tab && await ext.tabs.sendMessage(tab.id, { command: 'getLogs' }); } catch (_) {}
      report ||= (await ext.storage.local.get('cleanerLastRun')).cleanerLastRun;
      const text = JSON.stringify({ extension: ext.runtime.getManifest().version, browser: navigator.userAgent, report: report || 'No run recorded.' }, null, 2);
      await navigator.clipboard.writeText(text);
      // User can review/copy diagnostics and choose to send them; no message is sent automatically.
      const a = document.createElement('a');
      a.href = `mailto:ytwl@pauljones0.uk?subject=${encodeURIComponent('Watch Later Cleaner bug report')}&body=${encodeURIComponent('What happened?\n\nPaste the copied diagnostics below:\n\n')}`;
      a.click(); setStatus('Diagnostics copied. Paste them into your bug report.', 'success');
    } catch (error) { setStatus(`Could not copy diagnostics: ${error.message}`, 'error'); }
  });
  ext.runtime.onMessage.addListener((message, sender) => {
    if (message.type !== 'state' || sender.tab?.id !== tab?.id || !C.isWatchLater(tab?.url)) return;
    if (state?.documentId && message.state.documentId !== state.documentId) { refresh(); return; }
    if (accept(message.state)) ++eventVersion;
  });
  ext.tabs.onUpdated.addListener((id, change) => { if (id === tab?.id && (change.url || change.status === 'loading' || change.status === 'complete')) refresh(); });
  ext.tabs.onActivated.addListener(refresh);
  window.addEventListener('pagehide', () => {
    clearTimeout(previewTimer);
    if (tab) ext.tabs.sendMessage(tab.id, { command: 'setPopupVisible', visible: false }).catch(() => {});
  });
  try {
    const stored = (await ext.storage.local.get('cleanerSettings')).cleanerSettings;
    const rawThreshold = stored?.sliderThreshold, rawOldestCount = stored?.oldestCount, rawKeepNewestCount = stored?.keepNewestCount;
    settings = { sliderThreshold: rawThreshold == null || !Number.isFinite(Number(rawThreshold)) ? DEFAULT_THRESHOLD : C.percent(rawThreshold),
      advancedOpen: !!stored?.advancedOpen, cleanupMode: RULES.includes(stored?.cleanupMode) ? stored.cleanupMode : 'watched',
      oldestCount: Number.isFinite(C.videoCount(rawOldestCount)) ? C.videoCount(rawOldestCount) : 100,
      keepNewestCount: Number.isFinite(C.videoCount(rawKeepNewestCount)) ? C.videoCount(rawKeepNewestCount) : 100,
      titlePattern: typeof stored?.titlePattern === 'string' ? stored.titlePattern : '',
      channelPattern: typeof stored?.channelPattern === 'string' ? stored.channelPattern : '' };
  } catch (_) { settingsWarning = true; }
  settingsUI(); await refresh();
});
