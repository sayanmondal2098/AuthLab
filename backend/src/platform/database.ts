import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/client.js";
import type { Config } from "./config.js";

export interface Database {
  check(): Promise<void>;
  close(): Promise<void>;
}

export function createDatabase(config: Config): Database | undefined {
  if (!config.DATABASE_URL && !config.LOCAL_DB_PASSWORD) return undefined;

  const adapter = new PrismaPg({
    ...(config.DATABASE_URL
      ? { connectionString: config.DATABASE_URL }
      : { host: "db", port: 5432, user: "authlab", database: "authlab",
          password: config.LOCAL_DB_PASSWORD }),
    max: 3,
    connectionTimeoutMillis: 4000,
    query_timeout: 4000,
    idleTimeoutMillis: 10000,
  });
  const prisma = new PrismaClient({ adapter, log: [] });
  return {
    async check() { await prisma.$queryRaw`SELECT 1`; },
    close: () => prisma.$disconnect(),
  };
}
