# Ordered build prompts

Use one increment per reviewable pull request. Preserve the zero-spend
constraint; do not deploy, connect external services, use real credentials,
or change permissions or billing without explicit approval. Use local or
ephemeral test dependencies and never commit secrets. Update documentation and
run focused tests for each increment. The database foundation is implemented. The [IAM API](ADMIN.md) enforces operator sessions, RBAC and attribute policies. Interactive login and deployment remain pending.

## 1. Data model and tenant isolation (implemented at the database layer)

**Prompt:** Add a minimal PostgreSQL/Prisma schema and migrations for tenants
and tenant-owned users, with a small data-access layer. Enforce tenant scope
server-side and in the database design; never trust a client-supplied tenant ID
as authorization. Document local setup and isolation assumptions.

**Acceptance:** Migrations apply from an empty local database; tests cover
same-tenant access, cross-tenant read/write denial, and missing tenant context.
No authentication or production-readiness claims are introduced.

## 2. Authentication and sessions

**Prompt:** Add authentication and server-side sessions using established,
maintained libraries, with a documented tenant-binding and account lifecycle.
Use secure password handling, session rotation and revocation, secure cookie
settings appropriate to the environment, CSRF defenses, and rate limiting.

**Acceptance:** Tests cover invalid credentials, session creation, expiration,
logout/revocation, CSRF, tenant boundaries and secure cookie configuration.
No secrets or real credentials are committed; document local-only configuration
and residual risks.

## 3. RBAC (implemented for administrative and scoped resource operations)

**Prompt:** Add tenant-scoped roles and permissions with server-side,
default-deny authorization and least-privilege defaults. Protect every new
resource operation, including role assignment, against privilege escalation.

**Acceptance:** Tests cover allowed and denied operations, missing roles,
cross-tenant access and escalation attempts. Document permission semantics.

## 4. Admin UI

**Prompt:** Add a minimal administration UI for the implemented tenant and
RBAC operations. Use the real authenticated API, accessible forms and clear
loading, error and authorization-denied states; do not treat UI hiding as
authorization.

**Acceptance:** Frontend tests cover key flows and denied/error states; API
tests prove unauthorized operations remain denied when called directly.
Avoid exposing secrets or sensitive data in the UI.

## 5. Audit logging

**Prompt:** Record security-relevant actions and authorization failures with
tenant and actor context, timestamps and outcomes. Restrict access to logs and
avoid recording credentials, tokens or unnecessary personal data.

**Acceptance:** Tests cover successful and denied actions, tenant-scoped log
access and secret redaction. Document retention and failure behavior without
claiming tamper-proof storage.

## 6. MFA

**Prompt:** Add an established-library MFA mechanism with secure enrollment,
verification, recovery and revocation flows. Require appropriate reauthentication
for changes and protect secrets and recovery material.

**Acceptance:** Tests cover enrollment, invalid and replayed codes, recovery,
revocation, rate limits and cross-tenant denial. Document limitations and
never log or commit MFA secrets.

## 7. Deployment

**Prompt:** Propose a zero-spend deployment and extend the existing CI configuration only after
the preceding features are reviewed. Verify current provider limits and costs,
document secret handling, HTTPS, migrations, backups, monitoring and rollback;
do not deploy or provision services without explicit approval.

**Acceptance:** Build and test automation runs without real credentials;
deployment configuration is reviewed for least privilege, secure settings and
tenant isolation. Document free-tier limitations, operational risks and a
local verification path; make no unsupported production-security claims.
