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
      targets: [{ values: ['vip-1'], variation: 0 }],
      rules: [{ _id: 'r1', clauses: [{ _id: 'c1', attribute: 'country', op: 'in', values: ['NL'], contextKind: 'user', negate: false }], variation: 1, trackEvents: false }],
      fallthrough: { rollout: { variations: [{ variation: 0, weight: 30000 }, { variation: 1, weight: 70000 }], bucketBy: 'key' } },
    }),
    staging: envCfg(true),
  }),
  flag('price-tier', 'multivariate', ['basic', 'pro', 'max'], {
    production: envCfg(true, {
      rules: [{ _id: 'r2', clauses: [{ _id: 'c2', attribute: 'segmentMatch', op: 'segmentMatch', values: ['beta'], contextKind: 'user', negate: false }], variation: 2 }],
      prerequisites: [{ key: 'new-checkout', variation: 0 }],
    }),
    staging: envCfg(false),
  }),
];
const segments = {
  production: [
    { key: 'beta', name: 'Beta', included: ['beta-1'], excluded: [], includedContexts: [], excludedContexts: [], rules: [] },
    { key: 'big', name: 'Big', unbounded: true, included: [], excluded: [], rules: [] },
  ],
  staging: [],
};

export function startFixture(port = 8799) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== 'api-ld-fixture-token') return send(401, { message: 'Unauthorized' });
    const offset = Number(url.searchParams.get('offset') ?? 0);
    if (url.pathname === '/api/v2/projects/shop') return send(200, project);
    if (url.pathname === '/api/v2/flags/shop') return send(200, { items: flags.slice(offset, offset + 50), totalCount: flags.length });
    const m = /^\/api\/v2\/segments\/shop\/(\w+)$/.exec(url.pathname);
    if (m) return send(200, { items: (segments[m[1]] ?? []).slice(offset, offset + 50) });
    send(404, { message: 'Not found' });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
