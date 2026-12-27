import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import { calculateJwkThumbprint, type JWK } from "jose";
import { z } from "zod";

const bytes = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const publicKey = z.strictObject({
  kty: z.literal("RSA"), alg: z.literal("RS256"), use: z.literal("sig"),
  kid: bytes, n: bytes, e: bytes,
});
const privateKey = publicKey.extend({ d: bytes, p: bytes, q: bytes, dp: bytes, dq: bytes, qi: bytes });
const ring = z.strictObject({
  tenantId: z.uuid(), active: privateKey, staged: privateKey.optional(),
  previous: z.strictObject({ key: publicKey, retireAfter: z.number().int() }).optional(),
  cookie: bytes.length(43), encryption: bytes.length(43),
});
export type Ring = z.infer<typeof ring>;

async function generate() {
  const { privateKey: key } = generateKeyPairSync("rsa", { modulusLength: 3072 });
  const jwk = key.export({ format: "jwk" });
  return privateKey.parse({ ...jwk, kid: await calculateJwkThumbprint(jwk as JWK), use: "sig", alg: "RS256" });
}

function published({ n, e, kid, alg, kty, use }: Ring["active"]) {
  return { n, e, kid, alg, kty, use };
}
export function jwks(keys: Ring) {
  const keysOut = [published(keys.active)];
  if (keys.staged) keysOut.push(published(keys.staged));
  if (keys.previous) keysOut.push(keys.previous.key);
  return { keys: keysOut };
}

export async function readRing(value: string, tenantId: string) {
  const keys = ring.parse(JSON.parse(value));
  if (keys.tenantId !== tenantId || keys.encryption === keys.cookie) throw new Error("Invalid tenant secrets");
  const ids = new Set<string>();
  for (const key of jwks(keys).keys) {
    const parsed = createPublicKey({ key, format: "jwk" });
    if (ids.has(key.kid) || (parsed.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
      key.kid !== await calculateJwkThumbprint(key)) throw new Error("Invalid signing key");
    ids.add(key.kid);
  }
  for (const key of [keys.active, keys.staged]) if (key) createPrivateKey({ key, format: "jwk" });
  return keys;
}

// A deployment publishes the staged key before any instance starts using it.
export async function rotate(command: string, tenantId: string, value?: string) {
  if (command === "init" && !value) return ring.parse({
    tenantId, active: await generate(), encryption: randomBytes(32).toString("base64url"),
    cookie: randomBytes(32).toString("base64url"),
  });
  const keys = await readRing(value ?? "", tenantId);
  if (command === "prepare" && !keys.staged && !keys.previous) {
    keys.staged = await generate();
  } else if (command === "activate" && keys.staged && !keys.previous) {
    keys.previous = { key: published(keys.active), retireAfter: Date.now() + 3600000 };
    keys.active = keys.staged;
    delete keys.staged;
  } else if (command === "retire" && keys.previous && keys.previous.retireAfter <= Date.now()) {
    delete keys.previous;
  } else throw new Error("Invalid signing key transition");
  return keys;
}
