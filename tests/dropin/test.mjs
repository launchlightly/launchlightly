// Runs the app against one system and compares what it does with what it did on
// LaunchDarkly (expected.json). `--record` writes that file, from LaunchDarkly only.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from 'playwright';
import { flags } from './fixtures.mjs';
import { browserContexts, serverContexts } from './cases.mjs';
import { here, loadConfig, rest, SEMANTIC } from './config.mjs';
import { sdkKeys } from './keys.mjs';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const target = arg('target') ?? 'launchlightly';
const record = process.argv.includes('--record');
const expectedFile = process.env.EXPECTED ?? here('expected.json');
// Only LaunchDarkly may define the expected behaviour. (EXPECTED=other.json is for checking the harness itself.)
if (record && target !== 'launchdarkly' && !process.env.EXPECTED) throw new Error('expected.json is recorded from LaunchDarkly only');
if (!record && !existsSync(expectedFile)) throw new Error('Nothing recorded yet: run `npm run record` against LaunchDarkly first');

const c = loadConfig(target);
const { sdkKey, clientId } = await sdkKeys(c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const problems = [];

/** Rule ids are each system's own; everything else about a reason must match. */
const reason = (r) => { if (!r) return r; const { ruleId, bigSegmentsStatus, ...rest } = r; return rest; };

async function startApp(port, extra = {}) {
  const app = spawn(process.execPath, [here('app/server.mjs')], {
    env: { ...process.env, SDK_KEY: sdkKey, CLIENT_ID: clientId, BASE_URI: c.BASE_URI ?? '', STREAM_URI: c.STREAM_URI ?? '', EVENTS_URI: c.EVENTS_URI ?? '', PORT: String(port), ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  app.stderr.on('data', (d) => (log += d));
  await new Promise((resolve, reject) => {
    app.stdout.on('data', (d) => d.toString().includes('ready') && resolve());
    app.on('exit', () => reject(new Error(`The app did not start: ${log.slice(-500)}`)));
  });
  const url = `http://127.0.0.1:${port}`;
  const evaluate = async (context) => (await fetch(`${url}/evaluate`, { method: 'POST', body: JSON.stringify({ flags: flags.map((f) => f.key), context }) })).json();
  return { url, evaluate, updates: async () => (await fetch(`${url}/updates`)).json(), stop: () => app.kill() };
}

async function serverResults(app, mode) {
  for (const context of serverContexts) {
    const { details, all } = await app.evaluate(context);
    const id = JSON.stringify(context);
    for (const f of flags) {
      const d = details[f.key];
      results[`${mode} | ${f.key} | ${id}`] = { value: d.value, variationIndex: d.variationIndex ?? null, reason: reason(d.reason) };
    }
    results[`${mode} allFlags | ${id}`] = Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('dropin-')).sort());
  }
}

const streaming = await startApp(3111);
const polling = await startApp(3112, { STREAM: 'false' });
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
try {
  await serverResults(streaming, 'server streaming');
  await serverResults(polling, 'server polling');

  const page = await browser.newPage();
  await page.goto(streaming.url);
  await page.evaluate(async (context) => {
    window.client = window.LDClient.initialize(window.config.clientId, context, { ...window.config.options, evaluationReasons: true, streaming: true });
    await window.client.waitForInitialization(20);
  }, browserContexts[0]);
  for (const context of browserContexts) {
    const seen = await page.evaluate(async (ctx) => {
      await window.client.identify(ctx);
      return Object.fromEntries(Object.keys(window.client.allFlags()).filter((k) => k.startsWith('dropin-')).sort().map((k) => [k, window.client.variationDetail(k)]));
    }, context);
    results[`browser | ${JSON.stringify(context)}`] = Object.fromEntries(Object.entries(seen).map(([k, d]) => [k, { value: d.value, variationIndex: d.variationIndex ?? null, reason: reason(d.reason) }]));
  }

  // A change made through the REST API must reach a running server and browser.
  const toggle = (kind) => rest(c)(`/flags/${c.PROJECT_KEY}/dropin-live`, { method: 'PATCH', type: SEMANTIC, body: { environmentKey: c.ENV_KEY, instructions: [{ kind }] } });
  const live = { key: 'live-user', kind: 'user' };
  await page.evaluate((ctx) => window.client.identify(ctx), live);
  await streaming.updates();
  try {
    await toggle('turnFlagOff');
    let server = false, inBrowser = false;
    for (let i = 0; i < 100 && !(server && inBrowser); i++) {
      await sleep(200);
      server ||= (await streaming.evaluate(live)).details['dropin-live'].value === false;
      inBrowser ||= await page.evaluate(() => window.client.variation('dropin-live') === false);
    }
    results['live change | server sees it within 20s'] = server;
    results['live change | browser sees it within 20s'] = inBrowser;
    results['live change | server fires an update event'] = (await streaming.updates()).includes('dropin-live');
  } finally {
    await toggle('turnFlagOn');
  }
  // The app sends events as usual; a rejected request shows up in the SDK's log, not to the app.
} finally {
  await browser.close();
  streaming.stop();
  polling.stop();
}

if (record) {
  writeFileSync(expectedFile, `${JSON.stringify(results, null, 1)}\n`);
  console.log(`Recorded ${Object.keys(results).length} results from ${target} into ${expectedFile}`);
  process.exit(0);
}
const expected = JSON.parse(readFileSync(expectedFile, 'utf8'));
for (const name of new Set([...Object.keys(expected), ...Object.keys(results)])) {
  if (!isDeepStrictEqual(expected[name], results[name])) problems.push(name);
}
const groups = {};
for (const name of problems) {
  const [kind, flag] = name.split(' | ');
  (groups[kind.endsWith('allFlags') || kind === 'browser' ? kind : `${kind} | ${flag}`] ??= []).push(name);
}
for (const [group, names] of Object.entries(groups)) {
  console.log(`DIFF  ${group}: ${names.length} case(s). First: ${names[0]}\n      expected ${JSON.stringify(expected[names[0]])}\n      got      ${JSON.stringify(results[names[0]])}`);
}
console.log(`\n${target}: ${Object.keys(expected).length - problems.length} of ${Object.keys(expected).length} results match LaunchDarkly`);
process.exit(problems.length ? 1 : 0);
