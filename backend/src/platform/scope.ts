import type { Prisma, PrismaClient } from "../generated/client.js";

export type Scope = { tenantId: string; applicationId?: string };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Call only after establishing membership and application access on the server.
export function withScope<T>(
  client: PrismaClient,
  scope: Scope,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  const { tenantId, applicationId } = scope;
  if (!uuid.test(tenantId) || (applicationId !== undefined && !uuid.test(applicationId))) {
    throw new Error("Invalid database scope");
  }
  return client.$transaction(async tx => {
    await checkRuntimeRole(tx);
    await tx.$queryRaw`SELECT set_config('authlab.tenant', ${tenantId}, true),
      set_config('authlab.application', ${applicationId ?? ""}, true)`;
    return operation(tx);
  });
}

export async function checkRuntimeRole(tx: Pick<Prisma.TransactionClient, "$queryRaw">) {
  const [role] = await tx.$queryRaw<{ bypass: boolean }[]>`
    SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb
      OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
      OR EXISTS (SELECT 1 FROM pg_class WHERE relowner = r.oid AND relnamespace = 'public'::regnamespace
                 AND relkind IN ('r','p')) AS bypass
    FROM pg_roles r WHERE rolname = current_user`;
  if (!role || role.bypass) throw new Error("Unsafe database role");
}
