# Parity plan

Goal: a team using LaunchDarkly can move to a self-hosted LaunchLightly on Cloudflare Workers by
changing URLs, and keep the workflows they rely on. Phases 0 to 4 (on `main`) cover the SDK
protocols, targeting, the dashboard, insights, a REST API subset, schedules and the importer.
This plan orders what is left, most important to a team switching first. Each phase is one
branch and one pull request, built on the one before, with automated tests that run real
SDKs or real tools where that can be done in CI.

| Phase | Branch | What it adds | How it is tested |
| --- | --- | --- | --- |
| 5 | `phase-5` | (built) **Mobile SDKs and big segments.** The real React Native SDK (the same client code that runs on phones) and the real Android SDK against the mobile endpoints. Big segments: members kept in their own table, uploaded from CSV or changed through LaunchDarkly's member API, merged into the payload so every SDK evaluates them with no big segment store. The importer creates big segments instead of skipping them. | React Native SDK under Node with `react-native` stubbed; Android SDK under Robolectric (CI job); big segment test with the Node.js server SDK and client-side evaluation |
| 6 | `phase-6` | (built) **Experiments, metrics and goals.** Metrics (custom, numeric, click, page view), browser goals served on `/sdk/goals`, experiments on a flag rule with treatments and allocation, exposure and conversion tracking from SDK events, Bayesian results (conversion rate, mean, probability to be best, credible interval), stop and ship a winner. | Node.js server SDK evaluations and `track()` calls with known outcomes; browser goal shapes and click/page-view events |
| 7 | `phase-7` | (built) **REST API for Terraform, the CLI and code references.** LaunchDarkly-shaped responses (variation `_id`s, `defaults`, `_version`, `_links`, environment settings), JSON Patch on LaunchDarkly paths, pagination and filters, projects and environments in full, segment create and patch, tags, caller identity, and the code references API that `ld-find-code-refs` uses, with a code references tab on each flag. | LaunchDarkly's Terraform provider applying and re-planning a config with no changes (CI), `ld-find-code-refs` scanning a sample repo (CI), plus API tests |
| 8 | `phase-8` | (built) **Team features.** Custom roles with LaunchDarkly's policy language (actions and resource specifiers), teams, approvals (change requests on protected environments, reviews, apply), and single sign-on with OpenID Connect. | API tests for policies, approvals end to end, OIDC sign-in against a mock identity provider; LaunchDarkly's Terraform provider creates roles and teams |
| 9 | `phase-9` | (built) **Webhooks, triggers and integrations.** Signed webhooks on changes (with policy filters), flag triggers (a secret URL that turns a flag on or off), Slack and Microsoft Teams notifications, and data export of SDK events to an HTTP endpoint. | Local receivers that check signatures and payloads; LaunchDarkly's Terraform provider creates webhooks, a Teams subscription, a trigger and a Segment destination |
| 10 | `phase-10` | (built) **Release features.** Release pipelines across environments, progressive and guarded rollouts that step up on a schedule and roll back when a metric regresses, migration flags (six-stage) with migration events, holdouts, and flag health (stale and launched flags). | Rollouts driven by the hub alarm with short stages; a guarded rollback from real SDK conversions; migration events from the Node.js SDK's migration API; holdout exposure counts |

## Still different from LaunchDarkly

- Release pipelines, guarded rollouts and holdouts follow LaunchDarkly's REST paths and field names where they are published, but these APIs are marked beta or deprecated there and the Terraform provider does not manage them, so tools written for them may need small changes.
- Guarded rollouts decide on regressions with the experiment statistics LaunchLightly already has (Bayesian, 95% probability of being worse by more than the threshold); LaunchDarkly's exact method is not public.
- Real Cloudflare: every phase has been tested under `wrangler dev` only.

## Not planned

- **Kinesis, Google Pub/Sub and warehouse data export.** LaunchDarkly sends these from its own cloud account; a self-hosted server has no such account. Segment, mParticle, Azure Event Hubs and plain HTTP are covered.

- **SAML and SCIM.** OpenID Connect covers Okta, Microsoft Entra ID, Google and Auth0; SAML and SCIM can follow if someone needs them.
- **LaunchDarkly's own hosted products** (AI configs, observability, session replay). They are separate products, not flag features.
- **Native iOS and Flutter runs in CI.** The iOS SDK needs macOS runners and the Flutter SDK a Flutter toolchain; both speak the same mobile protocol as the React Native and Android SDKs, which are tested.

## Deploying

Every phase keeps the Deploy to Cloudflare button working: new tables come as D1 migrations
that `npm run deploy` applies, new settings are Worker variables with defaults, and nothing
needs a service outside Cloudflare.
