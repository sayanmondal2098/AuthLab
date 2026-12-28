import { z } from "zod";
import { name } from "./authorization.js";
import { empty, registrar, type Routes } from "./routes.js";
import { Failure, target, tenantWrite } from "./security.js";

export function groups(routes: Routes) {
  const manage = registrar(routes, "ACCESS", true);
  const group = z.strictObject({ name });
  // Platform ACCESS can identify ordinary members without reading the identity directory.
  manage("get", "/group-candidates", "listGroupCandidates", empty, async ({ tx, scope }) => {
    const members = await tx.tenantMembership.findMany({
      where: { tenantId: scope.tenantId, user: { operatorDuty: null } },
      select: { userId: true, suspendedAt: true, user: {
        select: { disabledAt: true, userProfile: { select: { displayName: true } } },
      } },
      orderBy: { userId: "asc" },
    });
    return members.map(({ userId, suspendedAt, user }) => ({
      id: userId, label: user.userProfile?.displayName ?? userId,
      active: !suspendedAt && !user.disabledAt,
    }));
  });
  manage("get", "/groups", "listGroups", empty, async ({ tx }) =>
    tx.group.findMany({ orderBy: { name: "asc" }, include: {
      groupMemberships: { select: { membership: { select: { userId: true } } } },
      groupRoles: { where: { role: { system: false } }, select: { roleId: true, role: { select: { name: true } } } },
    } }));
  manage("post", "/groups", "createGroup", group, async ({ tx, scope }, body) =>
    tenantWrite(tx, scope, () => tx.group.create({ data: { tenantId: scope.tenantId, name: body.name } })));
  manage("patch", "/groups/:groupId", "renameGroup", group, async ({ tx, scope, params }, body) =>
    tenantWrite(tx, scope, () => tx.group.update({ where: { id: params.groupId }, data: body })));
  manage("delete", "/groups/:groupId", "deleteGroup", empty, async ({ tx, scope, params }) =>
    tenantWrite(tx, scope, () => tx.group.delete({ where: { id: params.groupId } })));
  for (const adding of [true, false]) {
    manage(adding ? "put" : "delete", "/groups/:groupId/members/:userId",
      adding ? "addMember" : "removeMember", empty, async ({ tx, scope, params }) => {
        const member = await target(tx, params.userId);
        if (adding && (member.suspendedAt || member.user.disabledAt)) throw new Failure(409, "inactive_member");
        await tx.group.findUniqueOrThrow({ where: { id: params.groupId } });
        const key = { tenantId: scope.tenantId, groupId: params.groupId, membershipId: member.id };
        return tenantWrite(tx, scope, async () => {
          if (adding) return tx.groupMembership.create({ data: key });
          return tx.groupMembership.delete({ where: { tenantId_groupId_membershipId: key } });
        });
      });
  }
}
