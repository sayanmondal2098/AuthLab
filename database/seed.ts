import type { PrismaClient } from "../backend/src/generated/client.js";

// Called only by the local development operator, never by migrate deploy.
export function seed(prisma: PrismaClient) {
  return prisma.$transaction(async tx => {
    const fixtures = [];
    for (const slug of ["orchard", "lagoon"]) {
      const { id: tenantId } = await tx.tenant.upsert({
        where: { slug }, create: { slug, name: "Demo " + slug }, update: {},
      });
      const email = "alex@example.invalid";
      const { id: userId } = await tx.user.upsert({
        where: { tenantId_email: { tenantId, email } }, create: { tenantId, email }, update: {},
      });
      await tx.userProfile.upsert({
        where: { tenantId_userId: { tenantId, userId } },
        create: { tenantId, userId, displayName: "Alex Example" }, update: {},
      });
      const { id: membershipId } = await tx.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId } }, create: { tenantId, userId }, update: {},
      });
      const { id: groupId } = await tx.group.upsert({
        where: { tenantId_name: { tenantId, name: "Readers" } },
        create: { tenantId, name: "Readers" }, update: {},
      });
      await tx.groupMembership.createMany({ data: [{ tenantId, groupId, membershipId }], skipDuplicates: true });
      for (const app of ["notes", "tasks"]) {
        const { id: applicationId } = await tx.application.upsert({
          where: { tenantId_slug: { tenantId, slug: app } },
          create: { tenantId, slug: app, name: app }, update: {},
        });
        const scope = { tenantId, applicationId };
        const role = { ...scope, name: "reader" };
        const { id: roleId } = await tx.role.upsert({
          where: { tenantId_applicationId_name: role }, create: role, update: {},
        });
        const permission = { ...scope, code: app + ".read" };
        const { id: permissionId } = await tx.permission.upsert({
          where: { tenantId_applicationId_code: permission }, create: permission, update: {},
        });
        await tx.rolePermission.createMany({ data: [{ ...scope, roleId, permissionId }], skipDuplicates: true });
        await tx.groupRole.createMany({ data: [{ ...scope, roleId, groupId }], skipDuplicates: true });
        fixtures.push({ scope, roleId, permissionId, groupId, userId, membershipId });
      }
    }
    return fixtures;
  }, { timeout: 15000 });
}
