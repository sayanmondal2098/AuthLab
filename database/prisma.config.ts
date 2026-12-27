import { defineConfig, env } from "prisma/config";

// Use an explicitly supplied direct connection. Never load the root .env.
export default defineConfig({
  schema: "schema.prisma",
  migrations: { path: "migrations" },
  datasource: { url: env("AUTHLAB_MIGRATION_URL") },
});
