// Contract test: LaunchDarkly's official .NET server SDK against a running LaunchLightly.
// Run `npm run test:setup` first; it writes tests/contract/.state.json.
using System.Text;
using System.Text.Json;
using LaunchDarkly.Sdk;
using LaunchDarkly.Sdk.Server;

var s = JsonDocument.Parse(File.ReadAllText("../.state.json")).RootElement;
string Get(string k) => s.GetProperty(k).GetString()!;
var baseUri = new Uri(Get("base"));
var http = new HttpClient(new HttpClientHandler { UseProxy = false });
int passed = 0, failed = 0;
void Check(string name, bool ok, string detail = "")
{
    if (ok) passed++; else failed++;
    Console.WriteLine($"{(ok ? "PASS" : "FAIL")}  {name}{(detail == "" ? "" : $"  ({detail})")}");
}
async Task Toggle(string flag, bool on)
{
    var req = new HttpRequestMessage(HttpMethod.Post, $"{Get("base")}/api/v2/flags/{Get("project")}/{flag}/environments/{Get("env")}/toggle")
    {
        Content = new StringContent($"{{\"on\":{(on ? "true" : "false")}}}", Encoding.UTF8, "application/json"),
    };
    req.Headers.Add("Cookie", Get("cookie"));
    (await http.SendAsync(req)).EnsureSuccessStatusCode();
}

var config = Configuration.Builder(Get("sdkKey"))
    .ServiceEndpoints(Components.ServiceEndpoints().RelayProxy(baseUri))
    .StartWaitTime(TimeSpan.FromSeconds(10))
    .Build();
using (var client = new LdClient(config))
{
    Check("SDK initializes over the /all stream", client.Initialized);
    var plain = Context.New("user-42");
    await Toggle("spike-flag", false);
    await Task.Delay(300);
    Check("off flag serves off variation", client.BoolVariation("spike-flag", plain, true) == false);

    var changed = new TaskCompletionSource<bool>();
    client.FlagTracker.FlagChanged += client.FlagTracker.FlagValueChangeHandler("spike-flag", plain, (_, _) => changed.TrySetResult(true));
    var sw = System.Diagnostics.Stopwatch.StartNew();
    await Toggle("spike-flag", true);
    var ok = await Task.WhenAny(changed.Task, Task.Delay(5000)) == changed.Task;
    Check("dashboard change reaches the SDK live", ok, ok ? $"{sw.ElapsedMilliseconds} ms after the API call" : "no update in 5 s");
    Check("fallthrough serves true once on", client.BoolVariation("spike-flag", plain, false));
    var example = Context.Builder("user-43").Set("email", "sam@example.com").Build();
    Check("rule match reason", client.BoolVariationDetail("spike-flag", example, false).Reason.Kind == EvaluationReasonKind.RuleMatch);
    Check("individual target", client.StringVariation("checkout-theme", Context.New("user-0"), "x") == "modern");
    Check("organization target", client.StringVariation("checkout-theme", Context.New(ContextKind.Of("organization"), "org-9"), "x") == "modern");
    Check("segment match", client.IntVariation("max-uploads", Context.New("user-1"), 0) == 50);
    client.Flush();
}
Console.WriteLine($"\n.NET: {passed}/{passed + failed} passed");
return failed > 0 ? 1 : 0;
