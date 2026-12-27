# AuthLab next steps

## Current foundation

The modular backend, frontend, Prisma connectivity, local Compose stack and CI workflow are in place. See the [README](../README.md) for verification. Authentication and authorization are pending.

## How to use this checklist

Work in order, one reviewable increment at a time. [BUILD_PROMPTS.md](BUILD_PROMPTS.md) has detailed prompts and acceptance criteria. Mark work complete only after code, tests and docs are reviewed.

Keep hosting and development at zero spend. Use local or ephemeral test data and dependencies. Do not connect external services, deploy, change permissions or enable billing without explicit approval; a saved credential is not approval to use production.

## Ordered next steps

- [ ] **Scope and design:** Define the first release, tenant and user lifecycle, trust boundaries and threat model. Record assumptions, risks and out-of-scope features.
- [ ] **Data model and isolation:** Add a minimal PostgreSQL schema, migrations and server-side data-access layer for tenants and tenant-owned users. Enforce tenant scope in server logic and database design; do not trust client-supplied tenant IDs as authorization.
- [ ] **Database verification:** Use a separate local or ephemeral database, not production, for migrations and tests. Test same-tenant access, cross-tenant read/write denial and missing context.
- [ ] **Authentication and sessions:** Use maintained libraries; define tenant binding and account lifecycle. Implement secure password handling, session rotation, expiry and revocation, secure cookies, CSRF defenses and rate limiting. Test invalid credentials, logout and tenant boundaries.
- [ ] **Roles and permissions:** Add tenant-scoped RBAC with default-deny and least-privilege server checks on every protected operation, including role assignment. Test allowed and denied operations, missing roles, cross-tenant access and escalation.
- [ ] **Admin UI:** Build accessible tenant and role management on the authenticated API, with loading, error and denied states. Test key flows and direct API denial; UI hiding is not authorization.
- [ ] **Audit logging:** Record security actions and denial with tenant/actor context, timestamps and outcomes. Restrict access, redact secrets, test success and denial, and document retention and failure behavior without claiming tamper-proof storage.
- [ ] **MFA:** Use a maintained library for enrollment, verification, recovery and revocation; protect recovery material and require reauthentication for changes. Test invalid and replayed codes, recovery, rate limits and tenant denial.
- [ ] **Integrations:** Decide whether Google sign-in or other identity protocols belong in scope. Specify the flows and use established standards and libraries; prepare local tests before requesting any credential, grant or service connection.
- [ ] **Release readiness:** Extend CI with migration tests and dependency maintenance. Review isolation, authorization, secrets, backup/restore, monitoring and incident response. Record limitations and obtain independent security review before real users.
- [ ] **Deployment:** After earlier increments are reviewed, prepare a zero-spend plan covering provider limits, HTTPS, secret storage, migrations, backups, monitoring and rollback. Recheck terms for GitHub Pages, Cloud Run and Neon before deployment.

## Done for each increment

Acceptance criteria and focused tests, including failure and denial cases, pass. Review security-sensitive behavior, document assumptions and residual risks, update setup and environment examples, and keep each change small and free of real secrets.
