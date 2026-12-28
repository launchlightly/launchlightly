# Contributing

Thanks for helping. Bug reports, SDK compatibility reports and pull requests are all
welcome.

## The most useful report

LaunchLightly aims to behave like LaunchDarkly when an app changes only its keys and
service URLs. If something differs, say which SDK and version, what LaunchDarkly did,
what LaunchLightly did, and the flag's targeting. Never include SDK keys or tokens.

`tests/dropin/` records an app's behaviour on LaunchDarkly and replays it against
LaunchLightly, which makes a precise report easy.

## Run it locally

You need Node.js 22 or later.

```sh
npm install
cp .dev.vars.example .dev.vars    # then edit the two values
npm run dev                       # builds, migrates a local D1, serves http://127.0.0.1:8787
```

## Tests

`npm run typecheck` and `npm run build` first. The contract tests run LaunchDarkly's
official SDKs against a running server, with `ADMIN_BOOTSTRAP_TOKEN=local-bootstrap-token`
and `EVENTS_MODE=full` in `.dev.vars`:

```sh
npm run test:setup       # creates a test project through the API
npm run test:node        # also: test:client, test:platform, test:restapi, test:bigseg, …
```

`.github/workflows/contract.yml` shows how every SDK suite is run, including Go, Python,
Java, .NET, Ruby, PHP, Android and Terraform. CI runs them all on each pull request.

## Layout

| Path | What |
| --- | --- |
| `src/worker.ts` | Routes |
| `src/sdk/` | SDK endpoints, key lookups, streams, event intake |
| `src/hub.ts` | `EnvHub`, the Durable Object that owns one environment's flags |
| `src/compile.ts` | Stored targeting to the JSON the SDKs read, plus validation |
| `src/api/` | REST API (`/api/v2`) |
| `dashboard/` | React dashboard |
| `migrations/` | D1 schema. Add a new file; never edit an applied one |
| `tests/` | Contract, drop-in and dashboard tests |

## Pull requests

Keep them focused, add or update a test for changed behaviour, and describe what you ran.
By contributing you agree that your work is released under the [MIT license](LICENSE).
Please follow the [code of conduct](CODE_OF_CONDUCT.md).
