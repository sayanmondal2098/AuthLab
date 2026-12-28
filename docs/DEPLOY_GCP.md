# AuthLab release checklist

The [release workflow](../.github/workflows/pages.yml) runs only on manual
dispatch from the public [AuthLab repository](https://github.com/sayanmondal2098/AuthLab)
on `main`. A green build alone does not verify a deployment. The final job
requires CI, the API checks and combined HTTPS checks to pass.

## Target configuration

| Setting | Value |
| --- | --- |
| Google Cloud project | `authlab-519020` (number `247306408352`) |
| Region | `asia-southeast1` (Singapore) |
| Docker repository | `asia-southeast1-docker.pkg.dev/authlab-519020/authlab` |
| Cloud Run service | `authlab-api` |
| API and issuer base | `https://authlab-api-247306408352.asia-southeast1.run.app` |
| Canonical tenant issuer | API base plus `/tenants/<lowercase tenant UUID>` |
| Browser origin | `https://sayanmondal2098.github.io` |
| Console redirect | `https://sayanmondal2098.github.io/AuthLab/` |

The API uses the [deterministic service URL](https://cloud.google.com/run/docs/triggering/https-request).
Keep the default HTTPS endpoint enabled. Changing the issuer changes identity.
The repository path belongs in the redirect only. The frontend build derives
`VITE_API_ORIGIN` from [release.mjs](../infra/release.mjs). There is no manual
origin override in the workflow. Never put private values in Vite variables.

## Approval and cost review

- [ ] Obtain owner approval for billing, enabling APIs, service creation,
  secret versions, identities, permission changes, public invocation, Neon
  changes and the first release. Confirm the target and current usage first.
  The workflow requires preconfigured dependencies. It never runs
  `gcloud services enable`, IAM changes or a Neon migration.
- [ ] Check billing account usage, GitHub budgets, Neon plan, logging retention
  and existing registry/scanning settings. Agree on a spending ceiling and
  alert recipients. Budget alerts do not stop spending.

| Cost source | Exposure and controls |
| --- | --- |
| [Cloud Run](https://cloud.google.com/run/pricing) | Request-based billing, CPU throttling, 1 vCPU, 512 MiB, startup boost off, concurrency 8, minimum 0 and maximum 1 at both service and revision levels. Starts, requests, processing, shutdown and internet egress can cost money. At 10,000 non-overlapping requests of 0.5 s each, budget about 5,000 vCPU-seconds and 2,500 GiB-seconds plus startup and data transfer. Apply Singapore rates and remaining shared credits. [Brief overshoot is possible](https://cloud.google.com/run/docs/configuring/max-instances). |
| [Artifact Registry](https://cloud.google.com/artifact-registry/pricing) | About USD 0.10 per GiB-month beyond the shared 0.5 GiB allowance. Keep images in the same region. Retain rollback digests, review old layers and any configured scanning costs. No Cloud Build or scanning service is enabled by this workflow. |
| [Secret Manager](https://cloud.google.com/secret-manager/pricing) | Three configuration secrets plus one key ring per tenant. Rotation increases active versions. After the shared allowance of six versions and 10,000 accesses per month, approximately USD 0.06 per active version per location per month and USD 0.03 per 10,000 accesses. Cold starts read secrets. |
| [Logging](https://cloud.google.com/logging/pricing) | Standard storage beyond 50 GiB per project per month costs USD 0.50/GiB. Extended retention, exported logs, custom metrics and alerts can add charges. Avoid logging request bodies or OAuth query strings. Review Cloud Run request-log access and exclusions before real logins. |
| [GitHub Actions](https://docs.github.com/en/billing/concepts/product-billing/github-actions) and [Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) | Use standard hosted Linux runners on this public repository. Check artifact storage, caching and site bandwidth limits. Pages artifacts expire after seven days. |
| [Neon](https://neon.com/pricing) and external IdP | Check plan-specific compute, storage, backups, transfer, endpoint wakeups and IdP sign-in quotas. Repeated probes and public abuse can drive spend. Avoid continuous polling. No branch, replica, custom domain, load balancer, NAT, VPC connector or scheduler is created. |

Actual spend depends on traffic, retained data and shared quotas. Zero spend
is not guaranteed. Measure peak memory under concurrent Argon2 logins and
cold starts before approving changes to resources.

## One-time preparation after approval

1. Confirm billing eligibility and existing APIs. Cloud Run, Artifact Registry,
   Secret Manager, IAM, IAM Credentials and Security Token Service must be
   enabled. Check for `run`, `artifactregistry`, `secretmanager`, `iam`,
   `iamcredentials` and `sts` under `googleapis.com`. Provide a Docker
   repository named `authlab` in Singapore. Use a dedicated service because
   the deploy script replaces its environment and secret references.
2. Create or review the two service accounts below. Authenticate GitHub
   through [Google Workload Identity Federation](https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines).
   Use the GitHub OIDC issuer `https://token.actions.githubusercontent.com`,
   default provider audience, `google.subject=assertion.sub` and
   `attribute.repository_id=assertion.repository_id`. Restrict the dedicated
   provider with this condition using the verified numeric repository IDs.

   ```text
   assertion.repository_owner_id == '24955459' &&
   assertion.repository_id == '1514261647' &&
   assertion.ref == 'refs/heads/main' &&
   assertion.event_name == 'workflow_dispatch' &&
   assertion.workflow_ref == 'sayanmondal2098/AuthLab/.github/workflows/pages.yml@refs/heads/main' &&
   assertion.environment == 'production'
   ```

   Grant `roles/iam.workloadIdentityUser` **on the deployer only** to
   `principalSet://iam.googleapis.com/projects/247306408352/locations/global/workloadIdentityPools/POOL/attribute.repository_id/1514261647`.
   Use a dedicated pool or restrict every provider in that pool equally.
   No service-account JSON key is required.
3. Protect `main` and require review for workflow, Docker and infrastructure
   changes. Create GitHub environments `production` and `github-pages`,
   restrict both to `main`, require reviewers and prevent self-approval.
   Select **Settings > Pages > Source > GitHub Actions**. Confirm organization
   policy permits the pinned actions and OIDC.
4. Follow [Neon setup](NEON.md) and [recovery guidance](DATABASE.md).
   Confirm a tested restore point. Apply approved backward-compatible
   migrations separately through a direct owner connection. Recheck runtime
   grants. Never use the owner in the API or Actions. Rotate exposed credentials
   before use. Keep the runtime login separate from the history reader.
5. For a saved setup, run `npm run db:audit-saved` to verify the restricted
   login. Use `npm run oidc:prepare` after registering the console client to
   prepare its private operator mapping. Both use read-only Neon transactions.
6. Provision the operator, application, public OAuth clients and exact HTTPS
   redirect records offline. Configure [OIDC](OIDC.md), with a separate
   trusted operator issuer. Use a Google web client with server-side client
   authentication or a compatible public PKCE client. Register the console
   redirect above exactly, including the trailing slash. Bind issuer subjects
   to existing operator IDs. An email match grants no privileges.

### Service accounts

Both names end in `@authlab-519020.iam.gserviceaccount.com`.

- `authlab-deploy` needs Artifact Registry Writer on the repository, Cloud
  Run Developer for deployment, service listing and traffic changes, Service
  Account User on `authlab-api`, and permission to list enabled services
  (Service Usage Viewer). Scope to this project and resources as narrowly as
  possible. No secret payload access, billing administration or IAM management.
  A deployer who can change runtime code is still highly trusted.
- `authlab-api` needs Secret Manager Secret Accessor on the three runtime
  secrets and each approved tenant key ring individually. No deployer roles.
  The runtime database login must pass the role checks and forced RLS tests.

### GitHub production environment

| Variable | Required value |
| --- | --- |
| `GCP_WIF_PROVIDER` | `projects/247306408352/locations/global/workloadIdentityPools/POOL/providers/PROVIDER` |
| `NEON_HOST` | Exact direct Neon endpoint hostname, without scheme, port or pooler suffix |
| `NEON_DATABASE` | Database name on that endpoint |
| `OIDC_TENANT_ID` | Lowercase issuer tenant UUID for the HTTPS checks |
| `DB_VERSION` | Numeric version of `authlab-database-url` |
| `TENANTS_VERSION` | Numeric version of `authlab-oidc-tenants` |
| `CONSOLE_VERSION` | Numeric version of `authlab-console-oidc` |

The sole Actions **environment secret** is `NEON_HISTORY_URL`, a direct
connection for `authlab_history` on the approved endpoint. Use a unique,
non-owner login with no role memberships, no elevated attributes and no IAM
table grants. Grant database CONNECT and schema USAGE as needed. After
approval the owner can grant the minimum history columns with

```sql
GRANT SELECT (migration_name, checksum, finished_at, rolled_back_at)
ON public._prisma_migrations TO authlab_history;
```

On the provisioning Windows account, run `./infra/history.ps1` to check the
locally encrypted reader credential against Neon. The file under
`backend/.authlab-remote/history.dpapi` is bound to that account. Never
commit or copy it. After authenticating GitHub CLI and checking the protected
production environment, `./infra/history.ps1 -Publish` repeats the checks
and sets or replaces only the production environment secret
`NEON_HISTORY_URL` for `sayanmondal2098/AuthLab` via standard input.

The checker uses verified TLS and a read-only transaction. It verifies the
login, rejects role memberships, elevated flags, database or public schema
creation and excess access to tables and columns in the public schema.
The isolated PostgreSQL suite tests a four-column grant and verifies that
adding even one directory column blocks the release. The checker rejects extra,
missing, unresolved or edited migrations. This checks migration history,
not arbitrary manual schema drift. Validate live schema drift separately
under approved maintenance access. Never store credentials in GitHub variables.

### Google Secret Manager

| Secret | Contents |
| --- | --- |
| `authlab-database-url` | Restricted pooled Neon runtime URL for the same endpoint and database, with `sslmode=verify-full`. Only the optional `channel_binding` parameter is also accepted. |
| `authlab-oidc-tenants` | JSON array for `OIDC_TENANTS`, mapping public client IDs to application UUIDs and pinned key ring references. |
| `authlab-console-oidc` | JSON object for `CONSOLE_OIDC` containing the trusted issuer, client ID, exact redirect, scope and operator mappings. |
| `authlab-signing-<tenant UUID>` | One private key ring per issuer, referenced as `projects/authlab-519020/secrets/NAME/versions/NUMBER` from the tenant array. |

Use secure input streams to create versions. Do not put values in shell
arguments, logs, the image or client bundle. Keep earlier versions enabled
for rollback and respect [key overlap](OIDC.md).

## Release and verification

Run these Bash checks before scheduling a release. They inspect configuration
without enabling services or revealing secret values.

```sh
gcloud services list --enabled --project authlab-519020 --format='value(config.name)'
gcloud artifacts repositories describe authlab --location asia-southeast1 --project authlab-519020
npm ci
npm run db:validate
npm test
node --test tests/release.mjs
bash tests/deploy.sh
npm run build
npm run test:local
```

- [ ] Record the working revision, image digest, secret versions, schema
  history and previous verified Pages commit. Require a single revision with
  100% traffic. The workflow refuses an existing split.
- [ ] After approval, dispatch **Release AuthLab** from `main` and type
  `RELEASE`. Review the exact commit before approving the production job.
  CI uses isolated Compose PostgreSQL, applies migrations twice and checks
  schema drift, IAM, cross-tenant boundaries and HTTP behavior.
- [ ] The production job checks Neon history before pushing an image. It
  deploys by digest, checks startup via `/api/ready` and liveness via
  `/api/health`. SIGTERM drains HTTP and disconnects Prisma within an
  eight-second shutdown window. Later revisions start without traffic,
  then receive 100% for canonical HTTPS testing. This can briefly expose
  a faulty revision before rollback.
- [ ] **First deployment** requires separately approved public invocation
  of the service for browser access. The workflow never changes invoker IAM.
  A new private service will fail anonymous HTTPS checks. After explicit
  approval, have the administrator grant public invocation on this service
  only and rerun the release. Do not bypass the checks. Management routes
  still require a valid scoped bearer session, live grants and backend
  authorization. Public probes, login and protocol routes are intentional.
- [ ] Approve Pages publication after the API passes. Review the Actions
  summary, which reports previous and new revisions, digest and job results.
  Rerun the live checks using the expected revision, tenant and commit.

```sh
gh workflow run pages.yml --repo sayanmondal2098/AuthLab --ref main -f confirmation=RELEASE
gh run list --workflow pages.yml --limit 5
gh run watch RUN_ID --exit-status
gcloud run services describe authlab-api --region asia-southeast1 --project authlab-519020 \
  --format='yaml(status.url,status.traffic,status.latestReadyRevisionName)'
OIDC_TENANT_ID=TENANT_UUID REVISION=EXPECTED_REVISION GITHUB_SHA=FULL_COMMIT_SHA node infra/release.mjs all
```

The last command uses Node 24. It requires HTTPS without redirects, matching
revision headers, successful probes, anonymous admin denial, allowed and
denied preflights, exact callback, issuer metadata, public JWKS, matching
HTML and release marker, and a bundle pointing to this API. Manually test
a permitted operator sign-in, a denied operation and sign-out with an
approved test account. The anonymous smoke checks do not submit passwords.

## Rollback

1. Stop further releases. If the API smoke test fails after promotion, the
   script attempts to return traffic to the previous sole revision and fails
   the job. Check actual traffic after cancellations, timeout or CLI errors.
   A first release has no previous revision. Keep it private or request
   approval to restrict invocation while repairing it.
2. For an approved manual traffic rollback, verify schema and signing-key
   compatibility first. Use the exact previous name from the job summary.

   ```sh
   gcloud run services update-traffic authlab-api --project authlab-519020 \
     --region asia-southeast1 --to-revisions=PREVIOUS_REVISION=100
   OIDC_TENANT_ID=TENANT_UUID REVISION=PREVIOUS_REVISION node infra/release.mjs api
   ```

3. A Pages failure leaves the verified API running. For a broken published
   console, restore the last good frontend sources and compatible dependency
   lockfile in a reviewed revert on `main`. Keep current migration files.
   Dispatch a new approved release and verify its new SHA. If both components
   are broken, restore API traffic first and revert both sets of source
   changes together. Do not assume a red Pages job left the old site intact.
4. Traffic changes never reverse database migrations. Use a reviewed forward
   fix or the separately approved restore plan. Never reset Neon. Repeat the
   combined live checks and record the incident and verified recovery.
