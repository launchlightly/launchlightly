// The contexts every flag is evaluated for. Fixed, so results can be compared exactly.
const users = [
  { key: 'vip-1' }, { key: 'beta-1' }, { key: 'insider-1' }, { key: 'nl', country: 'NL' }, { key: 'us', country: 'US' },
  { key: 'corp', email: 'a@corp.example' }, { key: 'dr', name: 'Dr Who' }, { key: 'van', name: 'Anna van Dijk' }, { key: 'qa', email: 'qa+1@x.example' },
  { key: 'teen', age: 15 }, { key: 'retired', age: 70 }, { key: 'early', created: '2018-06-01T00:00:00Z' }, { key: 'late', created: '2026-06-01T00:00:00Z' },
  { key: 'upgraded', appVersion: '2.1.0' }, { key: 'paid-fr', plan: 'pro', country: 'FR' }, { key: 'free-fr', plan: 'free', country: 'FR' },
  { key: 'tester', email: 't@beta.example' }, { key: 'anonymous', anonymous: true },
].map((u) => ({ kind: 'user', ...u }));

// Enough keys for a percentage rollout that buckets differently to show up.
const many = Array.from({ length: 100 }, (_, i) => ({ kind: 'user', key: `user-${i}`, company: `company-${i % 25}` }));

const others = [
  { kind: 'organization', key: 'acme' }, { kind: 'organization', key: 'globex', seats: 500 },
  { kind: 'multi', user: { key: 'vip-1' }, organization: { key: 'acme', seats: 5 } },
];

export const serverContexts = [...users, ...many, ...others];
export const browserContexts = [users[0], users[3], users[4], many[7], many[42], others[2]];
