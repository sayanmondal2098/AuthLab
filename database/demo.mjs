// Loopback-only, disposable development launcher. No user environment file is loaded.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync, unlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import EmbeddedPostgres from "embedded-postgres";
import { createServer } from "vite";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../backend/src/generated/client.ts";
import { createApp } from "../backend/src/app.ts";
import { createDatabase } from "../backend/src/platform/database.ts";
import { readConfig } from "../backend/src/platform/config.ts";
import { issueOperatorSession, setOperatorCredentials } from "./operator.ts";
import { seed } from "./seed.ts";

const testing = process.argv.includes("--test");
const host = "127.0.0.1";
// A second disposable instance lets developers compare changes without resetting an open demo.
const alternate = !testing && process.argv.includes("--alternate");
const port = testing ? 55441 : alternate ? 55442 : 55440;
const root = mkdtempSync(join(tmpdir(), "authlab-local-"));
const password = randomBytes(32).toString("hex");
const runtimeSecret = randomBytes(32).toString("hex");
const postgres = new EmbeddedPostgres({
  databaseDir: join(root, "data"), user: "authlab", password, port, authMethod: "scram-sha-256",
  persistent: false, postgresFlags: ["-h", host], initdbFlags: ["--locale=C", "-E", "UTF8"],
  onLog: () => {}, onError: () => {},
});
const credentials = join(root, "operators.txt");
let db, server, web, owner;
async function start() {
  await postgres.initialise();
  await postgres.start();
  await postgres.createDatabase("authlab");
  const env = { ...process.env, AUTHLAB_LOOPBACK_PORT: String(port),
    AUTHLAB_LOCAL_PASSWORD: password, AUTHLAB_RUNTIME_PASSWORD: runtimeSecret };
  for (const command of testing ? ["init", "test"] : ["init"]) {
    const result = spawnSync(process.execPath, ["--import", "tsx", "database/local.mjs", command],
      { env, windowsHide: true, stdio: "inherit" });
    if (result.status !== 0) throw new Error("Database setup failed");
  }
  owner = new PrismaClient({ adapter: new PrismaPg({ host, port, user: "authlab", password, database: "authlab" }) });
  const [a] = await seed(owner);
  const tenantId = a.scope.tenantId;
  const applicationId = randomUUID();
  const scope = { tenantId, applicationId };
  const operators = [];
  for (const duty of ["IDENTITY", "ACCESS", "REVIEW"]) {
    const operatorId = randomUUID();
    const issued = await issueOperatorSession(owner, { ...scope, platform: true, operatorId, duty });
    const email = duty.toLowerCase() + "@example.invalid";
    const temporary = randomBytes(18).toString("base64url");
    await setOperatorCredentials(owner, { ...scope, operatorId, email, password: temporary });
    await owner.session.update({ where: { id: issued.sessionId }, data: { revokedAt: new Date() } });
    operators.push({ email, password: temporary, duty });
  }
  const role = await owner.role.create({ data: { ...scope, name: "Directory reader" } });
  const permission = await owner.permission.create({ data: { ...scope, code: "directory.read" } });
  await owner.rolePermission.create({ data: { ...scope, roleId: role.id, permissionId: permission.id } });
  await owner.$disconnect();
  const url = new URL("postgresql:" + "//" + host);
  url.port = String(port);
  url.username = "authlab_runtime";
  url.password = runtimeSecret;
  url.pathname = "/authlab";
  db = createDatabase(readConfig({ DATABASE_URL: url.href }));
  server = createApp(db).listen(testing ? 0 : alternate ? 13002 : 13001, host);
  await once(server, "listening");
  const target = "http://" + host + ":" + server.address().port;
  delete process.env.VITE_API_ORIGIN;
  process.env.VITE_DEMO_TENANT = tenantId;
  process.env.VITE_DEMO_PLATFORM = applicationId;
  process.chdir("frontend");
  web = await createServer({ envDir: false,
    define: {
      "import.meta.env.VITE_DEMO_TENANT": JSON.stringify(tenantId),
      "import.meta.env.VITE_DEMO_PLATFORM": JSON.stringify(applicationId),
      "import.meta.env.VITE_API_ORIGIN": JSON.stringify(""),
    },
    server: { host, strictPort: true, port: testing ? 15174 : alternate ? 15175 : 15173, proxy: { "/api": target } } });
  await web.listen();
  const origin = web.resolvedUrls.local[0];
  for (const { duty, email, password } of operators) {
    const login = await fetch(origin + "api/admin/session", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...scope, email, password }) });
    if (!login.ok) throw new Error("Operator check failed");
    const { data } = await login.json();
    const headers = { Authorization: "Bearer " + data.token, "Content-Type": "application/json" };
    const path = "api/admin/tenants/" + tenantId + "/applications/" + applicationId;
    for (const list of duty === "IDENTITY" ? ["users"] : duty === "ACCESS" ? ["groups", "roles", "permissions", "group-candidates"] : []) {
      const response = await fetch(origin + path + "/" + list, { headers });
      if (!response.ok || !(await response.json()).data.length) throw new Error("Directory check failed");
    }
    const out = await fetch(origin + "api/admin/session", { method: "DELETE", headers, body: JSON.stringify(scope) });
    if (!out.ok) throw new Error("Session cleanup failed");
  }
  console.log("Verified operator login, users, groups, permissions, roles and logout");
  if (testing) {
    const source = await (await fetch(origin + "src/App.tsx")).text();
    if (!source.includes(tenantId) || !source.includes(applicationId)) throw new Error("Missing demo scope");
    const result = spawn(process.execPath, ["--test", "tests/integration.mjs"], {
      cwd: join(process.cwd(), ".."), stdio: "inherit", windowsHide: true,
      env: { ...env, TEST_WEB_PORT: "15174", TEST_API_PORT: String(server.address().port) }
    });
    if ((await once(result, "exit"))[0] !== 0) throw new Error("HTTP checks failed");
    return;
  }
  writeFileSync(credentials, operators.map(op => [op.duty, op.email, op.password].join("\n")).join("\n\n"),
    { mode: 0o600, flag: "wx" });
  console.log("Synthetic console " + origin + "\nTemporary operator credentials in " + credentials);
  await new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
}

try { await start(); }
catch (error) {
  console.error("Local startup failed. Check PostgreSQL support and free ports.", error?.code ?? error?.name);
  process.exitCode = 1;
} finally {
  try { unlinkSync(credentials); } catch { /* not created */ }
  await web?.close();
  server?.close();
  await owner?.$disconnect();
  await db?.close();
  // Windows job sandboxes can block taskkill. Signal the temporary cluster
  // directly and let the embedded runner wait for exit and remove its data.
  const stopping = postgres.stop();
  if (process.platform === "win32") {
    const { pg_ctl } = await import("@embedded-postgres/windows-x64");
    spawnSync(pg_ctl, ["stop", "-W", "-D", join(root, "data"), "-m", "fast"], { windowsHide: true });
  }
  try {
    await stopping;
  } catch (error) {
    // PostgreSQL has exited, but Windows can briefly retain a handle to the disposable data directory.
    const data = join(root, "data");
    if (process.platform !== "win32" || error?.code !== "EBUSY" || error.path !== data) throw error;
    await rm(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}
