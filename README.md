# LaunchLightly

[![CI](https://github.com/launchlightly/launchlightly/actions/workflows/contract.yml/badge.svg)](https://github.com/launchlightly/launchlightly/actions/workflows/contract.yml)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Stars](https://img.shields.io/github/stars/launchlightly/launchlightly?style=flat)](https://github.com/launchlightly/launchlightly/stargazers)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-buy_me_a_coffee-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/codewrath)
[![GitHub Sponsors](https://img.shields.io/badge/GitHub_Sponsors-sponsor-EA4AAA?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/HarshalKudale)

**Open source feature flags that run in your own Cloudflare account and work with LaunchDarkly's open-source SDKs.**

Keep the official SDKs in your apps, change their keys and service URLs, and manage flags
in your own dashboard.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/launchlightly/launchlightly)

[Website](https://launchlightly.github.io) · [Migrate from LaunchDarkly](docs/MIGRATION.md) · [Compatibility](docs/COMPATIBILITY.md) · [REST API](docs/API.md) · [Contributing](CONTRIBUTING.md)

![The flags list in the LaunchLightly dashboard](docs/images/dashboard-flags.png)

## What you get

- **Flags and targeting:** individual targets, rules, percentage rollouts, segments,
  prerequisites and multi-context, with live updates to connected SDKs.
- **Release tools:** experiments, progressive and guarded rollouts, holdouts, release
  pipelines, scheduled changes and migration flags.
- **Team tools:** roles, custom roles, teams, approvals, audit log, single sign-on (OIDC),
  webhooks, triggers and code references.
- **An importer** that copies a LaunchDarkly project, keeping rollout buckets.
- **A REST API** that follows LaunchDarkly's, for the features above.

It is young software. A drop-in test matched LaunchDarkly on 3,639 of 3,639 results for a
Node.js app and a browser app, but it has not been load tested. Read
[Compatibility](docs/COMPATIBILITY.md) before relying on it.

## Deploy

1. Click **Deploy to Cloudflare**. Cloudflare copies this repository into your account and
   creates the D1 database, KV namespace and Durable Objects.
2. Set two secrets when asked:
   - `SESSION_SECRET`: a long random string.
   - `ADMIN_BOOTSTRAP_TOKEN`: typed once to create the owner account.
3. Open the Worker's URL, create your account, then create a project or import one.

The free Workers plan is fine for trying it. For production use Workers Paid: on the free
plan long-lived SDK streams can be cut.

Optional variables: `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` turn on single
sign-on (redirect URL `https://<worker>/api/v2/auth/oidc/callback`), with
`OIDC_ALLOWED_DOMAINS`, `OIDC_DEFAULT_ROLE` and `SSO_ONLY`. `EVENTS_MODE=full` turns on the
contexts browser and live events.

## Point your SDK at it

```ts
const client = init(SDK_KEY, {
  baseUri: 'https://flags.example.com',
  streamUri: 'https://flags.example.com',
  eventsUri: 'https://flags.example.com',
});
```

[The migration guide](docs/MIGRATION.md) has every language.

## How it works

```
SDK ──SSE──▶ Worker ──WebSocket (hibernation)──▶ EnvHub Durable Object (one per environment)
                │                                     │
                ├── KV: key lookups, polling payload ◀┤
                └── D1: projects, flags, users, audit ◀┘
```

Every change to an environment goes through its `EnvHub`, which writes D1, mirrors the
flags to KV and pushes a patch to every open stream. SDK reads are served from memory and
KV.

In **secure mode**, LaunchLightly keeps each SDK key encrypted with a key derived from
`SESSION_SECRET`. If you change that secret, rotate the SDK keys of those environments.

## Develop

```sh
npm install
cp .dev.vars.example .dev.vars
npm run dev      # http://127.0.0.1:8787
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Third-party material is listed in [NOTICE.md](NOTICE.md).

LaunchLightly is an independent project, not affiliated with or endorsed by LaunchDarkly.
The name LaunchDarkly is used only to say which SDKs and APIs it works with.
