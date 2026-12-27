BEGIN;

ALTER TABLE "Credential" DROP CONSTRAINT scrypt_format;
ALTER TABLE "Credential" ADD CONSTRAINT password_hash_format CHECK (
  "passwordHash" ~ '^[$]scrypt[$]ln=17,r=8,p=1[$][0-9a-f]{32}[$][0-9a-f]{128}$' OR
  "passwordHash" ~ '^[$]argon2id[$]v=19[$]m=65536,t=3,p=1[$][A-Za-z0-9+/]{22}[$][A-Za-z0-9+/]{43}$'
);

COMMIT;
