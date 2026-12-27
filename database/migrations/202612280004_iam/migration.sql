BEGIN;
CREATE TYPE "OperatorDuty" AS ENUM ('IDENTITY', 'ACCESS', 'REVIEW');
ALTER TABLE "User" ADD COLUMN "operatorDuty" "OperatorDuty",
  ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Session" ADD COLUMN "userVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Application" ADD COLUMN platform BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX one_platform_per_tenant ON "Application" ("tenantId") WHERE platform;
ALTER TABLE "Role" ADD COLUMN system BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "conflictSet" TEXT;
COMMIT;
