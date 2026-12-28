// Contract test: LaunchDarkly's official Go server SDK against a running LaunchLightly.
// Run `npm run test:setup` first; it writes tests/contract/.state.json.
package main

import (
	"bytes"
	"encoding/json"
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

type state struct {
	Base, Project, Env, Cookie, SdkKey string
}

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

func main() {
	raw, err := os.ReadFile("../.state.json")
	if err != nil {
		fmt.Println("run npm run test:setup first:", err)
		os.Exit(1)
	}
	var s state
	_ = json.Unmarshal(raw, &s)

	toggle := func(flag string, on bool) {
		body, _ := json.Marshal(map[string]bool{"on": on})
		req, _ := http.NewRequest("POST", fmt.Sprintf("%s/api/v2/flags/%s/%s/environments/%s/toggle", s.Base, s.Project, flag, s.Env), bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Cookie", s.Cookie)
		if resp, err := http.DefaultClient.Do(req); err == nil {
			resp.Body.Close()
		}
	}

	config := ld.Config{
		// LaunchLightly serves the Relay Proxy paths, so the SDK's relay helper is all it takes.
		ServiceEndpoints: ldcomponents.RelayProxyEndpoints(s.Base),
		Logging:          ldcomponents.Logging().MinLevel(ldlog.Error),
	}
	client, err := ld.MakeCustomClient(s.SdkKey, config, 10*time.Second)
	check("SDK initializes over the /all stream", err == nil && client.Initialized(), fmt.Sprint(err))
	if client == nil {
		os.Exit(1)
	}
	defer client.Close()

	plain := ldcontext.New("user-42")
	example := ldcontext.NewBuilder("user-43").SetString("email", "sam@example.com").Build()

	// The Node.js test may already have turned the flag on; start from off.
	toggle("spike-flag", false)
	time.Sleep(300 * time.Millisecond)
	v, _ := client.BoolVariation("spike-flag", plain, true)
	check("off flag serves off variation", v == false, "")

	changes := client.GetFlagTracker().AddFlagValueChangeListener("spike-flag", plain, ldvalue.Bool(false))
	t0 := time.Now()
	toggle("spike-flag", true)
	select {
	case ev := <-changes:
		check("dashboard change reaches the SDK live", ev.NewValue.BoolValue(), fmt.Sprintf("%d ms after the API call", time.Since(t0).Milliseconds()))
	case <-time.After(5 * time.Second):
		check("dashboard change reaches the SDK live", false, "no update in 5 s")
	}

	v, _ = client.BoolVariation("spike-flag", plain, false)
	check("fallthrough serves true once on", v, "")
	_, detail, _ := client.BoolVariationDetail("spike-flag", example, false)
	check("rule match reason", detail.Reason.GetKind() == ldreason.EvalReasonRuleMatch, "")
	theme, _ := client.StringVariation("checkout-theme", ldcontext.New("user-0"), "none")
	check("individual target", theme == "modern", theme)
	org, _ := client.StringVariation("checkout-theme", ldcontext.NewWithKind("organization", "org-9"), "none")
	check("organization target", org == "modern", org)
	uploads, _ := client.IntVariation("max-uploads", ldcontext.New("user-1"), 0)
	check("segment match", uploads == 50, fmt.Sprint(uploads))
	banner, _ := client.JSONVariation("banner-config", ldcontext.New("user-0"), ldvalue.Null())
	check("prerequisite passes", banner.GetByKey("show").BoolValue(), banner.String())

	client.Flush()
	time.Sleep(500 * time.Millisecond)
	fmt.Printf("\nGo: %d/%d passed\n", passed, passed+failed)
	if failed > 0 {
		os.Exit(1)
	}
}
