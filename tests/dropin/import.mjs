// Moves the reference project into LaunchLightly with its importer, then writes
// .env.launchlightly with the new keys and URLs: the swap an app would make.
import { writeFileSync } from 'node:fs';
import { here, loadConfig, readEnvFile, rest } from './config.mjs';
import { sdkKeys } from './keys.mjs';

const from = loadConfig('launchdarkly');
const url = (process.env.LAUNCHLIGHTLY_URL ?? 'http://127.0.0.1:8787').replace(/\/+$/, '');
const token = process.env.LAUNCHLIGHTLY_TOKEN ?? readEnvFile('launchlightly').API_TOKEN;
const projectKey = process.env.LAUNCHLIGHTLY_PROJECT ?? `${from.PROJECT_KEY}-${Date.now().toString(36)}`;
const { sdkKey } = await sdkKeys(from);

const { data } = await rest({ API_URL: url, API_TOKEN: token })('/import/launchdarkly', { method: 'POST', body: {
  accessToken: from.API_TOKEN, apiHost: from.API_URL, sdkHost: from.BASE_URI, projectKey: from.PROJECT_KEY, newProjectKey: projectKey, sdkKeys: { [from.ENV_KEY]: sdkKey },
} });
for (const w of data.warnings) console.log(`warning: ${w}`);
const env = data.project.environments.find((e) => e.key === from.ENV_KEY);
writeFileSync(here('.env.launchlightly'), `API_URL=${url}
API_TOKEN=${token}
PROJECT_KEY=${projectKey}
ENV_KEY=${from.ENV_KEY}
SDK_KEY=${data.sdkKeys[from.ENV_KEY]}
CLIENT_ID=${env.clientSideId}
BASE_URI=${url}
STREAM_URI=${url}
EVENTS_URI=${url}
`, { mode: 0o600 });
console.log(`Imported ${data.flags} flags and ${data.segments} segments as ${projectKey}. Wrote .env.launchlightly.`);
