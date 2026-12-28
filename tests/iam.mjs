import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "../backend/src/app.ts";
import { requirePermission } from "../backend/src/iam/security.ts";
import { withScope } from "../backend/src/platform/scope.ts";
import { existingAccount } from "../database/remote-setup.ts";
import { issueOpaqueSecret } from "../backend/src/platform/secrets.ts";
import { addPlatformOperator, issueOperatorSession, setPlatformAccess, setOperatorCredentials } from "../database/operator.ts";
import { verify as verifyPassword } from "argon2";

export async function verifyIam({ fixtures, owner, runtime }) {
  const [a, b, foreign] = fixtures;
  const platform = { tenantId: a.scope.tenantId, applicationId: randomUUID() };
  const app = createApp({
    scoped: (scope, work) => withScope(runtime, scope, work),
    check: async () => {}, close: async () => {},
  });
  const issue = (scope, duty) => issueOperatorSession(owner, {
    ...scope, duty, operatorId: randomUUID(), platform: scope === platform,
  });
  const identity = await issue(platform, "IDENTITY");
  const groups = await issue(platform, "ACCESS");
  const access = await issue(a.scope, "ACCESS");
  const review = await issue(a.scope, "REVIEW");
  const api = (scope, session) => async (method, path, body, expected = 200) => {
    const url = "/api/admin/tenants/" + scope.tenantId + "/applications/" + scope.applicationId + path;
    let req = request(app)[method](url);
    if (session) req = req.set("Authorization", "Bearer " + session.token);
    if (body) req = req.send(body);
    const result = await req;
    assert.equal(result.status, expected, method + " " + path + " got " + result.status + " " + result.body.error);
    return result.body.data;
  };
  const users = api(platform, identity);
  const team = api(platform, groups);
  const roles = api(a.scope, access);
  const check = api(a.scope, review);
  const credentialOperator = await issue(platform, "IDENTITY");
  const password = randomUUID();
  const credentialInput = { ...platform, operatorId: credentialOperator.userId,
    email: "operator-" + randomUUID() + "@example.invalid", password };
  await assert.rejects(setOperatorCredentials(owner, { ...credentialInput, operatorId: a.userId }));
  await assert.rejects(setOperatorCredentials(owner, { ...credentialInput, tenantId: foreign.scope.tenantId }));
  await setOperatorCredentials(owner, credentialInput);
  const credential = await owner.credential.findFirstOrThrow({
    where: { tenantId: platform.tenantId, userId: credentialOperator.userId, revokedAt: null },
  });
  assert.ok(credential.passwordHash.startsWith("$argon2id$"));
  assert.equal(await verifyPassword(credential.passwordHash, password), true);
  await api(platform, credentialOperator)("get", "/users", null, 401);
  await setOperatorCredentials(owner, credentialInput);
  assert.equal(await owner.credential.count({
    where: { tenantId: platform.tenantId, userId: credentialOperator.userId, revokedAt: null },
  }), 1);
  assert.equal(await owner.auditLog.count({ where: { ...platform,
    targetId: credentialOperator.userId, action: "setOperatorCredentials" } }), 2);
  const signedIn = await request(app).post("/api/admin/session").send({
    ...platform, email: credentialInput.email, password: credentialInput.password,
  }).expect(200);
  assert.equal(signedIn.body.data.user.id, credentialOperator.userId);
  assert.equal(signedIn.body.data.user.duty, "IDENTITY");
  await request(app).post("/api/admin/session").send({
    tenantId: platform.tenantId, applicationId: a.scope.applicationId,
    email: credentialInput.email, password: credentialInput.password,
  }).expect(401);
  await api(platform, signedIn.body.data)("get", "/users");
  await request(app).post("/api/admin/session").send({
    ...platform, email: credentialInput.email, password: "incorrect password",
  }).expect(401);
  await request(app).delete("/api/admin/session")
    .set("Authorization", "Bearer " + signedIn.body.data.token)
    .send(platform).expect(200, { data: { signedOut: true } });
  await api(platform, signedIn.body.data)("get", "/users", null, 401);
  const grant = { ...platform, operatorId: credentialOperator.userId, enabled: true };
  const loginAdmin = async () => (await request(app).post("/api/admin/session").send({
    ...platform, email: credentialInput.email, password,
  }).expect(200)).body.data;
  const before = await loginAdmin();
  assert.deepEqual(before.user.duties, ["IDENTITY"]);
  await api(platform, before)("get", "/groups", null, 403);
  await assert.rejects(setPlatformAccess(owner, { ...grant, operatorId: a.userId }));
  await assert.rejects(setPlatformAccess(owner, { ...grant, operatorId: groups.userId }));
  await assert.rejects(setPlatformAccess(owner, { ...grant, applicationId: a.scope.applicationId }));
  await assert.rejects(setPlatformAccess(owner, { ...grant, tenantId: foreign.scope.tenantId }));
  assert.equal(await setPlatformAccess(owner, grant), true);
  await api(platform, before)("get", "/groups", null, 401);
  assert.deepEqual(await existingAccount(owner, platform.tenantId, credentialInput.email, platform.applicationId),
    { operatorDuty: "IDENTITY", platformAccess: true });
  assert.deepEqual(await existingAccount(owner, platform.tenantId, credentialInput.email, a.scope.applicationId),
    { operatorDuty: "IDENTITY", platformAccess: false });
  const shared = await loginAdmin();
  assert.equal(shared.user.id, credentialOperator.userId);
  assert.deepEqual(shared.user.duties, ["IDENTITY", "ACCESS"]);
  const combined = api(platform, shared);
  assert.equal(await setPlatformAccess(owner, grant), false);
  for (const route of ["/users", "/groups", "/group-candidates", "/roles", "/permissions", "/policies"]) {
    await combined("get", route);
  }
  await combined("get", "/users/" + a.userId + "/effective-permissions", null, 403);
  const temporaryGroup = await combined("post", "/groups", { name: "Combined admin" });
  await combined("delete", "/groups/" + temporaryGroup.id);
  assert.equal(await setPlatformAccess(owner, { ...grant, enabled: false }), true);
  await combined("get", "/groups", null, 401);
  const restored = await loginAdmin();
  assert.deepEqual(restored.user.duties, ["IDENTITY"]);
  await api(platform, restored)("get", "/groups", null, 403);
  await api(platform, null)("get", "/users", null, 401);
  await api(b.scope, access)("get", "/roles", null, 401);
  await api(foreign.scope, access)("get", "/roles", null, 401);
  await roles("get", "/groups", null, 403);
  await check("post", "/roles", { name: "escalated" }, 403);
  await team("get", "/users", null, 403);
  await users("get", "/roles", null, 403);
  await users("get", "/users/" + foreign.userId, null, 404);
  await users("patch", "/users/" + foreign.userId, { active: false }, 404);
  await users("patch", "/users/" + groups.userId, { active: false }, 403);
  await roles("patch", "/roles/" + access.roleId, { name: "renamed" }, 403);
  await roles("post", "/permissions", { resource: "iam", action: "identity" }, 403);
  await roles("post", "/roles", { name: "bad", system: true }, 400);
  await roles("delete", "/roles/" + b.roleId, null, 404);
  await roles("put", "/users/" + access.userId + "/roles/" + a.roleId, null, 403);
  await roles("put", "/users/" + foreign.userId + "/roles/" + a.roleId, null, 404);
  const isolated = await issue(b.scope, "ACCESS");
  const second = api(b.scope, isolated);
  await owner.application.update({ where: { id: b.scope.applicationId }, data: { disabledAt: new Date() } });
  await second("get", "/roles", null, 401);
  await owner.application.update({ where: { id: b.scope.applicationId }, data: { disabledAt: null } });
  await second("get", "/permissions");
  const secondMember = await owner.tenantMembership.findFirstOrThrow({ where: { userId: isolated.userId } });
  await owner.userRole.deleteMany({ where: { ...b.scope, membershipId: secondMember.id } });
  await second("get", "/permissions", null, 403);
  console.log("PASS immediate application disable and operator grant revocation");
  console.log("PASS bearer binding, platform boundaries, operator separation, escalation and tenant denial");

  const user = await users("post", "/users", { email: "Sam@example.invalid", profile: { displayName: "Sam" } });
  const path = "/users/" + user.id;
  assert.equal(user.email, "sam@example.invalid");
  const member = await owner.tenantMembership.findFirstOrThrow({ where: { userId: user.id } });
  await users("put", path + "/profile", { displayName: "Sam Example", locale: "en" });
  assert.equal((await users("get", path)).userProfile.locale, "en");
  const secret = issueOpaqueSecret();
  const session = await owner.session.create({ data: {
    ...platform, tokenDigest: secret.digest, membershipId: member.id, expiresAt: new Date(Date.now() + 60000),
  } });
  await api(platform, { token: secret.value })("get", "/users", null, 403);
  const sessions = await users("get", path + "/sessions");
  assert.equal(sessions.length, 1);
  assert.ok(!("tokenDigest" in sessions[0]));
  await users("delete", "/users/" + a.userId + "/sessions/" + session.id, null, 404);
  assert.equal((await users("get", path + "/sessions")).length, 1);
  await users("delete", path + "/sessions/" + session.id);
  await api(platform, { token: secret.value })("get", "/users", null, 401);
  const stale = issueOpaqueSecret();
  await owner.session.create({ data: {
    ...a.scope, membershipId: member.id, userVersion: 0, tokenDigest: stale.digest,
    expiresAt: new Date(Date.now() + 60000),
  } });
  await users("post", path + "/reset-password", { password: randomUUID() });
  await api(a.scope, { token: stale.value })("get", "/roles", null, 401);
  await users("post", path + "/reset-password", { password: randomUUID() });
  assert.equal(await owner.credential.count({ where: { userId: user.id, revokedAt: null } }), 1);
  assert.equal(await owner.credential.count({ where: { userId: user.id } }), 2);
  await users("patch", path, { active: false });
  assert.ok((await users("get", path)).disabledAt);
  await users("patch", path, { active: true, email: "updated@example.invalid" });
  assert.equal((await users("get", path)).disabledAt, null);
  console.log("PASS account lifecycle, credential rotation, profiles and horizontal session denial");

  await users("get", "/group-candidates", null, 403);
  await roles("get", "/group-candidates", null, 403);
  const candidates = await team("get", "/group-candidates");
  assert.ok(candidates.some(item => item.id === user.id && item.active));
  assert.ok(candidates.every(item => ![foreign.userId, identity.userId, groups.userId].includes(item.id)
    && Object.keys(item).sort().join() === "active,id,label"));
  const op = { ...platform, duty: "ACCESS", email: randomUUID() + "@example.invalid", password: randomUUID() };
  assert.deepEqual(await existingAccount(owner, platform.tenantId, credentialInput.email.toUpperCase()),
    { operatorDuty: "IDENTITY" });
  assert.equal(await existingAccount(owner, foreign.scope.tenantId, credentialInput.email), null);
  assert.deepEqual(await existingAccount(owner, platform.tenantId, "updated@example.invalid"), { operatorDuty: null });
  assert.equal(await existingAccount(owner, platform.tenantId, op.email), null);
  await assert.rejects(addPlatformOperator(owner, { ...op, ...a.scope }));
  await assert.rejects(addPlatformOperator(owner, { ...op, tenantId: foreign.scope.tenantId }));
  await assert.rejects(addPlatformOperator(owner, { ...op, email: "updated@example.invalid" }), { code: "P2002" });
  for (const duty of ["ACCESS", "REVIEW"]) {
    const input = { ...op, duty, email: duty.toLowerCase() + op.email };
    const operatorId = await addPlatformOperator(owner, input);
    const login = await request(app).post("/api/admin/session").send({ ...platform, email: input.email, password: op.password }).expect(200);
    const session = login.body.data;
    assert.equal(session.user.id, operatorId);
    assert.equal(session.user.duty, duty);
    const operatorApi = api(platform, session);
    await operatorApi("get", "/groups", null, duty === "ACCESS" ? 200 : 403);
    await operatorApi("get", path + "/effective-permissions", null, duty === "REVIEW" ? 200 : 403);
    await operatorApi("get", "/users", null, 403);
  }
  const group = await team("post", "/groups", { name: "Finance" });
  const groupPath = "/groups/" + group.id;
  await team("patch", groupPath, { name: "Payments" });
  await team("put", groupPath + "/members/" + groups.userId, null, 403);
  await team("put", groupPath + "/members/" + foreign.userId, null, 404);
  await team("put", groupPath + "/members/" + user.id);
  await team("put", groupPath + "/members/" + user.id, null, 409);
  await team("delete", groupPath, null, 409);
  const local = await team("post", "/roles", { name: "platform-reader" });
  await team("put", groupPath + "/roles/" + local.id);
  await roles("put", groupPath + "/roles/" + local.id, null, 404);
  const listed = (await team("get", "/groups")).find(row => row.id === group.id);
  assert.equal(listed.groupMemberships[0].membership.userId, user.id);
  assert.equal(listed.groupRoles[0].role.name, local.name);
  await team("delete", groupPath + "/roles/" + local.id);
  await team("delete", "/roles/" + local.id);
  const unused = await roles("post", "/permissions", { resource: "report", action: "export" });
  await team("delete", "/permissions/" + unused.id, null, 404);
  await roles("delete", "/permissions/" + unused.id);
  console.log("PASS group directory, scoped membership and role management, unused permission removal");
  const reader = await roles("post", "/roles", { name: "invoice-reader", conflictSet: "payments" });
  const manager = await roles("post", "/roles", { name: "manager", rank: 2 });
  const other = await roles("post", "/roles", { name: "auditor", conflictSet: "payments" });
  const action = { resource: "invoice", action: "read" };
  const perm = await roles("post", "/permissions", action);
  const rolePath = "/roles/" + manager.id;
  await roles("patch", rolePath, { name: "lead" });
  await roles("put", "/roles/" + reader.id + "/permissions/" + perm.id);
  await roles("delete", "/permissions/" + perm.id, null, 409);
  await roles("put", rolePath + "/children/" + reader.id);
  await roles("put", "/roles/" + reader.id + "/children/" + manager.id, null, 409);
  const simulate = async (attributes = {}) => (await check("post", "/simulate", {
    ...action, userId: user.id, attributes,
  })).allowed;
  assert.equal(await simulate(), false);
  await roles("put", groupPath + "/roles/" + manager.id);
  assert.equal(await simulate(), true);
  assert.deepEqual((await check("get", path + "/effective-permissions")).permissions, ["invoice.read"]);
  await roles("put", path + "/roles/" + other.id, null, 409);
  assert.equal(await simulate(), true);
  await roles("delete", groupPath + "/roles/" + manager.id);
  await roles("put", path + "/roles/" + manager.id);
  assert.equal(await simulate(), true);
  await roles("delete", path + "/roles/" + manager.id);
  assert.equal(await simulate(), false);
  const now = Date.now();
  for (const start of [-120000, 120000]) {
    await owner.temporaryRoleAssignment.create({ data: {
      ...a.scope, roleId: reader.id, membershipId: member.id,
      startsAt: new Date(now + start), expiresAt: new Date(now + start + 60000),
    } });
  }
  assert.equal(await simulate(), false);
  await roles("post", path + "/temporary-roles", {
    roleId: manager.id, expiresAt: new Date(now - 1000).toISOString(),
  }, 400);
  const temporary = await roles("post", path + "/temporary-roles", {
    roleId: manager.id, expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  assert.equal(await simulate(), true);
  const policy = { permissionId: perm.id, name: "owner", effect: "ALLOW", conditions: { owner: true, locale: "en" } };
  await roles("post", "/policies", policy);
  assert.equal(await simulate({ ownerId: user.id }), true);
  assert.equal(await simulate({ ownerId: a.userId }), false);
  const live = issueOpaqueSecret();
  const current = await owner.user.findUniqueOrThrow({ where: { id: user.id } });
  await owner.session.create({ data: {
    ...a.scope, membershipId: member.id, userVersion: current.sessionVersion, tokenDigest: live.digest,
    expiresAt: new Date(Date.now() + 60000),
  } });
  const enforce = ownerId => withScope(runtime, a.scope, tx =>
    requirePermission(tx, a.scope, "Bearer " + live.value, "invoice", "read", { ownerId }));
  assert.equal(await enforce(user.id), member.id);
  await owner.tenantMembership.update({ where: { id: member.id }, data: { suspendedAt: new Date() } });
  await assert.rejects(enforce(user.id), { status: 401 });
  assert.equal(await simulate({ ownerId: user.id }), false);
  await owner.tenantMembership.update({ where: { id: member.id }, data: { suspendedAt: null } });
  await assert.rejects(enforce(a.userId), { status: 403 });
  const deny = await roles("post", "/policies", { ...policy, effect: "DENY", name: "blocked", conditions: { groupId: group.id } });
  await check("patch", "/policies/" + deny.id, { enabled: false }, 403);
  await team("patch", "/policies/" + deny.id, { enabled: false }, 404);
  await roles("patch", "/policies/" + deny.id, { enabled: false });
  assert.equal(await simulate({ ownerId: user.id }), true);
  await roles("patch", "/policies/" + deny.id, { enabled: true });
  assert.equal(await simulate({ ownerId: user.id }), false);
  await assert.rejects(enforce(user.id), { status: 403 });
  await team("delete", groupPath + "/members/" + user.id);
  assert.equal(await simulate({ ownerId: user.id }), true);
  await roles("delete", path + "/temporary-roles/" + temporary.id);
  assert.equal(await simulate({ ownerId: user.id }), false);
  await roles("delete", rolePath + "/children/" + reader.id);
  await roles("delete", rolePath);
  await team("delete", groupPath);
  assert.ok(await owner.auditLog.count({ where: { ...platform, action: "resetPassword" } }) === 2);
  const adminPermission = await owner.permission.findFirstOrThrow({ where: { ...a.scope, code: "iam.access" } });
  await roles("delete", "/permissions/" + adminPermission.id, null, 403);
  await owner.authorizationPolicy.create({ data: {
    ...a.scope, name: "freeze", effect: "DENY", permissionId: adminPermission.id,
    enabled: true, conditions: { subjectId: access.userId },
  } });
  await roles("post", "/roles", { name: "frozen" }, 403);
  assert.equal(await owner.role.count({ where: { ...a.scope, name: "frozen" } }), 0);
  const expired = issueOpaqueSecret();
  const reviewer = await owner.tenantMembership.findFirstOrThrow({ where: { userId: review.userId } });
  await owner.session.create({ data: {
    ...a.scope, membershipId: reviewer.id, tokenDigest: expired.digest,
    createdAt: new Date(Date.now() - 60000), expiresAt: new Date(Date.now() - 30000),
  } });
  await api(a.scope, { token: expired.value })("get", path + "/effective-permissions", null, 401);
  await owner.session.update({ where: { id: access.sessionId }, data: { revokedAt: new Date() } });
  await roles("get", "/roles", null, 401);
  console.log("PASS group, direct, temporary and inherited grants, cycle prevention, ABAC, conflicts, simulation, audit");
}
