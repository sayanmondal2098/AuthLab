import { Router, json } from "express";
import * as oidc from "openid-client";
import { z } from "zod";
import type { Store } from "../platform/database.js";
import { digest } from "../oidc/state.js";
import { createOperatorSession } from "./operator-session.js";

const settings = z.strictObject({
  issuer: z.url({ protocol: /^https$/ }), clientId: z.string().min(1),
  clientSecret: z.string().min(1).optional(),
  redirectUri: z.url(), tenantId: z.uuid().lowercase(), applicationId: z.uuid().lowercase(),
  operators: z.array(z.strictObject({ subject: z.string().min(1), operatorId: z.uuid() })).min(1),
});
const completion = z.strictObject({
  state: z.string().min(32).max(128), verifier: z.string().min(43).max(128),
  code: z.string().min(1).max(4096), iss: z.string().optional(),
});

export function consoleProvider(raw: string, production: boolean, transport?: oidc.CustomFetch) {
  const config = settings.parse(JSON.parse(raw));
  const { tenantId, issuer, clientId, clientSecret, redirectUri } = config;
  const google = issuer === "https://accounts.google.com";
  if (google !== Boolean(clientSecret)) throw new Error("Only Google web clients require a client secret");
  const method = google ? "client_secret_post" : "none";
  const redirect = new URL(redirectUri);
  const provider = new URL(issuer);
  const loopback = !production && redirect.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(redirect.hostname);
  if ((!loopback && redirect.protocol !== "https:") || redirect.search || redirect.hash ||
    redirect.username || redirect.password || provider.username || provider.password ||
    provider.search || provider.hash || provider.pathname.toLowerCase().replace(/\/+$/, "").endsWith("/tenants/" + tenantId) ||
    new Set(config.operators.map(binding => binding.subject)).size !== config.operators.length) {
    throw new Error("Invalid console issuer settings");
  }
  let cached: oidc.Configuration | undefined;
  const discover = async () => {
    if (!cached) {
      const discovered = await oidc.discovery(provider, clientId, { token_endpoint_auth_method: method },
        clientSecret ? oidc.ClientSecretPost(clientSecret) : oidc.None(), {
          execute: [oidc.enableNonRepudiationChecks], timeout: 8,
          ...(transport ? { [oidc.customFetch]: transport } : {}) });
      const metadata = discovered.serverMetadata();
      const endpoints = [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri];
      if (metadata.issuer !== issuer || endpoints.some(endpoint => !endpoint || new URL(endpoint).protocol !== "https:") ||
          !metadata.response_types_supported?.includes("code") ||
          (metadata.code_challenge_methods_supported && !metadata.code_challenge_methods_supported.includes("S256")) ||
          (google && metadata.token_endpoint !== "https://oauth2.googleapis.com/token") ||
          (metadata.token_endpoint_auth_methods_supported && !metadata.token_endpoint_auth_methods_supported.includes(method))) {
        throw new Error("Provider is incompatible with the configured client authentication or S256 PKCE");
      }
      cached = discovered;
    }
    return cached;
  };
  return { config, discover };
}

export function consoleOidc(store: Store, raw: string, production: boolean, transport?: oidc.CustomFetch) {
  const { config, discover } = consoleProvider(raw, production, transport);
  const { tenantId, applicationId, issuer, clientId, redirectUri } = config;
  const router = Router();
  const path = "/api/admin/oidc";
  router.get(path, (_req, res) => res.json({ data: { redirectUri } }));
  router.post(path + "/start", async (req, res) => {
    if (!req.is("application/json")) return res.sendStatus(415);
    try {
      const connection = await discover();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const verifier = oidc.randomPKCECodeVerifier();
      const url = oidc.buildAuthorizationUrl(connection, {
        redirect_uri: redirectUri, scope: "openid", response_type: "code", state, nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
      });
      await store.scoped({ tenantId }, tx => tx.oidcState.create({ data: {
        tenantId, model: "ConsoleLogin", handle: digest(state + ":" + verifier),
        payload: nonce, expiresAt: new Date(Date.now() + 300000),
      } }));
      res.json({ data: { url: url.href, state, verifier } });
    } catch { res.status(503).json({ error: "issuer_unavailable" }); }
  });
  router.post(path + "/finish", json({ limit: "8kb", inflate: false }), async (req, res) => {
    const result = completion.safeParse(req.body);
    if (!result.success) return res.status(400).json({ error: "invalid_response" });
    const { state, verifier, code, iss } = result.data;
    try {
      const nonce = await store.scoped({ tenantId }, async tx => {
        const where = { tenantId, model: "ConsoleLogin", handle: digest(state + ":" + verifier),
          expiresAt: { gt: new Date() }, consumedAt: null };
        const { count } = await tx.oidcState.updateMany({ where, data: { consumedAt: new Date() } });
        if (count !== 1) throw new Error("Unknown login");
        return (await tx.oidcState.findFirstOrThrow({ where: {
          tenantId, model: where.model, handle: where.handle,
        } })).payload;
      });
      const callback = new URL(redirectUri);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", state);
      if (iss) callback.searchParams.set("iss", iss);
      const tokens = await oidc.authorizationCodeGrant(await discover(), callback, {
        expectedState: state, expectedNonce: nonce, pkceCodeVerifier: verifier, idTokenExpected: true,
      });
      const claims = tokens.claims();
      const binding = config.operators.find(entry => entry.subject === claims?.sub);
      if (!binding || claims?.iss !== issuer || (claims.azp !== undefined && claims.azp !== clientId)) {
        throw new Error("Unbound identity");
      }
      const session = await createOperatorSession(store, { tenantId, applicationId }, binding.operatorId);
      res.json({ data: session });
    } catch { res.status(401).json({ error: "invalid_oidc_login" }); }
  });
  return router;
}
