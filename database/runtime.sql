-- Run as migration owner after creating authlab_runtime with SQL.
-- Deliberately excludes _prisma_migrations, DDL and TRUNCATE.
GRANT USAGE ON SCHEMA public TO authlab_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public."OidcState",
  public."User",
  public."UserProfile",
  public."TenantMembership",
  public."Credential",
  public."Group",
  public."GroupMembership",
  public."Application",
  public."ServiceAccount",
  public."Role",
  public."Permission",
  public."RolePermission",
  public."UserRole",
  public."GroupRole",
  public."RoleHierarchy",
  public."AuthorizationPolicy",
  public."TemporaryRoleAssignment",
  public."OAuthClient",
  public."RedirectUri",
  public."OAuthGrant",
  public."UserConsent",
  public."RefreshToken",
  public."SamlProvider",
  public."SigningKeyMetadata",
  public."Session",
  public."MfaMethod",
  public."RecoveryCode",
  public."ServiceAccountRole"
TO authlab_runtime;
GRANT SELECT ON public."Tenant" TO authlab_runtime;
GRANT SELECT, INSERT ON public."AuditLog", public."SecurityEvent", public."LoginAttempt" TO authlab_runtime;
