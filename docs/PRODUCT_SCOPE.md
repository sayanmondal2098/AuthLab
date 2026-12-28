# Product scope and threat model

## Purpose and release boundary

AuthLab is a self-hostable identity and access management research project for
personal applications. The current release is a local development foundation:
it demonstrates tenant-scoped identity data, operator administration,
role-based and attribute-based authorization, and an experimental OIDC subset.
It is not approved to protect real users, production systems, or sensitive
data. A working Neon connection or successful local test does not change that
boundary.

The first usable local release is intended to let an operator manage ordinary
users and access within pre-provisioned tenants and applications, assign
least-privilege access, and exercise supported identity flows against synthetic
or explicitly isolated development data. It must remain possible to run and
test without an external identity provider, paid service, or real user data.

Release scope is limited to:

- A modular Express API, React operator console, PostgreSQL, and versioned
  migrations, runnable locally with Compose.
- Tenant- and application-scoped identities, groups, roles, permissions,
  policies, administrative sessions, and audit records.
- Operator sign-in and the three separate IDENTITY, ACCESS, and REVIEW duties.
- The implemented OIDC authorization-code/PKCE subset for configured tenants,
  subject to its documented lack of conformance testing.
- Local and isolated-development workflows, synthetic fixtures, and automated
  unit, database, and HTTP tests.

The following are not first-release guarantees: production readiness, high
availability, formal OIDC conformance, regulatory compliance, protection from a
compromised host or database owner, SAML, external social sign-in, MFA,
passkeys, self-service registration or password recovery, email verification,
and managed hosting. Deployment remains a separate reviewed decision; do not
provision services, use production credentials, incur spend, or change
permissions without explicit approval.

## Tenant and account lifecycle

- A tenant is created by a trusted setup or operator procedure, not by an
  unauthenticated public endpoint. Its UUID is the immutable identity issuer
  component. Changing issuer configuration or migrating tenant identity is an
  explicit identity change.
- Users are created inside one tenant by an authorized IDENTITY operator.
  Email is canonicalized and unique within that tenant; the same email in
  another tenant is a different account. Email is not a cross-tenant identity
  key.
- An IDENTITY operator can update a user's email, disable or reactivate the
  user, update the profile, reset the password, and list or revoke sessions.
  Email changes, disabling, and password resets advance the session version
  so existing sessions cease to authorize. Password reset revokes the prior
  credential and requires 15–256 characters.
- Users and memberships are not hard-deleted through the current operator API.
  Foreign-key restrictions preserve referenced records. Suspended membership
  state is checked by authentication and authorization; lifecycle management
  for that state is not exposed as a complete user-facing workflow.
- Operators are separate privileged accounts, provisioned through a trusted
  offline procedure. Platform IDENTITY operators may also receive ACCESS.
  REVIEW remains separate. Ordinary user and group APIs cannot
  promote an account to operator or grant reserved system permissions.
- Application membership, roles, grants, and policies are scoped to their
  tenant and application. A platform application is a separate control-plane
  scope; its privileges do not implicitly grant access to ordinary
  application data.

## Actors and trust boundaries

| Actor or component | Trust boundary and required invariant |
| --- | --- |
| Browser and SDK | Untrusted. Client-supplied tenant, application, subject, role, and resource identifiers never establish authority. |
| Ordinary user | Authenticated only for the tenant and application established by a registered protocol flow; receives no administrative authority by default. |
| IDENTITY, ACCESS, REVIEW operator | Separate privileged identities. Every operation requires a live session, matching duty, direct system grant, and requested application scope. |
| Express API | Authorization and input-validation boundary. Derive scope from verified server-side state, default deny, and keep credentials, raw database errors, and tokens out of logs and responses. |
| PostgreSQL runtime role | Restricted data-plane boundary. Forced row-level security and transaction-local tenant/application context limit access; it must not own schemas, bypass RLS, or apply migrations. |
| Migration/operator connection | Highly privileged control-plane secret. Use only for reviewed local or explicitly approved isolated setup/migrations; never expose it to the API or browser. |
| Build, CI, and dependencies | Supply-chain boundary. Lock dependencies, run tests and builds, inspect security-sensitive changes, and do not treat CI success as a security certification. |
| Hosting and external identity services | Outside the local first-release trust boundary. No deployment, external grant, billing change, or production connection is authorized by this document. |

## Threats, controls, and residual risks

| Threat | Current or required mitigation | Residual risk / release blocker |
| --- | --- | --- |
| Cross-tenant or cross-application data access | Composite foreign keys, forced RLS, scoped transactions, verified operator scope, and denial tests. | Application code can still misuse a privileged connection or incorrectly derive scope; continue negative integration testing and independent review. |
| Privilege escalation through role or policy APIs | Separate operator duties, default-deny permission checks, reserved system grants, and server-side validation. | Authorization semantics are complex; test mutation and concurrency paths and review all new protected routes. |
| Password guessing or credential theft | Argon2id for newly set operator passwords, rate-limited operator/ordinary login paths, revocation, and session-version checks. | Host compromise, weak user-selected passwords, reset-procedure compromise, and denial-of-service remain possible. |
| Stolen or replayed bearer/session token | High-entropy opaque tokens, stored digests, expiry, revocation, in-memory browser storage for console sessions, and refresh-token replay checks in the OIDC tests. | XSS or a compromised browser can use a live token; the current administrative token is not an HttpOnly cookie. |
| CSRF or browser-origin abuse | Administrative API uses explicit bearer authorization rather than ambient cookie credentials; OIDC uses state/PKCE and secure same-site cookies. | Reassess origin policy, CSRF, redirects, and cookie behavior before adding browser credential flows or changing deployment origins. |
| Database owner or host compromise | Separate owner and restricted runtime connections; verified TLS for Neon; private local configuration files. | An owner, host, or backup compromise can expose or alter the whole database. No encryption-at-rest, key custody, backup recovery, or incident-response guarantee is made here. |
| Secret leakage through logs, bundles, or errors | Avoid secret-bearing logs and frontend variables; use generic API errors and private config permissions. | Review logging, crash output, CI artifacts, environment files, and support procedures as features are added. |
| Unsafe migration or data loss | Versioned SQL, no startup migrations, conflict checks, isolated integration tests, and documented backup/restore rehearsal. | A database backup and restore has not been operationally proven for a real deployment; use disposable test data until it is. |
| Dependency or deployment compromise | Lockfile, automated build/tests, minimal runtime role, and documented zero-spend deployment constraints. | No independent security assessment or production operations process is complete. |

## Release gates

Do not describe the project as production-ready or use it to protect real
services until the remaining roadmap is reviewed and the following have been
completed: interactive authentication/session requirements, usable and
accessible administrative workflows, denied-action audit coverage, an explicit
MFA/integration decision, OIDC conformance assessment, repeatable backup/restore
and migration recovery, deployment/monitoring/incident procedures, and
independent security review. Passing the test suite verifies tested behavior
only; it does not satisfy these gates by itself.
