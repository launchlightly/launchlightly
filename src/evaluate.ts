import { Context, EdgeFeatureStore, init } from '@launchdarkly/js-server-sdk-common-edge';
import type { Payload } from './hub';

// Client-side, mobile and evalx endpoints need the server to evaluate flags for a context.
// Rather than re-implement the rules, run LaunchDarkly's own open-source evaluator
// (js-core, Apache-2.0) against our payload, the same way their edge SDKs do. One
// evaluator per isolate reads whichever payload it is handed.

const platformInfo = {
  platformData: () => ({ name: 'LaunchLightly' }),
  sdkData: () => ({ name: 'launchlightly', version: '0.2.0' }),
};
const quietLogger = { error() {}, warn() {}, info() {}, debug() {} };

let current: Payload = { flags: {}, segments: {} };
let clientPromise: Promise<any> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function client(): Promise<any> {
  if (!clientPromise) {
    const store = new EdgeFeatureStore({ get: async () => current }, 'launchlightly', 'LaunchLightly payload', quietLogger);
    const c = init('launchlightly', platformInfo as any, { featureStore: store, sendEvents: false, logger: quietLogger });
    clientPromise = c.waitForInitialization({ timeout: 5 }).then(() => c);
  }
  return clientPromise;
}

export interface EvaluatedFlag {
  value: unknown;
  variation?: number;
  version: number;
  flagVersion: number;
  trackEvents?: boolean;
  trackReason?: boolean;
  reason?: unknown;
  debugEventsUntilDate?: number;
  prerequisites?: string[];
}

/**
 * Evaluates every flag for `context` against `payload`. `only` limits the output to flags
 * a kind of SDK may see (prerequisites still evaluate against the full payload).
 */
export async function evaluateAll(
  payload: Payload,
  context: Record<string, unknown>,
  opts: { withReasons: boolean; only?: 'client' | 'mobile' },
): Promise<Record<string, EvaluatedFlag>> {
  // Calls share one evaluator, so run them one at a time within the isolate.
  const run = queue.then(async () => {
    current = payload;
    const c = await client();
    const state = await c.allFlagsState(context as any, { withReasons: opts.withReasons });
    return state.toJSON() as Record<string, any>;
  });
  queue = run.catch(() => undefined);
  const json = await run;

  const meta = json.$flagsState ?? {};
  const out: Record<string, EvaluatedFlag> = {};
  for (const [key, value] of Object.entries(json)) {
    if (key.startsWith('$')) continue;
    const flag = payload.flags[key];
    if (opts.only === 'client' && !flag?.clientSideAvailability?.usingEnvironmentId) continue;
    if (opts.only === 'mobile' && !flag?.clientSideAvailability?.usingMobileKey) continue;
    const m = meta[key] ?? {};
    out[key] = { value, ...m, flagVersion: m.version ?? flag?.version };
  }
  return out;
}

/** The key LaunchDarkly hashes for secure mode: the plain key for a user, else a kind-qualified key. */
export function canonicalKey(context: Record<string, unknown>): string | null {
  const c = Context.fromLDContext(context as any);
  return c?.valid ? c.canonicalKey : null;
}

export function isValidContext(context: Record<string, unknown>): boolean {
  return !!Context.fromLDContext(context as any)?.valid;
}
