import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import request from "supertest";
import { createApp } from "../backend/src/app.ts";
import { readConfig } from "../backend/src/platform/config.ts";
import { createDatabase } from "../backend/src/platform/database.ts";
import { auditRuntime, reconnectExistingSetup, setup, verifyStartupCredentials } from "../database/remote-setup.ts";

export async function verifyRemoteSetup({ admin, target }) {
  const database = "authlab_setup_" + randomBytes(8).toString("hex");
  let created = false;
  let role;
  let recoveredRole;
  let runtime;
  try {
    await admin.query("CREATE DATABASE " + database);
    created = true;
    const url = new URL("postgresql://localhost");
    url.hostname = target.host;
    url.port = String(target.port);
    url.pathname = "/" + database;
    url.username = target.user;
    url.password = target.password;
    url.searchParams.set("sslmode", "disable");
    url.searchParams.set("channel_binding", "prefer");
    const email = `admin-${randomUUID()}@example.invalid`;
    const password = randomBytes(24).toString("base64url");
    const config = await setup(url, email, password, "empty", createdRole => { role = createdRole; });
    assert.equal(new URL(config.databaseUrl).username, role);
    assert.equal((await auditRuntime(config)).count, 32);
    await assert.rejects(auditRuntime({ ...config, applicationId: randomUUID() }), /platform/);
    await assert.rejects(auditRuntime({ ...config, databaseUrl: url.href }), /runtime login/);
    await assert.rejects(setup(url, email, password), /public schema is not empty/i);

    let rejectedRole;
    await assert.rejects(reconnectExistingSetup(url, {
      tenantId: config.tenantId, applicationId: config.applicationId, email, password: "wrong",
    }, createdRole => { rejectedRole = createdRole; }), /invalid administrator credentials/i);
    assert.equal((await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [rejectedRole])).rowCount, 0);
    const migrationReader = new pg.Client({ ...target, database });
    try {
      await migrationReader.connect();
      const migrationCount = await migrationReader.query('SELECT count(*)::int AS count FROM "_prisma_migrations"');
      const recovered = await reconnectExistingSetup(url, {
        tenantId: config.tenantId, applicationId: config.applicationId, email, password,
      }, createdRole => { recoveredRole = createdRole; });
      assert.equal(new URL(recovered.databaseUrl).username, recoveredRole);
      assert.equal(recovered.tenantId, config.tenantId);
      assert.equal((await migrationReader.query('SELECT count(*)::int AS count FROM "_prisma_migrations"')).rows[0].count,
        migrationCount.rows[0].count);
      await verifyStartupCredentials(recovered, email, password);
    } finally { await migrationReader.end(); }

    runtime = createDatabase(readConfig({ NODE_ENV: "test", DATABASE_URL: config.databaseUrl }));
    assert.ok(runtime);
    await assert.rejects(verifyStartupCredentials(config, email, "wrong"), /invalid administrator credentials/i);
    await assert.rejects(verifyStartupCredentials(config, `wrong-${email}`, password), /invalid administrator credentials/i);
    await assert.rejects(verifyStartupCredentials({ ...config, applicationId: randomUUID() }, email, password),
      /invalid administrator credentials/i);
    await verifyStartupCredentials(config, email, password);
    await verifyStartupCredentials(config, email, password);
    const activeSessions = await runtime.scoped(
      { tenantId: config.tenantId, applicationId: config.applicationId },
      tx => tx.session.count({ where: { revokedAt: null, expiresAt: { gt: new Date() } } }),
    );
    assert.equal(activeSessions, 0);
    const app = createApp(runtime);
    await request(app).post("/api/admin/session").send({
      tenantId: config.tenantId, applicationId: config.applicationId, email, password: "wrong",
    }).expect(401);
    const login = await request(app).post("/api/admin/session").send({
      tenantId: config.tenantId, applicationId: config.applicationId, email, password,
    }).expect(200);
    const token = login.body.data.token;
    const base = `/api/admin/tenants/${config.tenantId}/applications/${config.applicationId}`;
    await request(app).get(`${base}/users`).set("Authorization", `Bearer ${token}`)
      .expect(200, { data: [] });
    await request(app).delete("/api/admin/session").set("Authorization", `Bearer ${token}`)
      .send({ tenantId: config.tenantId, applicationId: config.applicationId }).expect(200);
    await request(app).get(`${base}/users`).set("Authorization", `Bearer ${token}`).expect(401);

    const existingDatabase = "authlab_existing_" + randomBytes(8).toString("hex");
    let existingRole;
    let existingCreated = false;
    let existingOwner;
    try {
      await admin.query("CREATE DATABASE " + existingDatabase);
      existingCreated = true;
      const existingUrl = new URL(url.href);
      existingUrl.pathname = "/" + existingDatabase;
      existingOwner = new pg.Client({ ...target, database: existingDatabase });
      await existingOwner.connect();
      await existingOwner.query('CREATE TABLE "SavedData" (id integer PRIMARY KEY, value text NOT NULL)');
      await existingOwner.query('INSERT INTO "SavedData" VALUES (1, $1)', ["keep this row"]);
      const existingEmail = `existing-${randomUUID()}@example.invalid`;
      const existingPassword = randomBytes(24).toString("base64url");
      const existingConfig = await setup(existingUrl, existingEmail, existingPassword, "preserve",
        createdRole => { existingRole = createdRole; });
      const retained = await existingOwner.query('SELECT value FROM "SavedData" WHERE id = 1');
      assert.deepEqual(retained.rows, [{ value: "keep this row" }]);
      await verifyStartupCredentials(existingConfig, existingEmail, existingPassword);
    } finally {
      await existingOwner?.end();
      if (existingCreated) await admin.query("DROP DATABASE " + existingDatabase);
      if (existingRole) await admin.query("DROP ROLE " + existingRole);
    }

    const conflictDatabase = "authlab_conflict_" + randomBytes(8).toString("hex");
    let conflictCreated = false;
    let conflictOwner;
    try {
      await admin.query("CREATE DATABASE " + conflictDatabase);
      conflictCreated = true;
      conflictOwner = new pg.Client({ ...target, database: conflictDatabase });
      await conflictOwner.connect();
      await conflictOwner.query('CREATE TABLE "SavedData" (id integer)');
      await conflictOwner.query('INSERT INTO "SavedData" VALUES (1)');
      await conflictOwner.query('CREATE INDEX "Tenant_slug_key" ON "SavedData" (id)');
      const conflictUrl = new URL(url.href);
      conflictUrl.pathname = "/" + conflictDatabase;
      let conflictError;
      try { await setup(conflictUrl, email, password, "preserve"); } catch (error) { conflictError = error; }
      assert.match(conflictError?.message ?? "", /conflict with AuthLab/i);
      assert.equal((await conflictOwner.query('SELECT id FROM "SavedData"')).rows[0].id, 1);
      assert.equal((await conflictOwner.query("SELECT to_regclass('public._prisma_migrations') AS migrations")).rows[0].migrations, null);
    } finally {
      await conflictOwner?.end();
      if (conflictCreated) await admin.query("DROP DATABASE " + conflictDatabase);
    }
    console.log("PASS empty and additive remote setup, data preservation, conflict refusal, operator login and revocation");
  } finally {
    await runtime?.close();
    if (created) await admin.query("DROP DATABASE " + database);
    if (role) await admin.query("DROP ROLE " + role);
    if (recoveredRole) await admin.query("DROP ROLE " + recoveredRole);
  }
}
