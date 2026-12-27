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
Browser -> Vite (development) or nginx (Compose)
              /api/* -> Express -> Prisma -> PostgreSQL
```

The React console displays public health and readiness probes and a selected
interactive API reference. Protected controls remain unavailable because
interactive authentication is not implemented. The proxy is available for
probes and future UI calls. Compose runs a compiled frontend and API plus PostgreSQL 17.
Its database volume belongs to local development. No state lives on the API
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

Liveness never queries PostgreSQL. Readiness executes a fixed SELECT 1
through the same adapter used by the API. A failed check returns 503 without
database error details. It cannot prove that migrations or permissions are
correct. Avoid continuous external polling of a sleeping database.

For Cloud Run, build the default Dockerfile target with
`docker build --target api -t authlab-api .`. The image runs as a non-root
user, listens on all interfaces in production and accepts the injected PORT.
Use minimum instances zero and inject a pooled Neon DATABASE_URL at runtime
through a secret store. No background workers, startup migrations, scheduled
keepalives or filesystem sessions are required. Connections open on demand.
Budget up to three connections per instance and cap instance count against
the available database budget. Allow for cold starts and database wake-up.
On SIGTERM the server stops accepting requests and disconnects Prisma after
draining, with an eight-second exit deadline.

Use the static contents of `frontend/dist` for GitHub Pages. Relative asset
paths support `/AuthLab/`. Pages cannot supply the local proxy. Set the public
`VITE_API_ORIGIN` at build time to a canonical HTTPS origin for cross-origin
probes. Only the anonymous probes allow cross-origin requests, with no
credentials. Before adding protected browser API calls, review CORS, cookies
and CSRF for the actual origins. Never embed a secret in a frontend build.
The Pages workflow publishes only the frontend after its tests and build
succeed; it does not deploy the API or database.

## Identity and authorization

The [IAM modules](ADMIN.md) bind a bearer digest to a live membership,
tenant, application and session version. A platform application provides
the tenant-wide control plane. The API authorizes each route before
its handler runs and commits administrative mutations with their audit
records. The resource guard uses the same permission engine as simulation.

## Tenant issuer boundary

The planned issuer for each tenant is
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
complete OAuth resource server. No endpoint currently uses it. Future
consumers must establish the tenant, keys and audience independently of
untrusted token claims and must perform tenant-scoped membership and
authorization checks. Platform administration must remain separate from
tenant administration.

The [provider interfaces](../backend/src/platform/providers.ts) define email
delivery and secret lookup boundaries. The local environment secret provider
is for development and tests only and rejects production; the disabled email
provider fails explicitly. No SMTP or Google Cloud Secret Manager integration
is provided. Email verification and self-service password recovery remain
disabled. Administrator-managed provisioning and password reset use the
existing scoped administrative API.

No OAuth/OIDC issuer, discovery document, JWKS endpoint, signing key
provisioning or rotation, token issuance, or protocol conformance testing is
implemented yet. No protocol endpoint should be enabled until an appropriate
maintained issuer library, persistent tenant-scoped state, independently
managed signing keys and hosted secret provider are integrated. Hosted
deployments must fail closed if required secrets are unavailable. Use the
[scoped transaction API](DATABASE.md) for identity operations and persist
shared security state in PostgreSQL.
