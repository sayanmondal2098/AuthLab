import assert from "node:assert/strict";
import test from "node:test";
import { api, origin, page, smoke, checkSettings } from "../infra/release.mjs";

const env = {
  OIDC_TENANT_ID: "11111111-1111-4111-8111-111111111111", REVISION: "authlab-api-r123-1",
  GITHUB_SHA: "f".repeat(40), NEON_HOST: "ep-example.region.aws.neon.tech", NEON_DATABASE: "authlab",
  DB_VERSION: "1", CONSOLE_VERSION: "2", TENANTS_VERSION: "3",
};
const issuer = api + "/tenants/" + env.OIDC_TENANT_ID;

test("deployment requires a direct endpoint and pinned secret versions", () => {
  checkSettings(env);
  for (const input of [{ DB_VERSION: "latest" }, { TENANTS_VERSION: "0" }, { CONSOLE_VERSION: "1,EXTRA=1" },
    { OIDC_TENANT_ID: "" }, { NEON_HOST: "ep-name-pooler.aws.neon.tech" }, { NEON_DATABASE: "a,foo" }]) {
    assert.throws(() => checkSettings({ ...env, ...input }));
  }
});

function fixture(fault) {
  return async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.ok(url.startsWith(api + "/") || url.startsWith(page));
    const headers = { "x-authlab-revision": fault === "revision" ? "authlab-api-old" : env.REVISION };
    if (url.endsWith("/health")) return Response.json({ status: "ok" }, { headers });
    if (url.endsWith("/ready")) return Response.json({ status: fault === "ready" ? "unavailable" : "ready" }, { headers });
    if (url.endsWith("/users")) {
      const allowed = options.headers.Origin === origin || fault === "origin";
      const status = options.method === "OPTIONS" ? (allowed ? 204 : 403) : fault === "admin" ? 200 : 401;
      return new Response(null, { status, headers: allowed ? { "access-control-allow-origin": origin } : {} });
    }
    if (url.endsWith("/oidc")) return Response.json({ data: { redirectUri: fault === "callback" ? origin : page } });
    if (url.endsWith("/openid-configuration")) return Response.json({
      issuer: fault === "issuer" ? api : issuer, jwks_uri: issuer + "/jwks",
      authorization_endpoint: issuer + "/auth", token_endpoint: issuer + "/token",
    });
    if (url.endsWith("/jwks")) return Response.json({ keys: [
      { kty: "RSA", n: "example", e: "AQAB", kid: "sample", ...(fault === "private" ? { d: true } : {}) },
    ] });
    if (url === page) return new Response('<meta name="release" content="' + (fault === "html" ? "old" : env.GITHUB_SHA) +
      '"><div id="root"></div><script src="./assets/index.js"></script>');
    if (url === page + "assets/index.js") return new Response(fault === "bundle" ? "" : api);
    if (url === page + "version.txt") return new Response(fault === "commit" ? "old" : env.GITHUB_SHA);
    throw new Error("Unexpected URL");
  };
}
test("HTTPS checks distinguish a complete release from stale or unsafe results", async () => {
  await smoke(env, true, fixture());
  for (const fault of ["ready", "revision", "origin", "admin", "callback", "issuer", "private", "bundle", "html", "commit"]) {
    await assert.rejects(smoke(env, true, fixture(fault)), Error, fault);
  }
});
