// The application under test: an ordinary LaunchDarkly app. It knows nothing about
// LaunchLightly; only its keys and service URLs come from the environment.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { init } from '@launchdarkly/node-server-sdk';

const env = process.env;
const urls = Object.fromEntries(Object.entries({ baseUri: env.BASE_URI, streamUri: env.STREAM_URI, eventsUri: env.EVENTS_URI }).filter(([, v]) => v));
const quiet = { error: (m) => console.error(m), warn: () => {}, info: () => {}, debug: () => {} };
const client = init(env.SDK_KEY, { ...urls, stream: env.STREAM !== 'false', pollInterval: 30, logger: quiet, flushInterval: 1 });
const updates = [];
client.on('update', ({ key }) => updates.push(key));

const sdkFile = fileURLToPath(import.meta.resolve('launchdarkly-js-client-sdk'));
const page = () => `<!doctype html><title>Drop-in test app</title><h1>Drop-in test app</h1>
<script src="/ldclient.js"></script>
<script>
  window.config = ${JSON.stringify({ clientId: env.CLIENT_ID, options: {
    ...(env.BASE_URI ? { baseUrl: env.BASE_URI } : {}), ...(env.STREAM_URI ? { streamUrl: env.STREAM_URI } : {}), ...(env.EVENTS_URI ? { eventsUrl: env.EVENTS_URI } : {}),
  } })};
</script>`;

const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://app');
  if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(page()); }
  if (url.pathname === '/ldclient.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    return res.end(readFileSync(sdkFile.replace(/[^/]+$/, 'ldclient.min.js')));
  }
  if (url.pathname === '/updates') return json(res, 200, updates.splice(0));
  if (url.pathname === '/evaluate') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const { flags, context } = JSON.parse(Buffer.concat(chunks).toString());
    const details = {};
    for (const key of flags) details[key] = await client.variationDetail(key, context, 'fallback');
    client.track('dropin-evaluated', context);
    return json(res, 200, { details, all: (await client.allFlagsState(context)).allValues() });
  }
  json(res, 404, {});
});

try {
  await client.waitForInitialization({ timeout: 20 });
} catch (e) {
  console.error(`The server SDK did not initialise: ${e.message}`);
  process.exit(1);
}
server.listen(Number(env.PORT ?? 3111), '127.0.0.1', () => console.log('ready'));
