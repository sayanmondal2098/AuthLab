# OpenID Connect

## Console sign-in

Apply all seven migrations first. Configure a public authorization code client
with S256 PKCE at a trusted HTTPS issuer independent of the managed tenant.
Register the exact console URL including any GitHub Pages path and trailing
slash. For local development a loopback HTTP redirect is also supported.
The server must be able to reach discovery, JWKS and the token endpoint.

Set backend `CONSOLE_OIDC` to a single JSON object using the following shape.
Replace all placeholders. Keep the mapping private and restart the API.

```json
{
  "issuer": "https://identity.example.invalid",
  "clientId": "authlab-console",
  "redirectUri": "https://example.invalid/AuthLab/",
  "tenantId": "<managed tenant UUID>",
  "applicationId": "<platform UUID>",
  "operators": [
    { "subject": "<exact OIDC sub for this client>", "operatorId": "<operator user UUID>" }
  ]
}
```

Use a provisioned operator with the required duty and grants. Email matching
and automatic enrollment are disabled. One issuer and console scope are
supported per deployment. Configure `WEB_ORIGINS` and `VITE_API_ORIGIN` as
described in the README for separate hosts. Sign-in appears only when the
console URL matches the configured redirect. Password sign-in remains available.

The console fetches `/api/admin/oidc`, starts login at `/api/admin/oidc/start`
and returns the code to `/api/admin/oidc/finish`. The browser temporarily keeps
state and the PKCE verifier in session storage. PostgreSQL binds them to a
one-use nonce for five minutes. The API verifies the ID token and creates
a 15-minute scoped operator session. Sign-out revokes that session only.
Expired OIDC records require periodic database cleanup.

## Tenant issuer

Set `ISSUER_BASE_URL` to the canonical HTTPS origin. Use
`OIDC_TRUST_PROXY=true` only behind an ingress that overwrites forwarded
protocol headers and prevents direct access. Configure `OIDC_TENANTS` as a
JSON array of objects with `tenantId`, `clients` (public client ID to
application UUID) and `secret` (key ring reference). Register matching
OAuth clients and HTTPS redirect URIs in the database for non-platform
applications. Registration is currently offline.

Under `/tenants/{tenantId}`, use `/.well-known/openid-configuration` to find
the authorization, token, revocation, userinfo and JWKS endpoints.
Request the full issuer URL plus `/applications/{applicationId}` as resource
and request `profile.read` to call `/applications/{applicationId}/me`.
The user also needs that permission in the application.

Use `node --import tsx database/issuer-keys.ts <operation> <tenantId>`
with secure pipes, never a terminal or logged output. The CLI emits private
key material. Use `init` once, then pass the current ring on standard input
for each transition. Store each output in a new protected version.
Development uses `local:VARIABLE_NAME` and production uses a pinned
`projects/PROJECT/secrets/NAME/versions/NUMBER` reference.

1. Deploy the `prepare` ring everywhere and allow cached JWKS to expire.
2. Deploy `activate` to sign with the staged key. Drain previous revisions.
3. Wait at least one hour after rollout and for outstanding tokens to expire
   before deploying `retire`. Keep cookie and encryption secrets stable.

Rotation is manual. Cloud access and external issuer interoperability require
deployment-specific validation. The isolated suite uses a second test tenant.
