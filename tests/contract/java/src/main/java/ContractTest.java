// Contract test: LaunchDarkly's official Java server SDK against a running LaunchLightly.
// Run `npm run test:setup` first; it writes tests/contract/.state.json.
import com.launchdarkly.sdk.ContextKind;
import com.launchdarkly.sdk.EvaluationReason;
import com.launchdarkly.sdk.LDContext;
import com.launchdarkly.sdk.LDValue;
import com.launchdarkly.sdk.server.Components;
import com.launchdarkly.sdk.server.LDClient;
import com.launchdarkly.sdk.server.LDConfig;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

public class ContractTest {
  static int passed = 0, failed = 0;

  static void check(String name, boolean ok, String detail) {
    if (ok) passed++; else failed++;
    System.out.println((ok ? "PASS" : "FAIL") + "  " + name + (detail.isEmpty() ? "" : "  (" + detail + ")"));
  }

  public static void main(String[] args) throws Exception {
    LDValue s = LDValue.parse(Files.readString(Path.of("../.state.json")));
    String base = s.get("base").stringValue();
    HttpClient http = HttpClient.newBuilder().proxy(HttpClient.Builder.NO_PROXY).build();
    java.util.function.BiConsumer<String, Boolean> toggle = (flag, on) -> {
      try {
        http.send(HttpRequest.newBuilder(URI.create(base + "/api/v2/flags/" + s.get("project").stringValue() + "/" + flag
            + "/environments/" + s.get("env").stringValue() + "/toggle"))
          .header("Content-Type", "application/json").header("Cookie", s.get("cookie").stringValue())
          .POST(HttpRequest.BodyPublishers.ofString("{\"on\":" + on + "}")).build(), HttpResponse.BodyHandlers.discarding());
      } catch (Exception e) { throw new RuntimeException(e); }
    };

    LDConfig config = new LDConfig.Builder()
      .serviceEndpoints(Components.serviceEndpoints().relayProxy(URI.create(base)))
      .startWait(Duration.ofSeconds(10))
      .build();
    try (LDClient client = new LDClient(s.get("sdkKey").stringValue(), config)) {
      check("SDK initializes over the /all stream", client.isInitialized(), "");
      LDContext plain = LDContext.create("user-42");
      toggle.accept("spike-flag", false);
      Thread.sleep(300);
      check("off flag serves off variation", !client.boolVariation("spike-flag", plain, true), "");

      CountDownLatch changed = new CountDownLatch(1);
      client.getFlagTracker().addFlagValueChangeListener("spike-flag", plain, ev -> changed.countDown());
      long t0 = System.currentTimeMillis();
      toggle.accept("spike-flag", true);
      boolean ok = changed.await(5, TimeUnit.SECONDS);
      check("dashboard change reaches the SDK live", ok, ok ? (System.currentTimeMillis() - t0) + " ms after the API call" : "no update in 5 s");
      check("fallthrough serves true once on", client.boolVariation("spike-flag", plain, false), "");
      LDContext example = LDContext.builder("user-43").set("email", "sam@example.com").build();
      check("rule match reason", client.boolVariationDetail("spike-flag", example, false).getReason().getKind() == EvaluationReason.Kind.RULE_MATCH, "");
      check("individual target", client.stringVariation("checkout-theme", LDContext.create("user-0"), "x").equals("modern"), "");
      check("organization target", client.stringVariation("checkout-theme", LDContext.create(ContextKind.of("organization"), "org-9"), "x").equals("modern"), "");
      check("segment match", client.intVariation("max-uploads", LDContext.create("user-1"), 0) == 50, "");
      client.flush();
    }
    System.out.println("\nJava: " + passed + "/" + (passed + failed) + " passed");
    System.exit(failed > 0 ? 1 : 0);
  }
}
