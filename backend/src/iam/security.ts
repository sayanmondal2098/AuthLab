import { createHash } from "node:crypto";
import type { OperatorDuty } from "../generated/client.js";
import { attributes, codePart, decide, effective, type Tx } from "./authorization.js";

export class Failure extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export function forbid(condition: boolean): void {
  if (condition) throw new Failure(403, "forbidden");
}
export type Context = { tenantId: string; applicationId: string };

async function authenticate(tx: Tx, scope: Context, digest: Uint8Array<ArrayBuffer>) {
  // Serialize decisions with mutations of the same tenant, including global deactivation.
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${scope.tenantId}, 0))`;
  const session = await tx.session.findFirst({
    where: { ...scope, tokenDigest: digest, revokedAt: null, expiresAt: { gt: new Date() } },
    include: { application: true, membership: { include: { user: true } } },
  });
  if (!session || session.application.disabledAt || session.membership.suspendedAt ||
      session.membership.user.disabledAt || session.userVersion !== session.membership.user.sessionVersion) {
    throw new Failure(401, "invalid_session");
  }
  return session;
}

// Internal guard for application handlers. Load resource attributes from trusted
// storage in this transaction. Simulation input must never be passed here.
export async function requirePermission(tx: Tx, scope: Context, authorization: string,
  resource: string, action: string, trustedAttributes: unknown) {
  const session = await authenticate(tx, scope, bearer(authorization));
  const code = codePart.parse(resource) + "." + codePart.parse(action);
  const result = await effective(tx, session.membershipId, new Date(), attributes.parse(trustedAttributes));
  forbid(!result.permissions.includes(code));
  return session.membershipId;
}

export async function authorize(tx: Tx, scope: Context, digest: Uint8Array<ArrayBuffer>, duty: OperatorDuty,
  platformOnly: boolean, resourceId?: string) {
  const session = await authenticate(tx, scope, digest);
  const actor = session.membership;
  forbid(platformOnly && !session.application.platform);
  const additionalAccess = session.application.platform && actor.user.operatorDuty === "IDENTITY" && duty === "ACCESS";
  forbid(actor.user.operatorDuty !== duty && !additionalAccess);
  // A combined platform admin must retain both grants and pass both sets of policies.
  if (additionalAccess) await requireDuty(tx, scope, actor.id, actor.userId, "IDENTITY", resourceId);
  await requireDuty(tx, scope, actor.id, actor.userId, duty, resourceId);
  return actor.id;
}

async function requireDuty(tx: Tx, scope: Context, membershipId: string, userId: string,
  duty: OperatorDuty, resourceId?: string) {
  const code = "iam." + duty.toLowerCase();
  const grant = await tx.userRole.findFirst({ where: {
    ...scope, membershipId, role: {
      system: true, name: "@" + code, rolePermissions: { some: { permission: { code } } },
    },
  } });
  forbid(!grant);
  const rules = await tx.authorizationPolicy.findMany({ where: { ...scope, enabled: true, permission: { code } } });
  const groups = await tx.groupMembership.findMany({ where: { membershipId } });
  const profile = await tx.userProfile.findUnique({ where: { tenantId_userId: {
    tenantId: scope.tenantId, userId,
  } } });
  forbid(!decide(new Set([code]), rules.map(rule => ({ ...rule, code })), {
    userId, groups: groups.map(g => g.groupId), locale: profile?.locale,
  }, code, { resourceId }));
}

export function bearer(value?: string) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(value ?? "");
  if (!match) throw new Failure(401, "invalid_session");
  return createHash("sha256").update(match[1]).digest();
}

export async function tenantWrite<T>(tx: Tx, scope: Context, work: () => Promise<T>) {
  // Only authorized platform operations may enter the tenant-only RLS context.
  await tx.$queryRaw`SELECT set_config('authlab.application', '', true)`;
  const result = await work();
  await tx.$queryRaw`SELECT set_config('authlab.application', ${scope.applicationId}, true)`;
  return result;
}

export async function target(tx: Tx, userId: string) {
  const member = await tx.tenantMembership.findFirstOrThrow({
    where: { userId }, include: { user: true },
  });
  forbid(!!member.user.operatorDuty);
  return member;
}
