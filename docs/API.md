# REST API

Create a token under **Team and API**, then send it as the `Authorization` header. Paths and response shapes follow LaunchDarkly's REST API v2 for the features LaunchLightly has, so tools built on it work by changing the host:

```hcl
provider "launchdarkly" {
  access_token = var.launchlightly_token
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

Semantic patch instructions: `turnFlagOn`, `turnFlagOff`, `addTargets`, `removeTargets`, `replaceTargets`, `addRule`, `removeRule`, `replaceRules`, `updateRuleVariationOrRollout`, `updateRuleDescription`, `reorderRules`, `updateFallthroughVariationOrRollout`, `updateOffVariation`, `addPrerequisite`, `updatePrerequisite`, `removePrerequisite`, `replacePrerequisites`, `updateName`, `updateDescription`, `addTags`, `removeTags`, `markTemporary`, `markPermanent`, `archiveFlag`, `restoreFlag`. Variations may be named by id (`"variationId"`, as LaunchDarkly does) or by index (`"variation": 0`).
