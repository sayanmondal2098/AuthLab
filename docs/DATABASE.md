# PostgreSQL architecture and operations

See the [Mermaid diagrams](ERD.md), [Prisma schema](../database/schema.prisma),
[versioned SQL](../database/migrations) and [Neon initialization guide](NEON.md).

## Local workflow

Use Node 24, npm and Docker Compose v2 from the repository root.

```sh
npm ci
npm run db:validate
npm run compose -- up --build --wait
npm run test:db
npm run db:seed
npm run test:integration
npm run compose -- down
```

Compose runs the migration job after PostgreSQL is healthy and before the API
starts. The API gets a separate login. Rebuild after changing migration,
seed or test files because the job runs code copied into the image. The named
volume persists across restarts. Do not delete it to repair a failed migration.

The test command creates a randomly named local database and restricted login,
applies migrations twice, checks Prisma drift, runs the seed twice, exercises
the runtime role, and drops only its own test database and role. No cloud URL
is accepted. The optional seed command writes to the **local development**
database as its owner. Use a dedicated demo volume. It adds two tenants,
each with an Alex Example identity, a Readers group, and independent notes
and tasks applications. Avoid reusing these fixture names for other data.
No login credentials or usable tokens are seeded.

## Isolation model

- Each tenant has independent users with canonical lower-case email addresses.
  The same email can appear in another tenant. Each user has at most one
  membership and profile. A suspended membership retains its links. Application
  code must check suspension, expiration and revocation before granting access.
- The tenant UUID is the immutable issuer identifier. A database trigger
  prevents updates to it, including for tenants with no dependent records.
  The externally configured issuer base is part of the external identity and
  must not be changed without an identity migration.
- Groups are tenant-wide. Permissions, roles, direct and temporary membership
  grants, group grants, service-account grants, hierarchy edges and policies
  belong to one application. Composite references carry tenantId and, for
  application-owned targets, applicationId. A grant cannot link accounts or
  roles from other scopes. Each parent rank must exceed the child rank.
  Composite keys pin both ranks to the roles. Remove affected edges before
  changing rank, then recreate the valid edges in one transaction.
- OAuth public IDs are application-local. Protocol routing must establish
  tenant and application from a trusted registration before lookup. Redirect
  shape checks alone cannot validate a callback. Require exact registered URI
  matching and protocol validation in the future protocol layer. SAML metadata
  locations and policy JSON also need validation before use.
- All 31 domain tables use forced PostgreSQL row-level security (RLS). The
  [runtime grants](../database/runtime.sql) exclude migration tracking, log
  updates/deletes, tenant provisioning and retention maintenance. The API
  should use a plain login with no privileged role memberships. See
  [PostgreSQL row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html).

| Transaction context | Visibility and writes |
| --- | --- |
| No tenant | No domain rows. Inserts fail. |
| Tenant only | Tenant identities, memberships, groups and authentication material. No application rows. |
| Tenant and application | Only that application's resources. Tenant, users, profiles, memberships and groups are readable within the tenant. No credential, recovery or MFA access. |

Call `store.scoped` with IDs established by trusted backend logic. Use the
provided transaction client for every operation, including audit writes.
The [scope helper](../backend/src/platform/scope.ts) binds both settings using
transaction-local set_config, rejects superusers and BYPASSRLS, and clears
context on commit or rollback. For example, after authorization:

```ts
await store.scoped({ tenantId, applicationId }, async tx => {
  await tx.userRole.create({ data: { tenantId, applicationId, membershipId, roleId } });
  await tx.auditLog.create({
    data: { tenantId, applicationId, actorId, action: "role.assigned", targetId: membershipId, outcome: "ok" },
  });
});
```

The actor is a membership ID. The database enforces scope consistency. The [IAM modules](ADMIN.md)
validate the session, evaluate policies and authorize the action before writes. The runtime can set context itself. Keep arbitrary
SQL, database credentials and unverified context out of client hands. Do not
expose raw constraint errors. The public probes do not use identity tables.

## Secret material

Use [hashPassword](../backend/src/platform/secrets.ts) for password changes.
It uses Argon2id with a fresh 16-byte salt, 64 MiB memory, three iterations,
one lane and a 32-byte result. Existing scrypt hashes remain stored unchanged;
there is currently no interactive login or automatic migration of those hashes.
The administrative reset limits concurrent hashes to one per process. See the
[OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
Only one active password hash is allowed per user. Revoke the old credential
and insert its replacement atomically. The format check cannot establish that
a caller actually hashed its input.

Use issueOpaqueSecret for high-entropy client secrets, sessions, refresh tokens
and recovery codes. Return the value once and persist only its 32-byte digest.
Never substitute a short numeric code. Consume recovery codes with a conditional
update requiring usedAt to be null. Keep TOTP secrets in an external vault
and private signing keys in a key manager. Store only vault: and kms: references
or WebAuthn public bytes. No secret store or protocol service is provisioned.

## Retention

Tenant settings loginRetentionDays, auditRetentionDays and eventRetentionDays
default to 30, 365 and 90 days. Valid values are 1 through 3650. A maintenance
operator can set them per tenant. Run the following in a dedicated owner
session using psql variables set to the intended UUIDs. Review legal holds,
backups and the affected scope before committing.

```sql
BEGIN;
SELECT * FROM public.authlab_prune(:'tenant_id'::uuid, :'application_id'::uuid);
ROLLBACK;
```

This rehearsal performs deletes and rolls them back. For an approved cleanup,
repeat with COMMIT. The invoker-rights function returns counts for expired
login attempts, audit rows and events. It processes one application in one
transaction. Run it externally at the desired cadence. No scheduler runs in
Cloud Run. Expiration timestamps on grants and tokens are separate from log
retention. A purge policy for expired authentication records is still pending.

## Migration and recovery procedure

1. Regenerate the client with `npm run generate` after schema changes. Create
   new migrations against a disposable development database with an isolated
   shadow database using `npx prisma migrate dev --create-only --config database/prisma.config.ts`.
   Set AUTHLAB_MIGRATION_URL explicitly for that local session. Review the SQL,
   especially locks, data conversions, new table policies, indexes and grants.
2. Commit each versioned migration and the matching schema. Never change an
   applied file. RLS, triggers, checks, the active-password index and retention
   function require SQL review beyond Prisma drift detection. Never use db push
   as a replacement for these migrations.
3. Test from empty and rehearse upgrades on a disposable copy. Record the prior
   release, migration status and a verified recovery point before deployment.
   Use a single operator and `npm run db:deploy`, then `npm run db:status`.
   Apply reviewed grants separately. Never run migrations on API startup.
4. Each migration has its own transaction. If one fails, stop rollout and check
   the actual catalog, logs and _prisma_migrations. Previous versions may
   already be committed. Only after verifying a failed version has no remaining
   effects, use `npx prisma migrate resolve --rolled-back VERSION --config database/prisma.config.ts`
   and retry a reviewed fix. Resolve changes bookkeeping only.
5. For a successful but incompatible migration, roll back application code only
   if compatible. Prefer a corrective forward migration. Otherwise restore
   the verified backup into an isolated target, reconcile writes, compare
   counts and constraints, test RLS and review cutover before redirecting
   traffic. Preserve the original for investigation. Never reset a shared
   database, drop security policies to unblock startup or edit migration history.

See [Prisma migration recovery](https://www.prisma.io/docs/orm/prisma-migrate/workflows/patching-and-hotfixing).
