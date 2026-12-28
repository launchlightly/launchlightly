"""Contract test: LaunchDarkly's official Python server SDK against a running LaunchLightly.
Run `npm run test:setup` first; it writes tests/contract/.state.json."""
import json
import os
import sys
import threading
import time
import urllib.request

import ldclient
from ldclient import Context
from ldclient.config import Config

S = json.load(open(os.path.join(os.path.dirname(__file__), "..", ".state.json")))
results = []


def check(name, ok, detail=""):
    results.append(ok)
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""))


def toggle(flag, on):
    req = urllib.request.Request(
        f"{S['base']}/api/v2/flags/{S['project']}/{flag}/environments/{S['env']}/toggle",
        data=json.dumps({"on": on}).encode(), method="POST",
        headers={"Content-Type": "application/json", "Cookie": S["cookie"]})
    urllib.request.urlopen(req).read()


base = S["base"]
client = ldclient.LDClient(Config(S["sdkKey"], base_uri=base, stream_uri=base, events_uri=base), start_wait=10)
check("SDK initializes over the /all stream", client.is_initialized())

plain = Context.create("user-42")
toggle("spike-flag", False)
time.sleep(0.3)
check("off flag serves off variation", client.variation("spike-flag", plain, True) is False)

changed = threading.Event()
client.flag_tracker.add_flag_value_change_listener("spike-flag", plain, lambda ev: changed.set())
t0 = time.time()
toggle("spike-flag", True)
ok = changed.wait(5)
check("dashboard change reaches the SDK live", ok, f"{int((time.time() - t0) * 1000)} ms after the API call" if ok else "no update in 5 s")
check("fallthrough serves true once on", client.variation("spike-flag", plain, False) is True)
detail = client.variation_detail("spike-flag", Context.builder("user-43").set("email", "sam@example.com").build(), False)
check("rule match reason", detail.reason.get("kind") == "RULE_MATCH")
check("individual target", client.variation("checkout-theme", Context.create("user-0"), "x") == "modern")
check("organization target", client.variation("checkout-theme", Context.create("org-9", "organization"), "x") == "modern")
check("segment match", client.variation("max-uploads", Context.create("user-1"), 0) == 50)
state = client.all_flags_state(Context.create("user-7"))
check("all flags state", state.valid and "banner-config" in state.to_values_map())

client.flush()
client.close()
failed = results.count(False)
print(f"\nPython: {len(results) - failed}/{len(results)} passed")
sys.exit(1 if failed else 0)
