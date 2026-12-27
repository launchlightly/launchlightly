// Seed data for the phase 0 spike. The shapes follow the flag and segment JSON that
// LaunchDarkly's server SDKs read (see go-server-sdk-evaluation and js-core's
// sdk-server package for the field list). Phase 1 compiles this from D1 instead.

export interface Payload {
  flags: Record<string, any>;
  segments: Record<string, any>;
}

const flag = (key: string, extra: Record<string, unknown>) => ({
  key,
  version: 1,
  on: true,
  prerequisites: [],
  targets: [],
  contextTargets: [],
  rules: [],
  salt: `${key}-salt`,
  trackEvents: false,
  trackEventsFallthrough: false,
  debugEventsUntilDate: null,
  clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true },
  deleted: false,
  ...extra,
});

export function seedPayload(): Payload {
  return {
    flags: {
      // Boolean flag, off at start: SDKs get false until it is toggled on.
      'spike-flag': flag('spike-flag', {
        on: false,
        variations: [true, false],
        offVariation: 1,
        fallthrough: { variation: 0 },
        rules: [
          {
            id: 'rule-example-emails',
            clauses: [{ contextKind: 'user', attribute: 'email', op: 'endsWith', values: ['@example.com'], negate: false }],
            variation: 0,
            trackEvents: false,
          },
        ],
      }),
      // String flag with a 50/50 percentage rollout, to check bucketing matches.
      'checkout-theme': flag('checkout-theme', {
        variations: ['classic', 'modern'],
        offVariation: 0,
        targets: [{ values: ['user-0'], variation: 1 }],
        fallthrough: {
          rollout: { variations: [{ variation: 0, weight: 50000 }, { variation: 1, weight: 50000 }], bucketBy: 'key' },
        },
      }),
      // Number flag served by segment membership.
      'max-uploads': flag('max-uploads', {
        variations: [5, 50],
        offVariation: 0,
        fallthrough: { variation: 0 },
        rules: [
          {
            id: 'rule-beta',
            clauses: [{ contextKind: 'user', attribute: 'segmentMatch', op: 'segmentMatch', values: ['beta-users'], negate: false }],
            variation: 1,
            trackEvents: false,
          },
        ],
      }),
      // JSON flag with a prerequisite on checkout-theme.
      'banner-config': flag('banner-config', {
        variations: [{ show: false }, { show: true, text: 'New checkout' }],
        offVariation: 0,
        prerequisites: [{ key: 'checkout-theme', variation: 1 }],
        fallthrough: { variation: 1 },
      }),
    },
    segments: {
      'beta-users': {
        key: 'beta-users',
        version: 1,
        included: ['user-1', 'user-2'],
        excluded: ['user-3'],
        includedContexts: [],
        excludedContexts: [],
        rules: [
          {
            id: 'seg-rule-1',
            clauses: [{ contextKind: 'user', attribute: 'country', op: 'in', values: ['IN'], negate: false }],
            weight: 50000,
            bucketBy: 'key',
          },
        ],
        salt: 'beta-users-salt',
        deleted: false,
      },
    },
  };
}
