# YouTube Watch Later Cleaner

A Chrome and Firefox extension that removes videos from your YouTube Watch Later playlist, in batches of up to 100. Rules cover watch progress, age, retention of the newest entries, and case-insensitive title/channel matching.

One Manifest V3 codebase runs in both browsers. Chrome uses the `chrome.*` extension APIs; Firefox uses `browser.*`. A small MAIN-world bridge reads YouTube page data that isolated content scripts cannot see.

## Using it

1. Open [Watch Later](https://www.youtube.com/playlist?list=WL) in the account you want to clean.
2. Open the extension. The default removes only videos watched at least 90%. Lower the minimum watched percentage in Advanced to remove more, or set 0% to remove everything (starting at 0% asks for confirmation first). **Closing Advanced does not disable the filter.**
3. Advanced offers four removal rules:
   - **Watch progress** uses the selected minimum percentage.
   - **Oldest videos** removes an exact count by date added—for example, 4,900 on a 5,000-video playlist leaves the 100 newest entries.
   - **Keep newest N** removes every older entry while retaining the requested number of newest videos.
   - **Fuzzy title + channel** applies case-insensitive JavaScript (ECMAScript) regular expressions to video titles and channel names. Leave either field blank to match only the other; when both are supplied, both must match. The info button explains the syntax and provides an AI prompt for writing patterns. The preview includes up to two example matches, and invalid or empty patterns cannot start a run.
4. Select Start Cleaning. Oldest and keep-newest modes apply and verify YouTube's **Date added (oldest)** ordering before scanning and again immediately before deletion. Every rule scans the complete playlist, previews the selected count, and verifies the selected IDs after removal. Counts must be whole numbers from 1 to 5,000. Any rule that selects the entire non-empty playlist requires delete-all confirmation after its scan.
5. Stop waits for the current task to settle before allowing another run. A request already accepted by YouTube may finish despite cancellation; the extension tells you when its outcome is uncertain.
6. Use Refresh playlist after the run to display YouTube's current list. The extension does not edit YouTube's private list model or automatically reload the page.

The popup and on-page panel show progress and a Stop control. Closing the popup does not stop cleaning. Navigating away or changing account stops the run.

If YouTube rejects batch deletion, the extension can use identified Watch Later removal actions in the page. It reports completion only after verifying that no matching videos remain. If verification fails, it reports partial progress and asks you to refresh and retry. UI rows disappearing are counted separately from successful API removals.

Preview counts are fetched for the current page and rechecked when cleaning starts. No account-independent histogram is cached. Recent run diagnostics remain available after refresh through the bug-report button; it copies diagnostics and opens an email draft for you to review and send.

The popup **Leave a review** link opens the Mozilla Add-ons listing in Firefox. In Chrome it opens the [Chrome Web Store reviews page](https://chromewebstore.google.com/detail/phonbnjiejmlghiaehdljknghcdccgam/reviews).

## Install

### Firefox

Requires Firefox 128 or later.

Published builds: [Firefox Add-ons listing](https://addons.mozilla.org/firefox/addon/youtube-watch-later-cleaner/). Local changes in this repository are not automatically published.

For local development:

1. Download or clone this repository.
2. Open `about:debugging` → This Firefox → Load Temporary Add-on.
3. Select `manifest.json`.

### Chrome

Requires Chrome 111 or later (Manifest V3, `scripting`, and MAIN-world content scripts).

Chrome Web Store listing: [YouTube Watch Later Cleaner](https://chromewebstore.google.com/detail/phonbnjiejmlghiaehdljknghcdccgam). Local changes in this repository are not automatically published.

For local development:

1. Download or clone this repository.
2. Open `chrome://extensions`.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select this repository folder, or unzip `youtube-watch-later-cleaner-chrome.zip` and load that folder.

## Privacy

The extension is local-only: no analytics, no developer telemetry, and no data collection. Playlist reads and removals go to YouTube in the signed-in tab you already opened. Settings and last-run diagnostics stay in extension storage on your device. See [PRIVACY.md](PRIVACY.md).

Firefox packages declare `data_collection_permissions: none`. The Chrome Web Store privacy disclosure should match the same local-only behavior.

## Development and packaging

Use Node.js 22 or later. There are no npm dependencies to install. Packaging also needs `zip` or Python 3.

PNG icons (`16`, `32`, `48`, and `128`) are committed under `icons/` and were generated from `icon.svg`. To regenerate them, run Chrome or Chromium:

```sh
node render-icons.mjs
```

```sh
npm test
./package.sh
```

`npm test` runs the Node regression suite, including Manifest V3 compatibility and packaging checks. `./package.sh` works from any directory, regenerates the standalone console script, and creates:

- `youtube-watch-later-cleaner-chrome.zip` for Chrome Web Store upload
- `youtube-watch-later-cleaner.xpi` for Firefox AMO upload

The Chrome archive uses the shared Manifest V3 file with Firefox-only `browser_specific_settings` removed. The Firefox archive keeps the gecko ID, minimum version, and no-data-collection declaration. Signing and store publication are separate steps. GitHub tag releases run regression tests and attach both packages.

```sh
# Optional real Firefox integration tests; Python requests and geckodriver required.
geckodriver --port 4445 --host 127.0.0.1
# In a second terminal:
python3 tests/firefox_test.py
```

The Firefox tests install a temporary extension in an isolated profile against a local fixture. They do not access or modify a real YouTube account.

```sh
# Optional real Chrome integration test; uses the system Chrome binary.
node tests/chrome_test.mjs
```

The Chrome test loads a temporary unpacked Manifest V3 build against the same kind of local fixture.

## Standalone console script

`node build.mjs` generates `removeWatchLater.js` from the same engine and page adapter as the extension. Paste it in the browser console on Watch Later to remove everything (the generated script carries an explicit delete-all confirmation). Stop with `WatchLaterCleaner.stop()` or the on-page button. A filtered run can be started with `WatchLaterCleaner.start(80)`; `WatchLaterCleaner.start()` alone defaults to 90%, and `start(0)` without confirmation is rejected. `WatchLaterCleaner.start(90, { oldestCount: 4900 })` applies and verifies **Date added (oldest)** ordering, removes the first 4,900 entries, and ignores the watched threshold. Use `{ rule: 'keepNewest', keepNewestCount: 100 }` to retain the newest 100 instead, or `{ rule: 'match', titlePattern: 'review|unboxing', channelPattern: '^Tech' }` for case-insensitive JavaScript regex matching.

The console script runs in the page world, so it talks to YouTube directly and does not need the extension bridge.

## Code layout

| File | Responsibility |
| --- | --- |
| `cleaner-core.js` | Account identity, API parsing, complete scans, deletion verification, run lifecycle |
| `page-bridge.js` | MAIN-world access to YouTube config, `fetch`, and playlist/menu metadata |
| `content.js` | Isolated-world adapter, conservative UI fallback, overlay, messaging and durable diagnostics |
| `popup.js`, `popup.html` | Removal-rule settings, live preview, acknowledged commands and tab-scoped state |
| `manifest.json` | Shared Manifest V3 declaration for Chrome and Firefox |
| `icons/` | PNG icons generated from `icon.svg` |
| `build.mjs` | Generate the standalone script without maintaining a second removal implementation |
| `package.sh` | Build Chrome `.zip` and Firefox `.xpi` packages |
| `PRIVACY.md` | Local-only privacy policy |
| `tests/` | Regression tests and real Firefox fixture tests |
| `review/REVIEW.md` | Historical v2.4 findings |
| `review/ITERATIVE-FIXES.md` | Historical v2.4 review, fixes and validation |
| `review/README.md` | Index of current and historical review evidence |

YouTube's internal API and menu structure are not public contracts. Unknown or incomplete responses stop verification rather than being treated as an empty playlist. A run may need a refresh/retry when YouTube changes its behavior.
