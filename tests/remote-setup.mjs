import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "../backend/src/app.ts";
import { readConfig } from "../backend/src/platform/config.ts";
import { createDatabase } from "../backend/src/platform/database.ts";
import { setup, verifyStartupCredentials } from "../database/remote-setup.ts";

export async function verifyRemoteSetup({ admin, target }) {
  const database = "authlab_setup_" + randomBytes(8).toString("hex");
  let created = false;
  let role;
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
    const config = await setup(url, email, password, createdRole => { role = createdRole; });
    assert.equal(new URL(config.databaseUrl).username, role);
    await assert.rejects(setup(url, email, password), /public schema is not empty/i);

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
    console.log("PASS isolated remote setup, nonempty database refusal, operator login and revocation");
  } finally {
    await runtime?.close();
    if (created) await admin.query("DROP DATABASE " + database);
    if (role) await admin.query("DROP ROLE " + role);
  }
}
