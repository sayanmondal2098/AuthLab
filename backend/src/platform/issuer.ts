import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { readConfig } from "./config.js";

const tenantIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function tenantIssuer(base: string, tenantId: string): string {
  const { ISSUER_BASE_URL } = readConfig({ ISSUER_BASE_URL: base });
  if (!ISSUER_BASE_URL || !tenantIdPattern.test(tenantId)) throw new Error("Invalid tenant issuer");
  return `${ISSUER_BASE_URL}/tenants/${tenantId}`;
}

// The caller must obtain keys and audience from trusted configuration for this tenant.
// Successful verification alone does not grant authorization or validate membership.
export async function verifyTenantAccessToken(
  token: string, base: string, tenantId: string, audience: string, keys: JSONWebKeySet,
) {
  if (!audience) throw new Error("Audience required");
  const { payload } = await jwtVerify(token, createLocalJWKSet(keys), {
    issuer: tenantIssuer(base, tenantId),
    audience,
    algorithms: ["RS256"],
    typ: "at+jwt",
    requiredClaims: ["iss", "aud", "exp", "iat", "sub", "jti", "client_id"],
  });
  if (typeof payload.sub !== "string" || !payload.sub ||
      typeof payload.jti !== "string" || !payload.jti ||
      typeof payload.client_id !== "string" || !payload.client_id) {
    throw new Error("Invalid access token claims");
  }
  return payload;
}
