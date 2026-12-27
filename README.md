# AuthLab

AuthLab is a multi-tenant identity and access management project in early
development. Today you can run a React landing page and an Express API with
one endpoint, `GET /api/health`.

> **Local development only.** Authentication, sessions, tenant isolation,
> and access controls are not implemented. Do not use AuthLab to protect
> data or services.

## Run locally

Use npm with Node.js 22.13.0 or later in the 22.x line, 24.x, or 26.0.0
and above. You can run the project without a database, credentials, or
external service accounts.

The root `.env.example` is a placeholder that can be copied to `.env`. The current scaffold requires no environment variables or secrets and does not load the root `.env`. Future features must add loading and document their required variables.

Keep real credentials in the ignored `.env` file, never in `.env.example` or Git. Do not put secrets in `VITE_` variables, which are exposed to the browser.

Future Google service and Neon PostgreSQL integrations will need configuration and secrets. See [developer notes](docs/DEVELOPER_NOTES.md) for the planned requirements.

From the repository root, install dependencies and start both servers.

```sh
npm ci
npm run dev
```

1. Open the [landing page](http://127.0.0.1:5173/). You should see
   “Identity infrastructure, in progress.” If Vite selects another port,
   use the URL printed in the terminal.
2. Open [`/api/health`](http://127.0.0.1:5173/api/health) on the same
   port. Vite forwards `/api` requests to Express. You should see
   `{"status":"ok"}`.

The landing page works independently of the API. If the second check fails,
try the [API directly](http://127.0.0.1:3001/api/health) to isolate proxy issues.
A successful response only confirms that Express is responding.

Press Ctrl+C in the terminal to stop both servers.

## Test and build

Run these commands from the repository root.

| Command | What it does |
| --- | --- |
| `npm test` | Runs the API and frontend tests once. |
| `npm run build` | Type-checks both workspaces, compiles the API, and bundles the frontend. |

| Workspace | Stack | Build output |
| --- | --- | --- |
| [API](apps/api) | Node.js, Express, TypeScript | `apps/api/dist/` |
| [Frontend](apps/web) | React, TypeScript, Vite, Tailwind CSS | `apps/web/dist/` |

To run the compiled API locally, stop the development servers first to
free port 3001, then run `node apps/api/dist/server.js`. The API does not
serve the frontend. The proxy above runs in the Vite development server.

## Roadmap

The [build plan](docs/BUILD_PROMPTS.md) lists the acceptance criteria for
each step. Work starts with tenant isolation using PostgreSQL and Prisma,
followed by authentication and sessions, role-based access control, an
admin interface, audit logging, multi-factor authentication, and deployment.

Keep development costs at zero and secrets out of the repository. Future
changes must enforce tenant boundaries on the server and in the database,
apply least privilege, use established protocol libraries, and include tests
and review for security-sensitive behavior.

See [next steps](docs/NEXT_STEPS.md) for the current status, ordered checklist and release-readiness work.
