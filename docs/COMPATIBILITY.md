# Compatibility with LaunchDarkly

## How it is checked

- **Contract tests** run LaunchDarkly's official SDKs against LaunchLightly on every pull
  request, on a local server.
- **Drop-in test** (`tests/dropin/`): a Node.js server app and a browser app were recorded
  on LaunchDarkly, then run unchanged against LaunchLightly on Cloudflare after importing
  the project. All 3,639 results matched, including percentage rollout buckets and a live
  change. It used 14 flags and does not cover mobile SDKs, secure mode, big segments,
  experiments or migration flags.

## SDKs

| SDK | Status |
| --- | --- |
| Node.js, browser (JavaScript) | Contract tests and drop-in test |
| Go, Python, Java, .NET, Ruby, PHP (server) | Contract tests |
| Android, React Native | Contract tests (Robolectric; under Node) |
| Cloudflare edge | Contract test; bind the `FLAGS_KV` namespace to your Worker |
| iOS, Flutter, C++, Rust, Haskell, Lua, Erlang, Electron, Roku | Not tested |
| Vercel, Fastly, Akamai edge | Not supported |

SDKs that read flags from Redis or DynamoDB ("daemon mode") are not supported: nothing
writes to those stores. Point the SDK at LaunchLightly instead.

## Features

| Area | Status |
| --- | --- |
| Targeting: targets, rules, rollouts, prerequisites, segments, multi-context | Supported |
| Experiments, guarded and progressive rollouts, holdouts, release pipelines | Supported; statistics and beta APIs differ from LaunchDarkly's |
| Custom roles, teams, approvals, webhooks, triggers, code references, OIDC sign-in | Supported |
| REST API | A subset, see [API.md](API.md). No single-clause or variation edits, workflows, flag links or followers. Scheduled changes use a different path |
| Data export | Segment, mParticle, Azure Event Hubs and HTTP. No Kinesis, Pub/Sub or warehouses |
| SAML, SCIM, AI Configs, observability, session replay | Not supported |

## Limits

- Use Workers Paid for production. On the free plan a long-lived SDK stream can be cut
  when its CPU time adds up; SDKs then reconnect.
- It has not been load tested, or tested with connections held open for a long time.
