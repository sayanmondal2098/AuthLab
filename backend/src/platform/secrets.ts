import { createHash, randomBytes } from "node:crypto";
import { argon2id, hash } from "argon2";

// Derive outside a database transaction. Never log the input or the result.
export async function hashPassword(password: string) {
  if (!password) throw new Error("Password required");
  return hash(password, { type: argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1,
    hashLength: 32, salt: randomBytes(16) });
}

// Only for uniformly random, high-entropy token material. Return the value once.
export function issueOpaqueSecret() {
  const value = randomBytes(32).toString("base64url");
  return { value, digest: createHash("sha256").update(value).digest() };
}
