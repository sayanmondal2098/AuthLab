import { createHash } from "node:crypto";
import { CompactEncrypt, compactDecrypt } from "jose";
import type { AdapterFactory, AdapterPayload } from "oidc-provider";
import { errors } from "oidc-provider";
import type { Store } from "../platform/database.js";
import type { Tx } from "../iam/authorization.js";

export type Issuer = {
  tenantId: string; clients: Record<string, string>; secret: string;
};
export function digest(value: string) {
  return createHash("sha256").update(value).digest("base64url");
}
export function application(config: Issuer, clientId: string) {
  return Object.hasOwn(config.clients, clientId) ? config.clients[clientId] : undefined;
}

export async function client(store: Store, config: Issuer, clientId: string) {
  const applicationId = application(config, clientId);
  if (!applicationId) return;
  const scope = { tenantId: config.tenantId, applicationId };
  return store.scoped(scope, async tx => {
    const registration = await tx.oAuthClient.findFirst({
      where: { ...scope, publicId: clientId, disabledAt: null, secretDigest: null,
        serviceAccountId: null, application: { disabledAt: null, platform: false } },
      include: { redirectUris: true },
    });
    if (!registration?.redirectUris.length) return;
    const redirects = registration.redirectUris.map(r => r.uri);
    for (const uri of redirects) {
      const target = new URL(uri);
      if (target.protocol !== "https:" || target.username || target.password || target.hash ||
          target.href !== uri || uri.includes("*")) return;
    }
    return { client_id: clientId, redirect_uris: redirects, token_endpoint_auth_method: "none" as const,
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] } satisfies AdapterPayload;
  });
}

export async function liveUser(tx: Tx, userId: string) {
  return tx.user.findFirst({ where: { id: userId, disabledAt: null, operatorDuty: null,
    tenantMembership: { is: { suspendedAt: null } } }, select: { id: true, sessionVersion: true } });
}

function account(payload: AdapterPayload) {
  return payload.result?.login?.accountId ?? payload.accountId ?? payload.session?.accountId;
}

export function stateAdapter(store: Store, config: Issuer, encryption: string): AdapterFactory {
  const { tenantId } = config;
  const key = Buffer.from(encryption, "base64url");
  const scoped = <T>(work: (tx: Tx) => Promise<T>) => store.scoped({ tenantId }, work);
  return model => {
    const where = (id: string) => ({ tenantId, model, handle: digest(id) });
    async function read(match: { handle?: string; uid?: string }) {
      return scoped(async tx => {
        const row = await tx.oidcState.findFirst({ where: { tenantId, model, ...match, expiresAt: { gt: new Date() } } });
        if (!row) return;
        const decoded = await compactDecrypt(row.payload, key, {
          keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
        });
        if (decoded.protectedHeader.kid !== tenantId + ":" + model + ":" + row.handle) return;
        const { payload, version } = JSON.parse(Buffer.from(decoded.plaintext).toString()) as {
          payload: AdapterPayload; version?: number;
        };
        const id = account(payload);
        if (id) {
          const user = await liveUser(tx, id);
          if (!user || user.sessionVersion !== version) return;
        }
        if (row.consumedAt) payload.consumed = Math.floor(row.consumedAt.getTime() / 1000);
        return payload;
      });
    }
    return {
      async find(id) {
        if (model === "Client") return client(store, config, id);
        return read({ handle: digest(id) });
      },
      async findByUid(uid) { return read({ uid: digest(uid) }); },
      async findByUserCode() { return undefined; }, // Device flow is disabled.
      async upsert(id, payload, ttl) {
        if (!ttl || ttl <= 0) throw new Error("Missing provider expiry");
        const lookup = where(id);
        await scoped(async tx => {
          const subject = account(payload);
          const user = subject && await liveUser(tx, subject);
          if (subject && !user) throw new errors.InvalidGrant();
          const encrypted = await new CompactEncrypt(Buffer.from(JSON.stringify({
            payload, version: user ? user.sessionVersion : undefined,
          }))).setProtectedHeader({ alg: "dir", enc: "A256GCM",
            kid: tenantId + ":" + model + ":" + lookup.handle }).encrypt(key);
          const data = { payload: encrypted, expiresAt: new Date(Date.now() + ttl * 1000),
            uid: payload.uid ? digest(payload.uid) : null,
            grant: payload.grantId ? digest(payload.grantId) : null };
          await tx.oidcState.upsert({ where: { tenantId_model_handle: lookup },
            create: { ...lookup, ...data }, update: data });
        });
      },
      async consume(id) {
        const result = await scoped(tx => tx.oidcState.updateMany({
          where: { ...where(id), consumedAt: null, expiresAt: { gt: new Date() } },
          data: { consumedAt: new Date() },
        }));
        if (result.count !== 1) throw new errors.InvalidGrant();
      },
      async destroy(id) {
        await scoped(tx => tx.oidcState.deleteMany({ where: where(id) }));
      },
      async revokeByGrantId(grantId) {
        await scoped(tx => tx.oidcState.deleteMany({ where: { tenantId, OR: [
          { grant: digest(grantId) }, { model: "Grant", handle: digest(grantId) },
        ] } }));
      },
    };
  };
}
