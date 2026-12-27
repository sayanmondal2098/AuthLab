import { z } from "zod";
import { name } from "./authorization.js";
import { empty, registrar, type Routes } from "./routes.js";
import { target, tenantWrite } from "./security.js";

export function groups(routes: Routes) {
  const manage = registrar(routes, "ACCESS", true);
  const group = z.strictObject({ name });
  manage("get", "/groups", "listGroups", empty, async ({ tx }) =>
    tx.group.findMany({ include: { groupMemberships: { select: { membership: { select: { userId: true } } } } } }));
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
        await tx.group.findUniqueOrThrow({ where: { id: params.groupId } });
        const key = { tenantId: scope.tenantId, groupId: params.groupId, membershipId: member.id };
        return tenantWrite(tx, scope, async () => {
          if (adding) return tx.groupMembership.create({ data: key });
          return tx.groupMembership.delete({ where: { tenantId_groupId_membershipId: key } });
        });
      });
  }
}
