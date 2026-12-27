import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { tenantIssuer, verifyTenantAccessToken } from "./platform/issuer.js";
import { DisabledEmailProvider, LocalEnvironmentSecretProvider } from "./platform/providers.js";

const base = "https://identity.example.invalid";
const tenantA = "1fef4423-f44a-4304-b7bd-62e544399a11";
const tenantB = "30a7fcdd-648e-4e8d-a8d1-c5311db27a22";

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

  it("fails closed when email delivery is not configured", async () => {
    await expect(new DisabledEmailProvider().send()).rejects.toThrow("Email delivery is not configured");
  });
});
