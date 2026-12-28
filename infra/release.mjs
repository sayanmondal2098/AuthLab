import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

export const api = "https://authlab-api-247306408352.asia-southeast1.run.app";
export const origin = "https://sayanmondal2098.github.io";
export const page = origin + "/AuthLab/";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

export function checkSettings(env) {
  check(uuid.test(env.OIDC_TENANT_ID), "Set OIDC_TENANT_ID");
  check(/^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)*\.neon\.tech$/.test(env.NEON_HOST) &&
    !env.NEON_HOST.includes("-pooler."), "Specify the direct Neon endpoint hostname");
  check(/^[a-zA-Z0-9_-]{1,63}$/.test(env.NEON_DATABASE ?? ""), "Set NEON_DATABASE");
  for (const name of ["DB_VERSION", "TENANTS_VERSION", "CONSOLE_VERSION"]) {
    check(/^[1-9][0-9]*$/.test(env[name]), "Pin a numeric " + name);
  }
}

export function compareHistory(rows) {
  const root = new URL("../database/migrations/", import.meta.url);
  const dirs = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory());
  check(dirs.length > 0 && rows.length === dirs.length, "Migration count mismatch");
  for (const dir of dirs) {
    const sql = readFileSync(new URL(dir.name + "/migration.sql", root), "utf8");
    const normalized = sql.replaceAll("\r\n", "\n");
    const row = rows.find(r => r.migration_name === dir.name);
    check(row?.finished_at && [sql, normalized, normalized.replaceAll("\n", "\r\n")].some(text =>
      createHash("sha256").update(text).digest("hex") === row.checksum), "Missing, failed or changed migration");
  }
}

// Verify effective permissions, including grants inherited through PUBLIC.
export async function verifyHistoryReader(connection, expectedRole = "authlab_history") {
  const { rows } = await connection.query(`
    SELECT current_user = $1 AND rolcanlogin
      AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
      AND NOT has_database_privilege(current_database(), 'CREATE')
      AND NOT has_schema_privilege('public', 'CREATE')
      AND NOT EXISTS (
        SELECT FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
          AND c.relkind IN ('r','p','v','m','f') AND (
            has_table_privilege(c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR has_any_column_privilege(c.oid, 'INSERT,UPDATE,REFERENCES')
            OR EXISTS (
              SELECT FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                AND has_column_privilege(c.oid, a.attnum, 'SELECT')
                AND (c.relname <> '_prisma_migrations' OR a.attname NOT IN
                  ('migration_name','checksum','finished_at','rolled_back_at'))
            )
          )
      ) AS restricted
    FROM pg_roles r WHERE rolname = current_user`, [expectedRole]);
  check(rows[0]?.restricted, "History reader has unexpected privileges");
  const history = await connection.query(
    "SELECT migration_name, checksum, finished_at FROM public._prisma_migrations WHERE rolled_back_at IS NULL");
  compareHistory(history.rows);
}

export async function validateNeon(env) {
  checkSettings(env);
  const { default: pg } = await import("pg");
  let connection;
  try {
    const url = new URL(env.NEON_HISTORY_URL);
    check(["postgresql:", "postgres:"].includes(url.protocol) && url.hostname === env.NEON_HOST &&
      url.pathname === "/" + env.NEON_DATABASE && url.username === "authlab_history" &&
      url.password && (!url.port || url.port === "5432"), "Wrong history connection");
    connection = new pg.Client({ host: url.hostname, database: env.NEON_DATABASE, user: url.username,
      password: decodeURIComponent(url.password), ssl: { rejectUnauthorized: true }, enableChannelBinding: true,
      connectionTimeoutMillis: 12000, query_timeout: 10000 });
    await connection.connect();
    await connection.query("BEGIN READ ONLY");
    await verifyHistoryReader(connection);
    await connection.query("ROLLBACK");
  } catch {
    throw new Error("Neon history check failed. Verify the target, reader grants and migration checksums.");
  } finally { await connection?.end().catch(() => {}); }
}

export async function smoke(env, includePage, request = fetch) {
  const tenant = env.OIDC_TENANT_ID;
  check(uuid.test(tenant) && /^authlab-api-[a-z0-9-]+$/.test(env.REVISION), "Missing tenant or revision");
  async function get(url, status = 200, options = {}) {
    const response = await request(url, { redirect: "error", signal: AbortSignal.timeout(20000), ...options });
    check(response.status === status, "Unexpected HTTP status at " + url + " (" + response.status + ")");
    return response;
  }
  for (const [route, expected] of [["health", "ok"], ["ready", "ready"]]) {
    const response = await get(api + "/api/" + route);
    check(response.headers.get("x-authlab-revision") === env.REVISION, "Wrong Cloud Run revision");
    check((await response.json()).status === expected, "Failed " + route);
  }
  const users = api + "/api/admin/tenants/" + tenant + "/applications/" + tenant + "/users";
  const denied = await get(users, 401, { headers: { Origin: origin } });
  check(denied.headers.get("access-control-allow-origin") === origin, "Console origin rejected");
  for (const allowed of [true, false]) {
    const response = await get(users, allowed ? 204 : 403, { method: "OPTIONS", headers: {
      Origin: allowed ? origin : "https://untrusted.invalid", "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "authorization",
    } });
    check(response.headers.get("access-control-allow-origin") === (allowed ? origin : null), "CORS mismatch");
  }
  const callback = await (await get(api + "/api/admin/oidc")).json();
  check(callback.data?.redirectUri === page, "Wrong console callback");
  const issuer = api + "/tenants/" + tenant;
  const metadata = await (await get(issuer + "/.well-known/openid-configuration")).json();
  check(metadata.issuer === issuer && metadata.jwks_uri === issuer + "/jwks" &&
    metadata.authorization_endpoint === issuer + "/auth" && metadata.token_endpoint === issuer + "/token",
    "Wrong discovery metadata");
  const { keys } = await (await get(metadata.jwks_uri)).json();
  check(Array.isArray(keys) && keys.length && keys.every(k => k.kty === "RSA" && k.n && k.e && k.kid &&
    !["d", "p", "q", "dp", "dq", "qi", "oth", "k"].some(field => field in k)), "Invalid public JWKS");
  if (!includePage) return;
  check(/^[a-f0-9]{40}$/.test(env.GITHUB_SHA), "Missing commit");
  const html = await (await get(page)).text();
  const script = html.match(/src="(\.\/assets\/[A-Za-z0-9_-]+\.js)"/)?.[1];
  check(html.includes('id="root"') && html.includes('content="' + env.GITHUB_SHA + '"') && script, "Pages entry point unavailable");
  check((await (await get(page + script.slice(2))).text()).includes(api), "Pages bundle has wrong API");
  check((await (await get(page + "version.txt")).text()).trim() === env.GITHUB_SHA, "Wrong Pages commit");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv[2];
  if (command === "history") await validateNeon(process.env);
  else if (command === "origin") console.log(api);
  else {
    check(["api", "all"].includes(command), "Expected history, origin, api or all");
    for (let i = 1; ; i++) {
      try { await smoke(process.env, command === "all"); break; }
      catch (error) {
        if (i >= (command === "all" ? 8 : 3)) throw error;
        await delay(10000);
      }
    }
    console.log("HTTPS smoke checks passed for " + command);
  }
}
