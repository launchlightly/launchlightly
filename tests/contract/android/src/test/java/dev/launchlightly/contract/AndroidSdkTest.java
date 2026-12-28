package dev.launchlightly.contract;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.app.Application;
import androidx.test.core.app.ApplicationProvider;
import com.launchdarkly.sdk.ContextKind;
import com.launchdarkly.sdk.EvaluationDetail;
import com.launchdarkly.sdk.EvaluationReason;
import com.launchdarkly.sdk.LDContext;
import com.launchdarkly.sdk.LDValue;
import com.launchdarkly.sdk.android.Components;
import com.launchdarkly.sdk.android.LDClient;
import com.launchdarkly.sdk.android.LDConfig;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/** LaunchDarkly's Android SDK against LaunchLightly's mobile endpoints (prepare.mjs creates the project). */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class AndroidSdkTest {
  private static LDValue state() throws Exception {
    return LDValue.parse(new String(Files.readAllBytes(new java.io.File(System.getProperty("launchlightly.state")).toPath()), StandardCharsets.UTF_8));
  }

  private static void api(LDValue s, String method, String path, String json) throws Exception {
    HttpURLConnection c = (HttpURLConnection) new URL(s.get("base").stringValue() + "/api/v2" + path).openConnection();
    c.setRequestMethod(method);
    c.setRequestProperty("Cookie", s.get("cookie").stringValue());
    c.setRequestProperty("Content-Type", "application/json");
    c.setDoOutput(true);
    c.getOutputStream().write(json.getBytes(StandardCharsets.UTF_8));
    int code = c.getResponseCode();
    if (code >= 300) throw new AssertionError(method + " " + path + " -> " + code);
  }

  private static LDClient start(LDValue s, LDContext ctx, boolean polling) throws Exception {
    Application app = ApplicationProvider.getApplicationContext();
    URI base = URI.create(s.get("base").stringValue());
    LDConfig.Builder b = new LDConfig.Builder(LDConfig.Builder.AutoEnvAttributes.Disabled)
        .mobileKey(s.get("mobileKey").stringValue())
        .serviceEndpoints(Components.serviceEndpoints().relayProxy(base))
        .events(Components.sendEvents().flushIntervalMillis(500))
        .evaluationReasons(true);
    if (polling) b.dataSource(Components.pollingDataSource());
    return LDClient.init(app, b.build(), ctx, 15);
  }

  @Test
  public void evaluatesAndFollowsChanges() throws Exception {
    // A started activity keeps the SDK in the foreground, where it streams.
    Robolectric.buildActivity(Activity.class).setup();
    LDValue s = state();
    String P = s.get("project").stringValue(), E = s.get("env").stringValue();
    LDContext free = LDContext.builder("android-user-1").set("plan", "free").build();
    LDClient client = start(s, free, false);
    try {
      assertTrue("client initialised", client.isInitialized());
      assertFalse("rule: free plan gets false", client.boolVariation("dark-mode", true));
      assertEquals("grid", client.stringVariation("home-layout", "fallback"));
      assertEquals("server-only flags are hidden", "fallback", client.stringVariation("server-only", "fallback"));

      EvaluationDetail<String> d = client.stringVariationDetail("home-layout", "fallback");
      assertEquals(EvaluationReason.Kind.FALLTHROUGH, d.getReason().getKind());

      LDContext multi = LDContext.createMulti(
          LDContext.builder("android-user-2").set("plan", "pro").build(),
          LDContext.create(ContextKind.of("device"), "pixel-9"));
      client.identify(multi).get();
      assertTrue("identify re-evaluates", client.boolVariation("dark-mode", false));
      assertEquals("list", client.stringVariation("home-layout", "fallback"));

      api(s, "POST", "/flags/" + P + "/home-layout/environments/" + E + "/toggle", "{\"on\":false}");
      client.identify(free).get();
      String v = "";
      for (int i = 0; i < 50 && !"list".equals(v); i++) { v = client.stringVariation("home-layout", "fallback"); Thread.sleep(100); }
      assertEquals("the change reaches the app", "list", v);

      client.trackMetric("android-checkout", LDValue.of(1), 12.5);
      client.flush();
      Thread.sleep(1500);
    } finally {
      client.close();
    }
  }

  @Test
  public void pollingModeWorks() throws Exception {
    LDValue s = state();
    LDClient client = start(s, LDContext.builder("android-user-3").set("plan", "pro").build(), true);
    try {
      assertTrue(client.isInitialized());
      assertTrue(client.boolVariation("dark-mode", false));
    } finally {
      client.close();
    }
  }
}
