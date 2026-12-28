# GitHub Pages frontend and Cloud Run API

This is an optional, development-only deployment path. The frontend remains
on GitHub Pages and the API runs as a public Cloud Run service. Use only an
isolated development Neon database with no sensitive data. AuthLab remains a
foundation build and must not protect real services.

The Cloud Run service must be publicly invokable so browsers can reach it.
Operator routes still require an AuthLab bearer session, a live membership,
the correct duty, and the server-enforced tenant/application scope. CORS is
restricted to the GitHub Pages origin; it is not authentication. The browser
does not use cookies for administrative API calls.

## Prerequisites

- Google Cloud CLI installed and authenticated as an account authorized to
  deploy Cloud Run, enable required APIs, create a service identity and grant
  it access to one Secret Manager secret.
- An existing isolated Neon development database already initialized by
  `start-neon.ps1` or `start-neon.sh`; do not use its owner URL.
- `backend/.authlab-remote/config.json` present locally. It contains the
  restricted runtime database URL and is ignored by Git. Never print, commit,
  or share this file.

The runtime URL is passed from that local file directly to Secret Manager
through standard input; it is not written into the image, command history, or
GitHub variables. Cloud Run receives it as a pinned secret version.

## Create the runtime secret and service identity

Replace `PROJECT_ID` with the Google Cloud project you approved. Commands use
the `asia-southeast1` region and the exact Pages origin
`https://sayanmondal2098.github.io`.

```sh
gcloud auth login
gcloud config set project PROJECT_ID
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com

gcloud secrets create authlab-database-url --replication-policy=automatic
node --input-type=module -e 'import { readFileSync } from "node:fs"; process.stdout.write(JSON.parse(readFileSync("backend/.authlab-remote/config.json", "utf8")).databaseUrl)' |
  gcloud secrets versions add authlab-database-url --data-file=-

gcloud iam service-accounts create authlab-api --display-name="AuthLab Cloud Run API"
gcloud secrets add-iam-policy-binding authlab-database-url \
  --member="serviceAccount:authlab-api@PROJECT_ID.iam.gserviceaccount.com" \
  --role="roles/secretmanager.secretAccessor"
```

If the secret already exists, add a new version instead of creating it again.
Do not grant project-wide secret access to the Cloud Run identity.

## Deploy the API

Run from the repository root. The existing Dockerfile's final target is the
API image; startup does not run migrations.

```sh
gcloud run deploy authlab-api \
  --source . \
  --project PROJECT_ID \
  --region asia-southeast1 \
  --allow-unauthenticated \
  --port 8080 \
  --service-account authlab-api@PROJECT_ID.iam.gserviceaccount.com \
  --set-env-vars NODE_ENV=production,WEB_ORIGINS=https://sayanmondal2098.github.io,LOG_LEVEL=info \
  --set-secrets DATABASE_URL=authlab-database-url:1 \
  --min 0 \
  --max 3 \
  --concurrency 20 \
  --memory 512Mi \
  --cpu 1
```

Minimum instances are zero to avoid idle-instance charges. The three-instance
maximum keeps database connections bounded; budget for Cloud Build,
Artifact Registry storage, requests and network egress. Do not enable billing
or change project billing settings through this guide.

Get the deployed service URL and verify the public probes:

```sh
gcloud run services describe authlab-api --project PROJECT_ID --region asia-southeast1 --format="value(status.url)"
```

`GET /api/health` should return `{"status":"ok"}`. `GET /api/ready` should
return `{"status":"ready"}` only when the restricted database connection
works. A failed readiness check is not a reason to run migrations from the
Cloud Run container; check the target and migration state separately.

## Connect GitHub Pages

Set the Cloud Run service URL as a public GitHub Actions repository variable;
it is an origin, not a secret. The command retrieves the URL directly from
Cloud Run, without storing it in the repository.

```sh
gh variable set VITE_API_ORIGIN --repo sayanmondal2098/AuthLab \
  --body "$(gcloud run services describe authlab-api --project PROJECT_ID --region asia-southeast1 --format='value(status.url)')"
gh workflow run pages.yml --repo sayanmondal2098/AuthLab
```

Wait for the Pages workflow to finish, then use the existing AuthLab operator
credentials and saved tenant/platform application IDs to sign in. If the
launcher did not retain those IDs, use its recovery instructions. Never put
the Neon owner URL, runtime URL, admin password, or a session token in the
GitHub variable.

The Pages origin is allowlisted in `WEB_ORIGINS`; a different site origin
cannot read the API response. Direct API clients still require valid operator
credentials, duty and scope. Keep public registration disabled and do not
expose database administration endpoints.

## Remove the development deployment

If the service is no longer needed, delete the Cloud Run service, revoke the
service account's access to the database secret, then delete the dedicated
service account and secret only after confirming no other service uses them.
Retain the Neon database unless its owner explicitly approves a separate
database cleanup.
