import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type OperatorDuty } from "../backend/src/generated/client.js";
import { issueOpaqueSecret } from "../backend/src/platform/secrets.js";
import { z } from "zod";

const request = z.strictObject({
  tenantId: z.uuid(), applicationId: z.uuid(), duty: z.enum(["IDENTITY", "ACCESS", "REVIEW"]),
  platform: z.boolean(), operatorId: z.uuid(),
});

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
    await tx.userRole.createMany({ data: [{ ...scope, roleId: role.id, membershipId: member.id }], skipDuplicates: true });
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
  if (!connectionString || process.stdout.isTTY) throw new Error("Use a dedicated operator URL and pipe stdout to a secret consumer");
  const [tenantId, applicationId, duty, operatorId, kind] = process.argv.slice(2);
  if (!["platform", "application"].includes(kind)) throw new Error("Scope kind required");
  const owner = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    const result = await issueOperatorSession(owner, {
      tenantId, applicationId, duty: duty as OperatorDuty, operatorId, platform: kind === "platform",
    });
    process.stdout.write(result.token);
  } finally { await owner.$disconnect(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("Operator provisioning failed. Check scope, role and output destination."); process.exitCode = 1; });
}
