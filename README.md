# AuthLab

Sayan Mondal's self-hostable identity and access management project for personal
applications and cybersecurity research.

**Experimental.** The React console and Express API run locally with
PostgreSQL. The [administrative API](docs/ADMIN.md) uses scoped operator
sessions, role grants and attribute policies. The console supports operator
sign-in and the existing user, group, role, permission, policy, session and
decision APIs. Tenant provisioning, application registration, OAuth/OIDC
client setup, SAML, MFA, audit-log browsing and security-event browsing are
not implemented. Do not use this build to protect real services.

## Check Users, Groups and Roles locally

Use Node.js 24. Run these commands from the repository root.

```sh
npm ci
npm run dev:demo
```

Open [the local demo](http://127.0.0.1:15173/) and select **Users**.
The launcher fills in the tenant and platform IDs. Open the temporary
`operators.txt` file identified in the terminal for this run's sign-in details.

| Operator duty | Console access |
| --- | --- |
| IDENTITY | Ordinary users and their sessions |
| ACCESS | Groups, roles, permissions and policies |
| REVIEW | Permission simulation |

Sign out before switching duties. Operator accounts never appear in Users.
The demo uses synthetic data and disposable PostgreSQL on loopback port 55440,
with the API on 13001. Stop it with Ctrl+C. To keep an existing demo open while testing a fresh one, use `npm run dev:demo -- --alternate` on ports 15175, 13002 and 55442. Keep the temporary file private.
Run `npm run test:local` for migrations, database, IAM, OIDC and HTTP tests
without Docker. This uses a separate temporary cluster on port 55441.

### Reopen a saved development database

For an **approved development target** initialized by the Neon setup script,
stop any existing dev servers and run `npm run dev:saved` in a terminal.
This uses the private saved runtime configuration, checks the database role
and platform, and preselects the scope at [localhost](http://127.0.0.1:5173/).
It skips owner setup and migrations. Operations in this console affect the
saved database. Do not point it at production.

Sign in with your provisioned AuthLab operator email and password. The setup
script creates one IDENTITY operator. Create a user if the directory is empty.
To manage groups, roles, permissions and policies with the same login, run
`npm run db:operator:access -- grant` once on an approved saved development
target. Sign in again with the same password. Use `npm run db:operator:add`
for a separate ACCESS or REVIEW account. See
[administration](docs/ADMIN.md) and [optional console OIDC](docs/OIDC.md).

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

## Use an isolated Neon development database

With Node.js 24 and npm installed, create a root `.env` file containing
`DATABASE_URL` set to your Neon owner connection string. A pooled or direct
TLS-enabled Neon URL is supported. Keep `.env` private: it contains an owner
password, is ignored by Git, and must never be shared or committed.

```dotenv
DATABASE_URL="paste-your-Neon-connection-string-here"
```

Replace the placeholder with your connection string. On Unix, restrict access
with `chmod 600 .env`; on Windows, restrict the file's ACL to your account.

Run one script from the repository root:

```sh
bash start-neon.sh
```

Or, in PowerShell 7:

```powershell
./start-neon.ps1
```

If an older launcher stops during its dependency check, run `npm ci` from
the repository root, followed by `node --import tsx database/remote-setup.ts`.

The first run reads the URL from `.env` and asks you to choose an AuthLab
administrator email address and a new password of 15 to 256 characters. These
are for AuthLab, not your Neon database credentials. The password stays hidden
as you type; press Enter and then enter it again to confirm. Keep these
credentials for later starts and browser sign-in. Choose option 1 for an empty
public schema, or option 2 to preserve existing tables and data while adding
AuthLab objects in `public`. Option 2 stops before migrations if existing
objects conflict with AuthLab names; it does not import existing data into
AuthLab. Back up the database first. The option applies AuthLab's initial
migration and records it as the baseline before applying remaining migrations.
Choose option 3 only if AuthLab was already initialized in this database and
you lost the local launcher config. It verifies an existing operator, records
the normal sign-in/audit events, adds a new restricted runtime role, and saves
a new private config without running migrations. Enter the tenant and platform
application UUIDs printed by the original setup; the launcher prints SQL
queries to help find them if needed.
The script asks for explicit approval:
type `YES` only if the isolated development database is safe to modify and you
approve schema changes and creating a restricted login role. `NO` or Enter
cancels. It provisions an IDENTITY operator and does not create a Neon project
or branch.
Every subsequent run prompts for an administrator email and hidden password,
verifies them before starting, checks `.env` targets the same database, and uses
the restricted runtime connection saved in `backend/.authlab-remote/config.json`,
a Git-ignored private file. The administrator password is not saved there.
Protect both files and revoke exposed credentials.

The scripts convert pooled Neon endpoints to direct endpoints and use verified
TLS. Because the PostgreSQL driver cannot enforce `channel_binding=require`,
they use opportunistic channel binding instead, even if the URL requires it.
Do not use these scripts if mandatory channel binding is required.

The script prints the tenant and platform application UUIDs. Open
<http://127.0.0.1:5173/>, select **Users**, and sign in using those UUIDs
and the email and password you chose. The browser never connects directly to
Neon. The optional Cloud Run and GitHub Pages development deployment is
described in the [Google Cloud guide](docs/DEPLOY_GCP.md); it still uses
development data and is not suitable for real services. See the
[operator guide](docs/ADMIN.md#using-the-neon-startup-scripts) for
prerequisites, failures and limitations.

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
Vite proxy handles requests during development. The API must set `WEB_ORIGINS`
to the exact HTTPS frontend origin. The console sends explicit bearer
authorization headers without cookies; the API allowlists only the required
methods and `Authorization`/`Content-Type` headers. CORS does not replace
server-side operator authentication or scope checks. Console sign-in supports provisioned operator credentials
and optional [OIDC operator bindings](docs/OIDC.md).
For a local database, copy [.env.example](.env.example) to
`backend/.env.local` and set `DATABASE_URL` there. Use an isolated development
database. The root `.env` is ignored by `npm run dev`; only the Neon startup
scripts read it.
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
| `npm run db:ids` | Show local tenant and application UUIDs for console setup |
| `npm run db:operator -- <tenant> <platform-app> <duty> <operator> platform` | Provision a local console operator using credentials from stdin |
| `npm run db:scope -- <tenant> <application> <duty> <operator>` | Grant an existing operator a local application scope |

## Identity and authorization

The [operator guide](docs/ADMIN.md) covers console sign-in, local operator
provisioning, the three administrative duties and examples. The
[OpenAPI contract](packages/openapi.yaml) includes 39 protected operations.
Run `npm run openapi` to refresh it.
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

Self-service password reset, MFA, recovery codes, passkeys, client credentials
and SAML identity-provider flows are not implemented. The OIDC subset has not
been formally conformance-tested. Operators can list and revoke ordinary
users' sessions in the console; each operator can revoke their own console
session by signing out.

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
The [product scope and threat model](docs/PRODUCT_SCOPE.md) records lifecycle
assumptions, trust boundaries, residual risks, and release gates.

## Release to Cloud Run and GitHub Pages

Pushes run CI. The manual [Release AuthLab workflow](.github/workflows/pages.yml)
requires an approved release from `main`. It checks Neon migration history
read-only, publishes a container to Artifact Registry and verifies the Cloud
Run API before publishing Pages. Both HTTPS endpoints must pass verification.

Follow the [deployment checklist](docs/DEPLOY_GCP.md) for cost review,
Workload Identity Federation, secret versions, verification and rollback.
No workflow provisions infrastructure or applies migrations to Neon.
