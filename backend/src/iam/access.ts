import { z } from "zod";
import { attributes, codePart, conditions, effective, id, name, type Tx } from "./authorization.js";
import { empty, registrar, type Routes } from "./routes.js";
import { Failure, forbid, target } from "./security.js";

async function custom(tx: Tx, roleId: string) {
  const role = await tx.role.findUniqueOrThrow({ where: { id: roleId } });
  forbid(role.system);
  return role;
}

async function permission(tx: Tx, permissionId: string) {
  const p = await tx.permission.findUniqueOrThrow({ where: { id: permissionId } });
  forbid(p.code.startsWith("iam."));
  return p;
}

const roleInput = z.strictObject({
  name: name.refine(value => !value.startsWith("@iam.")), rank: z.int().min(0).max(10000).optional(), conflictSet: name.nullable().optional(),
});
const action = { resource: codePart, action: codePart };
const times = z.strictObject({ roleId: id, startsAt: z.iso.datetime().optional(), expiresAt: z.iso.datetime() });

export function access(routes: Routes) {
  const manage = registrar(routes, "ACCESS");
  const review = registrar(routes, "REVIEW");
  manage("get", "/roles", "listRoles", empty, async ({ tx }) => tx.role.findMany({
    where: { system: false }, include: { rolePermissions: true, parentEdges: true, userRoles: true, groupRoles: true,
      temporaryRoleAssignments: { include: { membership: { select: { userId: true } } } } },
  }));
  manage("post", "/roles", "createRole", roleInput, async ({ tx, scope }, body) =>
    tx.role.create({ data: { ...scope, ...body } }));
  manage("patch", "/roles/:roleId", "updateRole", roleInput.partial().refine(v => Object.keys(v).length > 0),
    async ({ tx, params }, body) => {
      await custom(tx, params.roleId);
      return tx.role.update({ where: { id: params.roleId, system: false }, data: body });
    });
  manage("delete", "/roles/:roleId", "deleteRole", empty, async ({ tx, params }) => {
    const roleId = params.roleId;
    await custom(tx, roleId);
    await tx.rolePermission.deleteMany({ where: { roleId } });
    await tx.temporaryRoleAssignment.deleteMany({ where: { roleId, OR: [
      { revokedAt: { not: null } }, { expiresAt: { lte: new Date() } },
    ] } });
    return tx.role.delete({ where: { id: roleId, system: false } });
  });
  manage("get", "/permissions", "listPermissions", empty, async ({ tx }) =>
    tx.permission.findMany({ where: { NOT: { code: { startsWith: "iam." } } } }));
  manage("post", "/permissions", "createPermission", z.strictObject(action), async ({ tx, scope }, body) => {
    forbid(body.resource === "iam");
    return tx.permission.create({ data: { ...scope, code: body.resource + "." + body.action } });
  });

  manage("delete", "/permissions/:permissionId", "deletePermission", empty, async ({ tx, params }) => {
    await permission(tx, params.permissionId);
    return tx.permission.delete({ where: { id: params.permissionId } });
  });

  for (const adding of [true, false]) {
    const method = adding ? "put" : "delete";
    manage(method, "/roles/:roleId/permissions/:permissionId", adding ? "linkPermission" : "unlinkPermission",
      empty, async ({ tx, scope, params }) => {
        const { roleId, permissionId } = params;
        await custom(tx, roleId);
        await permission(tx, permissionId);
        const key = { ...scope, roleId, permissionId };
        if (adding) return tx.rolePermission.create({ data: key });
        return tx.rolePermission.delete({ where: { tenantId_applicationId_roleId_permissionId: key } });
      });
    manage(method, "/roles/:roleId/children/:childId", adding ? "inheritRole" : "detachRole",
      empty, async ({ tx, scope, params }) => {
        const parent = await custom(tx, params.roleId);
        const child = await custom(tx, params.childId);
        const key = { ...scope, parentId: parent.id, childId: child.id };
        if (!adding) return tx.roleHierarchy.delete({ where: { tenantId_applicationId_parentId_childId: key } });
        if (parent.rank <= child.rank) throw new Failure(409, "invalid_hierarchy");
        return tx.roleHierarchy.create({ data: { ...key, parentRank: parent.rank, childRank: child.rank } });
      });
    manage(method, "/users/:userId/roles/:roleId", adding ? "assignRole" : "removeRole",
      empty, async ({ tx, scope, params }) => {
        const member = await target(tx, params.userId);
        await custom(tx, params.roleId);
        const key = { ...scope, roleId: params.roleId, membershipId: member.id };
        if (!adding) return tx.userRole.delete({ where: { tenantId_applicationId_membershipId_roleId: key } });
        const link = await tx.userRole.create({ data: key });
        if ((await effective(tx, member.id, new Date())).conflict) throw new Failure(409, "conflicting_roles");
        return link;
      });
    manage(method, "/groups/:groupId/roles/:roleId", adding ? "assignGroupRole" : "removeGroupRole",
      empty, async ({ tx, scope, params }) => {
        await tx.group.findUniqueOrThrow({ where: { id: params.groupId } });
        await custom(tx, params.roleId);
        const key = { ...scope, groupId: params.groupId, roleId: params.roleId };
        if (adding) return tx.groupRole.create({ data: key });
        return tx.groupRole.delete({ where: { tenantId_applicationId_groupId_roleId: key } });
      });
  }
  manage("post", "/users/:userId/temporary-roles", "grantTemporaryRole", times,
    async ({ tx, scope, params }, body) => {
      const member = await target(tx, params.userId);
      await custom(tx, body.roleId);
      const startsAt = body.startsAt ? new Date(body.startsAt) : new Date();
      const expiresAt = new Date(body.expiresAt);
      if (expiresAt <= startsAt || expiresAt <= new Date()) throw new Failure(400, "invalid_window");
      const result = await tx.temporaryRoleAssignment.create({ data: {
        ...scope, membershipId: member.id, roleId: body.roleId, startsAt, expiresAt,
      } });
      if ((await effective(tx, member.id, startsAt)).conflict) throw new Failure(409, "conflicting_roles");
      return result;
    });
  manage("delete", "/users/:userId/temporary-roles/:assignmentId", "revokeTemporaryRole", empty,
    async ({ tx, params }) => {
      const member = await target(tx, params.userId);
      return tx.temporaryRoleAssignment.update({ where: {
        id: params.assignmentId, membershipId: member.id, revokedAt: null,
      }, data: { revokedAt: new Date() } });
    });

  manage("get", "/policies", "listPolicies", empty, async ({ tx }) =>
    tx.authorizationPolicy.findMany({ where: { permission: { NOT: { code: { startsWith: "iam." } } } } }));
  manage("post", "/policies", "createPolicy", z.strictObject({
    name, permissionId: id, effect: z.enum(["ALLOW", "DENY"]), conditions,
  }), async ({ tx, scope }, body) => {
    await permission(tx, body.permissionId);
    if (body.conditions.groupId) await tx.group.findUniqueOrThrow({ where: { id: body.conditions.groupId } });
    if (body.conditions.subjectId) await target(tx, body.conditions.subjectId);
    return tx.authorizationPolicy.create({ data: { ...scope, ...body, enabled: true } });
  });
  manage("patch", "/policies/:policyId", "setPolicyStatus", z.strictObject({ enabled: z.boolean() }),
    async ({ tx, params }, body) => {
      const policy = await tx.authorizationPolicy.findUniqueOrThrow({ where: { id: params.policyId } });
      await permission(tx, policy.permissionId);
      return tx.authorizationPolicy.update({ where: { id: policy.id }, data: body });
    });
  manage("delete", "/policies/:policyId", "deletePolicy", empty, async ({ tx, params }) => {
    const policy = await tx.authorizationPolicy.findUniqueOrThrow({ where: { id: params.policyId } });
    await permission(tx, policy.permissionId);
    return tx.authorizationPolicy.delete({ where: { id: policy.id } });
  });
  review("get", "/users/:userId/effective-permissions", "effectivePermissions", empty, async ({ tx, params }) => {
    const member = await target(tx, params.userId);
    return effective(tx, member.id, new Date());
  });
  review("post", "/simulate", "simulate", z.strictObject({ ...action, userId: id, attributes: attributes.optional() }),
    async ({ tx }, body) => {
      const member = await target(tx, body.userId);
      const result = await effective(tx, member.id, new Date(), body.attributes);
      return { allowed: result.permissions.includes(body.resource + "." + body.action), conflict: result.conflict };
    });
}
