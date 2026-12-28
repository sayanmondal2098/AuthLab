import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/client.js";
import { checkRuntimeRole, withScope, type Scope } from "./scope.js";
import type { Prisma } from "../generated/client.js";
import type { Config } from "./config.js";

export interface Database {
  check(): Promise<void>;
  close(): Promise<void>;
}

export interface Store extends Database {
  scoped<T>(scope: Scope, operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
}

export function createDatabase(config: Config): Store | undefined {
  if (!config.DATABASE_URL && !config.LOCAL_DB_PASSWORD) return undefined;

  const adapter = new PrismaPg({
    ...(config.DATABASE_URL
      ? { connectionString: config.DATABASE_URL,
          enableChannelBinding: new URL(config.DATABASE_URL).searchParams.get("channel_binding") === "prefer" }
      : { host: "db", port: 5432, user: "authlab_runtime", database: "authlab",
          password: config.LOCAL_DB_PASSWORD }),
    max: 3,
    connectionTimeoutMillis: 4000,
    query_timeout: 4000,
    idleTimeoutMillis: 10000,
  });
  const prisma = new PrismaClient({ adapter, log: [] });
  return {
    scoped: (scope, operation) => withScope(prisma, scope, operation),
    check: () => checkRuntimeRole(prisma),
    close: () => prisma.$disconnect(),
  };
}
