#!/usr/bin/env bash
# Runs LaunchDarkly's Terraform provider against a local LaunchLightly (npm run dev, plus
# npm run test:setup). Applies main.tf, checks that a second plan has no changes,
# checks the result through the API and an SDK, then destroys it.
# Needs terraform and the provider binary: PROVIDER_DIR is where `go install` put it.
set -euo pipefail
cd "$(dirname "$0")"
PROVIDER_DIR="${PROVIDER_DIR:-$(go env GOPATH)/bin}"
WORK="$(mktemp -d)"
trap 'kill ${PROXY_PID:-0} 2>/dev/null || true; rm -rf "$WORK"' EXIT

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1" \
  -keyout "$WORK/key.pem" -out "$WORK/cert.pem" 2>/dev/null
node tls-proxy.mjs "$WORK/cert.pem" "$WORK/key.pem" 8443 & PROXY_PID=$!
sleep 1
export SSL_CERT_FILE="$WORK/cert.pem"
printf 'provider_installation {\n  dev_overrides {\n    "launchdarkly/launchdarkly" = "%s"\n  }\n  direct {}\n}\n' "$PROVIDER_DIR" > "$WORK/tf.rc"
export TF_CLI_CONFIG_FILE="$WORK/tf.rc" CHECKPOINT_DISABLE=1 TF_IN_AUTOMATION=1
PK="tf-$(date +%s)"
TOKEN="$(node token.mjs)"
VARS=(-var "token=$TOKEN" -var "api_host=https://127.0.0.1:8443" -var "project_key=$PK" -var "member_email=$PK@launchlightly.test" -state "$WORK/tf.tfstate")

echo "== apply"
terraform apply -auto-approve -no-color "${VARS[@]}"
echo "== plan again (expect no changes)"
set +e
terraform plan -detailed-exitcode -no-color "${VARS[@]}"
code=$?
set -e
if [ "$code" != "0" ]; then echo "FAIL  second plan wants changes (exit $code)"; exit 1; fi
echo "PASS  second plan has no changes"
echo "== check through the API and the Node.js SDK"
node check.mjs "$PK"
echo "== apply changes"
terraform apply -auto-approve -no-color "${VARS[@]}" -var changed=true
set +e
terraform plan -detailed-exitcode -no-color "${VARS[@]}" -var changed=true
code=$?
set -e
if [ "$code" != "0" ]; then echo "FAIL  plan after changes wants more changes (exit $code)"; exit 1; fi
echo "PASS  plan after changes has no changes"
node check.mjs "$PK" --changed
echo "== destroy"
terraform destroy -auto-approve -no-color "${VARS[@]}"
node check.mjs "$PK" --gone
echo "Terraform: all steps passed"
