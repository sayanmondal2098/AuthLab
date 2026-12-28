import { Router } from "express";
import Provider, { errors } from "oidc-provider";
import { z } from "zod";
import { effective } from "../iam/authorization.js";
import type { Store } from "../platform/database.js";
import { tenantIssuer, verifyTenantAccessToken } from "../platform/issuer.js";
import { interactions } from "./interaction.js";
import { jwks, type Ring } from "./keys.js";
import { application, client, liveUser, stateAdapter, type Issuer } from "./state.js";

const claims = z.object({
  sub: z.uuid(), client_id: z.string(), scope: z.string(), grant_id: z.string(), ver: z.int(),
});

export function mountIssuer(store: Store, config: Issuer, base: string, keys: Ring, proxy: boolean) {
  const { tenantId } = config;
  const issuer = tenantIssuer(base, tenantId);
  const { host, pathname } = new URL(issuer);
  const audience = (app: string) => issuer + "/applications/" + app;
  const publicKeys = jwks(keys);
  const provider = new Provider(issuer, {
    clientBasedCORS(_ctx, origin, registration) {
      return origin !== "null" && registration.redirectUris?.some(uri => new URL(uri).origin === origin) === true;
    },
    renderError(ctx) {
      ctx.type = "text/plain";
      ctx.body = "Authorization failed. Return to the application and try again.";
    },
    adapter: stateAdapter(store, config, keys.encryption),
    jwks: { keys: [{ ...keys.active }] },
    cookies: {
      keys: [keys.cookie],
      names: { session: "_s_" + tenantId, interaction: "_i_" + tenantId, resume: "_r_" + tenantId },
      long: { secure: true, httpOnly: true, sameSite: "lax", path: pathname },
      short: { secure: true, httpOnly: true, sameSite: "lax" },
    },
    responseTypes: ["code"], clientAuthMethods: ["none"],
    scopes: ["openid", "offline_access"],
    claims: { openid: ["sub"] },
    pkce: { required: () => true },
    rotateRefreshToken: true,
    ttl: { AccessToken: 300, IdToken: 300, AuthorizationCode: 60, Interaction: 300,
      Grant: 86400, RefreshToken: 86400, Session: 3600 },
    features: {
      devInteractions: { enabled: false }, dPoP: { enabled: false },
      pushedAuthorizationRequests: { enabled: false }, rpInitiatedLogout: { enabled: false },
      revocation: { enabled: true },
      resourceIndicators: {
        enabled: true, useGrantedResource: () => true,
        getResourceServerInfo(_ctx, resource, registration) {
          const app = application(config, registration.clientId);
          if (!app || resource !== audience(app)) throw new errors.InvalidTarget();
          return { scope: "profile.read", audience: resource, accessTokenFormat: "jwt",
            accessTokenTTL: 300, jwt: { sign: { alg: "RS256" } } };
        },
      },
    },
    interactions: { url: (_ctx, interaction) => pathname + "/interaction/" + interaction.uid },
    async findAccount(_ctx, sub) {
      const user = await store.scoped({ tenantId }, tx => liveUser(tx, sub));
      if (!user) return;
      return { accountId: sub, claims: async () => ({ sub }) };
    },
    async extraTokenClaims(_ctx, token) {
      if (!("accountId" in token) || !token.accountId) throw new errors.InvalidGrant();
      const user = await store.scoped({ tenantId }, tx => liveUser(tx, token.accountId));
      if (!user) throw new errors.InvalidGrant();
      return { ver: user.sessionVersion, grant_id: token.grantId };
    },
  });
  provider.proxy = proxy;
  const route = Router();
  route.use((req, res, next) => {
    // Forwarding is opt-in and requires a TLS terminator that overwrites X-Forwarded-Proto.
    if (req.get("host") !== host || (!req.secure && !(proxy && req.get("x-forwarded-proto") === "https"))) {
      return res.sendStatus(400);
    }
    delete req.headers["x-forwarded-host"];
    res.set("Referrer-Policy", "no-referrer");
    next();
  });
  route.get("/jwks", (_req, res) => {
    res.set({ "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=60" }).json(publicKeys);
  });
  route.use(interactions(provider, store, config));
  route.get("/applications/:applicationId/me", async (req, res) => {
    const unauthorized = () => res.set("WWW-Authenticate", 'Bearer error="invalid_token"').sendStatus(401);
    const token = /^Bearer ([\w.-]+)$/i.exec(req.get("authorization") ?? "")?.[1];
    const applicationId = req.params.applicationId;
    if (!token || !Object.values(config.clients).includes(applicationId)) return unauthorized();
    const result = claims.safeParse(await verifyTenantAccessToken(token, base, tenantId,
      audience(applicationId), publicKeys).catch(() => null));
    if (!result.success) return unauthorized();
    const { sub, ver, client_id, grant_id, scope } = result.data;
    if (application(config, client_id) !== applicationId || !await client(store, config, client_id)) return unauthorized();
    const grant = await provider.Grant.find(grant_id);
    if (!grant || grant.accountId !== sub || grant.clientId !== client_id) return unauthorized();
    if (!scope.split(" ").includes("profile.read")) return res.sendStatus(403);
    const profile = await store.scoped({ tenantId, applicationId }, async tx => {
      const member = await tx.tenantMembership.findFirst({ where: { userId: sub, suspendedAt: null,
        user: { operatorDuty: null, sessionVersion: ver, disabledAt: null } } });
      if (!member) return null;
      const decision = await effective(tx, member.id, new Date(), { ownerId: sub, resourceId: sub });
      if (!decision.permissions.includes("profile.read")) return false;
      const fields = await tx.userProfile.findFirst({ where: { userId: sub }, select: { displayName: true, locale: true } });
      return { sub, ...fields };
    });
    if (profile === null) return unauthorized();
    if (!profile) return res.sendStatus(403);
    return res.json(profile);
  });
  route.use(provider.callback());
  return { pathname, route };
}
