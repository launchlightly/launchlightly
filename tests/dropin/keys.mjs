import { rest } from './config.mjs';

/** The keys an app uses, from the .env file or else from the REST API. */
export async function sdkKeys(c) {
  if (c.SDK_KEY && c.CLIENT_ID) return { sdkKey: c.SDK_KEY, clientId: c.CLIENT_ID };
  const { data } = await rest(c)(`/projects/${c.PROJECT_KEY}/environments/${c.ENV_KEY}`);
  const sdkKey = c.SDK_KEY ?? data.apiKey, clientId = c.CLIENT_ID ?? data._id;
  if (!sdkKey || !clientId) throw new Error(`The environment did not report its ${sdkKey ? 'client-side ID' : 'SDK key'}; set it in the .env file`);
  return { sdkKey, clientId };
}
