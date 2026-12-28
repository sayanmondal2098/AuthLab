# Initialize an isolated Neon database

This is a manual runbook. The primary database must remain unchanged without
explicit approval. Neither the API, tests nor CI deploy to Neon. Do not use
a saved production URL for these steps.

For an already-created, empty development database, the optional
[startup scripts](ADMIN.md#using-the-neon-startup-scripts) automate migration,
runtime-role creation, operator provisioning and local startup after explicit
confirmation. They do not create a Neon project, branch or database, and
they refuse to modify a nonempty public schema. The instructions below are
the manual alternative.

## 1. Check the local release

Run `npm ci`, `npm run db:validate`, `npm test`, `npm run build`,
`npm run compose -- up --build --wait`, `npm run test:db` and
`npm run test:integration`. Review the [migrations](../database/migrations)
and [recovery plan](DATABASE.md#migration-and-recovery-procedure).
Keep the exact tested commit for the cloud run.

## 2. Select a non-primary target

1. In Neon, check plan limits and cost first. Use an approved, isolated
   development project or non-primary development branch. Stop if a paid
   resource would be needed. Branches may inherit sensitive data and roles.
   Prefer a schema-only development branch when branching from real data.
   See [Neon branches](https://neon.com/docs/manage/branches).
2. On that branch create a separate empty database named `authlab_dev`.
   Choose the migration owner. Confirm the branch name, endpoint hostname,
   database and owner independently in the console. Never reuse a production
   endpoint. See [Neon databases](https://neon.com/docs/manage/databases).
3. Open **Connect**. Select that branch, database and owner and disable pooling
   for migrations. Keep TLS enabled. Use the direct URL only in a private
   terminal session. Do not put it in Git, shell history or screenshots.
   See [Neon connections](https://neon.com/docs/connect/connect-from-any-app).

## 3. Apply and verify

From the repository root use PowerShell 7. The first prompt takes the bare
direct hostname from the approved development branch. The second takes the
full owner URL with the password masked. This example checks the chosen
hostname and database. Only the operator can verify branch ownership.

```powershell
$expectedHost = Read-Host "Approved development endpoint hostname"
try {
  $env:AUTHLAB_MIGRATION_URL = Read-Host "Direct development URL" -MaskInput
  $target = [uri]$env:AUTHLAB_MIGRATION_URL
  if ($target.Host -ne $expectedHost -or $target.Host -match '-pooler\.' -or
      $target.AbsolutePath -ne '/authlab_dev' -or
      $target.Query -notmatch '[?&]sslmode=(require|verify-full)(&|$)') {
    throw "Check the development endpoint, database and TLS settings"
  }
  npm run db:deploy
  if ($LASTEXITCODE -ne 0) { throw "Stop and review migration state" }
  npm run db:status
  if ($LASTEXITCODE -ne 0) { throw "Migration verification failed" }
} finally {
  Remove-Item Env:AUTHLAB_MIGRATION_URL -ErrorAction SilentlyContinue
  Remove-Variable target -ErrorAction SilentlyContinue
}
```

Expect every migration in the repository to be applied and no pending work. No seed runs.
Never run migrate dev, db push, reset or local seed commands against Neon.

## 4. Separate runtime privileges

Use a direct psql connection as the development owner with TLS and an
interactive password prompt. Fill in the verified hostname and owner when
prompted. Run from the repository root.

```powershell
$owner = Read-Host "Development migration owner"
$env:PGSSLMODE = "verify-full"
psql -X -W -h $expectedHost -U $owner -d authlab_dev
```

In psql confirm the database and owner with `\conninfo` before continuing.
Check that the proposed runtime role is absent. Roles are shared across
databases on the branch. If it exists, stop and review memberships and
privileges with the owner. Do not change an inherited role.

```sql
SELECT current_database(), current_user;
SELECT rolname FROM pg_roles WHERE rolname = 'authlab_runtime';
SELECT migration_name, finished_at FROM "_prisma_migrations" ORDER BY migration_name;
```

On a fresh development branch create a basic SQL login. Use a unique generated
password with the interactive psql password command. Save it in the runtime
secret store. [Neon role privileges](https://neon.com/docs/manage/roles)
differ depending on how the role is created.

```text
\set ON_ERROR_STOP on
CREATE ROLE authlab_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
\password authlab_runtime
\i database/runtime.sql
```

Check the following as owner. Expect 31 protected tables and false for both
privilege flags. The app role must have no privileged memberships.

```sql
SELECT count(*) FROM pg_class
WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
  AND relrowsecurity AND relforcerowsecurity;
SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'authlab_runtime';
SELECT roleid::regrole FROM pg_auth_members WHERE member = 'authlab_runtime'::regrole;
```

Reconnect as authlab_runtime to verify an unscoped SELECT on "User" returns
zero rows and that the login cannot modify audit records. Use the pooled
runtime URL for the backend DATABASE_URL only. Keep the owner URL out of the
API. A 200 response from /api/ready confirms connectivity only.

## 5. Before any primary rollout

Stop here. Review the target, grants, backups, tested restore path, migration
locks and expected cost. Obtain explicit primary approval before any write.
There is no automatic promotion from development to primary.
