const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('manifest is Manifest V3 and declares both Chrome and Firefox support', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '3.3.1');
  assert.equal(JSON.parse(read('package.json')).version, manifest.version);
  assert.ok(manifest.action?.default_popup);
  assert.equal(manifest.browser_action, undefined);
  assert.ok(manifest.permissions.includes('scripting'));
  assert.ok(manifest.host_permissions.includes('*://www.youtube.com/*'));
  assert.equal(manifest.browser_specific_settings.gecko.id, '{e38a0bfa-b0ab-4197-a86e-421527d9cded}');
  assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions, { required: ['none'] });
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, '128.0');
  const worlds = manifest.content_scripts.map(entry => entry.world || 'ISOLATED');
  assert.deepEqual(worlds, ['MAIN', 'ISOLATED']);
  assert.deepEqual(manifest.content_scripts[0].js, ['page-bridge.js']);
  assert.deepEqual(manifest.content_scripts[1].js, ['cleaner-core.js', 'content.js']);
  for (const size of ['16', '32', '48', '128']) {
    assert.equal(manifest.icons[size], `icons/icon${size}.png`);
    assert.equal(fs.existsSync(path.join(root, `icons/icon${size}.png`)), true);
  }
});

test('production sources no longer use MV2 or Firefox-only page APIs', () => {
  for (const file of ['content.js', 'popup.js', 'page-bridge.js', 'cleaner-core.js']) {
    const source = read(file);
    assert.equal(source.includes('wrappedJSObject'), false, file);
    assert.equal(source.includes('cloneInto'), false, file);
    assert.equal(source.includes('tabs.executeScript'), false, file);
    assert.equal(source.includes('browser_action'), false, file);
  }
  assert.match(read('popup.js'), /scripting\.executeScript/);
  assert.match(read('popup.js'), /world: 'MAIN'/);
  assert.match(read('content.js'), /chrome\?\.runtime/);
  assert.match(read('page-bridge.js'), /window\.ytcfg/);
});

test('popup review links distinguish Firefox from Chrome', () => {
  const source = read('popup.js');
  assert.match(source, /addons\.mozilla\.org\/firefox\/addon\/youtube-watch-later-cleaner/);
  assert.match(source, /chromewebstore\.google\.com\/detail\/phonbnjiejmlghiaehdljknghcdccgam\/reviews/);
  assert.match(source, /moz-extension:/);
  assert.match(source, /REVIEW_URLS\.chrome/);
  assert.equal(source.includes('chrome.runtime.id'), false);
  assert.equal(source.includes('github.com/pauljones0/youtube-watch-later-cleaner'), false);
});

test('privacy policy describes local-only behavior', () => {
  const privacy = read('PRIVACY.md');
  assert.match(privacy, /does not collect/i);
  assert.match(privacy, /analytics/i);
  assert.match(privacy, /local extension storage/i);
  assert.match(privacy, /YouTube/);
});

test('packaging produces verified Chrome and Firefox archives', () => {
  execFileSync('bash', ['./package.sh'], { cwd: root, stdio: 'pipe' });
  const chrome = path.join(root, 'youtube-watch-later-cleaner-chrome.zip');
  const firefox = path.join(root, 'youtube-watch-later-cleaner.xpi');
  assert.equal(fs.existsSync(chrome), true);
  assert.equal(fs.existsSync(firefox), true);
  const listing = execFileSync('python3', ['-c', `
import json, zipfile, sys
for path, firefox in [(sys.argv[1], False), (sys.argv[2], True)]:
    with zipfile.ZipFile(path) as archive:
        manifest = json.loads(archive.read('manifest.json'))
        names = set(archive.namelist())
        assert manifest['manifest_version'] == 3
        assert 'page-bridge.js' in names
        assert 'icons/icon128.png' in names
        assert ('browser_specific_settings' in manifest) == firefox
print('ok')
`, chrome, firefox], { encoding: 'utf8' });
  assert.match(listing, /ok/);
});
