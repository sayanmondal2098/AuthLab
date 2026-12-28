# Identity management and authorization

AuthLab exposes a JSON administrative API. All 39 operations require a bearer
session, a live membership, a matching operator duty and a direct system role
grant in the selected application. The [OpenAPI contract](../packages/openapi.yaml)
lists methods, request bodies and responses. Run `npm run openapi` after changing
route metadata or validation. The two public probes remain anonymous.

## Manage groups and access

For an isolated demo, run `npm run dev:demo` and use the ACCESS credentials
in the temporary file.

### Use your existing platform admin

On an approved saved development database, run
`npm run db:operator:access -- grant`. Supply the dedicated provisioning URL
through the hidden prompt or `AUTHLAB_OPERATOR_URL` and confirm the saved
IDENTITY email. Restart the console with `npm run dev:saved` and sign in
with your existing password. You can now open Users and Groups in one session.

Use `npm run db:operator:access -- revoke` to remove the additional grant.
Each change invalidates the operator's platform sessions and records an audit
entry. Repeating the same command leaves existing sessions intact. The API
checks both direct system grants and applicable policies on ACCESS requests.
Other applications and REVIEW require separate authorization.

### Create a separate operator

Run `npm run db:operator:add` in an interactive terminal. This writes to the
saved database. Use only an approved target and a dedicated provisioning
login via `AUTHLAB_OPERATOR_URL` or the hidden prompt. The command checks
the same host, database and existing platform, requires a new operator email
and password and creates the account, grant and audit entry atomically.
It never upgrades an ordinary account. Sign in through `npm run dev:saved`
with the new operator email. Existing IDENTITY accounts retain their duties.

The command checks each email in the saved tenant before asking for a password.
For ACCESS, entering the saved IDENTITY email shows whether to sign in or run
the grant command and exits without changing credentials.
For other registered emails, enter another address or press Enter on
an empty line to cancel. For example, if your mail provider supports aliases,
you can use `name+access@example.com` for a separate personal lab account.
Use a distinct password. For independent oversight, use separate operators
with independently controlled mailboxes.

1. Sign in as platform ACCESS. Open **Groups**, create a group and select
   **Use record**. Add or remove ordinary members by display name or ID.
   The platform-only `GET /group-candidates` returns IDs, display labels
   and active status. Unavailable users can be removed but cannot be added.
2. Create a permission in **Permissions**, then a custom role in **Roles**.
   Link the permission to that role. In **Groups**, assign the role to the
   group. For a different application, sign in with that application's
   ACCESS grant and use **Roles** with the tenant group ID. Role grants
   are scoped to the selected application.
3. Use **Roles** for direct grants, inheritance and temporary grants.
   Temporary times use the browser's time zone and are submitted as UTC.
   Use **Policies** to enable or disable a policy. Only unused custom
   permissions can be deleted. Remove memberships and role links before
   deleting a group.
4. Sign in as REVIEW and open **Permission review**. Supply the ordinary
   user ID to calculate effective permissions or simulate a decision with
   resource, action and optional attributes.

## Scope and duties

Use the following base path with UUIDs.

```text
/api/admin/tenants/{tenantId}/applications/{applicationId}
```

Each tenant can have one platform application. Its roles govern platform
resources within that tenant. Ordinary applications each have independent
roles, memberships in those roles, policies and permissions. Platform roles
do not implicitly grant access to application data. A role with the same
name in another application has no effect. Groups and users are tenant-wide.

| Operator duty | Required system permission | Authority |
| --- | --- | --- |
| IDENTITY | iam.identity | Manage ordinary users, profiles, status and credentials in the platform. Inspect and revoke sessions only in the authenticated scope. |
| ACCESS | iam.access | Manage groups and members in the platform. Manage custom roles, grants, permissions and policies in the authenticated scope. |
| REVIEW | iam.review | Read effective permissions and simulate decisions in the authenticated scope. |

Operators have one primary duty. Only platform IDENTITY can also hold ACCESS.
Keep REVIEW independent. Provision operators offline
and give different people responsibility for incompatible duties. APIs cannot
convert a normal user into an operator, change system roles, assign reserved
permissions or reset operator passwords. An operator cannot acquire custom
permissions through the ordinary user or group APIs. Protect the privileged
provisioning connection independently from the API.

## Using the Neon startup scripts

For an existing **isolated development** Neon database, use
`bash start-neon.sh` or `./start-neon.ps1` in PowerShell 7. Both require
Node.js 24 and npm. Create a root `.env` file with `DATABASE_URL` set to the
Neon owner connection string. This file is Git-ignored but contains a
privileged password; restrict access to your account and never share it.
The connection must use TLS, target that database, and have permission to
apply migrations, create a login role and grant the privileges in
`database/runtime.sql`. Neon roles are shared across the branch; make sure
these changes are approved. The scripts do not create or select a Neon
project, branch, database or paid resource.

The scripts accept a pooled or direct Neon URL and use the corresponding
direct endpoint. They use verified TLS and opportunistic channel binding.
The PostgreSQL driver cannot enforce `channel_binding=require`, so the scripts
replace it with `prefer`; do not use them if channel binding must be mandatory.
Only `sslmode` and `channel_binding` URL query options are supported.

The first run lets you choose an AuthLab administrator email and password.
Passwords must be 15 to 256 characters; any characters are allowed (there are
no uppercase, number or symbol requirements). Do not enter your Neon database
credentials. Passwords are hidden while typing; press Enter and repeat it to
confirm. Keep the AuthLab credentials for subsequent starts and browser
sign-in.

Choose option 1 when the public schema is empty. Choose option 2 to preserve
existing tables and data while adding AuthLab objects to `public`; this does
not import existing data into AuthLab. Back up first. Before migrations, the
script refuses name conflicts with AuthLab tables, types, functions, indexes,
or migration history. It applies AuthLab's initial migration and records it as
the baseline before applying remaining migrations. Then it asks for explicit
approval: type `YES` only for
an isolated development database that is safe to modify and when you approve
schema changes and creating a restricted login role. `NO` or Enter cancels.
It creates a uniquely named restricted runtime role, verifies runtime role
flags and an unscoped RLS query, creates a tenant and platform application, and
sets an IDENTITY operator password.

Choose option 3 only to reconnect after AuthLab was already initialized but its
local `backend/.authlab-remote/config.json` was lost. It verifies the migration
history and an existing operator account, creates a new restricted runtime
role, and saves a new private local config; it does not run migrations or
change existing tenant, user, or application data. Verification performs a
normal sign-in and sign-out, so it records authentication-attempt and audit
events. Enter the tenant and platform application UUIDs printed by the original
setup. If you no longer have them, the launcher prints queries for the Neon SQL
Editor to retrieve them.
It prints the UUIDs needed to sign in and starts the frontend and backend.
Only the runtime connection and non-secret sign-in identifiers are saved in
`backend/.authlab-remote/config.json`. On Unix the directory and file are
restricted to the current user; on Windows the script restricts and checks
their ACLs. The file remains a secret even though Git ignores it. The owner
URL and administrator password are not written to that configuration file;
the owner URL remains in `.env`.

Later runs check that `.env` still targets the saved database and prompt for an
administrator email and hidden password. They verify the credentials against
the saved tenant and application before starting with the restricted connection,
without creating another operator or applying migrations. The temporary
verification session is immediately revoked. Sign in through the browser. For a
different database, first stop the app and preserve or securely remove the
specific saved configuration, then run setup again. The public schema is never
reset or cleared; option 2 adds AuthLab objects when no names conflict. If
initialization fails after migrations or role
creation, the database may be partially initialized; inspect its migration
state and the named role before deciding how to recover. The scripts do not
automatically roll back remote changes.

IDENTITY covers users, profiles and sessions. For group and role management,
use the platform ACCESS grant or a separate ACCESS operator as described above.
Remote
databases, roles, saved credentials and the experimental auth implementation
still need independent security review; do not use this build for real services.

## Sign in to the local console

The local console accepts a provisioned operator's email and password together
with the tenant and application UUIDs. The operator must have a live membership
and the matching `iam.identity`, `iam.access` or `iam.review` system grant in
that application. Sessions expire after 15 minutes, remain only in browser
memory, and can be revoked with **Sign out**. Refreshing the page requires
signing in again. The browser does not store the password or session token in
local storage.

The Users, Groups, Roles, Permissions, Policies and Sessions pages provide
guided forms for the implemented administrative operations. Use **Use record**
to copy a listed resource ID into the current task. The **API playground**
remains available for advanced requests. The server enforces operator duty,
tenant and application scope on every request; hiding an operation in the
console is not an authorization boundary. Tenant provisioning remains an
offline operator task. The **Neon setup guide** in the shared web console
explains the empty-database, additive and recovery launcher choices and the
password policy. It never collects Neon owner credentials; enter those only in
the local launcher flow.

For the local Compose database, start the stack and list the seeded tenant and
application IDs:

```sh
npm run compose -- up --build --wait
npm run db:ids
```

Create a platform operator using PowerShell 7.1 or newer. The password is read
masked and piped as JSON on stdin; it is not a command-line argument. Replace
the tenant UUID with one from `db:ids`. Create the platform UUID once per
tenant and reuse it for every operator in that tenant; each operator gets a
new user UUID.

```powershell
$tenant = Read-Host "Tenant UUID"
$platform = Read-Host "Existing platform UUID (leave blank to create one)"
if ([string]::IsNullOrWhiteSpace($platform)) { $platform = [guid]::NewGuid().ToString() }
Write-Host "Reuse this platform UUID for other operators in the tenant: $platform"
$operator = [guid]::NewGuid().ToString()
$email = Read-Host "Operator email"
$password = Read-Host "Operator password" -MaskInput
try {
  ConvertTo-Json -Compress -InputObject @($email, $password) |
    npm run db:operator -- $tenant $platform IDENTITY $operator platform
} finally {
  Remove-Variable password -ErrorAction SilentlyContinue
}
```

Open <http://127.0.0.1:5173/>, select **Users**, and sign in with the tenant
and platform UUIDs, email and password. `db:operator` supports the
`IDENTITY`, `ACCESS` and `REVIEW` duties; provision a separate operator for
each incompatible duty. Use `npm run db:scope -- <tenant> <application>
<duty> <operator>` to grant an existing operator a role in a seeded application
before signing in to that application. These local commands use the isolated
Compose database owner and never print session tokens. They do not provision
operators in production.

The operator-only provisioning module also supports setting an existing
operator's email and Argon2id password through a privileged, tenant-scoped
transaction. It revokes earlier credentials and invalidates existing sessions.
Its `credentials` CLI accepts the tenant, platform application and operator
IDs as arguments, and an `[email, password]` JSON array through standard
input; never put the password in arguments, logs or version control. This
privileged procedure remains separate from local console bootstrap.

## Obtain a short-lived operator session

Apply the [database migrations](DATABASE.md) first. Use a dedicated isolated
development database, a pre-existing tenant and a privileged operator-only
connection. Never pass a database URL on the command line. Use a separate
restricted API connection as described in [database operations](DATABASE.md).
The CLI never loads the root environment file.

Pick a new UUID for the platform once and keep it for this tenant. For a
regular application, use its existing ID and the final argument
`application`. For each operator, pick a fresh user UUID and retain it for
later issuance. Reuse requires the same tenant and duty. The script writes
an audit record and a 15-minute opaque session. It refuses direct terminal
output. Capture the token in memory and never print or commit it.

Example for an isolated local database in PowerShell 7.1 or newer:

```powershell
$tenant = Read-Host "Existing tenant UUID"
$platform = Read-Host "Platform UUID"
$operator = Read-Host "Identity operator UUID"
try {
  $env:AUTHLAB_OPERATOR_URL = Read-Host "Isolated operator connection" -MaskInput
  $token = node --import tsx database/operator.ts $tenant $platform IDENTITY $operator platform
  if ($LASTEXITCODE -ne 0) { throw "Session issuance failed" }
} finally {
  Remove-Item Env:AUTHLAB_OPERATOR_URL -ErrorAction SilentlyContinue
}
$base = "http://127.0.0.1:3001/api/admin/tenants/$tenant/applications/$platform"
try {
  Invoke-RestMethod -Uri "$base/users" -Headers @{ Authorization = "Bearer $token" }
} finally {
  Remove-Variable token -ErrorAction SilentlyContinue
}
```

This example assumes a host-accessible development database. Compose keeps
PostgreSQL on its private network. The automated integration suite provisions
its own transient actors inside the test runner. For non-loopback deployments
require TLS. The token is accepted only in the Authorization header. To
invalidate operator access early, a trusted database operator can revoke the
session or suspend the membership. Operator issuance is separate from
interactive end-user sign-in, which remains unimplemented.

## Administrative operations

Bodies are strict JSON objects up to 16 KiB. Success returns HTTP 200 with
a data property. Errors contain an error code and request ID. Invalid or
expired sessions return 401. Wrong duties and protected targets return 403.
Scoped lookups can return 404. Duplicate keys, dependencies and invalid role
ordering return 409. Only send a request body where OpenAPI specifies one.

| Operation | Route relative to the base |
| --- | --- |
| List, create, read, change email or activate/deactivate | GET or POST /users, GET or PATCH /users/{userId} |
| Set display name and optional locale | PUT /users/{userId}/profile |
| Replace password | POST /users/{userId}/reset-password |
| List or revoke active sessions | GET or DELETE /users/{userId}/sessions, DELETE /users/{userId}/sessions/{sessionId} |
| Create, list, rename or delete a group | POST or GET /groups, PATCH or DELETE /groups/{groupId} |
| Add or remove a group member | PUT or DELETE /groups/{groupId}/members/{userId} |
| Create, list, update or delete roles | POST or GET /roles, PATCH or DELETE /roles/{roleId} |
| Define or list permissions | POST or GET /permissions |
| Link permissions or inherited roles | PUT or DELETE /roles/{roleId}/permissions/{permissionId} or /roles/{roleId}/children/{childId} |
| Grant or remove a role | PUT or DELETE /users/{userId}/roles/{roleId} or /groups/{groupId}/roles/{roleId} |
| Grant or revoke a timed role | POST /users/{userId}/temporary-roles, DELETE /users/{userId}/temporary-roles/{assignmentId} |
| Create, list or delete application policies | POST or GET /policies, DELETE /policies/{policyId} |
| Inspect or simulate | GET /users/{userId}/effective-permissions, POST /simulate |

Create a user with an email and optional profile. Creation adds a tenant
membership. PATCH accepts email and/or active. A password reset accepts
a password of 15 to 256 characters, replaces the active credential with an Argon2id hash
and increments the user's session version. Email updates and deactivation
also advance that version across applications. Reactivation never restores
old sessions. Password resets run one hash per process at a time. Under
contention retry a 429 later. Session listings omit digests. A session ID
can be revoked only under its actual user and application.

## Permission decisions

1. Register a resource and action, for example invoice and read. Bind the
   resulting invoice.read permission to a role. The iam namespace is reserved.
2. Grant roles to users or tenant groups. Temporary grants use UTC ISO
   timestamps with an inclusive start and exclusive expiry. Revoked and
   inactive grants do not contribute. A parent inherits its children's
   permissions transitively. Assign the parent a higher numeric rank first.
   Database constraints reject cycles even under concurrent changes.
3. Set the same conflictSet on mutually exclusive roles. A direct grant
   causing a conflict is rejected. Timed grants are checked at their start.
   Later overlaps, inherited conflicts and group changes deny all custom
   permissions at evaluation time until resolved. Remove assignments and
   hierarchy edges before deleting roles. Remove members and role links
   before deleting groups.
4. A permission needs an RBAC grant. An enabled ALLOW policy further restricts
   it to matching subjects and resources. Conditions within one policy use
   AND. Multiple ALLOW rules use OR. Any matching DENY wins. Unknown fields
   and missing required attributes fail closed. Empty conditions match all.
   Application policies accept subjectId, groupId, locale, resourceId,
   classification and owner. System permission policies are operator-managed.
5. Use the internal [requirePermission guard](../backend/src/iam/security.ts)
   inside the scoped transaction that performs an application operation.
   Derive resource attributes from trusted backend state. The guard validates
   the session and returns its membership ID or throws. Never use a simulated
   decision, caller-supplied resource owner or client visibility as authority.

For example, the REVIEW operator can send a hypothetical decision to
POST /simulate with this shape. Replace both illustrative UUIDs with real
development IDs. The subject comes from the database. The owner and
classification are hypothetical. This endpoint changes no grants.

```json
{
  "userId": "c72110d5-cc3d-4103-b946-91c7a3b14c90",
  "resource": "invoice",
  "action": "read",
  "attributes": {
    "ownerId": "c72110d5-cc3d-4103-b946-91c7a3b14c90",
    "classification": "internal"
  }
}
```

Effective-permissions queries omit resource attributes, so a conditional
permission requiring them fails closed. Simulation returns allowed and
conflict. Both use the same engine as application enforcement.

## Verification and limits

Run npm test, npm run build, and the [isolated PostgreSQL suite](DATABASE.md).
The [HTTP tests](../tests/iam.mjs) exercise direct API calls using separate
actors. Successful mutations and audit writes share one transaction.
Tenant-scoped advisory locks serialize authorization with administrative
changes. This favors correctness at low volume. Large role graphs, unpaginated
lists, lock contention, login throttling, recovery workflows, denial auditing,
MFA and independent security review need work before production use.
