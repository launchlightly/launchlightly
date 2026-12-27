import type { EnvHub } from './hub';

export interface Env {
  DB: D1Database;
  FLAGS_KV: KVNamespace;
  ENV_HUB: DurableObjectNamespace<EnvHub>;
  ASSETS: Fetcher;
  SESSION_SECRET: string;
  ADMIN_BOOTSTRAP_TOKEN: string;
  EVENTS_MODE?: string;
  BIG_SEGMENT_LIMIT?: string;
}

export interface Actor {
  id: string | null;
  name: string;
}
