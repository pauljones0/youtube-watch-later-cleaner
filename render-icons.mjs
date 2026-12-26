import { mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

const sizes = [16, 32, 48, 128];
const root = new URL('.', import.meta.url);
const svgPath = new URL('icon.svg', root).pathname;
const outDir = new URL('icons/', root);
await mkdir(outDir, { recursive: true });

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`)));
  });
}

async function commandExists(command) {
  try { await run('bash', ['-lc', `command -v ${command} >/dev/null`]); return true; }
  catch (_) { return false; }
}

async function renderWithRsvg(size, dest) {
  await run('rsvg-convert', ['-w', String(size), '-h', String(size), svgPath, '-o', dest]);
}

async function renderWithChrome(size, dest) {
  const html = path.join(tmpdir(), `wlc-icon-${size}.html`);
  await writeFile(html, `<!doctype html><html><body style="margin:0;background:#fff"><img src="${pathToFileURL(svgPath).href}" width="${size}" height="${size}"></body></html>`);
  const binaries = [process.env.CHROME_BIN, '/opt/google/chrome/chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].filter(Boolean);
  let lastError;
  for (const bin of binaries) {
    try {
      await run(bin, [
        '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
        `--user-data-dir=${path.join(tmpdir(), `wlc-icon-profile-${size}`)}`,
        '--remote-debugging-port=0', `--window-size=${size},${size}`,
        `--screenshot=${dest}`, pathToFileURL(html).href
      ]);
      return;
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error(`Unable to render ${size}px icon`);
}

const useRsvg = await commandExists('rsvg-convert');
for (const size of sizes) {
  const dest = new URL(`icon${size}.png`, outDir).pathname;
  if (useRsvg) await renderWithRsvg(size, dest);
  else await renderWithChrome(size, dest);
  console.log(`Wrote ${dest}`);
}
