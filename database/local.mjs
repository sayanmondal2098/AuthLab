// Development operator only. No DATABASE_URL, root .env or arbitrary host input.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../backend/src/generated/client.ts";
import { seed } from "./seed.ts";
import { verifyOidc } from "../tests/oidc.mjs";
import { verifyIam } from "../tests/iam.mjs";
import { verify } from "../tests/database.mjs";

const command = process.argv[2];
const testing = command === "test";
const password = process.env.AUTHLAB_LOCAL_PASSWORD;
const runtimeSecret = process.env.AUTHLAB_RUNTIME_PASSWORD;
if (!["test", "init", "seed"].includes(command) || !password || !/^[a-f0-9]{64}$/.test(runtimeSecret ?? "")) {
  throw new Error("Use the local Compose database commands");
}

const id = randomBytes(8).toString("hex");
const database = testing ? "authlab_test_" + id : "authlab";
const role = testing ? "runtime_" + id : "authlab_runtime";
const local = process.env.AUTHLAB_LOOPBACK_PORT;
const options = { user: "authlab", password, host: local ? "127.0.0.1" : "db",
  port: local ? Number(local) : 5432, database: "postgres", ssl: false };
const admin = new pg.Client(options);
const target = { ...options, database };
const operator = new pg.Client(target);
const client = config => new PrismaClient({ adapter: new PrismaPg({ ...config, max: 1 }) });
const owner = client(target);
const runtime = client({ ...target, user: role, password: runtimeSecret });

function migrate(...args) {
  const url = new URL("postgresql:" + "//" + target.host);
  url.port = String(target.port);
  url.username = target.user;
  url.password = password;
  url.pathname = "/" + database;
  const result = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate",
    ...args, "--config", "database/prisma.config.ts"], {
    env: { ...process.env, AUTHLAB_MIGRATION_URL: url.href }, stdio: "inherit", windowsHide: true,
  });
  if (result.status !== 0) throw new Error("Migration check failed");
}

let createdDatabase = false;
let createdRole = false;
try {
  await admin.connect();
  if (testing) {
    await admin.query("CREATE DATABASE " + database);
    createdDatabase = true;
  }
  await operator.connect();
  if (command !== "seed") {
    migrate("deploy");
    if (testing) {
      migrate("deploy");
      migrate("diff", "--from-config-datasource", "--to-schema", "database/schema.prisma", "--exit-code");
    }
    const existing = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
    if (!existing.rowCount) {
      // Identifier and secret are generated locally, limited to safe hex characters.
      await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${runtimeSecret}'`);
      createdRole = true;
    } else if (testing) throw new Error("Unexpected existing test role");
    await operator.query(readFileSync("database/runtime.sql", "utf8").replaceAll("authlab_runtime", role));
    await runtime.$connect();
    await runtime.$queryRaw`SELECT 1`;
  }
  if (command !== "init") {
    const fixtures = await seed(owner);
    if (testing) {
      await seed(owner);
      await verify({ fixtures, owner, runtime });
      await verifyIam({ fixtures, owner, runtime });
      await verifyOidc({ fixtures, owner, runtime });
    }
  }
  console.log("Local database " + command + " complete");
} finally {
  await Promise.all([runtime.$disconnect(), owner.$disconnect(), operator.end()]);
  try {
    if (createdDatabase) await admin.query("DROP DATABASE " + database);
    if (testing && createdRole) await admin.query("DROP ROLE " + role);
  } finally {
    await admin.end();
  }
}
