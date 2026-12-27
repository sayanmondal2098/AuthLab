BEGIN;
-- CreateTable
CREATE TABLE "OidcState" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" UUID NOT NULL,
    "model" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "uid" TEXT,
    "grant" TEXT,
    "payload" TEXT NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OidcState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OidcState_tenantId_model_uid_idx" ON "OidcState"("tenantId", "model", "uid");

-- CreateIndex
CREATE INDEX "OidcState_tenantId_grant_idx" ON "OidcState"("tenantId", "grant");

-- CreateIndex
CREATE INDEX "OidcState_tenantId_expiresAt_idx" ON "OidcState"("tenantId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "OidcState_tenantId_model_handle_key" ON "OidcState"("tenantId", "model", "handle");

-- AddForeignKey
ALTER TABLE "OidcState" ADD CONSTRAINT "OidcState_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "OidcState" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OidcState" FORCE ROW LEVEL SECURITY;
CREATE POLICY scoped ON "OidcState" USING (
  "tenantId" = nullif(current_setting('authlab.tenant',true),'')::uuid
  AND nullif(current_setting('authlab.application',true),'') IS NULL
);
CREATE TRIGGER touch BEFORE UPDATE ON "OidcState" FOR EACH ROW EXECUTE FUNCTION authlab_touch();
COMMIT;
