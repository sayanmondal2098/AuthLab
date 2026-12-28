# AuthLab architecture

Owner: Sayan Mondal

## Runtime boundaries

The application has one Node.js process per API instance. Express middleware
assigns a request ID, emits structured completion logs and handles failures.
The platform modules validate configuration and own the database adapter.
Add domain modules inside `backend/src` as the IAM features arrive. Keep
authorization and persistence behind server-side interfaces. A browser,
SDK or request parameter cannot establish tenant membership.

```text
GitHub Pages -> Cloud Run API -> Prisma -> Neon (cross-origin; exact CORS allowlist)
Vite (development) or nginx (Compose) -> Express -> Prisma -> PostgreSQL
```

The React console uses short-lived operator bearer sessions held in page
memory. Compose runs a compiled frontend and API plus PostgreSQL 17. Its
database volume belongs to local development. No state lives on the API
filesystem.

| Directory | Responsibility |
| --- | --- |
| frontend | React, Vite and Tailwind UI |
| backend | Express application, runtime lifecycle, platform modules and unit tests |
| database | PostgreSQL schema, versioned migrations, grants and local fixtures |
| packages | Shared OpenAPI 3.1 specification |
| sdk, examples | TypeScript probe client and runnable usage |
| tests | HTTP checks and isolated PostgreSQL integration tests |
| infra | Compose helper and nginx development proxy |
| .github/workflows | GitHub Actions validation and frontend Pages publishing |

## Availability and scaling

Liveness never queries PostgreSQL. Readiness checks the runtime role for elevated privileges, role memberships and public table ownership
through the same adapter used by the API. A failed check returns 503 without
database error details. It cannot prove that migrations or permissions are
correct. Avoid continuous external polling of a sleeping database.

For Cloud Run, build the API target in the root `Dockerfile`. The image runs
as a non-root user, listens on all interfaces in production and accepts the
injected PORT. Use minimum instances zero and inject the restricted Neon
runtime URL through Secret Manager. No background workers, startup migrations,
scheduled keepalives or filesystem sessions are required. Connections open on
demand. Budget up to three connections per instance and cap instance count
against the available database budget. Allow for cold starts and database
wake-up. On SIGTERM the server stops accepting requests and disconnects Prisma
after draining, with an eight-second exit deadline.

Use the static contents of `frontend/dist` for GitHub Pages. Relative asset
paths support `/AuthLab/`. Pages cannot supply the local proxy. Set the public
`VITE_API_ORIGIN` at build time to a canonical HTTPS Cloud Run origin.
Configure `WEB_ORIGINS` on the API with the exact Pages origin. CORS permits
only listed origins, required methods, and the `Authorization` and
`Content-Type` request headers. The console sends bearer sessions without
cookies; CORS is not a substitute for server-side authentication or scope
checks. The public health probes remain anonymous. Never embed a secret in a
frontend build.
The [manual release](DEPLOY_GCP.md) gates Pages on a verified Cloud Run
revision. It validates Neon migration checksums using a read-only connection.
Schema changes require separate approval.

## Identity and authorization

The [IAM modules](ADMIN.md) bind a bearer digest to a live membership,
tenant, application and session version. A platform application provides
the tenant-wide control plane. The API authorizes each route before
its handler runs and commits administrative mutations with their audit
records. The resource guard uses the same permission engine as simulation.

## Tenant issuer boundary

The issuer for each configured tenant is
`ISSUER_BASE_URL/tenants/<tenant-id>`, where the canonical HTTPS base is
operator-configured and the tenant ID is the PostgreSQL UUID. A database
trigger prevents changing that ID. Changing the base URL changes every
issuer and is an identity migration, not a routine configuration change.
External identities must be keyed by `(issuer, subject)`, never email alone.
Identical emails in different tenants represent independent users.

The [issuer helper](../backend/src/platform/issuer.ts) constructs the issuer
and verifies RS256 `at+jwt` access tokens against a caller-supplied trusted
tenant key set, expected audience and issuer. It does not establish that a
tenant or user is active, grant permissions, verify ID tokens, or implement a
complete OAuth resource server. The application profile endpoint uses it before checking the live grant, account and permissions. Other
consumers must establish the tenant, keys and audience independently of
untrusted token claims and must perform tenant-scoped membership and
authorization checks. Platform administration must remain separate from
tenant administration.

The [OIDC issuer](../backend/src/oidc/provider.ts) uses `oidc-provider` and
tenant-scoped PostgreSQL state. Configured tenants expose discovery and JWKS,
authorization code with PKCE, ID tokens, refresh rotation and revocation.
It supports public clients and ordinary users only; interactive operator
sign-in is handled separately by the scoped administrative API, not by the
tenant OIDC issuer. An [optional trusted issuer](OIDC.md) can authenticate pre-bound operators. Client credentials, administrator-approved client
registration, MFA and SAML remain incomplete. This subset has not been
formally conformance-tested and must not be used to protect real services.

Each tenant has a separately configured key ring. Startup validates its tenant
binding, public and private signing-key consistency, and secret encoding;
rotation publishes a staged key before activation and retains the previous
public key during the overlap. Secret references use the local environment
provider in development or pinned Google Cloud Secret Manager versions in
production. Missing or invalid configured secrets fail startup. Cloud access
has not been integration-tested.

The [provider interfaces](../backend/src/platform/providers.ts) also define
email delivery. The disabled email provider fails explicitly; SMTP, email
verification and self-service password recovery are not implemented.
Administrator-managed provisioning and password reset use the existing
scoped administrative API.

The database-backed [OIDC tests](../tests/oidc.mjs) exercise synthetic login,
PKCE, token boundaries, refresh replay and signing-key overlap. They require
an isolated PostgreSQL test environment; unit tests do not replace them.
Use the [scoped transaction API](DATABASE.md) for identity operations and
persist shared security state in PostgreSQL.
