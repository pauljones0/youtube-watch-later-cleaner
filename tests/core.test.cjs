const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../cleaner-core.js');
const config = () => ({ INNERTUBE_API_KEY: 'test', INNERTUBE_CONTEXT: { client: {} }, SESSION_INDEX: 2, DELEGATED_SESSION_ID: 'brand' });
function response(videos, token = null, continuation = false, sortOrder = null) {
  const contents = videos.map(v => ({ playlistVideoRenderer: { setVideoId: v.id, videoId: v.id,
    title: { simpleText: v.title || v.id }, shortBylineText: { runs: [{ text: v.channel || 'Test Channel' }] },
    thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: v.percent || 0 } }] } }));
  if (token) contents.push({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } } });
  const result = continuation ? { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: contents } }] }
    : { contents: { playlistVideoListRenderer: { contents } } };
  if (sortOrder != null) result.sortFilterSubMenuRenderer = { subMenuItems: [1, 2].map(playlistVideoOrder => ({
    title: playlistVideoOrder === 2 ? 'Date added (oldest)' : 'Date added (newest)', selected: playlistVideoOrder === sortOrder,
    serviceEndpoint: { playlistEditEndpoint: { actions: [{ action: 'ACTION_SET_PLAYLIST_VIDEO_ORDER', playlistVideoOrder }] } }
  })) };
  return result;
}
function setup(videos = [], initialSortOrder = 2) {
  const events = [], calls = [], backend = videos.slice(); let url = 'https://www.youtube.com/playlist?extra=1&list=WL', sortOrder = initialSortOrder;
  const cfg = config();
  const adapter = { config: () => cfg, cookies: () => 'SAPISID=test', url: () => url,
    onState: s => events.push(s), request: async (endpoint, headers, body, signal) => {
      C.check(signal); calls.push({ endpoint, headers, body });
      if (endpoint.includes('edit_playlist')) {
        const sort = body.actions.find(a => a.action === 'ACTION_SET_PLAYLIST_VIDEO_ORDER');
        if (sort) { sortOrder = sort.playlistVideoOrder; return { status: 'STATUS_SUCCEEDED', ...response([], null, false, sortOrder) }; }
        for (const action of body.actions) { const i = backend.findIndex(v => v.id === action.setVideoId); if (i >= 0) backend.splice(i, 1); }
        return { status: 'STATUS_SUCCEEDED' };
      }
      return response(sortOrder === 1 ? backend.slice().reverse() : backend, null, false, sortOrder);
    } };
  const cleaner = new C.Cleaner(adapter);
  return { cleaner, adapter, cfg, backend, calls, events, navigate: value => { url = value; } };
}
test('URL validation handles query order and rejects unrelated hosts/list IDs', () => {
  assert.equal(C.isWatchLater('https://www.youtube.com/playlist?x=1&list=WL'), true);
  for (const u of ['https://www.youtube.com/playlist?list=WLother', 'https://evilyoutube.com/playlist?list=WL', 'https://www.youtube.com/watch?v=a&list=WL', 'not a url']) assert.equal(C.isWatchLater(u), false);
});
test('account and brand headers reflect the page; cookies are hashed, not forwarded', async () => {
  const headers = await C.authHeaders(config(), 'SAPISID=secret; __Secure-1PAPISID=first; __Secure-3PAPISID=third');
  assert.equal(headers['X-Goog-AuthUser'], '2'); assert.equal(headers['X-Goog-PageId'], 'brand');
  assert.match(headers.Authorization, /SAPISIDHASH \d+_[a-f0-9]{40}/);
  assert.match(headers.Authorization, /SAPISID1PHASH/); assert.match(headers.Authorization, /SAPISID3PHASH/);
  assert.equal(headers.Authorization.includes('secret'), false);
});
test('parser rejects API errors, missing schema, missing IDs and malformed continuations', () => {
  for (const rb of [null, { error: { message: 'Forbidden' } }, {}, { contents: { playlistVideoListRenderer: { contents: [{ playlistVideoRenderer: {} }] } } },
    { contents: { playlistVideoListRenderer: { contents: [{ continuationItemRenderer: {} }] } } }]) assert.throws(() => C.parsePage(rb));
  assert.deepEqual(C.parsePage(response([])), { videos: [], continuation: null });
});
test('brand/session identity can come from DATASYNC_ID and participates in the hash', async () => {
  const cfg = { ...config(), DELEGATED_SESSION_ID: undefined, DATASYNC_ID: 'channel||user' };
  const h = await C.authHeaders(cfg, 'SAPISID=secret');
  assert.equal(h['X-Goog-PageId'], 'channel');
  const [, timestamp, digest] = h.Authorization.match(/^SAPISIDHASH (\d+)_([a-f0-9]+)_u$/);
  assert.equal(digest, require('node:crypto').createHash('sha1').update(`user ${timestamp} secret https://www.youtube.com`).digest('hex'));
});
test('parser accepts both continuation response containers', () => {
  const rb = response([{ id: 'a', percent: 82 }], null, true);
  rb.onResponseReceivedEndpoints = rb.onResponseReceivedActions; delete rb.onResponseReceivedActions;
  assert.equal(C.parsePage(rb, true).videos[0].watchedPercent, 82);
});
test('filtered run deletes only qualifying IDs and verifies exact remaining count', async () => {
  const { cleaner, backend, calls } = setup([{ id: 'watched', percent: 85 }, { id: 'keep', percent: 20 }]);
  assert.equal(cleaner.start(80).accepted, true); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.equal(cleaner.state.count, 1); assert.equal(cleaner.state.remaining, 1);
  assert.deepEqual(backend, [{ id: 'keep', percent: 20 }]);
  assert.equal(calls.every(c => c.headers['X-Goog-AuthUser'] === '2'), true);
});
test('fractional watch progress is not rounded up across a deletion threshold', async () => {
  const { cleaner, backend } = setup([{ id: 'almost', percent: 99.9 }, { id: 'complete', percent: '100%' }]);
  cleaner.start(100);await cleaner.task;
  assert.equal(cleaner.state.phase, 'done');assert.deepEqual(backend, [{ id: 'almost', percent: 99.9 }]);
});
test('initial failed scan with no fallback cannot be reported done', async () => {
  const { cleaner, adapter } = setup(); adapter.request = async () => { throw new Error('HTTP403'); };
  cleaner.start(); await cleaner.task; assert.equal(cleaner.state.phase, 'error');assert.equal(cleaner.state.count, 0);
});
test('later-page failure does not delete a partial snapshot or report completion', async () => {
  const { cleaner, adapter } = setup(); let edits = 0;
  adapter.request = async (url, h, b) => {
    if (url.includes('edit_playlist')) edits++;
    if (b.continuation) throw new Error('timeout');
    return response([{ id: 'a', percent: 90 }], 'next');
  };
  cleaner.start(80); await cleaner.task; assert.equal(cleaner.state.phase, 'error'); assert.equal(edits, 0);
});
test('failed verification preserves an uncertain result and never fabricates a deletion', async () => {
  const { cleaner, adapter } = setup(); let scan = 0;
  adapter.request = async (url) => {
    if (url.includes('edit_playlist')) throw new Error('timeout');
    if (scan++) throw new Error('verification timeout');
    return response([{ id: 'a' }]);
  };
  cleaner.start(0, { confirmDeleteAll: true }); await cleaner.task; assert.equal(cleaner.state.phase, 'error'); assert.equal(cleaner.state.count, 0);
  assert.equal(cleaner.state.uncertain, true);
});
test('ambiguous edit verifies absence and retries only still-present IDs', async () => {
  const { cleaner, adapter, backend } = setup([{ id: 'a' }, { id: 'b' }]); let edits = 0; const batches = [];
  const original = adapter.request;
  adapter.request = async (url, h, b, s) => {
    if (url.includes('edit_playlist')) {
      batches.push(b.actions.map(a => a.setVideoId));
      if (!edits++) { backend.splice(0, 1); throw new Error('response lost'); }
    }
    return original(url, h, b, s);
  };
  cleaner.start(0, { confirmDeleteAll: true });await cleaner.task;
  assert.deepEqual(batches, [['a', 'b'], ['b']]); assert.equal(cleaner.state.count, 2);assert.equal(cleaner.state.phase, 'done');
});
test('Stop aborts pending work, prevents next chunk and serializes restart', async () => {
  const { cleaner, adapter } = setup(Array.from({ length: 101 }, (_, i) => ({ id: String(i) }))); const original = adapter.request;
  let entered, edits = 0; const pending = new Promise(r => entered = r);
  adapter.request = async (url, h, b, signal) => {
    if (!url.includes('edit_playlist')) return original(url, h, b, signal);
    edits++; entered();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new C.Failure('Stopped.', 'cancelled')), { once: true }));
  };
  cleaner.start(0, { confirmDeleteAll: true }); await pending;
  const stop = cleaner.stop(); assert.equal(cleaner.start(100).accepted, false); await stop;
  assert.equal(edits, 1); assert.equal(cleaner.state.running, false); assert.equal(cleaner.state.phase, 'stopped');
  assert.equal(cleaner.state.uncertain, true); assert.equal(cleaner.task, null);
  adapter.request = original;
  assert.equal(cleaner.start(100).accepted, true); await cleaner.task; assert.equal(cleaner.state.count, 0);
});
test('navigation and account changes prevent deletion', async () => {
  for (const kind of ['url', 'account', 'config-disappeared']) {
    const { cleaner, adapter, cfg, navigate } = setup([{ id: 'a' }]);let edits = 0;const original = adapter.request;
    adapter.request = async (url, h, b, s) => {
      if (url.includes('edit_playlist')) edits++;
      const rb = await original(url, h, b, s);
      if (kind === 'url') navigate('https://www.youtube.com/playlist?list=OTHER');
      else if (kind === 'account') cfg.SESSION_INDEX = 7;
      else adapter.config = () => null;
      return rb;
    };
    cleaner.start(0, { confirmDeleteAll: true });await cleaner.task;assert.equal(edits, 0);assert.equal(cleaner.state.phase, 'stopped');
  }
});
test('repeated continuation token is an error, not an incomplete successful scan', async () => {
  const { cleaner, adapter } = setup();adapter.request = async (u, h, b) => response([{ id: 'a' }], 'same', !!b.continuation);
  cleaner.start();await cleaner.task;assert.equal(cleaner.state.phase, 'error');assert.equal(cleaner.state.count, 0);
});
test('UI-only observations with failed verification are partial, not confirmed counts', async () => {
  const { cleaner, adapter } = setup();adapter.request = async () => { throw new Error('forbidden'); };
  adapter.fallback = async control => { control.onRemoved();return { failed: 0 }; };
  cleaner.start();await cleaner.task;assert.equal(cleaner.state.count, 0);assert.equal(cleaner.state.observed, 1);assert.equal(cleaner.state.phase, 'error');
});
test('final verification catches a successful edit response that did not remove targets', async () => {
  const { cleaner, adapter } = setup([{ id: 'a' }]);const original = adapter.request;
  adapter.request = async (u, h, b, s) => u.includes('edit_playlist') ? { status: 'STATUS_SUCCEEDED' } : original(u,h,b,s);
  cleaner.start(0, { confirmDeleteAll: true });await cleaner.task;assert.equal(cleaner.state.phase, 'error');assert.match(cleaner.state.message, /matching videos remain/);
});
test('retry regenerates authentication after cookie rotation', async () => {
  const { cleaner, adapter } = setup([{ id: 'a' }]);const original = adapter.request;let cookie = 'first', edits = 0;const auth = [];
  adapter.cookies = () => `SAPISID=${cookie}`;
  adapter.request = async (u, h, b, s) => {
    if (u.includes('edit_playlist')) {
      auth.push(h.Authorization);
      if (!edits++) { cookie = 'rotated'; return { status: 'STATUS_FAILED' }; }
    }
    return original(u,h,b,s);
  };
  cleaner.start(0, { confirmDeleteAll: true });await cleaner.task;assert.equal(cleaner.state.phase, 'done');assert.notEqual(auth[0],auth[1]);
});
test('a complete final scan resolves earlier UI failures when no targets remain', async () => {
  const { cleaner, adapter, backend } = setup([{ id: 'a' }]);let first = true;const original = adapter.request;
  adapter.request = async (...args) => { if (first) { first = false;throw new Error('transient browse failure'); }return original(...args); };
  adapter.fallback = async () => { backend.length = 0;return { failed: 1, incomplete: true }; };
  cleaner.start();await cleaner.task;assert.equal(cleaner.state.phase, 'done');assert.equal(cleaner.state.remaining, 0);
});
test('container continuations are followed and ambiguous or malformed tokens fail closed', () => {
  const rb = { continuationContents: { playlistVideoListContinuation: { contents: [], continuations: [{ nextContinuationData: { continuation: 'third' } }] } } };
  assert.equal(C.parsePage(rb, true).continuation, 'third');
  rb.continuationContents.playlistVideoListContinuation.continuations.push({ reloadContinuationData: { continuation: 'other' } });
  assert.throws(() => C.parsePage(rb, true), /continuation/);
  const initial = response([], 'first');
  initial.contents.playlistVideoListRenderer.contents.push({ continuationItemRenderer: {} });
  assert.throws(() => C.parsePage(initial), /continuation/);
  initial.contents.playlistVideoListRenderer.contents.pop();
  initial.contents.playlistVideoListRenderer.continuations = [{ nextContinuationData: { continuation: 'other' } }];
  assert.throws(() => C.parsePage(initial), /Conflicting/);
});
test('throwing state and logging observers cannot strand the task or prevent Stop', async () => {
  const { cleaner, adapter } = setup();
  adapter.onState = () => { throw Error('UI failed'); };
  adapter.log = () => { throw Error('logger failed'); };
  adapter.request = async () => { throw Error('offline'); };
  assert.equal(cleaner.start().accepted, true); await cleaner.task;
  assert.equal(cleaner.task, null); assert.equal(cleaner.state.running, false);
  assert.equal(cleaner.state.phase, 'error');
  assert.equal(cleaner.start().accepted, true); await cleaner.stop();
  assert.equal(cleaner.task, null);
});
test('verification still detects an undeleted target when watch progress drops', async () => {
  const { cleaner, adapter, backend } = setup([{ id: 'target', percent: 100 }]);
  const original = adapter.request;
  adapter.request = async (u, ...args) => {
    if (u.includes('edit_playlist')) { backend[0].percent = 0; return { status: 'STATUS_SUCCEEDED' }; }
    return original(u, ...args);
  };
  cleaner.start(80, { confirmDeleteAll: true }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'error'); assert.equal(backend.length, 1);
});
test('the default threshold keeps unwatched videos instead of clearing everything', async () => {
  const { cleaner, backend } = setup([{ id: 'unwatched', percent: 0 }, { id: 'partial', percent: 50 }, { id: 'watched', percent: 95 }]);
  assert.equal(C.DEFAULT_THRESHOLD > 0, true);
  assert.equal(cleaner.start().accepted, true); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done');
  assert.deepEqual(backend.map(v => v.id).sort(), ['partial', 'unwatched']);
});
test('an unconfirmed zero threshold is rejected without deleting anything', async () => {
  const { cleaner, backend, calls } = setup([{ id: 'a' }]);
  const result = cleaner.start(0);
  assert.equal(result.accepted, false);
  assert.match(result.message, /confirm/i);
  assert.equal(cleaner.task, null);
  assert.equal(calls.filter(c => c.endpoint.includes('edit_playlist')).length, 0);
  assert.equal(backend.length, 1);
});
test('a confirmed zero threshold still clears the whole list', async () => {
  const { cleaner, backend } = setup([{ id: 'a' }, { id: 'b', percent: 0 }]);
  assert.equal(cleaner.start(0, { confirmDeleteAll: true }).accepted, true); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.equal(cleaner.state.count, 2);
  assert.deepEqual(backend, []);
});
test('fallback excludes IDs already reconciled as removed from a partially applied batch', async () => {
  const { cleaner, adapter, backend } = setup([{ id: 'a', percent: 100 }, { id: 'b', percent: 100 }]);
  const original = adapter.request;
  adapter.request = async (u, ...args) => {
    if (u.includes('edit_playlist')) { if (backend[0]?.id === 'a') backend.shift(); return { status: 'STATUS_FAILED' }; }
    return original(u, ...args);
  };
  adapter.fallback = async control => { assert.deepEqual([...control.selectedIds], ['b']); backend.length = 0; return { failed: 0 }; };
  cleaner.start(80, { confirmDeleteAll: true }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.equal(cleaner.state.count, 1);
});
test('oldest mode removes exactly the first N IDs regardless of watch progress', async () => {
  const { cleaner, backend, calls } = setup([
    { id: 'oldest', percent: 0 }, { id: 'second-oldest', percent: 100 },
    { id: 'newer', percent: 0 }, { id: 'newest', percent: 100 }
  ], 1);
  assert.equal(cleaner.start(100, { oldestCount: 2 }).accepted, true); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.equal(cleaner.state.count, 2);
  assert.equal(cleaner.state.matching, 2); assert.equal(cleaner.state.remaining, 2);
  assert.deepEqual(backend.map(v => v.id), ['newer', 'newest']);
  assert.deepEqual(calls[0].body.actions, [{ action: 'ACTION_SET_PLAYLIST_VIDEO_ORDER', playlistVideoOrder: C.OLDEST_ORDER }]);
  const removal = calls.find(c => c.body.actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO'));
  assert.deepEqual(removal.body.actions.map(a => a.setVideoId), ['oldest', 'second-oldest']);
});
test('oldest mode accepts a zero watch threshold because that filter is inactive', async () => {
  const { cleaner, backend } = setup([{ id: 'first' }, { id: 'second' }]);
  assert.equal(cleaner.start(0, { oldestCount: 1 }).accepted, true); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.deepEqual(backend.map(v => v.id), ['second']);
});
test('oldest mode never falls back to watch-progress deletion after an incomplete scan', async () => {
  const { cleaner, adapter } = setup([{ id: 'watched', percent: 100 }]);
  const original = adapter.request;
  let fallbackCalled = false;
  adapter.request = async (u, ...args) => u.includes('edit_playlist') ? original(u, ...args) : Promise.reject(new Error('scan unavailable'));
  adapter.fallback = async () => { fallbackCalled = true; return { failed: 0 }; };
  cleaner.start(80, { oldestCount: 1 }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'error'); assert.equal(cleaner.state.count, 0);
  assert.equal(fallbackCalled, false); assert.match(cleaner.state.message, /scan unavailable/);
});
test('oldest count and keep-newest 100 select the same 4900 of 5000 videos', () => {
  const videos = Array.from({ length: 5000 }, (_, i) => ({ setVideoId: String(i), watchedPercent: i % 101 }));
  const targets = C.selectTargets(videos, 90, 4900);
  const keepNewest = C.selectTargets(videos, 90, { rule: 'keepNewest', keepNewestCount: 100 });
  assert.deepEqual(keepNewest, targets);
  assert.equal(targets.length, 4900); assert.equal(targets[0].setVideoId, '0');
  assert.equal(targets.at(-1).setVideoId, '4899');
  assert.deepEqual(videos.filter(v => !targets.includes(v)).map(v => v.setVideoId).at(0), '4900');
});
test('oldest fallback deletes only the fixed selection, not newly matching watched videos', async () => {
  const { cleaner, adapter, backend } = setup([{ id: 'first' }, { id: 'second' }, { id: 'newest', percent: 100 }]);
  const original = adapter.request;
  adapter.request = async (u, h, b, s) => {
    if (b.actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO')) return { status: 'STATUS_FAILED' };
    return original(u, h, b, s);
  };
  adapter.fallback = async control => {
    assert.deepEqual([...control.selectedIds], ['first', 'second']);
    backend.splice(0, 2); return { failed: 0 };
  };
  cleaner.start(0, { oldestCount: 2 }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.deepEqual(backend.map(v => v.id), ['newest']);
});
test('sort metadata identifies the selected order without relying on localized labels', () => {
  assert.equal(C.selectedSortOrder(response([], null, false, 2)), C.OLDEST_ORDER);
  assert.equal(C.selectedSortOrder(response([], null, false, 1)), 1);
  assert.equal(C.selectedSortOrder(response([])), null);
  const conflicting = response([], null, false, 2);
  conflicting.contents.other = { sortFilterSubMenuRenderer: response([], null, false, 1).sortFilterSubMenuRenderer };
  assert.equal(C.selectedSortOrder(conflicting), null);
});
test('oldest mode verifies sorting through browse when the edit response omits metadata', async () => {
  const { cleaner, adapter, backend } = setup([{ id: 'oldest' }, { id: 'newest' }], 1);
  const original = adapter.request;
  adapter.request = async (u, h, b, s) => {
    const result = await original(u, h, b, s);
    if (b.actions?.some(a => a.action === 'ACTION_SET_PLAYLIST_VIDEO_ORDER')) return { status: result.status };
    return result;
  };
  cleaner.start(90, { oldestCount: 1 }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.deepEqual(backend.map(v => v.id), ['newest']);
});
test('an unconfirmed oldest-first sort prevents every removal', async () => {
  const { cleaner, adapter, backend, calls } = setup([{ id: 'newest' }, { id: 'oldest' }], 1);
  const original = adapter.request;
  adapter.request = async (u, h, b, s) => {
    if (b.actions?.some(a => a.action === 'ACTION_SET_PLAYLIST_VIDEO_ORDER')) return { status: 'STATUS_SUCCEEDED' };
    return original(u, h, b, s);
  };
  cleaner.start(90, { oldestCount: 1 }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'error'); assert.match(cleaner.state.message, /Could not verify/);
  assert.equal(calls.filter(c => c.body.actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO')).length, 0);
  assert.equal(backend.length, 2);
});
test('the scan rejects sort drift even after the sort command was verified', async () => {
  const { cleaner, adapter, backend, calls } = setup([{ id: 'oldest' }, { id: 'newest' }], 1);
  const original = adapter.request;
  adapter.request = async (u, h, b, s) => {
    const result = await original(u, h, b, s);
    if (b.browseId === 'VLWL') return response(backend.slice().reverse(), null, false, 1);
    return result;
  };
  cleaner.start(90, { oldestCount: 1 }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'error'); assert.match(cleaner.state.message, /sorting changed/);
  assert.equal(calls.filter(c => c.body.actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO')).length, 0);
  assert.equal(backend.length, 2);
});
test('keep-newest mode removes only older overflow after forcing oldest-first order', async () => {
  const { cleaner, backend, calls } = setup([
    { id: 'oldest' }, { id: 'older' }, { id: 'middle' }, { id: 'newer' }, { id: 'newest' }
  ], 1);
  assert.equal(cleaner.start(0, { rule: 'keepNewest', keepNewestCount: 2 }).accepted, true); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.equal(cleaner.state.count, 3); assert.equal(cleaner.state.remaining, 2);
  assert.deepEqual(backend.map(v => v.id), ['newer', 'newest']);
  assert.equal(calls[0].body.actions[0].action, 'ACTION_SET_PLAYLIST_VIDEO_ORDER');
});
test('keep-newest mode removes nothing when the playlist already fits', async () => {
  const { cleaner, backend, calls } = setup([{ id: 'a' }, { id: 'b' }]);
  cleaner.start(90, { rule: 'keepNewest', keepNewestCount: 100 }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.equal(cleaner.state.count, 0); assert.equal(backend.length, 2);
  assert.equal(calls.some(c => c.body.actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO')), false);
});
test('title and channel regexes are case-insensitive and combine with AND', async () => {
  const { cleaner, backend } = setup([
    { id: 'target', title: 'Camera UNBOXING 2026', channel: 'Tech Reviews' },
    { id: 'wrong-channel', title: 'Camera unboxing 2026', channel: 'Other' },
    { id: 'wrong-title', title: 'Camera review', channel: 'Tech Reviews' }
  ]);
  cleaner.start(0, { rule: 'match', titlePattern: 'unbox(?:ing)?', channelPattern: '^tech\\s+reviews$' }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.equal(cleaner.state.count, 1);
  assert.deepEqual(backend.map(v => v.id).sort(), ['wrong-channel', 'wrong-title']);
});
test('one regex field can be blank and missing metadata never counts as a match', async () => {
  const { cleaner, backend } = setup([
    { id: 'target', title: 'Anything', channel: 'Tech Reviews' },
    { id: 'other', title: 'Anything', channel: 'Other' }
  ]);
  cleaner.start(90, { rule: 'match', titlePattern: '', channelPattern: 'tech reviews' }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.deepEqual(backend.map(v => v.id), ['other']);
  const missingTitle = [{ setVideoId: 'unknown', title: null, channel: 'Tech Reviews', watchedPercent: 0 }];
  assert.deepEqual(C.selectTargets(missingTitle, 90, { rule: 'match', titlePattern: '.*' }), []);
});
test('empty or invalid regex rules are rejected before any request', () => {
  for (const options of [{ rule: 'match', titlePattern: '', channelPattern: '' }, { rule: 'match', titlePattern: '[' }]) {
    const { cleaner, calls } = setup([{ id: 'a' }]);
    const result = cleaner.start(90, options);
    assert.equal(result.accepted, false); assert.equal(cleaner.task, null); assert.equal(calls.length, 0);
  }
});
test('regex scan failures cannot fall back to a watched-video deletion', async () => {
  const { cleaner, adapter } = setup([{ id: 'watched', percent: 100 }]);
  let fallbackCalled = false;
  adapter.request = async () => { throw new Error('scan unavailable'); };
  adapter.fallback = async () => { fallbackCalled = true; return { failed: 0 }; };
  cleaner.start(0, { rule: 'match', titlePattern: 'watched' }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'error'); assert.equal(fallbackCalled, false); assert.equal(cleaner.state.count, 0);
});
test('a catch-all regex requires confirmation before deleting, then accepts explicit confirmation', async () => {
  const { cleaner, backend, calls } = setup([{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }]);
  cleaner.start(90, { rule: 'match', titlePattern: '.' }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'confirmation'); assert.equal(cleaner.state.count, 0); assert.equal(backend.length, 2);
  assert.equal(calls.some(c => c.body.actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO')), false);
  cleaner.start(90, { rule: 'match', titlePattern: '.', confirmDeleteAll: true }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.equal(cleaner.state.count, 2); assert.deepEqual(backend, []);
});
test('an oldest count covering the playlist also requires confirmation', async () => {
  const { cleaner, backend } = setup([{ id: 'a' }]);
  cleaner.start(90, { oldestCount: 1 }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'confirmation'); assert.equal(backend.length, 1); assert.equal(cleaner.state.count, 0);
});
test('invalid counts are rejected instead of coerced or truncated', () => {
  for (const value of ['', 0, -5, 'abc', 1.5, 5001]) {
    const { cleaner, calls } = setup([{ id: 'a' }]);
    const result = cleaner.start(90, { rule: 'keepNewest', keepNewestCount: value });
    assert.equal(result.accepted, false); assert.match(result.message, /whole number/);
    assert.equal(cleaner.task, null); assert.equal(calls.length, 0);
  }
  assert.throws(() => C.selectTargets([{}], 90, { rule: 'keepNewest', keepNewestCount: 0 }), /whole number/);
});
test('sort drift after a complete scan prevents the first removal', async () => {
  const { cleaner, adapter, backend, calls } = setup([{ id: 'oldest' }, { id: 'newest' }], 1);
  const original = adapter.request; let firstPages = 0;
  adapter.request = async (u, h, b, s) => {
    if (b.browseId === 'VLWL' && ++firstPages === 2) return response(backend.slice().reverse(), null, false, 1);
    return original(u, h, b, s);
  };
  cleaner.start(90, { rule: 'keepNewest', keepNewestCount: 1 }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'error'); assert.match(cleaner.state.message, /changed before deletion/);
  assert.equal(firstPages, 2); assert.equal(backend.length, 2);
  assert.equal(calls.some(c => c.body.actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO')), false);
});
test('title runs are concatenated for regex matching', () => {
  const rb = response([{ id: 'a' }]);
  rb.contents.playlistVideoListRenderer.contents[0].playlistVideoRenderer.title = { runs: [{ text: 'Camera ' }, { text: 'Review' }] };
  assert.equal(C.parsePage(rb).videos[0].title, 'Camera Review');
});
test('match fallback deletes only selected IDs when batch editing fails', async () => {
  const { cleaner, adapter, backend } = setup([{ id: 'target', title: 'Camera' }, { id: 'other', title: 'Cooking', percent: 100 }]);
  const original = adapter.request;
  adapter.request = async (u, h, b, s) => b.actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO') ? { status: 'STATUS_FAILED' } : original(u, h, b, s);
  adapter.fallback = async control => {
    assert.deepEqual([...control.selectedIds], ['target']);
    backend.splice(backend.findIndex(v => v.id === 'target'), 1); return { failed: 0 };
  };
  cleaner.start(90, { rule: 'match', titlePattern: 'camera' }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'done'); assert.deepEqual(backend.map(v => v.id), ['other']);
});
test('final verification catches a surviving regex target', async () => {
  const { cleaner, adapter, backend } = setup([{ id: 'target', title: 'Camera' }]);
  const original = adapter.request;
  adapter.request = async (u, h, b, s) => b.actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO') ? { status: 'STATUS_SUCCEEDED' } : original(u, h, b, s);
  cleaner.start(90, { rule: 'match', titlePattern: 'camera', confirmDeleteAll: true }); await cleaner.task;
  assert.equal(cleaner.state.phase, 'error'); assert.match(cleaner.state.message, /matching videos remain/);
  assert.equal(backend.length, 1);
});
