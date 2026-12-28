import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { consoleProvider } from "./iam/console-oidc.js";
import { readRing, rotate } from "./oidc/keys.js";
import { tenantIssuer, verifyTenantAccessToken } from "./platform/issuer.js";
import { DisabledEmailProvider, LocalEnvironmentSecretProvider } from "./platform/providers.js";

const base = "https://identity.example.invalid";
const tenantA = "1fef4423-f44a-4304-b7bd-62e544399a11";
const tenantB = "30a7fcdd-648e-4e8d-a8d1-c5311db27a22";

describe("console discovery", () => {
  const config = JSON.stringify({
    issuer: base, clientId: "console", redirectUri: "https://console.example.invalid/",
    tenantId: tenantA, applicationId: tenantB, operators: [{ subject: "operator", operatorId: tenantB }],
  });
  const metadata = {
    issuer: base, authorization_endpoint: base + "/auth", token_endpoint: base + "/token",
    jwks_uri: base + "/keys", response_types_supported: ["code"],
    code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
  };
  it("keeps Google client authentication on the Google token endpoint", async () => {
    const issuer = "https://accounts.google.com";
    const token_endpoint = "https://oauth2.googleapis.com/token";
    const google = { ...JSON.parse(config), issuer };
    expect(() => consoleProvider(JSON.stringify(google), true)).toThrow(/secret/);
    const clientSecret = globalThis.crypto.randomUUID();
    expect(() => consoleProvider(JSON.stringify({ ...JSON.parse(config), clientSecret }), true)).toThrow(/secret/);
    const discover = (endpoint: string) => consoleProvider(JSON.stringify({ ...google, clientSecret }), true,
      async () => Response.json({ ...metadata, issuer, token_endpoint: endpoint,
        token_endpoint_auth_methods_supported: ["client_secret_post"] })).discover();
    await expect(discover(token_endpoint)).resolves.toBeDefined();
    await expect(discover(base + "/token")).rejects.toThrow(/incompatible/);
  });
  it("accepts public PKCE discovery and rejects incompatible providers", async () => {
    const provider = (changes: object) => consoleProvider(config, true, async () =>
      Response.json({ ...metadata, ...changes })).discover();
    await expect(provider({})).resolves.toBeDefined();
    for (const change of [{ token_endpoint: "http://example.invalid/token" }, { jwks_uri: undefined },
      { response_types_supported: ["id_token"] }, { code_challenge_methods_supported: ["plain"] },
      { token_endpoint_auth_methods_supported: ["client_secret_basic"] }]) {
      await expect(provider(change)).rejects.toThrow();
    }
  });
});

describe("tenant issuer boundaries", () => {
  it("uses the immutable tenant identifier and rejects noncanonical inputs", () => {
    expect(tenantIssuer(base, tenantA)).toBe(`${base}/tenants/${tenantA}`);
    expect(tenantIssuer(base, tenantA)).not.toBe(tenantIssuer(base, tenantB));
    for (const id of [tenantA.toUpperCase(), "../other", ""]) {
      expect(() => tenantIssuer(base, id)).toThrow();
    }
    expect(() => tenantIssuer("http://identity.example.invalid", tenantA)).toThrow();
  });

  it("rejects cross-tenant, wrong-audience, expired and incorrectly signed access tokens", async () => {
    const keyA = await generateKeyPair("RS256");
    const keyB = await generateKeyPair("RS256");
    const jwks = { keys: [{ ...await exportJWK(keyA.publicKey), kid: "synthetic" }] };
    const make = (issuer: string, key: typeof keyA.privateKey, expiry = "5m") =>
      new SignJWT({ client_id: "synthetic-client" })
        .setProtectedHeader({ alg: "RS256", typ: "at+jwt", kid: "synthetic" })
        .setIssuer(issuer).setAudience("synthetic-api").setSubject("synthetic-user")
        .setJti("synthetic-token").setIssuedAt().setExpirationTime(expiry).sign(key);
    const issuerA = tenantIssuer(base, tenantA);
    const token = await make(issuerA, keyA.privateKey);
    const identityA = await verifyTenantAccessToken(token, base, tenantA, "synthetic-api", jwks);
    const identityB = await verifyTenantAccessToken(await make(tenantIssuer(base, tenantB), keyA.privateKey),
      base, tenantB, "synthetic-api", jwks);
    expect(identityA.sub).toBe(identityB.sub);
    expect(identityA.iss).not.toBe(identityB.iss);
    await expect(verifyTenantAccessToken(token, base, tenantB, "synthetic-api", jwks)).rejects.toThrow();
    await expect(verifyTenantAccessToken(token, base, tenantA, "other-api", jwks)).rejects.toThrow();
    await expect(verifyTenantAccessToken(await make(issuerA, keyA.privateKey, "1s ago"),
      base, tenantA, "synthetic-api", jwks)).rejects.toThrow();
    await expect(verifyTenantAccessToken(await make(issuerA, keyB.privateKey),
      base, tenantA, "synthetic-api", jwks)).rejects.toThrow();
    const missingClaims = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", typ: "at+jwt", kid: "synthetic" })
      .setIssuer(issuerA).setAudience("synthetic-api").setExpirationTime("5m").sign(keyA.privateKey);
    await expect(verifyTenantAccessToken(missingClaims, base, tenantA, "synthetic-api", jwks)).rejects.toThrow();
  });
});

describe("optional infrastructure providers", () => {
  it("only resolves explicitly supplied local secrets outside production", async () => {
    const secrets = new LocalEnvironmentSecretProvider("test", { SYNTHETIC: "test-value" });
    expect(await secrets.get("local:SYNTHETIC")).toBe("test-value");
    await expect(secrets.get("local:MISSING")).rejects.toThrow("Secret unavailable");
    await expect(secrets.get("vault:SYNTHETIC")).rejects.toThrow("Secret unavailable");
    expect(() => new LocalEnvironmentSecretProvider("production", {})).toThrow();
  });

  describe("issuer key configuration", () => {
    it("rejects mismatched signing key components and noncanonical secret material", async () => {
      const ring = await rotate("init", tenantA);
      await expect(readRing(JSON.stringify(ring), tenantA)).resolves.toMatchObject({ tenantId: tenantA });

      const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "jwk" });
      const invalid = { ...ring, active: { ...ring.active, d: other.d, p: other.p, q: other.q,
        dp: other.dp, dq: other.dq, qi: other.qi } };
      await expect(readRing(JSON.stringify(invalid), tenantA)).rejects.toThrow();

      const prepared = await rotate("prepare", tenantA, JSON.stringify(ring));
      const invalidStaged = { ...prepared, staged: { ...prepared.staged, d: other.d, p: other.p, q: other.q,
        dp: other.dp, dq: other.dq, qi: other.qi } };
      await expect(readRing(JSON.stringify(invalidStaged), tenantA)).rejects.toThrow();

      const final = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      const last = final.indexOf(ring.cookie.at(-1)!);
      const alias = ring.cookie.slice(0, -1) + final[last + 1];
      expect(Buffer.from(alias, "base64url")).toEqual(Buffer.from(ring.cookie, "base64url"));
      await expect(readRing(JSON.stringify({ ...ring, cookie: alias }), tenantA))
        .rejects.toThrow("Invalid tenant secrets");
    }, 15000);
  });

  it("fails closed when email delivery is not configured", async () => {
    await expect(new DisabledEmailProvider().send()).rejects.toThrow("Email delivery is not configured");
  });
});
