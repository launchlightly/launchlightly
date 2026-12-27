import type { EnvHub } from './hub';
import type { Notifier } from './integrations/notifier';

export interface Env {
  DB: D1Database;
  FLAGS_KV: KVNamespace;
  ENV_HUB: DurableObjectNamespace<EnvHub>;
  NOTIFIER: DurableObjectNamespace<Notifier>;
  ASSETS: Fetcher;
  SESSION_SECRET: string;
  ADMIN_BOOTSTRAP_TOKEN: string;
  EVENTS_MODE?: string;
  BIG_SEGMENT_LIMIT?: string;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_ALLOWED_DOMAINS?: string;
  OIDC_DEFAULT_ROLE?: string;
  SSO_ONLY?: string;
}

export interface Actor {
  id: string | null;
  name: string;
}
