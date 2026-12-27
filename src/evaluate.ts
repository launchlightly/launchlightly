import { EdgeFeatureStore, init } from '@launchdarkly/js-server-sdk-common-edge';
import type { Payload } from './seed';

// Client-side and mobile endpoints need the server to evaluate flags for a context.
// Rather than re-implement the rules, run LaunchDarkly's own open-source evaluator
// (js-core, Apache-2.0) against our payload, the same way their edge SDKs do.

const platformInfo = {
  platformData: () => ({ name: 'Flagwire' }),
  sdkData: () => ({ name: 'flagwire', version: '0.0.1' }),
};

const quietLogger = { error() {}, warn() {}, info() {}, debug() {} };

export async function evaluateAll(
  payload: Payload,
  context: Record<string, unknown>,
  opts: { clientSideOnly: boolean; withReasons: boolean },
): Promise<Record<string, unknown>> {
  const envKey = 'flagwire';
  const store = new EdgeFeatureStore({ get: async () => payload }, envKey, 'Flagwire payload', quietLogger);
  const client = init(envKey, platformInfo as any, { featureStore: store, sendEvents: false, logger: quietLogger });
  await client.waitForInitialization({ timeout: 5 });
  const state = await client.allFlagsState(context as any, {
    clientSideOnly: opts.clientSideOnly,
    withReasons: opts.withReasons,
  });
  client.close();

  // Reshape { key: value, $flagsState: { key: meta } } into the client-side
  // evaluation format: { key: { value, variation, version, flagVersion, ... } }.
  const json = state.toJSON() as Record<string, any>;
  const meta = json.$flagsState ?? {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(json)) {
    if (key.startsWith('$')) continue;
    const m = meta[key] ?? {};
    out[key] = { value, ...m, flagVersion: m.version };
  }
  return out;
}
