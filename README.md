# AuthLab

Sayan Mondal's self-hostable identity and access management project for personal
applications and cybersecurity research.

**Foundation only.** The React console shell and Express API run locally with
PostgreSQL. The [administrative API](docs/ADMIN.md) uses scoped operator
sessions, role grants and attribute policies. The console displays public
health probes and an API reference; its management controls are not yet
implemented. An experimental tenant OIDC subset exists, but operator
sign-in and SAML are pending. Do not use this build to protect real services.

## Run the full stack

Install Node.js 24 with npm and Docker with Compose v2. From the repository root:

```sh
npm run compose -- up --build --wait
npm run test:db
npm run test:integration
```

Open [AuthLab](http://127.0.0.1:5173/). The five integration checks cover the
page and both probes directly and through the proxy. The Compose wrapper
generates an ignored local database password in `infra/local.env`. Keep it
with the development volume. PostgreSQL has no published host port.

```sh
npm run compose -- down
```

This keeps the database volume. Adding `-v` deletes its data.

## Develop without Docker

Use Node.js 24.x (also supported by the root manifest are 22.x from 22.13
and 26 or newer). Stop Compose first to free the ports.

```sh
npm ci
npm run dev
```

Installation generates the Prisma client. Vite serves the frontend on
<http://127.0.0.1:5173> and forwards `/api` to port 3001. Stop both with Ctrl+C.
The production build uses relative asset paths and can be served under
`/AuthLab/`. For a static host on a different origin, set the public
`VITE_API_ORIGIN` at build time to the canonical HTTPS API origin, without a
path or trailing slash. Without it, probes use the current origin; the local
Vite proxy handles them during development. Only the public health and
readiness endpoints allow cross-origin requests. Protected API access and
OIDC console sign-in are not implemented.
For a local database, copy [.env.example](.env.example) to
`backend/.env.local` and set `DATABASE_URL` there. Use an isolated development
database. The root `.env` is deliberately ignored by the development scripts.
Never put credentials in Git, browser variables or logs.

| Endpoint | Expected result |
| --- | --- |
| [GET /api/health](http://127.0.0.1:3001/api/health) | 200 with `{"status":"ok"}` while the API responds |
| [GET /api/ready](http://127.0.0.1:3001/api/ready) | 200 with `{"status":"ready"}` after a database query, otherwise 503 with `{"status":"unavailable"}` |

## Commands

| Command | Purpose |
| --- | --- |
| `npm test` | Run API, OpenAPI contract and React tests without a database |
| `npm run build` | Check strict TypeScript and build `backend/dist` and `frontend/dist` |
| `npm start` | Run the compiled API with process environment settings |
| `npm run probe` | Run the [SDK example](examples/check.ts) against the local API |
| `npm run generate` | Refresh Prisma after changing the [schema](database/schema.prisma) |

## Identity and authorization

The [operator guide](docs/ADMIN.md) covers session issuance, the three
administrative duties and examples. The [OpenAPI contract](packages/openapi.yaml)
includes 36 protected operations. Run `npm run openapi` to refresh it.
The database integration suite exercises tenant and application isolation,
session ownership, role escalation and policy denial using real HTTP requests.

The console's Site health page shows public API and database connectivity
checks and browser error categories observed during the current page session.
It does not collect error messages or user details. Database migration status
is not checked by the readiness probe; use `npm run db:status` with a separate
migration connection. Persistent, protected user error history is not yet
available.

New administrator-set passwords use Argon2id; existing scrypt hashes are
preserved. The experimental tenant issuer supports ordinary-user login,
authorization code with PKCE, ID tokens and rotating refresh tokens, with
per-account login rate limiting. See the [architecture](docs/ARCHITECTURE.md)
for its configuration boundaries and test limitations.

Interactive operator login, self-service password reset, MFA, recovery codes,
passkeys, client credentials and SAML identity-provider flows are not
implemented. The OIDC subset has not been formally conformance-tested.
Administrative session revocation does not provide an interactive
session-management interface.

## Database

Compose applies versioned migrations before starting the API. Run
`npm run db:seed` for synthetic local data. See the [database guide](docs/DATABASE.md),
[Mermaid diagrams](docs/ERD.md) and [Neon initialization steps](docs/NEON.md).
Cloud migrations require a separate, explicitly supplied direct owner URL.

## Design and next steps

The [architecture](docs/ARCHITECTURE.md) describes the modular monolith,
[OpenAPI contract](packages/openapi.yaml) and intended GitHub Pages, Cloud
Run and Neon deployment. [Developer notes](docs/DEVELOPER_NOTES.md) cover
configuration and limitations. [Next steps](docs/NEXT_STEPS.md) and
[build prompts](docs/BUILD_PROMPTS.md) track the IAM work.

The GitHub Pages workflow builds and publishes the frontend on pushes to
`main`. In repository settings, choose **Pages > Build and deployment >
Source > GitHub Actions**. The optional repository Actions variable
`VITE_API_ORIGIN` must contain only a public canonical HTTPS API origin, not
a secret. Pages does not host the API or database. No backend deployment is
included; keep the project at zero spend.
