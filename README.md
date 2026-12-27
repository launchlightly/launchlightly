# Flagwire

Self-hosted feature flag server on Cloudflare Workers that works with LaunchDarkly's open-source SDKs. Teams keep the official SDKs and change only the service URLs.

> **Status: phase 0 spike.** One environment, seed flags, no dashboard and no storage beyond the Durable Object. Not for real use yet.
>
> "Flagwire" is a working name. This project is not affiliated with or endorsed by LaunchDarkly. "LaunchDarkly" is used only to say which SDKs it works with.

## What phase 0 proves

| Question | Answer (local `wrangler dev`) |
| --- | --- |
| Do the official server SDKs accept our `/all` stream? | Yes: Node.js SDK 9.x and Go SDK 7.x initialize and evaluate |
| Do live changes reach SDKs through a hibernatable WebSocket from the Worker to the hub? | Yes: about 10 ms from toggle to SDK update |
| Does LaunchDarkly's open-source evaluator (js-core) run inside a Worker? | Yes: `/sdk/evalx` matches the Node SDK's own evaluation for 300 contexts x 4 flags |
| Do SDK event posts work? | Yes: `/bulk` and `/diagnostic` answer `202` (events are dropped in phase 0) |
| Does a closed SDK connection get cleaned up? | Yes, at the next heartbeat (60 s). `request.signal` did not fire under `wrangler dev`; check on a real deploy |
| How long does a stream live on the Workers Free plan (10 ms CPU)? | Not measured yet: needs a deploy |

## How it works

```
SDK --SSE /all--> Worker --WebSocket (hibernation)--> EnvHub Durable Object (one per environment)
```

- `src/worker.ts`: routes, SDK key check, SSE writer with heartbeat, polling, evaluation endpoint, event intake.
- `src/hub.ts`: `EnvHub` Durable Object. Holds the payload, assigns increasing versions, broadcasts `put` and `patch`.
- `src/evaluate.ts`: runs `@launchdarkly/js-server-sdk-common-edge` (Apache-2.0) against our payload for server-side evaluation endpoints.
- `src/seed.ts`: four seed flags (boolean, string rollout, number by segment, JSON with a prerequisite) and one segment.

### Endpoints in phase 0

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/all` | SSE: `put` on connect, `patch` on change, heartbeat comment every 60 s |
| GET | `/sdk/latest-all` | Polling, with ETag |
| GET / REPORT | `/sdk/evalx/contexts/{ctx}`, `/sdk/evalx/context` | Evaluate all flags for a context (`withReasons=true` supported) |
| POST | `/bulk`, `/diagnostic` | Accepted with `202` |
| GET | `/status` | Health |
| POST | `/debug/toggle?flag=`, `/debug/reset` | Spike only, enabled by `DEBUG_ROUTES` |

All SDK routes need `Authorization: <SDK key>`; phase 0 uses `SPIKE_SDK_KEY` from `wrangler.jsonc`.

## Run it

```sh
npm install
npm run dev            # http://127.0.0.1:8787
npm run test:node      # in another terminal
npm run test:go
```

Point an SDK at it:

```ts
// Node.js
const client = init('sdk-spike-0000', {
  baseUri: 'http://127.0.0.1:8787',
  streamUri: 'http://127.0.0.1:8787',
  eventsUri: 'http://127.0.0.1:8787',
});
```

```go
// Go
config := ld.Config{ServiceEndpoints: ldcomponents.RelayProxyEndpoints("http://127.0.0.1:8787")}
```

## Next (phase 1)

D1 schema and migrations, real SDK keys, all server-side routes, dashboard for flags, rules and rollouts, audit log, login, and the Deploy to Cloudflare button. Contract tests for Python, Java and .NET join Node.js and Go.

## Licenses

The project license is not chosen yet. It depends on LaunchDarkly's SDK packages from npm and Go modules, which are Apache-2.0.
