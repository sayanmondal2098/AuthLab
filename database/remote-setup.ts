import { randomBytes, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { z } from "zod";
import { PrismaClient } from "../backend/src/generated/client.js";
import { consoleProvider } from "../backend/src/iam/console-oidc.js";
import { signIn, signOut } from "../backend/src/iam/operator-session.js";
import { bearer, Failure } from "../backend/src/iam/security.js";
import { readConfig as readDatabaseConfig } from "../backend/src/platform/config.js";
import { createDatabase } from "../backend/src/platform/database.js";
import { addPlatformOperator, setPlatformAccess, issueOperatorSession, setOperatorCredentials } from "./operator.js";

const directory = "backend/.authlab-remote";
const file = `${directory}/config.json`;
const configSchema = z.strictObject({
  databaseUrl: z.string(),
  tenantId: z.uuid(),
  applicationId: z.uuid(),
  email: z.email().max(320),
});
const setupModes = ["empty", "preserve", "reconnect"] as const;
type SetupMode = typeof setupModes[number];
const authlabTables = [
  "Tenant", "User", "UserProfile", "TenantMembership", "Credential", "Group", "GroupMembership",
  "Application", "ServiceAccount", "Role", "Permission", "RolePermission", "UserRole", "GroupRole",
  "RoleHierarchy", "AuthorizationPolicy", "TemporaryRoleAssignment", "OAuthClient", "RedirectUri",
  "OAuthGrant", "UserConsent", "RefreshToken", "SamlProvider", "SigningKeyMetadata", "Session",
  "MfaMethod", "RecoveryCode", "LoginAttempt", "AuditLog", "SecurityEvent", "ServiceAccountRole",
  "OidcState",
];
const authlabTypes = ["PolicyEffect", "MfaKind", "Severity", "OperatorDuty"];
const authlabFunctions = ["authlab_touch", "authlab_prune", "authlab_immutable_tenant_id"];

class SetupError extends Error {}

function checkWindowsAcl(directoryOnly: boolean) {
  const path = directoryOnly ? directory : file;
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$acl = Get-Acl -LiteralPath '${path}'`,
    "$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$owner = ([System.Security.Principal.NTAccount]$acl.Owner).Translate([System.Security.Principal.SecurityIdentifier]).Value",
    "if ($owner -ne $sid) { exit 1 }",
    ...(directoryOnly ? ["if (-not $acl.AreAccessRulesProtected) { exit 1 }"] : []),
    "$allowed = @($acl.Access | Where-Object { $_.AccessControlType -eq 'Allow' })",
    "if ($allowed.Count -eq 0) { exit 1 }",
    "foreach ($rule in $allowed) { if ($rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ne $sid) { exit 1 } }",
  ].join("; ");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
    { stdio: "ignore" });
  if (result.status !== 0) throw new SetupError("The saved configuration permissions are not private.");
}

export function neonDirectUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new SetupError("Enter a valid Neon PostgreSQL URL."); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.username || !url.password ||
      !url.hostname.endsWith(".neon.tech") ||
      !url.pathname.slice(1) || url.hash ||
      [...url.searchParams.keys()].some(key => !["sslmode", "channel_binding"].includes(key)) ||
      url.searchParams.getAll("sslmode").length !== 1 ||
      url.searchParams.getAll("channel_binding").length > 1 ||
      (url.searchParams.has("channel_binding") &&
        !["require", "prefer"].includes(url.searchParams.get("channel_binding") ?? "")) ||
      !["require", "verify-full"].includes(url.searchParams.get("sslmode") ?? "")) {
    throw new SetupError("Use a Neon URL with credentials, a database name, and TLS enabled; only sslmode and channel_binding options are supported.");
  }
  url.hostname = url.hostname.replace(/^([^.]+)-pooler\./, "$1.");
  url.searchParams.set("sslmode", "verify-full");
  url.searchParams.set("channel_binding", "prefer");
  return url;
}

export function neonUrlFromEnv(content: string) {
  const value = parseEnv(content).DATABASE_URL;
  if (!value) throw new SetupError("Set DATABASE_URL in the root .env file.");
  return neonDirectUrl(value);
}

export function ensureSameDatabase(ownerUrl: URL, runtimeUrl: URL) {
  if (ownerUrl.hostname !== runtimeUrl.hostname ||
      (ownerUrl.port || "5432") !== (runtimeUrl.port || "5432") ||
      ownerUrl.pathname !== runtimeUrl.pathname) {
    throw new SetupError("DATABASE_URL targets a different database than the saved configuration. Review the saved configuration before switching databases.");
  }
}

export function runtimeConnection(ownerUrl: URL, role: string, password: string) {
  if (!/^authlab_run_[a-f0-9]{16}$/.test(role) || !/^[a-f0-9]{64}$/.test(password)) {
    throw new SetupError("Invalid generated runtime credentials.");
  }
  const url = new URL(ownerUrl.href);
  url.username = role;
  url.password = password;
  return url.href;
}

async function privateDirectory() {
  try {
    await mkdir(directory, { mode: 0o700 });
    if (process.platform === "win32") {
      const identity = spawnSync("whoami.exe", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" });
      const sid = identity.stdout?.match(/S-1-(?:\d+-)+\d+/)?.[0];
      if (identity.status !== 0 || !sid) throw new SetupError("Could not identify the Windows user.");
      const acl = spawnSync("icacls.exe", [directory, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`],
        { stdio: "ignore" });
      if (acl.status !== 0) throw new SetupError("Could not restrict the configuration directory.");
    }
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() ||
      (process.platform !== "win32" && ((info.mode & 0o077) !== 0 ||
        (typeof process.getuid === "function" && info.uid !== process.getuid())))) {
    throw new SetupError("The configuration directory must be private and owned by the current user.");
  }
  if (process.platform === "win32") checkWindowsAcl(true);
}

async function readConfig() {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() ||
        (process.platform !== "win32" && ((info.mode & 0o077) !== 0 ||
          (typeof process.getuid === "function" && info.uid !== process.getuid())))) {
      throw new SetupError("The saved configuration must be a private regular file owned by the current user.");
    }
    if (process.platform === "win32") checkWindowsAcl(false);
    const config = configSchema.parse(JSON.parse(await readFile(file, "utf8")));
    neonDirectUrl(config.databaseUrl);
    return config;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
}

async function ensureNoConflictingEnvironment() {
  if (process.env.LOCAL_DB_PASSWORD) throw new SetupError("Unset LOCAL_DB_PASSWORD before starting.");
  try {
    const env = parseEnv(await readFile("backend/.env.local", "utf8"));
    if (env.LOCAL_DB_PASSWORD) throw new SetupError("Remove LOCAL_DB_PASSWORD from backend/.env.local before starting.");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

async function emptyDatabase(client: pg.Client) {
  const result = await client.query<{ count: string }>(`
    SELECT count(*)::text AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
  `);
  if (result.rows[0]?.count !== "0") {
    throw new SetupError("The public schema is not empty. Refusing to modify an existing database.");
  }
}

async function ensureNoAuthlabConflicts(client: pg.Client) {
  const migrationDirectories = await readdir("database/migrations", { withFileTypes: true });
  const authlabIndexes = new Set<string>();
  for (const entry of migrationDirectories) {
    if (!entry.isDirectory()) continue;
    const migration = await readFile(`database/migrations/${entry.name}/migration.sql`, "utf8");
    for (const [, name] of migration.matchAll(/^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\s+ON\b/gm)) {
      authlabIndexes.add(name);
    }
  }
  const relations = await client.query<{ name: string }>(`
    SELECT c.relname AS name FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
  `, [[...authlabTables, ...authlabIndexes, "_prisma_migrations"]]);
  const types = await client.query<{ name: string }>(`
    SELECT t.typname AS name FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = ANY($1::text[])
  `, [authlabTypes]);
  const functions = await client.query<{ name: string }>(`
    SELECT p.proname AS name FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = ANY($1::text[])
  `, [authlabFunctions]);
  const conflicts = [...relations.rows, ...types.rows, ...functions.rows].map(row => row.name);
  if (conflicts.length) {
    const names = [...new Set(conflicts)].sort();
    throw new SetupError(`Found ${names.length} existing database objects that conflict with AuthLab (for example: ${names.slice(0, 5).join(", ")}). No migrations were run. If this is an existing AuthLab installation, choose option 3 to recover its local config; otherwise choose another database or resolve the name conflicts.`);
  }
}

async function ensureInitializedAuthlab(client: pg.Client) {
  const table = await client.query<{ exists: boolean }>(
    "SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS exists",
  );
  if (!table.rows[0]?.exists) {
    throw new SetupError("No AuthLab migration history was found. Choose option 1 or 2 to initialize this database.");
  }
  const migrationDirectories = await readdir("database/migrations", { withFileTypes: true });
  const expected = migrationDirectories.filter(entry => entry.isDirectory())
    .map(entry => entry.name).sort();
  const result = await client.query<{ migration_name: string; finished_at: Date | null }>(`
    SELECT migration_name, finished_at FROM public."_prisma_migrations"
  `);
  const completed = new Set(result.rows.filter(row => row.finished_at).map(row => row.migration_name));
  const missing = expected.filter(name => !completed.has(name));
  const unexpected = [...completed].filter(name => !expected.includes(name));
  if (missing.length || unexpected.length) {
    throw new SetupError("The database does not have a complete AuthLab migration history matching this checkout. No changes were made.");
  }
}

async function createRuntimeRole(owner: pg.Client, ownerUrl: URL, role: string, runtimePassword: string,
  onRoleCreated?: () => void) {
  const enableChannelBinding = ownerUrl.searchParams.get("channel_binding") === "prefer";
  const databaseUrl = runtimeConnection(ownerUrl, role, runtimePassword);
  await owner.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '${runtimePassword}'`);
  onRoleCreated?.();
  const grants = (await readFile("database/runtime.sql", "utf8")).replaceAll("authlab_runtime", role);
  await owner.query(grants);
  const runtime = new pg.Client({ connectionString: databaseUrl, enableChannelBinding, connectionTimeoutMillis: 10000 });
  try {
    await runtime.connect();
    const flags = await runtime.query<{ unsafe: boolean; member: boolean }>(`
      SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb AS unsafe,
        EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid) AS member
      FROM pg_roles r WHERE rolname = current_user
    `);
    if (flags.rows.length !== 1 || flags.rows[0].unsafe || flags.rows[0].member) {
      throw new SetupError("The runtime role is not sufficiently restricted.");
    }
    const visible = await runtime.query<{ count: string }>('SELECT count(*)::text AS count FROM "User"');
    if (visible.rows[0]?.count !== "0") throw new SetupError("Runtime row-level security verification failed.");
  } finally { await runtime.end(); }
  return databaseUrl;
}

export async function setup(ownerUrl: URL, email: string, password: string,
  mode: SetupMode = "empty", onRoleCreated?: (role: string) => void) {
  if (mode === "reconnect") throw new SetupError("Use reconnectExistingSetup for an initialized AuthLab database.");
  if (mode !== "empty" && mode !== "preserve") throw new SetupError("Invalid database setup mode.");
  const enableChannelBinding = ownerUrl.searchParams.get("channel_binding") === "prefer";
  const owner = new pg.Client({ connectionString: ownerUrl.href, enableChannelBinding, connectionTimeoutMillis: 10000 });
  const role = `authlab_run_${randomBytes(8).toString("hex")}`;
  const runtimePassword = randomBytes(32).toString("hex");
  const tenantId = randomUUID();
  const applicationId = randomUUID();
  const operatorId = randomUUID();
  let roleCreated = false;
  let changesStarted = false;
  try {
    await owner.connect();
    if (mode === "empty") await emptyDatabase(owner);
    await ensureNoAuthlabConflicts(owner);
    changesStarted = true;
    const initialMigration = "202612280001_identity";
    if (mode === "preserve") {
      await owner.query(await readFile(`database/migrations/${initialMigration}/migration.sql`, "utf8"));
      const baseline = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate",
        "resolve", "--applied", initialMigration, "--config", "database/prisma.config.ts"], {
        env: { ...process.env, AUTHLAB_MIGRATION_URL: ownerUrl.href },
        encoding: "utf8", maxBuffer: 1024 * 1024,
      });
      if (baseline.status !== 0) {
        throw new SetupError("Could not record the initial AuthLab migration. Review the database before retrying.");
      }
    }
    const migrate = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy",
      "--config", "database/prisma.config.ts"], {
      env: { ...process.env, AUTHLAB_MIGRATION_URL: ownerUrl.href },
      encoding: "utf8", maxBuffer: 1024 * 1024,
    });
    if (migrate.status !== 0) {
      throw new SetupError("Migration failed. Check the target and migration status before retrying.");
    }
    const runtimeUrl = await createRuntimeRole(owner, ownerUrl, role, runtimePassword, () => {
      roleCreated = true;
      onRoleCreated?.(role);
    });

    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: ownerUrl.href, enableChannelBinding }) });
    try {
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT set_config('authlab.tenant', ${tenantId}, true)`;
        await tx.tenant.create({ data: { id: tenantId, slug: "development", name: "Development" } });
      });
      const issued = await issueOperatorSession(prisma, {
        tenantId, applicationId, operatorId, duty: "IDENTITY", platform: true,
      });
      await setOperatorCredentials(prisma, { tenantId, applicationId, operatorId, email, password });
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT set_config('authlab.tenant', ${tenantId}, true),
          set_config('authlab.application', ${applicationId}, true)`;
        await tx.session.update({ where: { id: issued.sessionId }, data: { revokedAt: new Date() } });
      });
    } finally { await prisma.$disconnect(); }
    return { databaseUrl: runtimeUrl, tenantId, applicationId, email };
  } catch (error) {
    if (roleCreated) console.error(`Setup stopped after creating runtime role ${role}. Review it before retrying.`);
    if (changesStarted) console.error("The database may be partially initialized; do not reset it. Review its migration state.");
    throw error;
  } finally { await owner.end(); }
}

export async function reconnectExistingSetup(ownerUrl: URL,
  input: { tenantId: string; applicationId: string; email: string; password: string },
  onRoleCreated?: (role: string) => void) {
  const credentials = z.strictObject({
    tenantId: z.uuid(), applicationId: z.uuid(),
    email: z.email().max(320).toLowerCase(), password: z.string().min(1).max(256),
  }).parse(input);
  const enableChannelBinding = ownerUrl.searchParams.get("channel_binding") === "prefer";
  const owner = new pg.Client({ connectionString: ownerUrl.href, enableChannelBinding, connectionTimeoutMillis: 10000 });
  const role = `authlab_run_${randomBytes(8).toString("hex")}`;
  const runtimePassword = randomBytes(32).toString("hex");
  let roleCreated = false;
  try {
    await owner.connect();
    await ensureInitializedAuthlab(owner);
    const databaseUrl = await createRuntimeRole(owner, ownerUrl, role, runtimePassword, () => {
      roleCreated = true;
      onRoleCreated?.(role);
    });
    try {
      await verifyStartupCredentials({
        databaseUrl, tenantId: credentials.tenantId,
        applicationId: credentials.applicationId, email: credentials.email,
      }, credentials.email, credentials.password);
    } catch (error) {
      await owner.query(`DROP OWNED BY ${role}`);
      await owner.query(`DROP ROLE ${role}`);
      roleCreated = false;
      throw error;
    }
    return { databaseUrl, tenantId: credentials.tenantId, applicationId: credentials.applicationId, email: credentials.email };
  } catch (error) {
    if (roleCreated) console.error(`Reconnect stopped after creating runtime role ${role}. Review it before retrying.`);
    throw error;
  } finally { await owner.end(); }
}

async function start(databaseUrl: string, scope: Pick<z.infer<typeof configSchema>, "tenantId" | "applicationId">) {
  await ensureNoConflictingEnvironment();
  const env: NodeJS.ProcessEnv = {
    ...process.env, VITE_LOCAL_TENANT: scope.tenantId, VITE_LOCAL_PLATFORM: scope.applicationId,
    DATABASE_URL: databaseUrl, HOST: "127.0.0.1", NODE_ENV: "development",
  };
  delete env.VITE_API_ORIGIN;
  delete env.AUTHLAB_OPERATOR_URL;
  delete env.AUTHLAB_MIGRATION_URL;
  const child = spawn("npm", ["run", "dev"], { stdio: "inherit", env, shell: process.platform === "win32" });
  const result = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(signal === "SIGINT" ? 0 : code ?? 1));
  });
  if (result !== 0) throw new SetupError("The development server exited unsuccessfully.");
}

export async function verifyStartupCredentials(config: z.infer<typeof configSchema>, email: string, password: string) {
  const store = createDatabase(readDatabaseConfig({ DATABASE_URL: config.databaseUrl }));
  if (!store) throw new SetupError("The saved database connection is missing.");
  try {
    const scope = { tenantId: config.tenantId, applicationId: config.applicationId };
    const session = await signIn(store, { ...scope, email, password });
    await signOut(store, scope, bearer(`Bearer ${session.token}`));
  } catch (error) {
    if (error instanceof Failure && error.status === 401) throw new SetupError("Invalid administrator credentials.");
    if (error instanceof Failure && error.status === 429) throw new SetupError("Too many sign-in attempts. Try again later.");
    throw error;
  } finally { await store.close(); }
}

export async function confirmRemoteSetup(ask: (label: string) => Promise<string>) {
  for (;;) {
    const answer = (await ask("Type YES to continue, or NO (or press Enter) to cancel:")).trim().toLowerCase();
    if (answer === "yes" || answer === "y") return true;
    if (answer === "" || answer === "no" || answer === "n") return false;
    console.log("Please enter yes or no.");
  }
}

export async function chooseSetupMode(ask: (label: string) => Promise<string>): Promise<SetupMode> {
  for (;;) {
    const answer = (await ask("Choose 1, 2, or 3 (default: 1):")).trim();
    if (answer === "" || answer === "1") return "empty";
    if (answer === "2") return "preserve";
    if (answer === "3") return "reconnect";
    console.log("Enter 1, 2, or 3.");
  }
}

// Never use the migration login or perform a sign-in during a runtime audit.
export async function auditRuntime(saved: z.infer<typeof configSchema>) {
  const url = new URL(saved.databaseUrl);
  if (!/^authlab_run_[a-f0-9]{16}$/.test(url.username)) throw new SetupError("Expected a generated runtime login.");
  const db = new pg.Client({ connectionString: url.href, enableChannelBinding: true,
    connectionTimeoutMillis: 12000, query_timeout: 10000 });
  try {
    await db.connect();
    await db.query("BEGIN READ ONLY");
    const role = await db.query(`
      SELECT current_user = $1 AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication
        OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid)
        OR EXISTS (SELECT 1 FROM pg_class WHERE relowner=r.oid AND relnamespace='public'::regnamespace)
        OR has_schema_privilege('public','CREATE') OR has_database_privilege(current_database(),'CREATE')
      ) AS restricted FROM pg_roles r WHERE rolname=current_user`, [url.username]);
    if (!role.rows[0]?.restricted) throw new SetupError("Unsafe runtime privileges or unexpected user.");
    const result = await db.query(`
      SELECT relname, relrowsecurity AND relforcerowsecurity AND row_security_active(oid) AS protected,
        ARRAY(SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'])
          AS privilege WHERE has_table_privilege(c.oid,privilege)) AS grants
      FROM pg_class c WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')`);
    for (const name of authlabTables) {
      const table = result.rows.find(row => row.relname === name);
      const expected = name === "Tenant" ? "SELECT" : ["AuditLog", "SecurityEvent", "LoginAttempt"].includes(name)
        ? "SELECT,INSERT" : "SELECT,INSERT,UPDATE,DELETE";
      if (!table?.protected || table.grants.join() !== expected) {
        throw new SetupError("Missing table, incorrect grants or inactive RLS on " + name);
      }
    }
    if (result.rows.some(row => !authlabTables.includes(row.relname) && row.grants.length)) {
      throw new SetupError("Unexpected access to other public tables.");
    }
    if ((await db.query('SELECT 1 FROM public."User" LIMIT 1')).rowCount) throw new SetupError("Unscoped user visible.");
    await db.query("SELECT set_config('authlab.tenant',$1,true),set_config('authlab.application',$2,true)",
      [saved.tenantId, saved.applicationId]);
    const check = await db.query(`
      SELECT EXISTS (SELECT 1 FROM public."Application" WHERE id=$1 AND platform AND "disabledAt" IS NULL) AS platform,
        (SELECT DISTINCT u.id FROM public."User" u JOIN public."TenantMembership" m ON m."userId"=u.id
        JOIN public."UserRole" ur ON ur."membershipId"=m.id
        JOIN public."Role" r ON r.id=ur."roleId" AND r.system
        JOIN public."RolePermission" rp ON rp."roleId"=r.id
        JOIN public."Permission" p ON p.id=rp."permissionId" AND p.code='iam.identity'
        WHERE u.email=$2 AND u."operatorDuty"='IDENTITY' AND u."disabledAt" IS NULL
          AND m."suspendedAt" IS NULL AND ur."applicationId"=$1) AS operator`, [saved.applicationId, saved.email]);
    if (!check.rows[0].platform || !check.rows[0].operator) throw new SetupError("Saved platform or identity operator grant unavailable.");
    await db.query("ROLLBACK");
    return { count: authlabTables.length, operatorId: z.uuid().parse(check.rows[0].operator) };
  } finally { await db.end().catch(() => {}); }
}

function terminalQuestions() {
  let showInput = true;
  const output = new Writable({ write(chunk, _encoding, callback) {
    if (showInput) process.stdout.write(chunk);
    callback();
  } });
  const input = createInterface({ input: process.stdin, output, terminal: true });
  const ask = async (label: string, secret = false) => {
    console.log(label);
    showInput = !secret;
    try {
      const answer = await input.question("");
      return secret ? answer : answer.trim();
    }
    finally { showInput = true; if (secret) process.stdout.write("\n"); }
  };
  return { input, ask };
}

type NewDuty = "ACCESS" | "REVIEW";

export async function existingAccount(db: PrismaClient, tenantId: string, email: string, applicationId?: string) {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT set_config('authlab.tenant', ${tenantId}, true), set_config('authlab.application', '', true)`;
    const account = await tx.user.findFirst({
      where: { tenantId, email: email.toLowerCase() }, select: { operatorDuty: true },
    });
    if (!applicationId || account?.operatorDuty !== "IDENTITY") return account;
    await tx.$queryRaw`SELECT set_config('authlab.application', ${applicationId}, true)`;
    const grant = await tx.userRole.findFirst({
      where: { tenantId, applicationId, application: { platform: true },
        membership: { user: { email: email.toLowerCase() } },
        role: { system: true, name: "@iam.access",
          rolePermissions: { some: { permission: { code: "iam.access" } } } } },
      select: { id: true },
    });
    return { ...account, platformAccess: !!grant };
  });
}

export async function askOperatorEmail(
  duty: NewDuty, ask: (label: string) => Promise<string>,
  lookup: (email: string) => Promise<{ operatorDuty: string | null; platformAccess?: boolean } | null>,
  savedEmail?: string,
) {
  while (true) {
    const input = (await ask(duty + " operator email (existing or new, blank to cancel)")).trim();
    if (!input) return;
    const parsed = z.email().max(320).toLowerCase().safeParse(input);
    if (!parsed.success) {
      console.log("Enter a valid email address.");
      continue;
    }
    const account = await lookup(parsed.data);
    if (!account) return parsed.data;
    if (account.operatorDuty === duty) {
      console.log("This email already has duty " + duty + ". Sign in with the existing password.");
      return;
    }
    if (duty === "ACCESS" && account.operatorDuty === "IDENTITY") {
      if (account.platformAccess) {
        console.log("This IDENTITY admin already has platform ACCESS. Sign in with the existing email and password.");
        return;
      }
      if (parsed.data === savedEmail?.toLowerCase()) {
        console.log("To use this saved IDENTITY admin, run npm run db:operator:access -- grant. No account was changed.");
        return;
      }
    }
    const kind = account.operatorDuty ? "an operator with duty " + account.operatorDuty : "an ordinary user";
    console.log("This email already belongs to " + kind + " in this tenant.");
    console.log("Enter a different email for " + duty + ". No existing account will be changed.");
  }
}

export function operatorErrorMessage(error: unknown) {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  switch (code) {
    case "P2002": return "A record already exists. Check the operator email and reserved role names.";
    case "P2025": return "The saved platform is missing, disabled or inaccessible. Verify the selected database and scope.";
    case "P1000": case "28P01": return "The database rejected the provisioning login. Verify the dedicated operator URL.";
    case "P1001": case "P1002": case "P2024": case "P2028": case "ETIMEDOUT":
      return "Database connection or transaction timed out. Check Neon availability and retry.";
    case "P1010": case "42501": return "The provisioning login lacks required database permissions.";
    default: return "Operator provisioning failed. Check the provisioning login, database permissions and platform setup.";
  }
}

async function changeSavedAccess(mode: string | undefined) {
  if (mode !== "grant" && mode !== "revoke") throw new SetupError("Choose grant or revoke.");
  const saved = await readConfig();
  if (!saved) throw new SetupError("No saved platform. Run setup first.");
  const { tenantId, applicationId } = saved;
  const { input, ask } = terminalQuestions();
  try {
    const runtime = neonDirectUrl(saved.databaseUrl);
    const url = neonDirectUrl(process.env.AUTHLAB_OPERATOR_URL ?? await ask("Dedicated operator URL (hidden)", true));
    ensureSameDatabase(url, runtime);
    if (url.username === runtime.username) throw new SetupError("Use a separate provisioning login.");
    console.log("Saved platform", applicationId, "in tenant", tenantId, "on", url.hostname);
    const email = (await ask("Existing IDENTITY admin email")).toLowerCase();
    if (email !== saved.email.toLowerCase()) throw new SetupError("Email does not match the saved administrator.");
    const { operatorId } = await auditRuntime({ ...saved, databaseUrl: runtime.href });
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href, enableChannelBinding: true }) });
    try {
      const changed = await setPlatformAccess(db, { tenantId, applicationId, operatorId, enabled: mode === "grant" });
      console.log(changed ? "Platform ACCESS updated. Sign in again with your existing credentials." : "No change required.");
    } catch (error) { throw new SetupError(operatorErrorMessage(error)); }
    finally { await db.$disconnect(); }
  } finally { input.close(); }
}

async function addSavedOperator() {
  const saved = await readConfig();
  if (!saved) throw new SetupError("No saved platform. Run setup first.");
  const { tenantId, applicationId } = saved;
  const { input, ask } = terminalQuestions();
  try {
    const url = neonDirectUrl(process.env.AUTHLAB_OPERATOR_URL ?? await ask("Dedicated operator URL (hidden)", true));
    ensureSameDatabase(url, neonDirectUrl(saved.databaseUrl));
    if (url.username === new URL(saved.databaseUrl).username) throw new SetupError("Use a separate provisioning login.");
    console.log("Existing platform", applicationId, "in tenant", tenantId, "on", url.hostname);
    const duty = z.enum(["ACCESS", "REVIEW"]).parse((await ask("Duty (ACCESS or REVIEW)")).toUpperCase());
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href, enableChannelBinding: true }) });
    try {
      const email = await askOperatorEmail(duty, ask, address => existingAccount(db, tenantId, address, applicationId), saved.email);
      if (!email) return;
      const password = await ask("New password (15 to 256 characters, hidden)", true);
      if (password.length < 15 || password.length > 256) throw new SetupError("Password must be 15 to 256 characters.");
      if (password !== await ask("Repeat password (hidden)", true)) throw new SetupError("Passwords differ.");
      const id = await addPlatformOperator(db, { tenantId, applicationId, email, password, duty });
      console.log("Created", duty, "operator", id, "on the saved platform. Sign in with the new email.");
    } catch (error) {
      if (error instanceof SetupError) throw error;
      throw new SetupError(operatorErrorMessage(error));
    } finally { await db.$disconnect(); }
  } finally { input.close(); }
}

async function prepareConsole() {
  await privateDirectory();
  const saved = await readConfig();
  if (!saved) throw new SetupError("No saved runtime configuration.");
  const { operatorId } = await auditRuntime({ ...saved, databaseUrl: neonDirectUrl(saved.databaseUrl).href });
  const { input, ask } = terminalQuestions();
  try {
    const redirectUri = "https://sayanmondal2098.github.io/AuthLab/";
    console.log("Register this exact redirect with the trusted OIDC client:", redirectUri);
    const issuer = await ask("Trusted HTTPS issuer");
    const clientId = await ask("Client ID");
    const clientSecret = issuer === "https://accounts.google.com"
      ? await ask("Google web client secret (hidden)", true) : undefined;
    const subject = await ask("Verified subject for this client and operator (hidden)", true);
    if (subject.trim() !== subject || !subject || subject.length > 255) throw new SetupError("Invalid subject.");
    const raw = JSON.stringify({ issuer, clientId, clientSecret, redirectUri, tenantId: saved.tenantId,
      applicationId: saved.applicationId, operators: [{ subject, operatorId }] });
    try {
      await consoleProvider(raw, true).discover();
    } catch {
      throw new SetupError("Check the issuer, client type, HTTPS and S256 discovery metadata.");
    }
    const fileName = directory + "/console-oidc.json";
    await writeFile(fileName, raw, { mode: 0o600, flag: "wx" });
    console.log("Prepared private operator mapping at", fileName, "for review. No cloud changes made.");
  } finally { input.close(); }
}

async function main() {
  if (process.argv.includes("--audit-only")) {
    const saved = await readConfig();
    if (!saved) throw new SetupError("No saved runtime configuration.");
    const { count } = await auditRuntime({ ...saved, databaseUrl: neonDirectUrl(saved.databaseUrl).href });
    console.log("Read-only audit passed. Restricted runtime, forced RLS and grants on", count,
      "tables, unscoped user denial, platform and operator grant verified.");
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new SetupError("Run this script in an interactive terminal.");
  if (process.argv[2] === "--platform-access") return changeSavedAccess(process.argv[3]);
  if (process.argv.includes("--add-operator")) return addSavedOperator();
  if (process.argv.includes("--prepare-console")) return prepareConsole();
  await ensureNoConflictingEnvironment();
  if (process.argv.includes("--saved-only")) {
    const saved = await readConfig();
    if (!saved) throw new SetupError("No saved development runtime configuration.");
    const url = neonDirectUrl(saved.databaseUrl);
    if (!/^authlab_run_[a-f0-9]{16}$/.test(url.username)) {
      throw new SetupError("Expected a generated restricted runtime role.");
    }
    const store = createDatabase(readDatabaseConfig({ DATABASE_URL: url.href }));
    if (!store) throw new SetupError("Runtime configuration missing.");
    try {
      await store.check();
      await store.scoped({ tenantId: saved.tenantId, applicationId: saved.applicationId }, tx =>
        tx.application.findFirstOrThrow({ where: { id: saved.applicationId, tenantId: saved.tenantId, platform: true, disabledAt: null }, select: { id: true } }));
    } finally { await store.close(); }
    console.log("Saved platform verified. Sign in with your AuthLab operator credentials.");
    return start(url.href, saved);
  }
  let envContent: string;
  try {
    envContent = await readFile(".env", "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new SetupError("Create a root .env file containing DATABASE_URL.");
    }
    throw error;
  }
  const ownerUrl = neonUrlFromEnv(envContent);
  console.log("Using verified TLS and opportunistic channel binding; channel binding is not mandatory.");
  await privateDirectory();
  const existing = await readConfig();
  const { input, ask } = terminalQuestions();
  try {
    if (existing) {
      const runtimeUrl = neonDirectUrl(existing.databaseUrl);
      ensureSameDatabase(ownerUrl, runtimeUrl);
      console.log("Enter an existing AuthLab administrator's email and password for this database.");
      console.log("These are the AuthLab sign-in credentials, not your Neon database credentials.");
      console.log("The password will not appear as you type; press Enter when finished.");
      const email = z.email().max(320).toLowerCase().parse(await ask("AuthLab admin email:"));
      const password = await ask("AuthLab admin password (hidden):", true);
      if (password.length < 1 || password.length > 256) throw new SetupError("Invalid administrator credentials.");
      await verifyStartupCredentials({ ...existing, databaseUrl: runtimeUrl.href }, email, password);
      console.log(`Tenant: ${existing.tenantId}\nPlatform application: ${existing.applicationId}`);
      console.log("Open http://127.0.0.1:5173/ and sign in. Press Ctrl+C to stop.");
      input.close();
      return await start(runtimeUrl.href, existing);
    }
    console.log("First-time setup adds AuthLab to an isolated Neon development database.");
    console.log("It applies migrations, creates a restricted runtime role, and provisions one IDENTITY operator.");
    console.log("Rotate any previously exposed database password before continuing.");
    console.log("Choose how AuthLab should use the target database:");
    console.log("1. Empty public schema (recommended).");
    console.log("2. Existing tables/data: preserve them and add AuthLab tables in public.");
    console.log("   Setup stops before migrations if existing objects have conflicting names.");
    console.log("3. Already initialized AuthLab database: recover the local launcher config; no migrations.");
    const mode = await chooseSetupMode(ask);
    if (mode === "reconnect") {
      console.log("Use tenant and platform application UUIDs from the original AuthLab setup.");
      console.log('If needed, find them in Neon SQL Editor: SELECT id, slug, name FROM public."Tenant";');
      console.log('For the platform app: SELECT id, "tenantId" FROM public."Application" WHERE platform = true;');
      console.log("Enter the existing AuthLab operator email and password (not the Neon database password).");
      console.log("This checks the account with a normal sign-in (which records an auth attempt and audit entry),");
      console.log("then creates a new restricted runtime role and saves a private local config.");
      const tenantId = z.uuid().parse(await ask("Existing AuthLab tenant UUID:"));
      const applicationId = z.uuid().parse(await ask("Existing platform application UUID:"));
      const email = z.email().max(320).toLowerCase().parse(await ask("Existing AuthLab admin email:"));
      const password = await ask("Existing AuthLab admin password (hidden):", true);
      if (password.length < 1 || password.length > 256) throw new SetupError("Invalid administrator credentials.");
      console.log(`Target host: ${ownerUrl.hostname}\nTarget database: ${decodeURIComponent(ownerUrl.pathname.slice(1))}`);
      console.log("This recovery does not run migrations or change existing tenants, users, or application data.");
      console.log("It records the sign-in check, creates a restricted login role, and saves local config.");
      if (!await confirmRemoteSetup(ask)) {
        throw new SetupError("Reconnect cancelled; no remote changes were made.");
      }
      const config = await reconnectExistingSetup(ownerUrl, { tenantId, applicationId, email, password });
      try {
        await writeFile(file, JSON.stringify(config, null, 2) + "\n", {
          mode: 0o600, flag: constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        });
      } catch {
        console.error(`A restricted runtime role was created, but local configuration could not be saved. Tenant: ${tenantId}; platform application: ${applicationId}.`);
        throw new SetupError("Recover the runtime connection with a trusted database operator before retrying.");
      }
      console.log("Local launcher configuration recovered. No schema migrations were run.");
      console.log(`Tenant: ${tenantId}\nPlatform application: ${applicationId}`);
      console.log("Open http://127.0.0.1:5173/ and sign in. Press Ctrl+C to stop.");
      input.close();
      return await start(config.databaseUrl, config);
    }
    if (mode === "preserve") {
      console.log("Back up the database first. AuthLab will add tables, functions, and a restricted login role.");
      console.log("Existing data is not imported into AuthLab or modified by the setup.");
    }
    console.log("Create an AuthLab administrator: enter an email address you choose, for example admin@example.com.");
    console.log("Password policy: 15 to 256 characters; any characters are allowed (no uppercase, number, or symbol rule).");
    console.log("Do not use your Neon database password.");
    console.log("The password will not appear as you type; press Enter after each entry.");
    console.log("Keep these AuthLab credentials for future starts and browser sign-in.");
    const email = z.email().max(320).toLowerCase().parse(await ask("New AuthLab admin email:"));
    const password = await ask("New AuthLab admin password (hidden):", true);
    if (password.length < 15 || password.length > 256) throw new SetupError("Password must contain 15 to 256 characters.");
    if (password !== await ask("Re-enter AuthLab admin password (hidden):", true)) throw new SetupError("Passwords do not match.");
    console.log(`Target host: ${ownerUrl.hostname}\nTarget database: ${decodeURIComponent(ownerUrl.pathname.slice(1))}`);
    console.log(mode === "empty"
      ? "Only proceed if this is an isolated development branch with an empty public schema and no sensitive data."
      : "Only proceed if you approve adding AuthLab objects to this isolated development database.");
    console.log("Setup will apply schema changes and create a restricted login role.");
    if (!await confirmRemoteSetup(ask)) {
      throw new SetupError("Setup cancelled; no remote changes were made.");
    }
    const config = await setup(ownerUrl, email, password, mode);
    try {
      await writeFile(file, JSON.stringify(config, null, 2) + "\n", {
        mode: 0o600, flag: constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      });
    } catch {
      console.error(`Database setup completed, but local configuration could not be saved. Tenant: ${config.tenantId}; platform application: ${config.applicationId}.`);
      throw new SetupError("Recover the runtime connection with a trusted database operator before retrying.");
    }
    console.log(`Setup complete. Admin email: ${email}`);
    console.log(`Tenant: ${config.tenantId}\nPlatform application: ${config.applicationId}`);
    console.log("Only the restricted runtime connection is stored locally; keep the file private.");
    console.log("Open http://127.0.0.1:5173/ and sign in. Press Ctrl+C to stop.");
    input.close();
    await start(config.databaseUrl, config);
  } finally { input.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    const message = error instanceof z.ZodError ? "Invalid input."
      : error instanceof SetupError ? error.message
        : "Database or filesystem operation failed. Check the target and local permissions.";
    console.error(message);
    process.exitCode = 1;
  });
}
