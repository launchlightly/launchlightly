# Drop-in test

Checks the promise "change the keys and URLs, nothing else". `app/server.mjs` is an
ordinary LaunchDarkly app (server SDK plus a page using the browser SDK). The tests record
what it does on LaunchDarkly, then run the same app against LaunchLightly and report
every difference.

Run everything from this folder, inside the toolchain container. `npm install` first;
Chromium comes from `CHROME=/path/to/chromium` or `npx playwright install chromium`.

## 1. Record on LaunchDarkly (once)

Make a project just for this test (the importer copies the whole project), copy
`.env.launchdarkly.example` to `.env.launchdarkly`, and fill in an access token with the
writer role and the project key. Never commit that file.

    npm run setup              # creates the dropin-* flags and segments
    npm run record             # writes expected.json
    npm run test:launchdarkly  # should match itself

Commit `expected.json`: that is the frozen behaviour. Running setup again changes rollout
salts, so it needs `--reset`, a new record and a new import.

## 2. Swap to LaunchLightly

Create an admin API token in LaunchLightly, then:

    LAUNCHLIGHTLY_URL=https://your-worker LAUNCHLIGHTLY_TOKEN=api-… npm run import
    npm run test:launchlightly

The import writes `.env.launchlightly`. The app code is unchanged.

`node setup.mjs --target=launchlightly` also runs the setup script against LaunchLightly,
to check that REST API scripts work there. Use a separate project: it recreates the flags,
so rollouts will not match the recording.

## What it covers

Flag values, variation indexes and reasons for every targeting feature, streaming and
polling, the browser SDK, and a live change reaching both. Not covered: mobile SDKs,
whether events arrive, secure mode, big segments, experiments and migration flags.
