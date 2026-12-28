import { randomUUID } from "node:crypto";
import { consoleOidc } from "../backend/src/iam/console-oidc.ts";
import { issueOperatorSession } from "../database/operator.ts";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { jwtVerify, createLocalJWKSet, decodeProtectedHeader } from "jose";
import request from "supertest";
import { issuerRouter } from "../backend/src/oidc/setup.ts";
import { rotate } from "../backend/src/oidc/keys.ts";
import { readConfig } from "../backend/src/platform/config.ts";
import { hashPassword } from "../backend/src/platform/secrets.ts";
import { createApp } from "../backend/src/app.ts";
import { withScope } from "../backend/src/platform/scope.ts";

export async function verifyOidc({ fixtures, owner, runtime }) {
  const [a, b, foreign] = fixtures;
  const { tenantId, applicationId } = a.scope;
  const password = randomBytes(24).toString("hex");
  await owner.credential.updateMany({ where: { userId: a.userId }, data: { revokedAt: new Date() } });
  await owner.credential.create({ data: { tenantId, userId: a.userId, passwordHash: await hashPassword(password) } });
  const redirect_uri = "https://client.example.invalid/callback";
  const client_id = "demo";
  const client = await owner.oAuthClient.create({ data: { ...a.scope, publicId: client_id } });
  await owner.redirectUri.create({ data: { ...a.scope, clientId: client.id, uri: redirect_uri } });
  const permission = await owner.permission.create({ data: { ...a.scope, code: "profile.read" } });
  const link = await owner.rolePermission.create({ data: { ...a.scope, roleId: a.roleId, permissionId: permission.id } });
  const base = "https://auth.example.invalid";
  const prefix = "/tenants/" + tenantId;
  const issuer = base + prefix;
  const resource = issuer + "/applications/" + applicationId;
  const store = { scoped: (scope, fn) => withScope(runtime, scope, fn), check: async () => {}, close: async () => {} };
  const config = readConfig({ NODE_ENV: "test", ISSUER_BASE_URL: base, OIDC_TRUST_PROXY: "true",
    OIDC_TENANTS: JSON.stringify([
      { tenantId, clients: { demo: applicationId, second: b.scope.applicationId }, secret: "local:RING" },
      { tenantId: foreign.scope.tenantId, clients: { demo: foreign.scope.applicationId }, secret: "local:SECOND" },
    ]),
  });
  const initial = await rotate("init", tenantId);
  const second = await rotate("init", foreign.scope.tenantId);
  const server = async keys => createApp(store, undefined, await issuerRouter(config, store, {
    RING: JSON.stringify(keys), SECOND: JSON.stringify(second),
  }));
  let app = await server(initial);
  const cookies = new Map();
  const headers = { host: new URL(base).host, "X-Forwarded-Proto": "https" };
  async function send(path, form, token) {
    const url = new URL(path, base);
    assert.equal(url.origin, base);
    let req = request(app)[form ? "post" : "get"](url.pathname + url.search).set(headers);
    if (token) req = req.set("Authorization", "Bearer " + token);
    const cookie = [...cookies.values()].filter(c => url.pathname.startsWith(c.path)).map(c => c.value).join("; ");
    if (cookie) req = req.set("Cookie", cookie);
    if (form) req = req.type("form").set("Origin", url.pathname.includes("/interaction/") ? base : new URL(redirect_uri).origin).send(form);
    const res = await req;
    for (const item of res.headers["set-cookie"] ?? []) {
      const value = item.split(";")[0];
      const cookiePath = /; path=([^;]+)/i.exec(item)?.[1] ?? "/";
      cookies.set(cookiePath + value.split("=")[0], { value, path: cookiePath });
    }
    return res;
  }
  const discovery = (await send(prefix + "/.well-known/openid-configuration")).body;
  assert.equal(discovery.issuer, issuer);
  assert.equal(discovery.jwks_uri, issuer + "/jwks");
  assert.deepEqual(discovery.code_challenge_methods_supported, ["S256"]);
  const publicSet = (await send(discovery.jwks_uri)).body;
  assert.equal(publicSet.keys.length, 1);
  assert.ok(!publicSet.keys[0].d);
  assert.equal((await request(app).get(prefix + "/jwks")).status, 400);
  const code_verifier = randomBytes(32).toString("base64url");
  const params = { client_id, redirect_uri, response_type: "code", scope: "openid offline_access profile.read",
    resource, state: "test-state", nonce: "test-nonce", prompt: "consent",
    code_challenge: createHash("sha256").update(code_verifier).digest("base64url"), code_challenge_method: "S256" };
  const auth = input => send(discovery.authorization_endpoint + "?" + new URLSearchParams(input));
  const unsafe = await auth({ ...params, redirect_uri: "https://wrong.example.invalid/" });
  assert.equal(unsafe.status, 400);
  const { code_challenge, code_challenge_method, ...without } = params;
  const missing = await auth(without);
  assert.equal(new URL(missing.headers.location).searchParams.get("error"), "invalid_request");
  let step = await auth(params);
  for (let i = 0; i < 10; i++) {
    assert.ok([302,303].includes(step.status), "authorization status " + step.status);
    const next = new URL(step.headers.location, base);
    if (next.origin !== base) break;
    step = await send(next.href);
    if (step.status !== 200) continue;
    if (step.text.includes('name="email"')) {
      assert.equal((await request(app).post(next.pathname).set(headers).type("form").send({ decision: "login" })).status, 403);
      const form = { decision: "login", email: "alex@example.invalid", password };
      assert.equal((await send(next.href, { ...form, password: "invalid" })).status, 401);
      step = await send(next.href, form);
      app = await server(initial);
    } else {
      assert.ok(step.text.includes("Allow access"), "expected consent");
      step = await send(next.href, { decision: "allow" });
    }
  }
  const callback = new URL(step.headers.location);
  assert.equal(callback.origin + callback.pathname, redirect_uri);
  assert.equal(callback.searchParams.get("state"), params.state);
  assert.ok(callback.searchParams.has("code"), callback.searchParams.get("error") ?? "no code");
  const exchange = { grant_type: "authorization_code", code: callback.searchParams.get("code"), client_id, redirect_uri, code_verifier, resource };
  const tokens = await send(discovery.token_endpoint, exchange);
  assert.equal(tokens.status, 200, "exchange " + tokens.body.error_description);
  const { access_token, id_token, refresh_token } = tokens.body;
  const identity = await jwtVerify(id_token, createLocalJWKSet(publicSet), { issuer, audience: client_id });
  assert.equal(identity.payload.sub, a.userId);
  assert.equal(identity.payload.nonce, params.nonce);
  assert.ok(refresh_token);
  const profile = userToken => send(resource + "/me", undefined, userToken);
  assert.equal((await profile(id_token)).status, 401);
  assert.equal((await profile(access_token)).body.sub, a.userId);
  assert.equal((await send(issuer + "/applications/" + b.scope.applicationId + "/me", undefined, access_token)).status, 401);
  assert.equal((await send("/tenants/" + foreign.scope.tenantId + "/applications/" + foreign.scope.applicationId + "/me", undefined, access_token)).status, 401);
  console.log("PASS issuer discovery, HTTPS, PKCE, login, consent, restart, ID token and tenant JWT boundaries");
  const prepared = await rotate("prepare", tenantId, JSON.stringify(initial));
  const active = await rotate("activate", tenantId, JSON.stringify(prepared));
  app = await server(active);
  assert.equal((await profile(access_token)).status, 200);
  const refresh = { grant_type: "refresh_token", client_id, refresh_token, resource };
  const fresh = await send(discovery.token_endpoint, refresh);
  assert.equal(fresh.status, 200, "refresh " + fresh.body.error_description);
  assert.notEqual(fresh.body.refresh_token, refresh_token);
  assert.equal(decodeProtectedHeader(fresh.body.access_token).kid, active.active.kid);
  assert.equal((await profile(fresh.body.access_token)).status, 200);
  await owner.rolePermission.delete({ where: { id: link.id } });
  assert.equal((await profile(fresh.body.access_token)).status, 403);
  assert.equal((await send(discovery.token_endpoint, refresh)).status, 400);
  assert.equal((await send(discovery.token_endpoint, exchange)).status, 400);
  console.log("PASS signing overlap, refresh rotation, replay rejection and live permission removal");

  // The test RP talks to the actual provider through supertest, without an external network dependency.
  const platform = { tenantId: foreign.scope.tenantId, applicationId: randomUUID() };
  const op = await issueOperatorSession(owner, { ...platform, platform: true, operatorId: randomUUID(), duty: "IDENTITY" });
  const transport = async (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, base);
    let outbound = request(app)[options.method.toLowerCase()](target.pathname + target.search).set(headers);
    if (options.body) outbound = outbound.type("form").send(options.body.toString());
    const resp = await outbound;
    return new Response(resp.text, { status: resp.status, headers: { "Content-Type": "application/json" } });
  };
  const relyingParty = createApp(store, undefined, consoleOidc(store, JSON.stringify({
    ...platform, issuer, clientId: client_id, redirectUri: redirect_uri,
    operators: [{ subject: a.userId, operatorId: op.userId }],
  }), true, transport));
  const begin = await request(relyingParty).post("/api/admin/oidc/start").send({}).expect(200);
  const { state, verifier, url } = begin.body.data;
  let browser = await send(url);
  for (let i = 0; i < 10; i++) {
    const location = new URL(browser.headers.location, base);
    if (location.origin !== base) break;
    browser = await send(location.href);
    if (browser.status === 200) {
      browser = await send(location.href, browser.text.includes('name="email"')
        ? { decision: "login", email: "alex@example.invalid", password } : { decision: "allow" });
    }
  }
  const end = new URL(browser.headers.location);
  assert.equal(end.origin + end.pathname, redirect_uri);
  assert.equal(end.searchParams.get("state"), state);
  const finish = { code: end.searchParams.get("code"), state, verifier, iss: end.searchParams.get("iss") ?? undefined };
  const redeem = values => request(relyingParty).post("/api/admin/oidc/finish").send(values);
  await redeem({ ...finish, verifier: randomBytes(32).toString("base64url") }).expect(401);
  const signed = await redeem(finish).expect(200);
  assert.equal(signed.body.data.user.id, op.userId);
  await redeem(finish).expect(401);
  await request(relyingParty).get("/api/admin/tenants/" + platform.tenantId + "/applications/" + platform.applicationId + "/users")
    .set("Authorization", "Bearer " + signed.body.data.token).expect(200);
  console.log("PASS console OIDC, browser binding, replay denial and restricted operator session");
}
