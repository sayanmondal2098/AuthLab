import { randomBytes, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { z } from "zod";
import { verify } from "argon2";
import { PrismaClient } from "../backend/src/generated/client.js";
import { issueOperatorSession, setOperatorCredentials } from "./operator.js";

const directory = "backend/.authlab-remote";
const file = `${directory}/config.json`;
const configSchema = z.strictObject({
  databaseUrl: z.string(),
  tenantId: z.uuid(),
  applicationId: z.uuid(),
  email: z.email().max(320),
});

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

export async function setup(ownerUrl: URL, email: string, password: string, onRoleCreated?: (role: string) => void) {
  const enableChannelBinding = ownerUrl.searchParams.get("channel_binding") === "prefer";
  const owner = new pg.Client({ connectionString: ownerUrl.href, enableChannelBinding, connectionTimeoutMillis: 10000 });
  const role = `authlab_run_${randomBytes(8).toString("hex")}`;
  const runtimePassword = randomBytes(32).toString("hex");
  const databaseUrl = runtimeConnection(ownerUrl, role, runtimePassword);
  const tenantId = randomUUID();
  const applicationId = randomUUID();
  const operatorId = randomUUID();
  let roleCreated = false;
  let changesStarted = false;
  try {
    await owner.connect();
    await emptyDatabase(owner);
    changesStarted = true;
    const migrate = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy",
      "--config", "database/prisma.config.ts"], {
      env: { ...process.env, AUTHLAB_MIGRATION_URL: ownerUrl.href },
      encoding: "utf8", maxBuffer: 1024 * 1024,
    });
    if (migrate.status !== 0) throw new SetupError("Migration failed. Check the target and migration status before retrying.");
    await owner.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '${runtimePassword}'`);
    roleCreated = true;
    onRoleCreated?.(role);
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
    return { databaseUrl, tenantId, applicationId, email };
  } catch (error) {
    if (roleCreated) console.error(`Setup stopped after creating runtime role ${role}. Review it before retrying.`);
    if (changesStarted) console.error("The database may be partially initialized; do not reset it. Review its migration state.");
    throw error;
  } finally { await owner.end(); }
}

export async function validateAdminCredentials(databaseUrl: string, tenantId: string, applicationId: string,
  email: string, password: string) {
  z.uuid().parse(tenantId);
  z.uuid().parse(applicationId);
  z.email().max(320).parse(email);
  if (password.length < 15 || password.length > 256) throw new SetupError("Password must contain 15 to 256 characters.");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('authlab.tenant', ${tenantId}, true)`;
      const user = await tx.user.findFirst({
        where: { tenantId, email: email.toLowerCase(), disabledAt: null, operatorDuty: { not: null },
          tenantMembership: { is: { suspendedAt: null } } },
        include: { tenantMembership: true },
      });
      if (!user || !user.tenantMembership) throw new SetupError("Invalid administrator email or password.");
      const credential = await tx.credential.findFirst({
        where: { tenantId, userId: user.id, revokedAt: null },
        orderBy: { createdAt: "desc" },
        select: { passwordHash: true },
      });
      if (!credential?.passwordHash.startsWith("$argon2id$") ||
          !await verify(credential.passwordHash, password)) {
        throw new SetupError("Invalid administrator email or password.");
      }
      await tx.$queryRaw`SELECT set_config('authlab.application', ${applicationId}, true)`;
      const application = await tx.application.findFirst({
        where: { tenantId, id: applicationId, platform: true, disabledAt: null },
        select: { id: true },
      });
      if (!application || (user.operatorDuty !== "IDENTITY")) {
        throw new SetupError("Invalid administrator account or platform application.");
      }
      return { tenantId, applicationId, email: email.toLowerCase() };
    });
  } finally { await prisma.$disconnect(); }
}

async function start(databaseUrl: string) {
  await ensureNoConflictingEnvironment();
  const env: NodeJS.ProcessEnv = {
    ...process.env, DATABASE_URL: databaseUrl, HOST: "127.0.0.1", NODE_ENV: "development",
  };
  delete env.AUTHLAB_OPERATOR_URL;
  delete env.AUTHLAB_MIGRATION_URL;
  const child = spawn("npm", ["run", "dev"], { stdio: "inherit", env, shell: process.platform === "win32" });
  const result = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(signal === "SIGINT" ? 0 : code ?? 1));
  });
  if (result !== 0) throw new SetupError("The development server exited unsuccessfully.");
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new SetupError("Run this script in an interactive terminal.");
  await ensureNoConflictingEnvironment();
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

  let showInput = true;
  const output = new Writable({ write(chunk, _encoding, callback) {
    if (showInput) process.stdout.write(chunk);
    callback();
  } });
  const input = createInterface({ input: process.stdin, output, terminal: true });
  const ask = async (label: string, secret = false) => {
    process.stdout.write(label);
    showInput = !secret;
    try {
      const answer = await input.question("");
      return secret ? answer : answer.trim();
    }
    finally { showInput = true; if (secret) process.stdout.write("\n"); }
  };
  try {
    if (existing) {
      const runtimeUrl = neonDirectUrl(existing.databaseUrl);
      ensureSameDatabase(ownerUrl, runtimeUrl);
      console.log("Every run requires remote administrator authentication.");
      const email = z.email().max(320).toLowerCase().parse(await ask("Enter the saved admin email: "));
      const password = await ask("Enter the admin password (hidden): ", true);
      await validateAdminCredentials(runtimeUrl.href, existing.tenantId, existing.applicationId, email, password);
      console.log(`Remote administrator authenticated: ${email}`);
      console.log(`Tenant: ${existing.tenantId}\nPlatform application: ${existing.applicationId}`);
      console.log("Open http://127.0.0.1:5173/ and sign in. Press Ctrl+C to stop.");
      input.close();
      return await start(runtimeUrl.href);
    }

    console.log("First-time setup modifies an EMPTY, isolated Neon development database.");
    console.log("It applies migrations, creates a restricted runtime role, and provisions one IDENTITY operator.");
    console.log("Rotate any previously exposed database password before continuing.");
    console.log("Choose the email and password you want to use for the new local console administrator.");
    console.log("The password is hidden while typing and is not stored by this script.");
    const email = z.email().max(320).toLowerCase().parse(await ask("Enter a valid admin email: "));
    const password = await ask("Choose a new admin password (15-256 characters, hidden): ", true);
    if (password.length < 15 || password.length > 256) throw new SetupError("Password must contain 15 to 256 characters.");
    if (password !== await ask("Confirm admin password (hidden): ", true)) throw new SetupError("Passwords do not match.");
    console.log(`Target host: ${ownerUrl.hostname}\nTarget database: ${decodeURIComponent(ownerUrl.pathname.slice(1))}`);
    console.log("Confirm the Neon branch is isolated development, has no sensitive data, and can accept role and schema changes.");
    if (await ask("Type INITIALIZE to approve these remote changes: ") !== "INITIALIZE") {
      throw new SetupError("Setup cancelled; no remote changes were made.");
    }
    const config = await setup(ownerUrl, email, password);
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
    await start(config.databaseUrl);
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
