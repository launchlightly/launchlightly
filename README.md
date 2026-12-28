# LaunchLightly

Self-hosted feature flags on Cloudflare Workers that work with LaunchDarkly's open-source SDKs. Keep the official SDKs in your apps, point their service URLs at your Worker, and manage flags in LaunchLightly's own dashboard.

> LaunchLightly was previously called Flagwire; the repository, Worker, database and `X-Flagwire-*` headers keep that name so existing deployments keep working. This project is not affiliated with or endorsed by LaunchDarkly. The name LaunchDarkly is used only to say which SDKs it works with.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/HarshalKudale/flagwire)

## What works today

| Area | Status |
| --- | --- |
| Server-side SDKs (streaming `/all`, older `/flags`, polling `/sdk/latest-*`, PHP `/sdk/flags`) | Tested with the official Node.js, Go, Python, Java, .NET, Ruby and PHP SDKs |
| Live updates | A dashboard change reaches connected SDKs in tens of milliseconds |
| Targeting | On/off, prerequisites, individual targets by context kind, rules with all 15 operators, percentage rollouts, segments, off variation |
| Server-side evaluation endpoint (`/sdk/evalx`) | Uses LaunchDarkly's own open-source evaluator; matches the SDKs on every test context |
| Dashboard | Projects, environments and keys, flags list with toggles, targeting editor with review step, flag settings, copy targeting between environments, archive, audit log with before and after |
| Accounts | Owner account created on first visit with a setup token, password sign-in, roles (admin, writer, reader) |
| Browser SDKs (client-side ID) | `/sdk/evalx/{env}`, `/eval/{env}` streams, `/ping`, goals, event posts and image beacons, CORS, secure mode. Checked with the Node.js client-side SDK; CI also runs the official browser SDK in Chromium |
| Mobile SDKs (mobile key) | `/msdk/evalx`, `/meval` and `/mping` streams (GET and REPORT), event posts. Tested with LaunchDarkly's React Native SDK (its real client code, run under Node) and Android SDK (under Robolectric in CI). iOS and Flutter use the same endpoints but are not run in CI |
| Segments | Rule-based and list-based segments with a dashboard page; segment changes re-evaluate open client streams |
| Big segments | Up to 100,000 keys per segment (`BIG_SEGMENT_LIMIT`), uploaded from a CSV or changed through LaunchDarkly's member API (`POST .../contexts` with `included`/`excluded` `add`/`remove`). Members are merged into the payload, so every SDK evaluates them with no Redis or DynamoDB big segment store |
| Experiments | Metrics (custom conversion or numeric, page view, click), experiments on a flag rule with treatments and traffic allocation, exposures from the SDKs' `inExperiment` feature events, conversions from custom, page view and click events, Bayesian results (rate or mean, change against the baseline with a 90% interval, chance to be best), stop or ship a winner. Browser SDKs get page view and click goals from `/sdk/goals` |
| Insights | Evaluation counts per flag and variation from SDK summary events, custom event counts, connected SDKs from diagnostic events, a contexts browser and a live events view (the last two need `EVENTS_MODE=full`) |
| REST API | `/api/v2` in LaunchDarkly's shapes (projects, environments, flags, segments, metrics, members), with API access tokens, pagination, filters, JSON Patch on LaunchDarkly's paths and a subset of its semantic patch instructions. Tested with LaunchDarkly's Terraform provider (create, change, a clean second plan, destroy) |
| Code references | The API that LaunchDarkly's `ld-find-code-refs` reports to, and a Code references tab on each flag. Tested with the real tool, including flags removed from code |
| Team | Members with admin, writer and reader roles; added by an admin with a one-time password (no email is sent) |
| Custom roles and teams | Custom roles in LaunchDarkly's policy language (`effect`, `actions`, `resources` such as `proj/*:env/production:flag/*;tag`, deny wins), given to members directly or through teams. Tested with LaunchDarkly's Terraform provider (`launchdarkly_custom_role`, `launchdarkly_team`) |
| Approvals | Per environment, flag changes can require approved change requests (minimum approvals, whether people may review their own) and a comment on every change. Requests are made from the dashboard or the API, reviewed, and applied |
| Single sign-on | OpenID Connect (Okta, Microsoft Entra ID, Google, Auth0 and others) with PKCE; optional email domain allow-list, a default role for new people, and a setting that turns off password sign-in |
| Webhooks | LaunchDarkly's webhook format (the audit log entry, signed with `X-LD-Signature`), filtered by policy statements, with retries and a delivery log. Tested with LaunchDarkly's Terraform provider (`launchdarkly_webhook`) |
| Notifications | Audit log subscriptions that post to Slack, Microsoft Teams, Mattermost and Datadog (`launchdarkly_audit_log_subscription` works for the last three) |
| Flag triggers | A secret URL per trigger that turns a flag on or off when a monitoring tool calls it; turn off, change the action or make a new URL. Tested with `launchdarkly_flag_trigger` |
| Data export | SDK events forwarded as they arrive to Segment, mParticle, Azure Event Hubs or any HTTP endpoint (signed). Kinesis, Pub/Sub and warehouse exports need LaunchDarkly's own cloud account and are not offered |
| Migration flags | `purpose: "migration"` flags with 2, 4 or 6 stages and a check ratio, for the SDKs' migration API. Reads, writes, errors, latency and consistency checks from `migration_op` events are shown per stage. Tested with the Node.js SDK's `createMigration` |
| Progressive and guarded rollouts | Release a variation in steps (percent and how long to hold it) on the default rule or any rule. A guarded rollout measures metrics on the new and old variation and rolls back by itself when one gets worse than its threshold |
| Holdouts | A share of contexts kept out of the experiments that use the holdout |
| Release pipelines | Phases of environments; starting a phase releases the flag to each one at once or by a progressive or guarded rollout |
| Flag statuses | New, active, launched or inactive per environment (`/api/v2/flag-statuses`), and a Releases page listing flags ready to remove from code |
| Scheduled changes | Turn a flag on or off at a set time, run by the environment's Durable Object alarm |
| Flag Delivery v2 | `/sdk/poll` and `/sdk/stream` with full and incremental transfers, `basis` resume, and the client-side `/sdk/poll/eval` and `/sdk/stream/eval` paths. Checked with the Node.js SDK's new data system (`dataSystem: {}`) |
| Edge SDK (Cloudflare) | Every change is mirrored to Workers KV under `LD-Env-{client-side ID}`, the key LaunchDarkly's Cloudflare SDK reads, so a Worker that binds the same KV namespace evaluates flags with no network call |
| Import | Copy a project (environments, flags, segments, migration settings) from LaunchDarkly with a read-only access token, keeping each environment's flag salts so percentage rollouts pick the same users. Segment salts are not in LaunchDarkly's REST API: give the environment's SDK key too if segments have percentage rules. Big segments are created empty, because LaunchDarkly's API does not list their members |

## Deploy

1. Click **Deploy to Cloudflare** above. Cloudflare copies this repo into your GitHub account and creates the D1 database, KV namespace and Durable Object for you.
2. When asked, set two secrets:
   - `SESSION_SECRET`: any long random string.
   - `ADMIN_BOOTSTRAP_TOKEN`: a token you type once on first visit to create the owner account.
3. Open the Worker's URL, enter the setup token, and create your account. Then create a project; it comes with Production and Test environments.
4. Copy the SDK key shown once after creating the project (or rotate one later from **Environments**).

Optional variables (set them in the Worker's settings): `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` turn on single sign-on; register `https://<your worker>/api/v2/auth/oidc/callback` as the redirect URL at your identity provider. `OIDC_ALLOWED_DOMAINS` limits who can sign in, `OIDC_DEFAULT_ROLE` (reader, writer or none) sets the role of people signing in the first time, and `SSO_ONLY=true` turns off password sign-in.

The free Workers plan works for trying it out. For production, use Workers Paid: on the free plan a long-lived SDK stream can be cut when its CPU time adds up, and SDKs then reconnect.

## Point your SDK at it

Only the URLs change. SDKs that have a Relay Proxy setting need one line, because LaunchLightly serves the same paths.

```ts
// Node.js
const client = init(process.env.SDK_KEY, {
  baseUri: 'https://flags.example.com',
  streamUri: 'https://flags.example.com',
  eventsUri: 'https://flags.example.com',
});
```

```go
// Go
config := ld.Config{ServiceEndpoints: ldcomponents.RelayProxyEndpoints("https://flags.example.com")}
```

```python
# Python
ldclient.set_config(Config(sdk_key, base_uri=URL, stream_uri=URL, events_uri=URL))
```

```java
// Java
LDConfig config = new LDConfig.Builder()
  .serviceEndpoints(Components.serviceEndpoints().relayProxy(URI.create("https://flags.example.com"))).build();
```

```js
// Browser (client-side ID from the Environments page)
const client = createClient(clientSideId, context, {
  baseUri: 'https://flags.example.com', streamUri: 'https://flags.example.com', eventsUri: 'https://flags.example.com',
});
```

```csharp
// .NET
var config = Configuration.Builder(sdkKey)
  .ServiceEndpoints(Components.ServiceEndpoints().RelayProxy(new Uri("https://flags.example.com"))).Build();
```

```ruby
# Ruby
config = LaunchDarkly::Config.new(base_uri: URL, stream_uri: URL, events_uri: URL)
```

```php
// PHP (polls per request; add a cache in production)
$client = new LDClient($sdkKey, ['base_uri' => $url, 'events_uri' => $url]);
```

```ts
// Cloudflare Workers edge SDK: bind LaunchLightly's FLAGS_KV namespace to your Worker as LD_KV
const client = init(env.CLIENT_SIDE_ID, env.LD_KV);
```

The dashboard's **Environments** page shows these snippets with your URL filled in.

## How it works

```
SDK ──SSE──▶ Worker ──WebSocket (hibernation)──▶ EnvHub Durable Object (one per environment)
                │                                     │
                ├── KV: key lookups, polling payload ◀┤
                └── D1: projects, flags, users, audit ◀┘
```

- Every flag change goes through the environment's `EnvHub`, the only writer for that environment, so version numbers only go up.
- The hub writes D1, mirrors the payload to KV (for polling), and pushes a `patch` to every open stream. Between changes it hibernates and costs nothing.
- The Worker holds each SDK's SSE connection, so idle streams cost almost nothing either.

| Path | What |
| --- | --- |
| `src/worker.ts` | Routes |
| `src/sdk/` | SDK endpoints, key lookups, SSE streams, event intake |
| `src/hub.ts` | `EnvHub` Durable Object |
| `src/compile.ts` | Turns stored targeting into the flag and segment JSON the SDKs read, plus validation |
| `src/evaluate.ts` | Server-side evaluation with `@launchdarkly/js-server-sdk-common-edge` |
| `src/api/` | Dashboard API (`/api/v2`) |
| `dashboard/` | React dashboard |
| `migrations/` | D1 schema |
| `tests/contract/` | The same scenario run with each official SDK |

## Develop

```sh
npm install
cp .dev.vars.example .dev.vars    # then edit the two values
npm run dev                       # builds the dashboard, migrates local D1, serves http://127.0.0.1:8787
```

Contract tests (with `npm run dev` running and `ADMIN_BOOTSTRAP_TOKEN=local-bootstrap-token` in `.dev.vars`):

```sh
npm run test:setup   # creates a test project through the API
npm run test:node
npm run test:go
python tests/contract/python/run.py
(cd tests/contract/java && mvn -q compile exec:java)
(cd tests/contract/dotnet && dotnet run)
npm run test:client  # browser and mobile endpoints, secure mode, CORS
npm run test:platform  # REST API, roles, schedules, insights, importer (needs EVENTS_MODE=full)
npm run test:fdv2    # Flag Delivery v2 with the Node.js SDK's new data system
npm run test:edge    # Cloudflare edge SDK reading the KV payload
npm install --prefix tests/contract/mobile && npm run test:mobile   # React Native SDK
npm run test:bigseg  # big segments
npm run test:experiments  # metrics, experiments, browser goals
npm run test:restapi # LaunchDarkly-shaped REST API
npm run test:release  # migration flags, rollouts, holdouts, release pipelines, flag statuses
npm run test:integrations  # webhooks, notifications, triggers, data export (local receivers on port 8799)
npm run test:access  # custom roles, teams, approvals, single sign-on (needs the OIDC_* lines from CI in .dev.vars)
PROVIDER_DIR=$(go env GOPATH)/bin npm run test:terraform   # after go install of the provider (see CI)
LD_FIND_CODE_REFS=$(go env GOPATH)/bin/ld-find-code-refs npm run test:coderefs
node tests/contract/android/prepare.mjs && (cd tests/contract/android && FLAGWIRE_ANDROID_STATE=$PWD/state.json gradle testDebugUnitTest)  # Android SDK
npm run test:ruby    # needs: gem install launchdarkly-server-sdk
npm run test:php     # needs: composer install -d tests/contract/php
```

CI runs all of them plus a browser smoke test of the dashboard and uploads its screenshots.

## Roadmap

What is still missing compared with LaunchDarkly, and the order it is being built in, is in [docs/PARITY.md](docs/PARITY.md).

## Licenses

The project license is not chosen yet. LaunchLightly depends on LaunchDarkly's SDK packages, which are Apache-2.0.

## Secure mode

Turn it on per environment in **Environments**. Browser SDKs must then send `hash`, the HMAC-SHA256 of the context's canonical key with the SDK key, which your server computes with the SDK's `secureModeHash()`. LaunchLightly keeps an encrypted copy of each SDK key (sealed with a key derived from `SESSION_SECRET`) so it can check the hash. If you change `SESSION_SECRET`, rotate the SDK keys of environments that use secure mode.

## REST API

Create a token under **Team and API**, then send it as the `Authorization` header. Paths and response shapes follow LaunchDarkly's REST API v2 for the features LaunchLightly has, so tools built on it work by changing the host:

```hcl
provider "launchdarkly" {
  access_token = var.flagwire_token
  api_host     = "https://flags.example.com"
}
```

```sh
ld-find-code-refs --accessToken $TOKEN --projKey my-project --repoName my-repo --dir . --baseUri https://flags.example.com
```

Admins see each environment's SDK key (`apiKey`) in API responses, as in LaunchDarkly's; other roles get an empty value. The dashboard asks for LaunchLightly's own response shapes with the header `X-LaunchLightly-Shape: internal`.

| Method | Path | What |
| --- | --- | --- |
| GET, POST | `/api/v2/projects` | List (`expand=environments`) or create projects (optionally with `environments`) |
| GET, PATCH, DELETE | `/api/v2/projects/{p}` | One project with its environments |
| GET | `/api/v2/projects/{p}/environments[/{e}]` | Environments |
| POST, PATCH, DELETE | `/api/v2/projects/{p}/environments[/{e}]` | Environments; `.../apiKey` and `.../mobileKey` rotate keys |
| GET, POST | `/api/v2/flags/{p}` | List (`limit`, `offset`, `env`, `filter=query:…,tags:a+b,archived:true`) or create flags |
| GET, PATCH, DELETE | `/api/v2/flags/{p}/{f}` | PATCH takes plain settings, JSON Patch (`[ops]` or `{ patch, comment }`) or semantic patch (`Content-Type: application/json; domain-model=launchdarkly.semanticpatch`) |
| PUT | `/api/v2/flags/{p}/{f}/environments/{e}` | Replace one environment's targeting (`{ config, version, comment }`) |
| GET, POST, DELETE | `/api/v2/flags/{p}/{f}/environments/{e}/scheduled[/{id}]` | Scheduled changes |
| GET, POST, PUT, DELETE | `/api/v2/segments/{p}/{e}[/{s}]` | Segments (POST creates; `unbounded: true` makes a big segment) |
| GET, POST | `/api/v2/segments/{p}/{e}/{s}/contexts[/{key}]` | Big segment members: list (`limit`, `offset`, `excluded=true`), change, look up one key |
| POST | `/api/v2/segments/{p}/{e}/{s}/imports` | Upload members from a CSV (multipart `file`, or the CSV as the body); `mode=merge` or `replace` |
| GET | `/api/v2/segments/{p}/{e}/{s}/export` | Download members as CSV |
| GET | `/api/v2/auditlog` | Audit log (`project`, `env`, `kind`, `key`, `before`, `limit`) |
| GET | `/api/v2/insights/{p}/{e}/flags[/{f}]`, `/api/v2/contexts/{p}/{e}`, `/api/v2/sdks/{p}/{e}` | Insights |
| GET, POST, PATCH, DELETE | `/api/v2/metrics/{p}[/{m}]` | Metrics |
| GET, POST, PATCH, DELETE | `/api/v2/members[/{id}]` | Members (POST takes LaunchDarkly's list shape; `me` for yourself) |
| GET, POST, PATCH, DELETE | `/api/v2/code-refs/repositories[/{repo}[/branches/{b}]]` | Code references (what ld-find-code-refs calls), plus `/extinctions` and `/statistics/{p}` |
| GET | `/api/v2/caller-identity` | Who the token belongs to |
| GET, POST, PATCH, DELETE | `/api/v2/projects/{p}/environments/{e}/experiments[/{x}]` | Experiments (`flagKey`, `ruleId`, `treatments` with `allocationPercent` and one `baseline`, `metrics`, `primaryMetric`) |
| POST | `.../experiments/{x}/start`, `.../experiments/{x}/stop` | Start; stop (optionally `{ winnerVariation }` to ship it) |
| GET | `.../experiments/{x}/results?metric=` | Results per treatment |
| GET, POST, PATCH, DELETE | `/api/v2/roles[/{key}]` | Custom roles (`policy` statements) |
| GET, POST, PATCH, DELETE | `/api/v2/teams[/{key}]` | Teams; PATCH takes `addMembers`, `removeMembers`, `addCustomRoles`, `removeCustomRoles`, `addMaintainers`, `updateName` and similar instructions; `/maintainers` and `/roles` list them |
| GET, POST, DELETE | `/api/v2/projects/{p}/flags/{f}/environments/{e}/approval-requests[/{id}]` | Change requests (`instructions` as semantic patch, or a full `config`) |
| POST | `.../approval-requests/{id}/reviews`, `.../approval-requests/{id}/apply` | Approve, decline or comment (`kind`); apply once approved |
| GET | `/api/v2/projects/{p}/environments/{e}/approval-requests` | All change requests in an environment |
| GET, POST, PATCH, DELETE | `/api/v2/webhooks[/{id}]` | Webhooks (`url`, `secret` or `sign`, `statements`, `on`, `tags`); `/deliveries` lists recent sends |
| GET, POST, PATCH, DELETE | `/api/v2/integrations/{slack,msteams,mattermost,datadog}[/{id}]` | Audit log subscriptions (`name`, `config`, `statements`, `on`) |
| GET, POST, PATCH, DELETE | `/api/v2/flags/{p}/{f}/triggers/{e}[/{id}]` | Flag triggers; PATCH takes `enableTrigger`, `disableTrigger`, `cycleTriggerUrl`, `replaceTriggerActionInstructions` |
| POST | `/webhook/triggers/{id}/{secret}` | The trigger URL itself (no sign-in) |
| GET, POST, PATCH, DELETE | `/api/v2/destinations[/{p}/{e}[/{id}]]` | Data export destinations |
| GET | `/api/v2/auditlog/{id}` | One audit log entry in LaunchDarkly's shape |
| GET | `/api/v2/projects/{p}/flags/{f}/environments/{e}/migration-metrics` | Migration health per stage (`hours`, default 24) |
| GET, POST | `/api/v2/projects/{p}/flags/{f}/environments/{e}/rollouts[/{id}]` | Progressive and guarded rollouts (`kind`, `variation`, `stages`, `metrics`, `minSampleSize`); `.../{id}/stop` with `serve: control or release` |
| GET, POST, PATCH | `/api/v2/projects/{p}/environments/{e}/holdouts[/{key}]` | Holdouts (`holdoutamount`); experiments take `holdoutKey` |
| GET, POST, PUT, DELETE | `/api/v2/projects/{p}/release-pipelines[/{key}]` | Release pipelines; `/releases` lists flags in one |
| GET, PUT, DELETE | `/api/v2/projects/{p}/flags/{f}/release` | Add a flag to a pipeline (`releasePipelineKey`); also `GET, PATCH, DELETE /api/v2/flags/{p}/{f}/release` |
| PUT | `/api/v2/projects/{p}/flags/{f}/release/phases/{id}` | Start (`status: active`) or complete a phase |
| GET | `/api/v2/flag-statuses/{p}/{e}[/{f}]`, `/api/v2/flag-status/{p}/{f}` | Flag statuses |
| POST | `/api/v2/import/launchdarkly` | Import a project from LaunchDarkly |

Semantic patch instructions: `turnFlagOn`, `turnFlagOff`, `addTargets`, `removeTargets`, `replaceTargets`, `addRule`, `removeRule`, `replaceRules`, `updateRuleVariationOrRollout`, `updateRuleDescription`, `reorderRules`, `updateFallthroughVariationOrRollout`, `updateOffVariation`, `addPrerequisite`, `updatePrerequisite`, `removePrerequisite`, `replacePrerequisites`, `updateName`, `updateDescription`, `addTags`, `removeTags`, `markTemporary`, `markPermanent`, `archiveFlag`, `restoreFlag`. Variations are referenced by index (`"variation": 0`) rather than by variation id.
