import { createHash, randomBytes, scrypt } from "node:crypto";

// Derive outside a database transaction. Never log the input or the result.
export async function hashPassword(password: string) {
  if (!password) throw new Error("Password required");
  const salt = randomBytes(16);
  const key = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
      (error, derived) => error ? reject(error) : resolve(derived));
  });
  return ["", "scrypt", "ln=17,r=8,p=1", salt.toString("hex"), key.toString("hex")].join("$");
}

// Only for uniformly random, high-entropy token material. Return the value once.
export function issueOpaqueSecret() {
  const value = randomBytes(32).toString("base64url");
  return { value, digest: createHash("sha256").update(value).digest() };
}
