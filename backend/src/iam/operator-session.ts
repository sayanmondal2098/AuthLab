import { createHash } from "node:crypto";
import { Router, json, type ErrorRequestHandler } from "express";
import { verify } from "argon2";
import { z } from "zod";
import type { Store } from "../platform/database.js";
import { issueOpaqueSecret } from "../platform/secrets.js";
import { authorize, bearer, Failure } from "./security.js";

const credentials = z.strictObject({
  tenantId: z.uuid(),
  applicationId: z.uuid(),
  email: z.email().max(320).toLowerCase(),
  password: z.string().min(1).max(256),
});
const scopeInput = credentials.pick({ tenantId: true, applicationId: true });
let pending = 0;

function loginKey(window: number, applicationId: string, email: string) {
  return createHash("sha256").update(`${window}:${applicationId}:${email}`).digest("base64url");
}

export async function signIn(store: Store, input: z.infer<typeof credentials>) {
  if (pending >= 2) throw new Failure(429, "busy");
  pending++;
  try {
    const window = Math.floor(Date.now() / 300000);
    const key = { tenantId: input.tenantId, model: "OperatorLoginLimit",
      handle: loginKey(window, input.applicationId, input.email) };
    const attempt = await store.scoped({ tenantId: input.tenantId }, async tx => {
      const counter = await tx.oidcState.upsert({
        where: { tenantId_model_handle: key },
        create: { ...key, payload: "", attempts: 1, expiresAt: new Date((window + 1) * 300000) },
        update: { attempts: { increment: 1 } },
      });
      if (counter.attempts > 8) return { limited: true as const };
      const credential = await tx.credential.findFirst({
        where: { revokedAt: null, user: { tenantId: input.tenantId, email: input.email,
          disabledAt: null, operatorDuty: { not: null },
          tenantMembership: { is: { suspendedAt: null } } } },
        select: { passwordHash: true, userId: true },
      });
      return credential ? { limited: false as const, credential } : { limited: false as const };
    });
    if (attempt.limited) throw new Failure(429, "busy");
    if (!attempt.credential || !attempt.credential.passwordHash.startsWith("$argon2id$") ||
        !await verify(attempt.credential.passwordHash, input.password)) {
      throw new Failure(401, "invalid_credentials");
    }

    return await createOperatorSession(store, input, attempt.credential.userId, {
      email: input.email, hash: attempt.credential.passwordHash,
    });
  } finally {
    pending--;
  }
}

export async function createOperatorSession(store: Store, input: z.infer<typeof scopeInput>,
  operatorId: string, password?: { email: string; hash: string }) {
  return store.scoped({ tenantId: input.tenantId }, async tx => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${input.tenantId}, 0))`;
    const user = await tx.user.findFirst({
      where: { id: operatorId, tenantId: input.tenantId, email: password?.email,
        disabledAt: null, operatorDuty: { not: null },
        tenantMembership: { is: { suspendedAt: null } } },
      include: { tenantMembership: true },
    });
    const currentCredential = !password || await tx.credential.findFirst({
      where: { userId: operatorId, revokedAt: null,
        passwordHash: password.hash },
      select: { id: true },
    });
    await tx.$queryRaw`SELECT set_config('authlab.application', ${input.applicationId}, true)`;
    const application = await tx.application.findFirst({
      where: { id: input.applicationId, tenantId: input.tenantId, disabledAt: null },
      select: { id: true, platform: true },
    });
    if (!application || !user || !user.tenantMembership || !currentCredential || !user.operatorDuty ||
        (user.operatorDuty === "IDENTITY" && !application.platform)) {
      throw new Failure(401, "invalid_credentials");
    }
    const secret = issueOpaqueSecret();
    const expiresAt = new Date(Date.now() + 900000);
    const session = await tx.session.create({ data: {
      tenantId: input.tenantId, applicationId: input.applicationId,
      membershipId: user.tenantMembership.id, tokenDigest: secret.digest,
      expiresAt, userVersion: user.sessionVersion,
    } });
    try {
      await authorize(tx, { tenantId: input.tenantId, applicationId: input.applicationId },
        secret.digest, user.operatorDuty, user.operatorDuty === "IDENTITY");
    } catch (error) {
      if (error instanceof Failure && error.status === 403) {
        throw new Failure(401, "invalid_credentials");
      }
      throw error;
    }
    const duties: (typeof user.operatorDuty)[] = [user.operatorDuty];
    for (const duty of ["ACCESS", "REVIEW"] as const) {
      if (!application.platform || duty === user.operatorDuty) continue;
      try {
        await authorize(tx, { tenantId: input.tenantId, applicationId: input.applicationId },
          secret.digest, duty, true);
        duties.push(duty);
      } catch (error) {
        if (!(error instanceof Failure && error.status === 403)) throw error;
      }
    }
    await tx.auditLog.create({ data: {
      tenantId: input.tenantId, applicationId: input.applicationId,
      actorId: user.tenantMembership.id, action: "operatorSignIn", targetId: session.id, outcome: "success",
    } });
    return {
      token: secret.value, sessionId: session.id, expiresAt,
      user: { id: user.id, email: user.email, duty: user.operatorDuty, duties },
      scope: { tenantId: input.tenantId, applicationId: input.applicationId, platform: application.platform },
    };
  });
}

export async function signOut(store: Store, scope: z.infer<typeof scopeInput>, digest: ReturnType<typeof bearer>) {
  return store.scoped(scope, async tx => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${scope.tenantId}, 0))`;
    const session = await tx.session.findFirst({
      where: { ...scope, tokenDigest: digest, revokedAt: null, expiresAt: { gt: new Date() } },
      include: { membership: { include: { user: true } } },
    });
    if (!session || session.membership.suspendedAt || session.membership.user.disabledAt ||
        session.userVersion !== session.membership.user.sessionVersion) {
      throw new Failure(401, "invalid_session");
    }
    await tx.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    await tx.auditLog.create({ data: {
      ...scope, actorId: session.membershipId,
      action: "operatorSignOut", targetId: session.id, outcome: "success",
    } });
    return { signedOut: true };
  });
}

export function operatorSessionRouter(store?: Store) {
  const router = Router();
  const parse = json({ limit: "4kb", inflate: false });
  router.post("/api/admin/session", parse, async (req, res, next) => {
    try {
      const input = credentials.parse(req.body);
      if (!store) throw new Failure(503, "unavailable");
      res.json({ data: await signIn(store, input) });
    } catch (error) { next(error); }
  });
  router.delete("/api/admin/session", parse, async (req, res, next) => {
    try {
      if (!store) throw new Failure(503, "unavailable");
      const scope = scopeInput.parse(req.body);
      const digest = bearer(req.get("authorization"));
      const result = await signOut(store, scope, digest);
      res.json({ data: result });
    } catch (error) { next(error); }
  });
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof Failure) {
      res.status(error.status).json({ error: error.message, requestId: res.locals.requestId });
    } else if (error instanceof z.ZodError || error?.type === "entity.parse.failed") {
      res.status(400).json({ error: "invalid_request", requestId: res.locals.requestId });
    } else if (error?.status === 413 || error?.status === 415) {
      res.status(error.status).json({ error: "invalid_body", requestId: res.locals.requestId });
    } else next(error);
  };
  router.use(errors);
  return router;
}
