// Runs LaunchDarkly's official browser SDK (@launchdarkly/js-client-sdk) in Chromium against a
// running LaunchLightly, from a different origin, so CORS, polling and the /eval stream are all real.
// Run `npm run test:setup` first. Runs in CI (needs a Playwright Chromium).
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const S = JSON.parse(readFileSync(new URL('../contract/.state.json', import.meta.url), 'utf8'));
const bundle = await build({
  stdin: { contents: "import { createClient } from '@launchdarkly/js-client-sdk'; window.LD = { createClient };", resolveDir: process.cwd() },
  bundle: true, format: 'iife', write: false, platform: 'browser',
});
const sdkJs = bundle.outputFiles[0].text;
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  // In GitHub Actions, failures also become annotations so they show on the PR.
  if (!ok && process.env.GITHUB_ACTIONS) console.log(`::error title=${name}::${String(detail).replace(/\n/g, ' ').slice(0, 500)}`);
};
const toggle = (flag, on) => fetch(`${S.base}/api/v2/flags/${S.project}/${flag}/environments/${S.env}/toggle`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: S.cookie }, body: JSON.stringify({ on }),
});

await toggle('spike-flag', false);
const browser = await chromium.launch();
const page = await browser.newPage();
const diag = [];
page.on('console', (m) => diag.push(`console ${m.type()}: ${m.text()}`));
page.on('requestfailed', (rq) => diag.push(`failed ${rq.method()} ${rq.url()}: ${rq.failure()?.errorText}`));
page.on('response', (rs) => { if (rs.status() >= 400) diag.push(`${rs.status()} ${rs.request().method()} ${rs.url()}`); });
// A real page server on another port: same machine (so Chrome's local-network rules allow it)
// but a different origin, so every SDK request is a cross-origin request and CORS is exercised.
const pageServer = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(`<!doctype html><html><body><script>${sdkJs}</script></body></html>`);
});
await new Promise((resolve) => pageServer.listen(9999, '127.0.0.1', resolve));
await page.goto('http://127.0.0.1:9999/');

try {
  const init = await page.evaluate(async ({ id, base }) => {
    const client = window.LD.createClient(id, { kind: 'user', key: 'user-0' }, { baseUri: base, streamUri: base, eventsUri: base, streaming: true });
    window.client = client;
    window.changes = [];
    client.on('change:spike-flag', () => window.changes.push(client.variation('spike-flag', 'x')));
    const r = await client.start({ timeout: 10 });
    return { status: r.status, error: String(r.error?.message ?? r.error ?? ''), spike: client.variation('spike-flag', 'x'), theme: client.variation('checkout-theme', 'x'), uploads: client.variation('max-uploads', 'hidden') };
  }, { id: S.clientSideId, base: S.base });
  check('browser SDK starts from another origin (CORS)', init.status === 'complete', `${init.status} ${init.error} | ${diag.slice(0, 6).join(' | ')}`);
  check('browser SDK gets evaluated values', init.spike === false && init.theme === 'modern');
  check('mobile-only flag stays hidden from the browser', init.uploads === 'hidden');

  const t0 = Date.now();
  await toggle('spike-flag', true);
  await page.waitForFunction(() => window.changes.includes(true), null, { timeout: 5000 });
  check('dashboard change reaches the browser SDK live', true, `${Date.now() - t0} ms`);
  await page.evaluate(() => window.client.flush());
  check('browser events accepted', true);
} catch (e) {
  check('browser SDK', false, `${e.message} | ${diag.slice(0, 6).join(' | ')}`);
} finally {
  await browser.close();
  pageServer.close();
}
console.log(failures ? `\nBrowser SDK: ${failures} failure(s)` : '\nBrowser SDK: all passed');
process.exit(failures ? 1 : 0);
