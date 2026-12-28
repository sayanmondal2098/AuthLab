import { z } from "zod";

export class ConfigError extends Error {}

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.enum(["127.0.0.1", "0.0.0.0"]).optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  CONSOLE_CALLBACK: z.url().optional(),
  EXPECTED_DB_HOST: z.string().min(1).optional(),
  EXPECTED_DB_NAME: z.string().min(1).optional(),
  CONSOLE_OIDC: z.string().min(1).optional(),
  OIDC_TENANTS: z.string().min(1).optional(),
  OIDC_TRUST_PROXY: z.enum(["true", "false"]).default("false"),
  WEB_ORIGINS: z.string().optional(),
  ISSUER_BASE_URL: z.string().refine(value => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !!url.hostname && !url.username && !url.password &&
        !url.search && !url.hash &&
        /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)?$/.test(url.pathname) &&
        url.href === value + (url.pathname === "/" ? "/" : "");
    } catch {
      return false;
    }
  }).optional(),
  DATABASE_URL: z.string().url().refine(value => {
    try {
      const url = new URL(value);
      return ["postgres:", "postgresql:"].includes(url.protocol) &&
        !!url.hostname && url.pathname.length > 1;
    } catch {
      return false;
    }
  }).optional(),
  LOCAL_DB_PASSWORD: z.string().min(1).optional(),
});

export function readConfig(env: NodeJS.ProcessEnv) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError("Invalid configuration: " +
      parsed.error.issues.map(issue => issue.path.join(".")).join(", "));
  }
  const config = parsed.data;
  const production = config.NODE_ENV === "production";
  const webOrigins = config.WEB_ORIGINS?.split(",").map(origin => origin.trim()).filter(Boolean) ?? [];
  if (new Set(webOrigins).size !== webOrigins.length || webOrigins.some(origin => {
    try {
      const url = new URL(origin);
      return url.protocol !== "https:" || url.origin !== origin || !!url.username || !!url.password;
    } catch {
      return true;
    }
  })) {
    throw new ConfigError("WEB_ORIGINS must be a comma-separated list of unique canonical HTTPS origins.");
  }
  if (production && !config.DATABASE_URL) throw new ConfigError("DATABASE_URL required");
  if (config.CONSOLE_CALLBACK) {
    const callback = new URL(config.CONSOLE_CALLBACK);
    if (!config.CONSOLE_OIDC || !webOrigins.includes(callback.origin) ||
        callback.search || callback.hash || callback.username || callback.password) {
      throw new ConfigError("Invalid console callback");
    }
  }
  if (config.EXPECTED_DB_HOST || config.EXPECTED_DB_NAME) {
    const db = config.DATABASE_URL && new URL(config.DATABASE_URL);
    if (!db || db.hostname.replace(/-pooler\./, ".") !== config.EXPECTED_DB_HOST ||
        db.pathname !== "/" + config.EXPECTED_DB_NAME ||
        db.searchParams.get("sslmode") !== "verify-full" || db.searchParams.getAll("sslmode").length !== 1 ||
        [...db.searchParams.keys()].some(key => !["sslmode", "channel_binding"].includes(key))) {
      throw new ConfigError("Unexpected runtime database target");
    }
  }
  if (config.LOCAL_DB_PASSWORD && config.DATABASE_URL) {
    throw new ConfigError("Ambiguous database configuration");
  }
  return { ...config, WEB_ORIGINS: webOrigins, HOST: config.HOST ?? (production ? "0.0.0.0" : "127.0.0.1") };
}
export type Config = ReturnType<typeof readConfig>;
