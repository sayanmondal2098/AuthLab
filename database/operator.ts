import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type OperatorDuty, type Prisma } from "../backend/src/generated/client.js";
import { hashPassword, issueOpaqueSecret } from "../backend/src/platform/secrets.js";
import { z } from "zod";

const request = z.strictObject({
  tenantId: z.uuid(), applicationId: z.uuid(), duty: z.enum(["IDENTITY", "ACCESS", "REVIEW"]),
  platform: z.boolean(), operatorId: z.uuid(),
});
const credentialsRequest = z.strictObject({
  tenantId: z.uuid(), applicationId: z.uuid(), operatorId: z.uuid(),
  email: z.email().max(320).toLowerCase(), password: z.string().min(15).max(256),
});

export async function setOperatorCredentials(owner: PrismaClient, input: z.infer<typeof credentialsRequest>) {
  const { tenantId, applicationId, operatorId, email, password } = credentialsRequest.parse(input);
  const passwordHash = await hashPassword(password);
  await owner.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tenantId}, 0))`;
    await tx.$queryRaw`SELECT set_config('authlab.tenant', ${tenantId}, true), set_config('authlab.application', ${applicationId}, true)`;
    await tx.application.findFirstOrThrow({ where: { id: applicationId, tenantId, platform: true, disabledAt: null } });
    await tx.$queryRaw`SELECT set_config('authlab.application', '', true)`;
    const user = await tx.user.findFirst({
      where: { id: operatorId, tenantId, operatorDuty: { not: null }, disabledAt: null,
        tenantMembership: { is: { suspendedAt: null } } },
      select: { id: true },
    });
    if (!user) throw new Error("Invalid operator");
    await tx.credential.updateMany({ where: { tenantId, userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() } });
    await tx.credential.create({ data: { tenantId, userId: user.id, passwordHash } });
    await tx.user.update({ where: { id: user.id }, data: { email, sessionVersion: { increment: 1 } } });
    await tx.$queryRaw`SELECT set_config('authlab.application', ${applicationId}, true)`;
    await tx.auditLog.create({ data: { tenantId, applicationId, action: "setOperatorCredentials",
      targetId: user.id, outcome: "success" } });
  });
}

async function grantDuty(tx: Prisma.TransactionClient, scope: { tenantId: string; applicationId: string },
  duty: OperatorDuty, membershipId: string) {
  const code = "iam." + duty.toLowerCase();
  const roleKey = { ...scope, name: "@" + code };
  const role = await tx.role.upsert({
    where: { tenantId_applicationId_name: roleKey }, update: {}, create: { ...roleKey, system: true },
  });
  if (!role.system) throw new Error("Reserved role collision");
  const permission = await tx.permission.upsert({
    where: { tenantId_applicationId_code: { ...scope, code } }, update: {}, create: { ...scope, code },
  });
  await tx.rolePermission.createMany({ data: [{ ...scope, roleId: role.id, permissionId: permission.id }], skipDuplicates: true });
  await tx.userRole.createMany({ data: [{ ...scope, roleId: role.id, membershipId }], skipDuplicates: true });
  return role;
}

// Offline only. This cannot turn a directory user or reviewer into an administrator.
export async function setPlatformAccess(owner: PrismaClient, input: {
  tenantId: string; applicationId: string; operatorId: string; enabled: boolean;
}) {
  const { tenantId, applicationId, operatorId, enabled } = request.pick({
    tenantId: true, applicationId: true, operatorId: true,
  }).extend({ enabled: z.boolean() }).parse(input);
  const scope = { tenantId, applicationId };
  return owner.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tenantId}, 0))`;
    await tx.$queryRaw`SELECT set_config('authlab.tenant', ${tenantId}, true), set_config('authlab.application', ${applicationId}, true)`;
    await tx.application.findFirstOrThrow({ where: { id: applicationId, tenantId, platform: true, disabledAt: null } });
    const member = await tx.tenantMembership.findFirstOrThrow({
      where: { tenantId, userId: operatorId, suspendedAt: null, user: { operatorDuty: "IDENTITY", disabledAt: null } },
      select: { id: true },
    });
    const key = { ...scope, membershipId: member.id };
    await tx.userRole.findFirstOrThrow({ where: { ...key, role: { system: true, name: "@iam.identity",
      rolePermissions: { some: { permission: { code: "iam.identity" } } } } } });
    const link = await tx.userRole.findFirst({ where: { ...key, role: { system: true, name: "@iam.access" } } });
    if (!!link === enabled) return false;
    if (enabled) await grantDuty(tx, scope, "ACCESS", member.id);
    else await tx.userRole.delete({ where: { id: link!.id } });
    await tx.session.updateMany({ where: { ...key, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.auditLog.create({ data: { ...scope, targetId: operatorId,
      action: enabled ? "grantPlatformAccess" : "revokePlatformAccess", outcome: "success" } });
    return true;
  }, { timeout: 20000 });
}

const newOperator = credentialsRequest.omit({ operatorId: true }).extend({
  duty: z.enum(["ACCESS", "REVIEW"]),
});

// Trusted offline command only. Never elevate an existing identity or create a session.
export async function addPlatformOperator(owner: PrismaClient, input: z.infer<typeof newOperator>) {
  const { tenantId, applicationId, duty, email, password } = newOperator.parse(input);
  const scope = { tenantId, applicationId };
  const passwordHash = await hashPassword(password);
  return owner.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tenantId}, 0))`;
    await tx.$queryRaw`SELECT set_config('authlab.tenant', ${tenantId}, true), set_config('authlab.application', ${applicationId}, true)`;
    await tx.application.findFirstOrThrow({ where: { id: applicationId, tenantId, platform: true, disabledAt: null } });
    await tx.$queryRaw`SELECT set_config('authlab.application', '', true)`;
    const user = await tx.user.create({ data: { tenantId, email, operatorDuty: duty } });
    const member = await tx.tenantMembership.create({ data: { tenantId, userId: user.id } });
    await tx.credential.create({ data: { tenantId, userId: user.id, passwordHash } });
    await tx.$queryRaw`SELECT set_config('authlab.application', ${applicationId}, true)`;
    await grantDuty(tx, scope, duty, member.id);
    await tx.auditLog.create({ data: { ...scope, action: "addPlatformOperator", targetId: user.id, outcome: "success" } });
    return user.id;
  });
}

// Operator-only provisioning. Never convert an ordinary user or reuse a custom role.
export function issueOperatorSession(owner: PrismaClient, input: z.infer<typeof request>) {
  const { tenantId, applicationId, duty, platform, operatorId } = request.parse(input);
  const scope = { tenantId, applicationId };
  return owner.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tenantId}, 0))`;
    await tx.$queryRaw`SELECT set_config('authlab.tenant', ${tenantId}, true), set_config('authlab.application', '', true)`;
    const user = await tx.user.upsert({
      where: { id: operatorId }, update: {},
      create: { id: operatorId, tenantId, operatorDuty: duty, email: randomUUID() + "@operators.invalid" },
    });
    if (user.tenantId !== tenantId || user.operatorDuty !== duty || user.disabledAt) throw new Error("Invalid operator");
    const member = await tx.tenantMembership.upsert({
      where: { tenantId_userId: { tenantId, userId: user.id } },
      create: { tenantId, userId: user.id }, update: {},
    });
    if (member.suspendedAt) throw new Error("Suspended operator");
    await tx.$queryRaw`SELECT set_config('authlab.application', ${applicationId}, true)`;
    if (platform) await tx.application.upsert({
      where: { id: applicationId }, update: {},
      create: { tenantId, id: applicationId, platform, name: "Platform", slug: "authlab-platform" },
    });
    await tx.application.findFirstOrThrow({ where: { tenantId, id: applicationId, platform, disabledAt: null } });
    const role = await grantDuty(tx, scope, duty, member.id);
    const { digest, value } = issueOpaqueSecret();
    const expiresAt = new Date(Date.now() + 900000);
    const session = await tx.session.create({ data: {
      ...scope, membershipId: member.id, tokenDigest: digest, expiresAt, userVersion: user.sessionVersion,
    } });
    await tx.auditLog.create({ data: { ...scope, action: "issueOperatorSession", targetId: session.id, outcome: "success" } });
    return { token: value, sessionId: session.id, userId: user.id, roleId: role.id, expiresAt };
  });
}

async function main() {
  const connectionString = process.env.AUTHLAB_OPERATOR_URL;
  if (!connectionString) throw new Error("Use a dedicated operator URL");
  const args = process.argv.slice(2);
  const owner = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    if (args[0] === "credentials") {
      if (process.stdin.isTTY || args.length !== 4) throw new Error("Pipe credential input");
      const [email, password] = z.tuple([z.string(), z.string()]).parse(JSON.parse(readFileSync(0, "utf8")));
      await setOperatorCredentials(owner, { tenantId: args[1], applicationId: args[2], operatorId: args[3],
        email, password });
      return;
    }
    if (process.stdout.isTTY) throw new Error("Pipe stdout to a secret consumer");
    const [tenantId, applicationId, duty, operatorId, kind] = args;
    if (!["platform", "application"].includes(kind)) throw new Error("Scope kind required");
    const result = await issueOperatorSession(owner, {
      tenantId, applicationId, duty: duty as OperatorDuty, operatorId, platform: kind === "platform",
    });
    process.stdout.write(result.token);
  } finally { await owner.$disconnect(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("Operator provisioning failed. Check scope, role and output destination."); process.exitCode = 1; });
}
