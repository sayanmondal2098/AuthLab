import { consoleOidc } from "../iam/console-oidc.js";
import { Router } from "express";
import { z } from "zod";
import type { Config } from "../platform/config.js";
import type { Store } from "../platform/database.js";
import { LocalEnvironmentSecretProvider, type SecretProvider } from "../platform/providers.js";
import { readRing } from "./keys.js";
import { mountIssuer } from "./provider.js";

const registrations = z.array(z.strictObject({
  tenantId: z.uuid().lowercase(),
  clients: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), z.uuid().lowercase()),
  secret: z.string().min(1),
})).min(1);

class GoogleSecrets implements SecretProvider {
  async get(name: string) {
    if (!/^projects\/[a-z0-9-]+\/secrets\/[A-Za-z0-9_-]+\/versions\/[1-9]\d*$/.test(name)) {
      throw new Error("A pinned secret version is required");
    }
    const { SecretManagerServiceClient } = await import("@google-cloud/secret-manager");
    const service = new SecretManagerServiceClient();
    try {
      const [version] = await service.accessSecretVersion({ name });
      const bytes = version.payload?.data;
      if (!(bytes instanceof Uint8Array)) throw new Error("Secret unavailable");
      return Buffer.from(bytes).toString();
    } finally { await service.close(); }
  }
}

export async function issuerRouter(config: Config, store: Store | undefined, env: NodeJS.ProcessEnv) {
  const routes = Router({ caseSensitive: true });
  if (config.CONSOLE_OIDC) {
    if (!store) throw new Error("Console login needs a database");
    if (config.CONSOLE_CALLBACK && JSON.parse(config.CONSOLE_OIDC).redirectUri !== config.CONSOLE_CALLBACK) {
      throw new Error("Console redirect does not match this deployment");
    }
    routes.use(consoleOidc(store, config.CONSOLE_OIDC, config.NODE_ENV === "production"));
  }
  if (!config.OIDC_TENANTS) return routes;
  if (!store || !config.ISSUER_BASE_URL) throw new Error("Incomplete issuer configuration");
  const secrets = config.NODE_ENV === "production" ? new GoogleSecrets()
    : new LocalEnvironmentSecretProvider(config.NODE_ENV, env);
  const tenants = new Set<string>();
  const kids = new Set<string>();
  for (const entry of registrations.parse(JSON.parse(config.OIDC_TENANTS))) {
    // An empty client allowlist exposes discovery and public keys only.
    if (tenants.has(entry.tenantId)) throw new Error("Invalid tenant mapping");
    tenants.add(entry.tenantId);
    const keys = await readRing(await secrets.get(entry.secret), entry.tenantId);
    for (const kid of [keys.active.kid, keys.staged?.kid, keys.previous?.key.kid]) {
      if (!kid) continue;
      if (kids.has(kid)) throw new Error("Signing key reused across tenants");
      kids.add(kid);
    }
    const { pathname, route } = mountIssuer(store, entry, config.ISSUER_BASE_URL, keys,
      config.OIDC_TRUST_PROXY === "true");
    routes.use(pathname, route);
  }
  return routes;
}
