import { z } from "zod";
import { hashPassword } from "../platform/secrets.js";
import { name } from "./authorization.js";
import { empty, registrar, type Routes } from "./routes.js";
import { Failure, target, tenantWrite } from "./security.js";

const email = z.email().max(320).toLowerCase();
const profile = z.strictObject({ displayName: name, locale: name.nullable().optional() });
const fields = { id: true, email: true, disabledAt: true, userProfile: true } as const;
let hashing = false;

export function identity(routes: Routes) {
  const admin = registrar(routes, "IDENTITY", true);
  const sessions = registrar(routes, "IDENTITY");
  admin("get", "/users", "listUsers", empty, async ({ tx }) =>
    tx.user.findMany({ where: { operatorDuty: null }, select: fields, orderBy: { id: "asc" } }));
  admin("get", "/users/:userId", "getUser", empty, async ({ tx, params }) =>
    tx.user.findFirstOrThrow({ where: { id: params.userId, operatorDuty: null }, select: fields }));
  admin("post", "/users", "createUser", z.strictObject({ email, profile: profile.optional() }),
    async ({ tx, scope }, body) => tenantWrite(tx, scope, async () => {
      const { tenantId } = scope;
      const user = await tx.user.create({ data: { tenantId, email: body.email } });
      const userId = user.id;
      await tx.tenantMembership.create({ data: { tenantId, userId } });
      if (body.profile) await tx.userProfile.create({ data: { tenantId, userId, ...body.profile } });
      return tx.user.findUniqueOrThrow({ where: { id: userId }, select: fields });
    }));
  admin("patch", "/users/:userId", "updateUser", z.strictObject({
    email: email.optional(), active: z.boolean().optional(),
  }).refine(value => Object.keys(value).length > 0), async ({ tx, scope, params }, body) => {
    await target(tx, params.userId);
    return tenantWrite(tx, scope, () => tx.user.update({
      where: { id: params.userId, operatorDuty: null },
      data: { email: body.email, disabledAt: body.active === undefined ? undefined : body.active ? null : new Date(),
        sessionVersion: body.active === false || body.email ? { increment: 1 } : undefined },
      select: fields,
    }));
  });
  admin("put", "/users/:userId/profile", "setProfile", profile, async ({ tx, scope, params }, body) => {
    const { userId } = await target(tx, params.userId);
    const key = { tenantId: scope.tenantId, userId };
    return tenantWrite(tx, scope, () => tx.userProfile.upsert({
      where: { tenantId_userId: key }, create: { ...key, ...body }, update: body,
    }));
  });
  admin("post", "/users/:userId/reset-password", "resetPassword",
    z.strictObject({ password: z.string().min(15).max(256) }), async ({ tx, scope, params }, body) => {
      const { userId } = await target(tx, params.userId);
      if (hashing) throw new Failure(429, "busy");
      hashing = true;
      let passwordHash: string;
      try { passwordHash = await hashPassword(body.password); } finally { hashing = false; }
      return tenantWrite(tx, scope, async () => {
        await tx.credential.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
        await tx.credential.create({ data: { tenantId: scope.tenantId, userId, passwordHash } });
        await tx.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
        return { reset: true };
      });
    });
  sessions("get", "/users/:userId/sessions", "listSessions", empty, async ({ tx, params }) => {
    const { id: membershipId, user } = await target(tx, params.userId);
    return tx.session.findMany({
      where: { membershipId, revokedAt: null, expiresAt: { gt: new Date() }, userVersion: user.sessionVersion },
      select: { id: true, createdAt: true, expiresAt: true },
    });
  });
  sessions("delete", "/users/:userId/sessions/:sessionId", "revokeSession", empty,
    async ({ tx, params }) => {
      const member = await target(tx, params.userId);
      return tx.session.update({
        where: { id: params.sessionId, membershipId: member.id, revokedAt: null },
        data: { revokedAt: new Date() }, select: { id: true },
      });
    });
  sessions("delete", "/users/:userId/sessions", "revokeAppSessions", empty, async ({ tx, params }) => {
    const member = await target(tx, params.userId);
    return tx.session.updateMany({ where: { membershipId: member.id, revokedAt: null }, data: { revokedAt: new Date() } });
  });
}
