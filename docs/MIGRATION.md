# Moving from LaunchDarkly to LaunchLightly

Your apps keep LaunchDarkly's SDKs. What changes is their keys and service URLs.

## 1. Check that you can move

Read [COMPATIBILITY.md](COMPATIBILITY.md). Stop here, or test carefully, if an app uses an
untested SDK, reads flags from Redis or DynamoDB, or uses the Vercel, Fastly or Akamai
edge SDKs. Each app also needs to let you set the SDK's service URLs; if it does not,
that is a one-time code change.

## 2. Deploy

Use the **Deploy to Cloudflare** button in the [README](../README.md), then create your
owner account.

## 3. Collect two things from LaunchDarkly

- An **API access token** with the Reader role (Account settings, Authorization).
- The **SDK key** of each environment that has segments with percentage rules. LaunchDarkly's
  REST API does not return segment salts, so without the key different contexts would
  match those rules.

Avoid changing flags in LaunchDarkly between the import and the switch.

## 4. Import

In the dashboard, open the project menu and choose **Import from LaunchDarkly**. Enter the
token, the project key and, if needed, `production=sdk-… test=sdk-…`. The token and keys
are used for the import only and are not stored.

Copy the new SDK keys when the import finishes; they are shown once. Read any warnings.
Very large projects may need Workers Paid to import.

| Imported | Not imported |
| --- | --- |
| Environments (key, name, color) | Environment settings, such as secure mode and approvals: turn them on again |
| Flags: variations, targeting, tags, client-side availability, salts | Members, teams, roles, webhooks, triggers, scheduled changes |
| Segments, including segments that use segments | Metrics, experiments, release pipelines, history |
| Migration flag settings | Big segment members: upload them from a CSV |

## 5. Point your apps at it

Use each environment's new SDK key, client-side ID or mobile key (**Environments** page),
and your Worker's URL.

```ts
// Node.js (and React Native, with the mobile key)
init(sdkKey, { baseUri: URL, streamUri: URL, eventsUri: URL });
```

```js
// Browser: launchdarkly-js-client-sdk (and the React SDK built on it)
LDClient.initialize(clientSideId, context, { baseUrl: URL, streamUrl: URL, eventsUrl: URL });

// Browser: @launchdarkly/js-client-sdk
createClient(clientSideId, context, { baseUri: URL, streamUri: URL, eventsUri: URL });
```

```go
ld.Config{ServiceEndpoints: ldcomponents.RelayProxyEndpoints(URL)}
```

```python
Config(sdk_key, base_uri=URL, stream_uri=URL, events_uri=URL)
```

```java
// Java and Android
.serviceEndpoints(Components.serviceEndpoints().relayProxy(URI.create(URL)))
```

```csharp
.ServiceEndpoints(Components.ServiceEndpoints().RelayProxy(new Uri(URL)))
```

```ruby
LaunchDarkly::Config.new(base_uri: URL, stream_uri: URL, events_uri: URL)
```

```php
new LDClient($sdkKey, ['base_uri' => $url, 'events_uri' => $url]);
```

For Terraform, set the provider's `api_host`; for `ld-find-code-refs`, `--baseUri`. Both
need an API token from LaunchLightly.

In secure mode, the server computing `secureModeHash()` must use the new SDK key.

## 6. Verify before you switch production

1. Switch a test or staging environment first.
2. Evaluate the same contexts in both systems and compare, including a percentage rollout.
   `tests/dropin/` shows how to automate this.
3. Change a flag in LaunchLightly and check that a running app sees it.

## 7. Roll back

Put the old keys and URLs back. Changes you made in LaunchLightly are not copied to
LaunchDarkly, so repeat them there.
