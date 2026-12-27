BEGIN;

ALTER TABLE "Tenant" ADD CONSTRAINT retention_range CHECK (
  "loginRetentionDays" BETWEEN 1 AND 3650 AND
  "auditRetentionDays" BETWEEN 1 AND 3650 AND
  "eventRetentionDays" BETWEEN 1 AND 3650
);
ALTER TABLE "User" ADD CONSTRAINT canonical_email CHECK (
  email <> '' AND email = lower(btrim(email))
);
-- A strict ordering makes cycles impossible, including concurrent edge inserts.
-- Both ranks are pinned to their role by composite foreign keys.
ALTER TABLE "RoleHierarchy" ADD CONSTRAINT descending_rank CHECK ("parentRank" > "childRank");
ALTER TABLE "TemporaryRoleAssignment" ADD CONSTRAINT valid_window CHECK ("startsAt" < "expiresAt");
ALTER TABLE "RedirectUri" ADD CONSTRAINT redirect_shape CHECK (
  uri ~ '^https://[^[:space:]#*/@]+([/?][^[:space:]#*]*)?$'
);
ALTER TABLE "Credential" ADD CONSTRAINT scrypt_format CHECK (
  "passwordHash" ~ '^[$]scrypt[$]ln=17,r=8,p=1[$][0-9a-f]{32}[$][0-9a-f]{128}$'
);
CREATE UNIQUE INDEX one_active_password ON "Credential" ("tenantId","userId") WHERE "revokedAt" IS NULL;
ALTER TABLE "MfaMethod" ADD CONSTRAINT method_material CHECK (
  (kind = 'TOTP' AND "secretReference" IS NOT NULL AND "secretReference" LIKE 'vault:%'
    AND "publicKey" IS NULL) OR
  (kind = 'WEBAUTHN' AND "secretReference" IS NULL AND "publicKey" IS NOT NULL AND octet_length("publicKey") > 0)
);
ALTER TABLE "SigningKeyMetadata" ADD CONSTRAINT external_key CHECK ("keyReference" LIKE 'kms:%');
ALTER TABLE "OAuthClient" ADD CONSTRAINT client_digest CHECK (octet_length("secretDigest") = 32);
ALTER TABLE "RecoveryCode" ADD CONSTRAINT recovery_digest CHECK (octet_length("codeDigest") = 32);
ALTER TABLE "RefreshToken" ADD CONSTRAINT refresh_digest CHECK (octet_length("tokenDigest") = 32);
ALTER TABLE "Session" ADD CONSTRAINT session_digest CHECK (octet_length("tokenDigest") = 32);
ALTER TABLE "Session" ADD CONSTRAINT positive_lifetime CHECK ("expiresAt" > "createdAt");
ALTER TABLE "OAuthGrant" ADD CONSTRAINT positive_lifetime CHECK ("expiresAt" > "createdAt");
ALTER TABLE "RefreshToken" ADD CONSTRAINT positive_lifetime CHECK ("expiresAt" > "createdAt");
ALTER TABLE "SigningKeyMetadata" ADD CONSTRAINT positive_lifetime CHECK ("expiresAt" > "createdAt");

CREATE FUNCTION authlab_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."createdAt" := OLD."createdAt";
  NEW."updatedAt" := clock_timestamp();
  RETURN NEW;
END $$;

-- Scope is supplied by trusted server code using transaction-local settings.
-- Missing settings and the empty values left after COMMIT both fail closed.
DO $$
DECLARE
  t text;
  predicate text;
  tenant_scope text := 'nullif(current_setting(''authlab.tenant'', true), '''')::uuid';
  app_scope text := 'nullif(current_setting(''authlab.application'', true), '''')::uuid';
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'Tenant',
    'User',
    'UserProfile',
    'TenantMembership',
    'Credential',
    'Group',
    'GroupMembership',
    'Application',
    'ServiceAccount',
    'Role',
    'Permission',
    'RolePermission',
    'UserRole',
    'GroupRole',
    'RoleHierarchy',
    'AuthorizationPolicy',
    'TemporaryRoleAssignment',
    'OAuthClient',
    'RedirectUri',
    'OAuthGrant',
    'UserConsent',
    'RefreshToken',
    'SamlProvider',
    'SigningKeyMetadata',
    'Session',
    'MfaMethod',
    'RecoveryCode',
    'LoginAttempt',
    'AuditLog',
    'SecurityEvent',
    'ServiceAccountRole'
  ] LOOP
    EXECUTE format('CREATE TRIGGER touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION authlab_touch()', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    predicate := format('%I = %s', CASE WHEN t = 'Tenant' THEN 'id' ELSE 'tenantId' END, tenant_scope);

    IF t IN ('Tenant','User','TenantMembership','UserProfile','Group','GroupMembership') THEN
      EXECUTE format('CREATE POLICY shared_read ON %I FOR SELECT USING (%s)', t, predicate);
    END IF;
    IF t IN ('Tenant','User','TenantMembership','UserProfile','Group','GroupMembership',
             'MfaMethod','RecoveryCode','Credential') THEN
      predicate := predicate || ' AND ' || app_scope || ' IS NULL';
    ELSE
      predicate := predicate || format(' AND %I = %s',
        CASE WHEN t = 'Application' THEN 'id' ELSE 'applicationId' END, app_scope);
    END IF;
    EXECUTE format('CREATE POLICY scoped ON %I USING (%s) WITH CHECK (%s)', t, predicate, predicate);
  END LOOP;
END $$;
COMMIT;
