# AuthLab entity relationships

The four views share entity names. Each table has a UUID primary key, createdAt
and updatedAt. A line denotes a foreign key, including the tenant and application
columns where applicable. The circles mark optional relationships. See the
[Prisma schema](../database/schema.prisma) for field types and unique keys.

## Identity and membership

```mermaid
erDiagram
    Tenant ||--o{ User : tenant
    Tenant ||--o{ UserProfile : tenant
    User ||--o| UserProfile : user
    Tenant ||--o{ TenantMembership : tenant
    User ||--o| TenantMembership : user
    Tenant ||--o{ Credential : tenant
    User ||--o{ Credential : user
    Tenant ||--o{ Group : tenant
    Tenant ||--o{ GroupMembership : tenant
    Group ||--o{ GroupMembership : group
    TenantMembership ||--o{ GroupMembership : membership
    Tenant ||--o{ Application : tenant
    Application ||--o{ ServiceAccount : application
    Tenant ||--o{ MfaMethod : tenant
    User ||--o{ MfaMethod : user
    Tenant ||--o{ RecoveryCode : tenant
    User ||--o{ RecoveryCode : user
```

## Application authorization

```mermaid
erDiagram
    Application ||--o{ Role : application
    Application ||--o{ Permission : application
    Application ||--o{ RolePermission : application
    Role ||--o{ RolePermission : role
    Permission ||--o{ RolePermission : permission
    Application ||--o{ UserRole : application
    TenantMembership ||--o{ UserRole : membership
    Role ||--o{ UserRole : role
    Application ||--o{ GroupRole : application
    Group ||--o{ GroupRole : group
    Role ||--o{ GroupRole : role
    Application ||--o{ RoleHierarchy : application
    Role ||--o{ RoleHierarchy : parent
    Role ||--o{ RoleHierarchy : child
    Application ||--o{ AuthorizationPolicy : application
    Permission ||--o{ AuthorizationPolicy : permission
    Application ||--o{ TemporaryRoleAssignment : application
    TenantMembership ||--o{ TemporaryRoleAssignment : membership
    Role ||--o{ TemporaryRoleAssignment : role
    Application ||--o{ ServiceAccountRole : application
    ServiceAccount ||--o{ ServiceAccountRole : serviceAccount
    Role ||--o{ ServiceAccountRole : role
```

## Clients, grants and federation

```mermaid
erDiagram
    Application ||--o{ OAuthClient : application
    ServiceAccount |o--o{ OAuthClient : serviceAccount
    Application ||--o{ RedirectUri : application
    OAuthClient ||--o{ RedirectUri : client
    Application ||--o{ OAuthGrant : application
    OAuthClient ||--o{ OAuthGrant : client
    TenantMembership ||--o{ OAuthGrant : membership
    Application ||--o{ UserConsent : application
    OAuthClient ||--o{ UserConsent : client
    TenantMembership ||--o{ UserConsent : membership
    Application ||--o{ RefreshToken : application
    OAuthGrant ||--o{ RefreshToken : grant
    Application ||--o{ SamlProvider : application
    Application ||--o{ SigningKeyMetadata : application
```

## Sessions and operations

```mermaid
erDiagram
    Application ||--o{ Session : application
    TenantMembership ||--o{ Session : membership
    Application ||--o{ LoginAttempt : application
    TenantMembership |o--o{ LoginAttempt : membership
    Application ||--o{ AuditLog : application
    TenantMembership |o--o{ AuditLog : actor
    Application ||--o{ SecurityEvent : application
    TenantMembership |o--o{ SecurityEvent : membership
```
