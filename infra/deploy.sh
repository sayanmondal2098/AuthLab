#!/usr/bin/env bash
set -euo pipefail
# Only a protected release job should run this script. Never enable APIs or modify IAM here.
project=authlab-519020
region=asia-southeast1
service=authlab-api
registry="$region-docker.pkg.dev"
image="$registry/$project/authlab/api"
api=$(node infra/release.mjs origin)
revision="$service-r$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
cloud_run() { gcloud run "$@" --project="$project" --region="$region" --quiet; }
enabled=$(gcloud services list --project="$project" --enabled --format='value(config.name)' --quiet)
for name in run artifactregistry secretmanager iam iamcredentials sts; do
  grep -Fxq "$name.googleapis.com" <<< "$enabled" || { echo "Missing approved API $name"; exit 1; }
done
gcloud artifacts repositories describe authlab --location="$region" --project="$project" --quiet >/dev/null
existing=$(cloud_run services list --filter="metadata.name=$service" --format='value(metadata.name)')
previous=""
options=()
if [[ -n "$existing" ]]; then
  previous=$(cloud_run services describe "$service" --format='json(status.traffic)' |
    jq -er '[.status.traffic[] | select(.percent == 100)] | if length == 1 then .[0].revisionName else error("Traffic split requires manual review") end')
  [[ "$previous" =~ ^authlab-api-[a-z0-9-]+$ ]]
  options+=(--no-traffic)
fi
printf 'Previous revision: %s\nCandidate revision: %s\n' "${previous:-none}" "$revision" >> "$GITHUB_STEP_SUMMARY"
echo "revision=$revision" >> "$GITHUB_OUTPUT"
echo "tenant=$OIDC_TENANT_ID" >> "$GITHUB_OUTPUT"

gcloud auth configure-docker "$registry" --quiet
tag="$image:$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
docker tag authlab-candidate "$tag"
docker push "$tag"
digest=$(docker inspect --format '{{index .RepoDigests 0}}' "$tag")
[[ "$digest" =~ ^asia-southeast1-docker\.pkg\.dev/authlab-519020/authlab/api@sha256:[a-f0-9]{64}$ ]]
echo "Image: $digest" >> "$GITHUB_STEP_SUMMARY"

origin=https://sayanmondal2098.github.io
settings="NODE_ENV=production,LOG_LEVEL=info,WEB_ORIGINS=$origin,CONSOLE_CALLBACK=$origin/AuthLab/"
settings+=",ISSUER_BASE_URL=$api,OIDC_TRUST_PROXY=true,EXPECTED_DB_HOST=$NEON_HOST,EXPECTED_DB_NAME=$NEON_DATABASE"
secrets="DATABASE_URL=authlab-database-url:$DB_VERSION,OIDC_TENANTS=authlab-oidc-tenants:$TENANTS_VERSION,CONSOLE_OIDC=authlab-console-oidc:$CONSOLE_VERSION"
cloud_run deploy "$service" "${options[@]}" --image="$digest" \
  --revision-suffix="r$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" --port=8080 \
  --service-account="authlab-api@$project.iam.gserviceaccount.com" \
  --cpu=1 --memory=512Mi --cpu-throttling --no-cpu-boost --concurrency=8 \
  --min=0 --max=1 --min-instances=0 --max-instances=1 \
  --set-env-vars="$settings" --set-secrets="$secrets" --deploy-health-check \
  --startup-probe=httpGet.path=/api/ready,httpGet.port=8080,periodSeconds=10,timeoutSeconds=8,failureThreshold=12 \
  --liveness-probe=httpGet.path=/api/health,httpGet.port=8080,periodSeconds=30,timeoutSeconds=5,failureThreshold=3
if [[ -n "$previous" ]]; then
  cloud_run services update-traffic "$service" --to-revisions="$revision=100"
fi
if ! REVISION="$revision" node infra/release.mjs api; then
  if [[ -n "$previous" ]]; then
    cloud_run services update-traffic "$service" --to-revisions="$previous=100"
    echo "Traffic restored to $previous. Verify the previous release." >> "$GITHUB_STEP_SUMMARY"
  fi
  exit 1
fi
