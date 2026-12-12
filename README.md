# YouTube Watch Later Cleaner

A Firefox extension that removes videos from your YouTube Watch Later playlist, in batches of up to 100. Rules cover watch progress, age, retention of the newest entries, and case-insensitive title/channel matching.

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

## Install

Requires Firefox 128 or later. For local development:

1. Download or clone this repository.
2. Open `about:debugging` → This Firefox → Load Temporary Add-on.
3. Select `manifest.json`.

The [Firefox Add-ons listing](https://addons.mozilla.org/firefox/addon/youtube-watch-later-cleaner/) contains the published version; local changes here are not automatically published.

## Development and packaging

Use Node.js 22 or later. There are no npm dependencies to install.

```sh
npm test
./package.sh
```

The package script works from any directory, regenerates the standalone console script, and creates `youtube-watch-later-cleaner.xpi`. Signing/publishing is a separate step. GitHub tag releases run regression tests and the same packaging script.

```sh
# Optional real Firefox integration tests; Python requests and geckodriver required.
geckodriver --port 4445 --host 127.0.0.1
# In a second terminal:
python3 tests/firefox_test.py
```

The Firefox tests install a temporary extension in an isolated profile against a local fixture. They do not access or modify a real YouTube account.

## Standalone console script

`node build.mjs` generates `removeWatchLater.js` from the same engine and page adapter as the extension. Paste it in the browser console on Watch Later to remove everything (the generated script carries an explicit delete-all confirmation). Stop with `WatchLaterCleaner.stop()` or the on-page button. A filtered run can be started with `WatchLaterCleaner.start(80)`; `WatchLaterCleaner.start()` alone defaults to 90%, and `start(0)` without confirmation is rejected. `WatchLaterCleaner.start(90, { oldestCount: 4900 })` applies and verifies **Date added (oldest)** ordering, removes the first 4,900 entries, and ignores the watched threshold. Use `{ rule: 'keepNewest', keepNewestCount: 100 }` to retain the newest 100 instead, or `{ rule: 'match', titlePattern: 'review|unboxing', channelPattern: '^Tech' }` for case-insensitive JavaScript regex matching.

## Code layout

| File | Responsibility |
| --- | --- |
| `cleaner-core.js` | Account identity, API parsing, complete scans, deletion verification, run lifecycle |
| `content.js` | Firefox/page transport, conservative UI fallback, overlay, messaging and durable diagnostics |
| `popup.js`, `popup.html` | Removal-rule settings, live preview, acknowledged commands and tab-scoped state |
| `build.mjs` | Generate the standalone script without maintaining a second removal implementation |
| `tests/` | Regression tests and real Firefox fixture tests |
| `review/REVIEW.md` | Historical v2.4 findings |
| `review/ITERATIVE-FIXES.md` | Historical v2.4 review, fixes and validation |
| `review/README.md` | Index of current and historical review evidence |

YouTube's internal API and menu structure are not public contracts. Unknown or incomplete responses stop verification rather than being treated as an empty playlist. A run may need a refresh/retry when YouTube changes its behavior.
