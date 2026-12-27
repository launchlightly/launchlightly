// Contract test: LaunchDarkly's official Go server SDK against a running Flagwire.
// Usage: FLAGWIRE_URL=http://127.0.0.1:8787 FLAGWIRE_SDK_KEY=sdk-spike-0000 go run .
package main

import (
	"fmt"
	"net/http"
	"os"
	"time"

	"github.com/launchdarkly/go-sdk-common/v3/ldcontext"
	"github.com/launchdarkly/go-sdk-common/v3/ldlog"
	"github.com/launchdarkly/go-sdk-common/v3/ldreason"
	"github.com/launchdarkly/go-sdk-common/v3/ldvalue"
	ld "github.com/launchdarkly/go-server-sdk/v7"
	"github.com/launchdarkly/go-server-sdk/v7/ldcomponents"
)

var passed, failed int

func check(name string, ok bool, detail string) {
	status := "PASS"
	if ok {
		passed++
	} else {
		status = "FAIL"
		failed++
	}
	if detail != "" {
		fmt.Printf("%s  %s  (%s)\n", status, name, detail)
	} else {
		fmt.Printf("%s  %s\n", status, name)
	}
}

func env(name, def string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return def
}

func post(base, path string) {
	resp, err := http.Post(base+path, "application/json", nil)
	if err == nil {
		resp.Body.Close()
	}
}

func main() {
	base := env("FLAGWIRE_URL", "http://127.0.0.1:8787")
	key := env("FLAGWIRE_SDK_KEY", "sdk-spike-0000")
	post(base, "/debug/reset")

	config := ld.Config{
		// Flagwire serves the Relay Proxy paths, so the SDK's relay helper is all it takes.
		ServiceEndpoints: ldcomponents.RelayProxyEndpoints(base),
		Logging:          ldcomponents.Logging().MinLevel(ldlog.Error),
	}
	client, err := ld.MakeCustomClient(key, config, 10*time.Second)
	check("SDK initializes over the /all stream", err == nil && client.Initialized(), fmt.Sprint(err))
	if client == nil {
		os.Exit(1)
	}
	defer client.Close()

	plain := ldcontext.New("user-42")
	example := ldcontext.NewBuilder("user-43").SetString("email", "sam@example.com").Build()

	v, _ := client.BoolVariation("spike-flag", plain, true)
	check("off flag serves off variation", v == false, "")

	changes := client.GetFlagTracker().AddFlagValueChangeListener("spike-flag", plain, ldvalue.Bool(false))
	t0 := time.Now()
	post(base, "/debug/toggle?flag=spike-flag")
	select {
	case ev := <-changes:
		check("live change reaches the SDK", ev.NewValue.BoolValue(), fmt.Sprintf("%d ms after the toggle", time.Since(t0).Milliseconds()))
	case <-time.After(5 * time.Second):
		check("live change reaches the SDK", false, "no update in 5 s")
	}

	v, _ = client.BoolVariation("spike-flag", plain, false)
	check("fallthrough serves true once on", v, "")
	_, detail, _ := client.BoolVariationDetail("spike-flag", example, false)
	check("rule match reason", detail.Reason.GetKind() == ldreason.EvalReasonRuleMatch, "")

	theme, _ := client.StringVariation("checkout-theme", ldcontext.New("user-0"), "none")
	check("individual target", theme == "modern", theme)
	uploads, _ := client.IntVariation("max-uploads", ldcontext.New("user-1"), 0)
	check("segment match", uploads == 50, fmt.Sprint(uploads))

	client.Flush()
	time.Sleep(500 * time.Millisecond)
	fmt.Printf("\n%d/%d passed\n", passed, passed+failed)
	if failed > 0 {
		os.Exit(1)
	}
}
