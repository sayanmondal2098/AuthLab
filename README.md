# AuthLab

AuthLab is an early foundation for a planned multi-tenant identity and access management platform.
**Authentication, sessions, tenant isolation, and access controls are not implemented.**
Do not use it to protect data or services; it is not production-ready or deployed.

## Local setup

Requirements: Node.js 22.13 or newer in the 22.x line, Node.js 24.x, or
Node.js 26 or newer, and npm. No database, credentials, external services, or
paid accounts are needed.

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:5173>. The API listens at
<http://127.0.0.1:3001/api/health> and returns `{"status":"ok"}` when the
process responds. The Vite development server proxies `/api` to the API;
the health response is not a readiness or security check. Stop both servers
with Ctrl+C.

```sh
npm test       # API and frontend tests
npm run build  # type-check and build both workspaces
```

The API build is in `apps/api/dist` and can be started locally with
`node apps/api/dist/server.js`. The frontend build is in `apps/web/dist`;
the API does not serve it. The development proxy is not a production deployment configuration.

## Layout and direction

- `apps/api`: Node.js, Express and TypeScript API.
- `apps/web`: React, TypeScript, Vite and Tailwind CSS frontend shell.
- `docs/BUILD_PROMPTS.md`: ordered, reviewable follow-up increments.

PostgreSQL with Prisma and GitHub Actions remain proposed, not configured.
Application integrations, groups and ABAC also remain future work.
GitHub Pages and Render's free tier are possible future deployment options;
their suitability and current free-tier limits must be verified before use.
This public project has a zero-spend constraint.

Future work must enforce tenant isolation on the backend and database, default
to least privilege, use established protocol libraries, keep secrets out of
the repository, and test and review security-sensitive changes.
