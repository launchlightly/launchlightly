// A tiny stand-in for LaunchDarkly's REST API, serving one project in the shapes its
// documentation shows, so the importer can be tested without a LaunchDarkly account.
import { createServer } from 'node:http';

const flag = (key, kind, variations, envs) => ({
  key, name: key.replace(/-/g, ' '), description: `Imported ${key}`, kind, tags: ['imported'], temporary: true, archived: false,
  clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true },
  variations: variations.map((value, i) => ({ _id: `v${i}`, value })), environments: envs,
});
const envCfg = (on, extra = {}) => ({
  on, archived: false, salt: 'abc123', version: 3, targets: [], contextTargets: [], rules: [], prerequisites: [],
  fallthrough: { variation: 0 }, offVariation: 1, ...extra,
});

const project = {
  key: 'shop', name: 'Shop',
  environments: { items: [{ key: 'production', name: 'Production', color: '417505' }, { key: 'staging', name: 'Staging', color: 'F5A623' }], totalCount: 2 },
};
const flags = [
  flag('new-checkout', 'boolean', [true, false], {
    production: envCfg(true, {
      targets: [{ values: ['vip-1', 'vip-2'], variation: 0 }],
      rules: [{ _id: 'r1', clauses: [{ _id: 'c1', attribute: 'country', op: 'in', values: ['NL'], contextKind: 'user', negate: false }], variation: 1, trackEvents: false }],
      fallthrough: { rollout: { variations: [{ variation: 0, weight: 30000 }, { variation: 1, weight: 70000 }], bucketBy: 'key' } },
    }),
    staging: envCfg(true),
  }),
  flag('price-tier', 'multivariate', ['basic', 'pro', 'max'], {
    production: envCfg(true, {
      rules: [{ _id: 'r2', clauses: [{ _id: 'c2', attribute: 'segmentMatch', op: 'segmentMatch', values: ['insiders'], contextKind: 'user', negate: false }], variation: 2 }],
      prerequisites: [{ key: 'new-checkout', variation: 0 }],
    }),
    staging: envCfg(false),
  }),
  {
    ...flag('db-move', 'multivariate', ['off', 'complete'], {
      production: envCfg(true, { salt: 'mig-prod', migrationSettings: { checkRatio: 4 } }),
      staging: envCfg(false, { salt: 'mig-staging', migrationSettings: { checkRatio: 4 } }),
    }),
    purpose: 'migration', migrationSettings: { contextKind: 'user', stageCount: 2 },
  },
];
const segments = {
  production: [
    // Listed before the segment it refers to, so the importer has to order them.
    { key: 'insiders', name: 'Insiders', included: [], excluded: [], includedContexts: [], excludedContexts: [],
      rules: [{ _id: 's1', clauses: [{ attribute: 'segmentMatch', op: 'segmentMatch', values: ['beta'], negate: false }], weight: 100000, bucketBy: 'key' }] },
    { key: 'beta', name: 'Beta', included: ['beta-1', 'vip-2'], excluded: [], includedContexts: [], excludedContexts: [], rules: [] },
    { key: 'big', name: 'Big', unbounded: true, included: [], excluded: [], rules: [] },
  ],
  staging: [],
};
for (const f of flags) for (const [env, cfg] of Object.entries(f.environments)) if (cfg.salt === 'abc123') cfg.salt = `${f.key}-${env}`;

export function startFixture(port = 8799) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    // The SDK endpoint, which takes an SDK key and is the only place segment salts appear.
    if (url.pathname === '/sdk/latest-all') {
      if (req.headers.authorization !== 'sdk-ld-fixture-production') return send(401, {});
      return send(200, { flags: {}, segments: Object.fromEntries(segments.production.map((s) => [s.key, { key: s.key, salt: `${s.key}-salt` }])) });
    }
    if (req.headers.authorization !== 'api-ld-fixture-token') return send(401, { message: 'Unauthorized' });
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const paged = (items) => send(200, { items: items.slice(offset, offset + 2), totalCount: items.length }); // small pages
    if (url.pathname === '/api/v2/projects/shop') return send(200, { key: project.key, name: project.name });
    if (url.pathname === '/api/v2/projects/shop/environments') return paged(project.environments.items);
    if (url.pathname === '/api/v2/flags/shop') {
      // Like LaunchDarkly: targeting is only returned for the environment named in the request.
      const env = url.searchParams.get('env');
      return paged(flags.map(({ environments, ...f }) => (env ? { ...f, environments: { [env]: environments[env] } } : f)));
    }
    const m = /^\/api\/v2\/segments\/shop\/(\w+)$/.exec(url.pathname);
    if (m) return paged(segments[m[1]] ?? []);
    send(404, { message: 'Not found' });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
