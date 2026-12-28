#!/usr/bin/env bash
# Exercise deploy.sh in a subshell with local functions in place of all external services.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -f "$tmp/calls" "$tmp/summary" "$tmp/output"; rmdir "$tmp"' EXIT
export GITHUB_STEP_SUMMARY="$tmp/summary" GITHUB_OUTPUT="$tmp/output"
export GITHUB_SHA=example GITHUB_RUN_ID=42 GITHUB_RUN_ATTEMPT=1
export DB_VERSION=1 TENANTS_VERSION=2 CONSOLE_VERSION=3 OIDC_TENANT_ID=test
export NEON_HOST=example.invalid NEON_DATABASE=demo
node() {
  case "$2" in
    origin) echo https://api.example.invalid ;;
    api) [[ "$scenario" != rollback ]] ;;
    *) return 1 ;;
  esac
}
docker() {
  if [[ "$1" == inspect ]]; then
    printf 'asia-southeast1-docker.pkg.dev/authlab-519020/authlab/api@sha256:%064d\n' 0
  fi
}
jq() { cat >/dev/null; echo authlab-api-old; }
gcloud() {
  echo "$*" >> "$tmp/calls"
  case "$*" in
    "services list"*)
      if [[ "$scenario" != disabled ]]; then
        printf '%s.googleapis.com\n' run artifactregistry secretmanager iam iamcredentials sts
      fi ;;
    "run services list"*) if [[ "$scenario" != first ]]; then echo authlab-api; fi ;;
    "run services describe"*) echo '{}' ;;
  esac
}
for scenario in disabled first upgrade rollback; do
  : > "$tmp/calls"
  set +e
  (source infra/deploy.sh)
  status=$?
  set -e
  case "$scenario" in
    disabled) [[ "$status" != 0 ]]; ! grep -q 'run deploy' "$tmp/calls" || exit 1; continue ;;
    first) [[ "$status" == 0 ]]; ! grep -q 'no-traffic' "$tmp/calls" || exit 1 ;;
    upgrade) [[ "$status" == 0 ]]; grep -q 'no-traffic' "$tmp/calls"; grep -q 'authlab-api-r42-1=100' "$tmp/calls" ;;
    rollback) [[ "$status" != 0 ]]; tail -1 "$tmp/calls" | grep -q 'authlab-api-old=100' ;;
  esac
  grep -q -- '--cpu-throttling.*--min=0 --max=1' "$tmp/calls"
  if grep -Eq 'services enable|add-iam-policy|allow-unauthenticated' "$tmp/calls"; then exit 1; fi
done
echo "Mocked release and rollback checks passed"
