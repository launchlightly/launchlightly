import { Hono } from 'hono';
import type { Env } from './env';
import { registerServerRoutes } from './sdk/server';
import { registerClientRoutes } from './sdk/client';
import { registerFdv2Routes } from './sdk/fdv2';
import { registerAuthRoutes, requireUser } from './api/auth';
import { registerProjectRoutes } from './api/projects';
import { registerFlagRoutes } from './api/flags';
import { registerAuditRoutes } from './api/audit';
import { registerSegmentRoutes } from './api/segments';
import { registerTeamRoutes } from './api/team';
import { registerInsightRoutes } from './api/insights';
import { registerImportRoutes } from './api/importer';
import { registerExperimentRoutes } from './api/experiments';
import { registerCodeRefRoutes } from './api/coderefs';
import { registerAccessRoutes } from './api/access';
import { registerSsoRoutes } from './api/sso';
import type { AppEnv } from './api/util';
import { registerIntegrationRoutes, registerTriggerEndpoint } from './integrations/api';
import { kickNotifier } from './integrations/notifier';
import { registerMigrationRoutes } from './release/migration';
import { registerStatusRoutes } from './release/status';
import { registerRolloutRoutes } from './release/rollouts';
import { registerHoldoutRoutes } from './release/holdouts';
import { registerPipelineRoutes } from './release/pipelines';

export { EnvHub } from './hub';
export { Notifier } from './integrations/notifier';

const app = new Hono<AppEnv>();

app.get('/status', (c) => c.json({ status: 'healthy', service: 'launchlightly' }));

// SDK-facing endpoints (same paths as LaunchDarkly's Relay Proxy).
registerFdv2Routes(app as unknown as Hono<{ Bindings: Env }>);
registerClientRoutes(app as unknown as Hono<{ Bindings: Env }>);
registerServerRoutes(app as unknown as Hono<{ Bindings: Env }>);
// Flag triggers: the secret URL that monitoring tools call.
registerTriggerEndpoint(app as unknown as Hono<{ Bindings: Env }>);

// Dashboard API. Everything under /api/v2 except the auth routes needs a signed-in user.
registerAuthRoutes(app);
registerSsoRoutes(app);
app.use('/api/v2/*', async (c, next) => {
  if (c.req.path.startsWith('/api/v2/auth/')) return next();
  return requireUser(c, next);
});
// After any change through the API, let the Notifier send webhooks and notifications.
app.use('/api/v2/*', async (c, next) => {
  await next();
  if (c.req.method !== 'GET' && c.res.status < 400) {
    kickNotifier(c.env, (p) => c.executionCtx.waitUntil(p), new URL(c.req.url).origin);
  }
});
registerProjectRoutes(app);
registerFlagRoutes(app);
registerAuditRoutes(app);
registerSegmentRoutes(app);
registerTeamRoutes(app);
registerInsightRoutes(app);
registerImportRoutes(app);
registerExperimentRoutes(app);
registerCodeRefRoutes(app);
registerAccessRoutes(app);
registerIntegrationRoutes(app);
registerMigrationRoutes(app);
registerStatusRoutes(app);
registerRolloutRoutes(app);
registerHoldoutRoutes(app);
registerPipelineRoutes(app);
// Who is calling (LaunchDarkly's caller identity), and the API root.
app.get('/api/v2/caller-identity', (c) => {
  const u = c.get('user');
  return c.json({ accountId: 'launchlightly', authKind: u.via === 'token' ? 'token' : 'session', tokenKind: u.via === 'token' ? 'personal' : undefined,
    memberId: u.id, tokenName: u.via === 'token' ? u.name : undefined, serviceToken: false });
});
app.get('/api/v2', (c) => c.json({ _links: { self: { href: '/api/v2', type: 'application/json' } } }));
app.all('/api/*', (c) => c.json({ code: 'not_found', message: 'No such API route' }, 404));

// Anything else is the dashboard (a single-page app served from static assets).
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

app.onError((err, c) => {
  console.error(err);
  return c.json({ code: 'internal_error', message: 'Something went wrong' }, 500);
});

export default app;
