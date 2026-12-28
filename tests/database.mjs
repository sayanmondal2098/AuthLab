import { compareHistory, verifyHistoryReader } from "../infra/release.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { withScope } from "../backend/src/platform/scope.ts";
import { hashPassword, issueOpaqueSecret } from "../backend/src/platform/secrets.ts";

export async function testHistoryReader(db) {
  const role = "reader_" + randomUUID().replaceAll("-", "");
  await db.query("BEGIN");
  try {
    await db.query("CREATE ROLE " + role + " LOGIN NOINHERIT");
    await db.query("GRANT SELECT (migration_name,checksum,finished_at,rolled_back_at) ON public._prisma_migrations TO " + role);
    await db.query("SET LOCAL ROLE " + role);
    await verifyHistoryReader(db, role);
    await db.query("RESET ROLE");
    await db.query('GRANT SELECT (email) ON public."User" TO ' + role);
    await db.query("SET LOCAL ROLE " + role);
    await assert.rejects(verifyHistoryReader(db, role), /unexpected privileges/);
    console.log("PASS four-column migration reader and excess grants rejection");
  } finally { await db.query("ROLLBACK"); }
}

export async function verify({ fixtures, owner, runtime }) {
  const [a, otherApp, otherTenant] = fixtures;
  const scope = a.scope;
  const { tenantId } = scope;
  const run = fn => withScope(runtime, scope, fn);
  const identity = fn => withScope(runtime, { tenantId }, fn);
  const assignment = { ...scope, membershipId: a.membershipId, roleId: a.roleId };
  const foreignKey = operation => assert.rejects(run(operation), { code: "P2003" });
  const denied = operation => assert.rejects(operation, /row-level security|permission denied|violates check constraint/i);

  const migrations = await owner.$queryRaw`
    SELECT migration_name, checksum, finished_at FROM public._prisma_migrations WHERE rolled_back_at IS NULL`;
  compareHistory(migrations);
  assert.throws(() => compareHistory(migrations.slice(1)), /count mismatch/);
  assert.throws(() => compareHistory(migrations.map(row => ({ ...row, checksum: "" }))), /changed migration/);
  assert.throws(() => compareHistory(migrations.map(row => ({ ...row, finished_at: null }))), /failed/);
  const tables = await owner.$queryRaw`
    SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname != '_prisma_migrations'`;
  assert.equal(tables.length, 32);
  assert.ok(tables.every(t => t.relrowsecurity && t.relforcerowsecurity));
  assert.equal(await owner.user.count(), 2);
  assert.equal(await owner.role.count(), 4);
  const firstUser = await owner.user.findUniqueOrThrow({ where: { id: a.userId } });
  const secondUser = await owner.user.findUniqueOrThrow({ where: { id: otherTenant.userId } });
  assert.equal(firstUser.email, secondUser.email);
  assert.notEqual(firstUser.id, secondUser.id);
  assert.notEqual(firstUser.tenantId, secondUser.tenantId);
  const isolated = await owner.tenant.create({ data: { slug: "issuer-" + randomUUID(), name: "Synthetic" } });
  await assert.rejects(owner.tenant.update({ where: { id: isolated.id }, data: { id: randomUUID() } }),
    /tenant issuer identifier is immutable/i);
  await owner.tenant.delete({ where: { id: isolated.id } });
  assert.equal(await runtime.user.count(), 0);
  await assert.rejects(withScope(owner, scope, async () => {}), /Unsafe database role/);
  assert.throws(() => withScope(runtime, { tenantId: "" }, async () => {}), /Invalid database scope/);
  await denied(runtime.user.create({ data: { tenantId, email: "missing@example.invalid" } }));
  await identity(async tx => {
    assert.equal(await tx.user.count(), 1);
    assert.equal(await tx.role.count(), 0);
    assert.equal(await tx.user.findUnique({ where: { id: otherTenant.userId } }), null);
    assert.equal((await tx.user.updateMany({ where: { id: otherTenant.userId }, data: { disabledAt: new Date() } })).count, 0);
    assert.equal((await tx.user.deleteMany({ where: { id: otherTenant.userId } })).count, 0);
  });
  await denied(identity(tx => tx.user.create({ data: { tenantId: otherTenant.scope.tenantId, email: "bad@example.invalid" } })));
  await run(async tx => {
    assert.equal(await tx.role.count(), 1);
    assert.equal((await tx.role.updateMany({ where: { id: otherApp.roleId }, data: { name: "blocked" } })).count, 0);
    assert.equal((await tx.role.deleteMany({ where: { id: otherApp.roleId } })).count, 0);
    assert.equal(await tx.application.count(), 1);
    assert.equal(await tx.role.findUnique({ where: { id: otherApp.roleId } }), null);
    assert.equal(await tx.user.count(), 1);
    await tx.userRole.create({ data: assignment });
  });
  assert.equal(await runtime.role.count(), 0);
  console.log("PASS scoped reads, writes, role checks and pooled connection reset");

  await foreignKey(tx => tx.userRole.create({ data: { ...assignment, membershipId: otherTenant.membershipId } }));
  await foreignKey(tx => tx.userRole.create({ data: { ...assignment, roleId: otherApp.roleId } }));
  await foreignKey(tx => tx.userRole.updateMany({ data: { roleId: otherApp.roleId } }));
  await foreignKey(tx => tx.groupRole.create({ data: { ...scope, roleId: a.roleId, groupId: otherTenant.groupId } }));
  await foreignKey(tx => tx.groupRole.create({ data: { ...scope, roleId: otherApp.roleId, groupId: a.groupId } }));
  await foreignKey(tx => tx.rolePermission.create({ data: { ...scope, roleId: a.roleId, permissionId: otherApp.permissionId } }));
  await foreignKey(tx => tx.temporaryRoleAssignment.create({ data: {
    ...assignment, roleId: otherApp.roleId, expiresAt: new Date(Date.now() + 60000),
  } }));
  await denied(run(tx => tx.role.create({ data: { ...otherApp.scope, name: "wrong" } })));
  await denied(run(tx => tx.temporaryRoleAssignment.create({ data: { ...assignment, expiresAt: new Date(0) } })));
  const account = await run(tx => tx.serviceAccount.create({ data: { ...scope, name: "test" } }));
  await foreignKey(tx => tx.serviceAccountRole.create({ data: {
    ...scope, serviceAccountId: account.id, roleId: otherApp.roleId,
  } }));
  const parent = await run(tx => tx.role.create({ data: { ...scope, name: "editor", rank: 1 } }));
  await run(tx => tx.roleHierarchy.create({ data: { ...scope, parentId: parent.id, parentRank: 1, childId: a.roleId, childRank: 0 } }));
  await denied(run(tx => tx.roleHierarchy.create({ data: { ...scope, parentId: a.roleId, parentRank: 0, childId: parent.id, childRank: 1 } })));
  const client = await withScope(runtime, otherApp.scope, tx => tx.oAuthClient.create({ data: {
    ...otherApp.scope, publicId: randomUUID(),
  } }));
  await foreignKey(tx => tx.redirectUri.create({ data: { ...scope, clientId: client.id, uri: "https://example.invalid/callback" } }));
  console.log("PASS composite tenant, application, permission, role graph and protocol constraints");

  await assert.rejects(run(async tx => {
    await tx.role.create({ data: { ...scope, name: "rolled-back" } });
    await tx.userRole.create({ data: assignment });
  }), { code: "P2002" });
  assert.equal(await run(tx => tx.role.count({ where: { name: "rolled-back" } })), 0);
  assert.equal(await runtime.role.count(), 0);
  const passwordHash = await hashPassword(randomUUID());
  await denied(identity(tx => tx.credential.create({ data: { tenantId, userId: a.userId, passwordHash: "invalid" } })));
  await denied(identity(tx => tx.credential.create({ data: {
    tenantId, userId: a.userId, passwordHash: "$argon2id$v=19$m=1,t=1,p=1$bad$bad",
  } })));
  const legacyHash = "$scrypt$ln=17,r=8,p=1$" + "0".repeat(32) + "$" + "0".repeat(128);
  await identity(tx => tx.credential.create({ data: {
    tenantId, userId: a.userId, passwordHash: legacyHash, revokedAt: new Date(),
  } }));
  await identity(tx => tx.credential.create({ data: { tenantId, userId: a.userId, passwordHash } }));
  assert.equal(await run(tx => tx.credential.count()), 0);
  const { digest } = issueOpaqueSecret();
  await run(tx => tx.session.create({ data: {
    ...scope, membershipId: a.membershipId, tokenDigest: digest, expiresAt: new Date(Date.now() + 60000),
  } }));
  console.log("PASS rollback, credential and token storage");

  const createdAt = new Date(Date.now() - 2 * 86400000);
  await owner.tenant.update({ where: { id: tenantId }, data: {
    auditRetentionDays: 1, eventRetentionDays: 1, loginRetentionDays: 1,
  } });
  for (const item of [a, otherApp, otherTenant]) {
    await owner.auditLog.create({ data: { ...item.scope, action: "demo", outcome: "ok", createdAt } });
  }
  await run(tx => tx.loginAttempt.create({ data: { ...scope, succeeded: true, createdAt } }));
  await run(tx => tx.securityEvent.create({ data: { ...scope, severity: "INFO", kind: "demo", createdAt } }));
  await run(tx => tx.auditLog.create({ data: { ...scope, action: "recent", outcome: "ok" } }));
  await denied(run(tx => tx.auditLog.deleteMany()));
  await denied(run(tx => tx.$queryRaw`SELECT * FROM authlab_prune(${tenantId}::uuid, ${scope.applicationId}::uuid)`));
  const [counts] = await owner.$queryRaw`SELECT * FROM authlab_prune(${tenantId}::uuid, ${scope.applicationId}::uuid)`;
  assert.deepEqual(counts, { login_rows: 1n, audit_rows: 1n, event_rows: 1n });
  assert.equal(await owner.auditLog.count(), 3);
  assert.equal(await run(tx => tx.auditLog.count({ where: { action: "recent" } })), 1);
  console.log("PASS scoped retention and runtime log restrictions");
}
