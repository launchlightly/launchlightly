// What the tests expect to exist in the project. Flags refer to variations by number here;
// setup.mjs turns those into each system's variation ids.
const clause = (attribute, op, values, extra = {}) => ({ contextKind: 'user', attribute, op, values, negate: false, ...extra });
const inSegment = (key) => clause('segmentMatch', 'segmentMatch', [key]);

export const segments = [
  { key: 'dropin-beta', included: ['beta-1', 'beta-2'], rules: [{ clauses: [clause('email', 'endsWith', ['@beta.example'])] }] },
  { key: 'dropin-insiders', included: ['insider-1'], rules: [{ clauses: [inSegment('dropin-beta')] }] },
  { key: 'dropin-sample', included: [], rules: [{ clauses: [clause('key', 'startsWith', ['user-'])], weight: 40000, bucketBy: 'key' }] },
];

const bool = [true, false];
export const flags = [
  { key: 'dropin-bool', variations: bool, targets: [{ values: ['vip-1'], variation: 0 }], rules: [{ clauses: [clause('country', 'in', ['NL', 'DE'])], variation: 0 }], fallthrough: { variation: 1 } },
  { key: 'dropin-operators', variations: ['none', 'email', 'prefix', 'contains', 'regex', 'young', 'senior', 'old-account', 'new-account', 'new-app', 'not-free'],
    off: 0, fallthrough: { variation: 0 }, rules: [
      { clauses: [clause('email', 'endsWith', ['@corp.example'])], variation: 1 },
      { clauses: [clause('name', 'startsWith', ['Dr '])], variation: 2 },
      { clauses: [clause('name', 'contains', ['van'])], variation: 3 },
      { clauses: [clause('email', 'matches', ['^qa\\+.*@'])], variation: 4 },
      { clauses: [clause('age', 'lessThan', [18])], variation: 5 },
      { clauses: [clause('age', 'greaterThanOrEqual', [65])], variation: 6 },
      { clauses: [clause('created', 'before', ['2020-01-01T00:00:00Z'])], variation: 7 },
      { clauses: [clause('created', 'after', ['2026-01-01T00:00:00Z'])], variation: 8 },
      { clauses: [clause('appVersion', 'semVerGreaterThan', ['2.0.0'])], variation: 9 },
      { clauses: [clause('plan', 'in', ['free'], { negate: true }), clause('country', 'in', ['FR'])], variation: 10 },
    ] },
  { key: 'dropin-rollout', variations: ['a', 'b', 'c'], fallthrough: { weights: [20000, 30000, 50000] } },
  { key: 'dropin-rollout-company', variations: bool, fallthrough: { weights: [50000, 50000], bucketBy: 'company' } },
  { key: 'dropin-segment', variations: bool, rules: [{ clauses: [inSegment('dropin-beta')], variation: 0 }], fallthrough: { variation: 1 } },
  { key: 'dropin-segment-nested', variations: bool, rules: [{ clauses: [inSegment('dropin-insiders')], variation: 0 }], fallthrough: { variation: 1 } },
  { key: 'dropin-segment-percent', variations: bool, rules: [{ clauses: [inSegment('dropin-sample')], variation: 0 }], fallthrough: { variation: 1 } },
  { key: 'dropin-prerequisite', variations: ['met', 'unmet'], prerequisites: [{ key: 'dropin-bool', variation: 0 }], off: 1, fallthrough: { variation: 0 } },
  { key: 'dropin-off', variations: ['served', 'off'], isOff: true, off: 1, fallthrough: { variation: 0 } },
  { key: 'dropin-number', variations: [1, 2.5], fallthrough: { variation: 1 } },
  { key: 'dropin-json', variations: [{ theme: 'light', limits: [1, 2] }, { theme: 'dark', limits: [] }], fallthrough: { variation: 1 } },
  { key: 'dropin-organization', variations: ['other', 'targeted', 'big'], off: 0, fallthrough: { variation: 0 },
    targets: [{ contextKind: 'organization', values: ['acme'], variation: 1 }], rules: [{ clauses: [clause('seats', 'greaterThan', [100], { contextKind: 'organization' })], variation: 2 }] },
  { key: 'dropin-server-only', variations: bool, clientSide: false, fallthrough: { variation: 0 } },
  { key: 'dropin-live', variations: bool, fallthrough: { variation: 0 } },
];
