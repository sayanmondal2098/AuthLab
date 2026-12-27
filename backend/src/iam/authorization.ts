import { z } from "zod";
import type { Prisma } from "../generated/client.js";

export type Tx = Prisma.TransactionClient;
export const id = z.uuid().transform(value => value.toLowerCase());
export const name = z.string().trim().min(1).max(100);
export const codePart = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/);
export const attributes = z.strictObject({
  resourceId: id.optional(), ownerId: id.optional(), classification: name.optional(),
});
export const conditions = z.strictObject({
  subjectId: id.optional(), groupId: id.optional(), locale: name.optional(),
  resourceId: id.optional(), owner: z.boolean().optional(), classification: name.optional(),
});
type Attributes = z.infer<typeof attributes>;
type Policy = { code: string; effect: "ALLOW" | "DENY"; conditions: unknown };
type Role = { id: string; conflictSet: string | null; codes: string[] };
type Edge = { parentId: string; childId: string };
type Subject = { userId: string; groups: string[]; locale?: string | null };

export function expand(roots: string[], roles: Role[], edges: Edge[]) {
  const reachable = new Set(roots);
  const children = new Map<string, string[]>();
  for (const { parentId, childId } of edges) {
    const list = children.get(parentId) ?? [];
    list.push(childId);
    children.set(parentId, list);
  }
  for (const parent of reachable) {
    for (const child of children.get(parent) ?? []) reachable.add(child);
  }
  const sets = new Set<string>();
  const codes = new Set<string>();
  for (const role of roles) {
    if (!reachable.has(role.id)) continue;
    if (role.conflictSet) {
      if (sets.has(role.conflictSet)) return { conflict: true, codes: new Set<string>() };
      sets.add(role.conflictSet);
    }
    for (const code of role.codes) codes.add(code);
  }
  return { conflict: false, codes };
}

// ALLOW policies narrow RBAC. A missing attribute is indeterminate and fails closed.
export function decide(codes: Set<string>, policies: Policy[], subject: Subject,
  code: string, resource: Attributes) {
  if (!codes.has(code)) return false;
  let conditional = false;
  let allowed = false;
  for (const rule of policies) {
    if (rule.code !== code) continue;
    const result = conditions.safeParse(rule.conditions);
    if (!result.success) return false;
    const c = result.data;
    if (rule.effect === "ALLOW") conditional = true;
    if ((c.owner !== undefined && !resource.ownerId) ||
        (c.resourceId && !resource.resourceId) ||
        (c.classification && !resource.classification) ||
        (c.locale && !subject.locale)) return false;
    if ((c.subjectId && c.subjectId !== subject.userId) ||
        (c.groupId && !subject.groups.includes(c.groupId)) ||
        (c.locale && c.locale !== subject.locale) ||
        (c.resourceId && c.resourceId !== resource.resourceId) ||
        (c.classification && c.classification !== resource.classification) ||
        (c.owner !== undefined && c.owner !== (subject.userId === resource.ownerId))) continue;
    if (rule.effect === "DENY") return false;
    allowed = true;
  }
  return !conditional || allowed;
}

export async function effective(tx: Tx, membershipId: string, at: Date, resource: Attributes = {}) {
  const member = await tx.tenantMembership.findUniqueOrThrow({
    where: { id: membershipId }, include: { user: { include: { userProfile: true } } },
  });
  const memberships = await tx.groupMembership.findMany({ where: { membershipId } });
  const groups = memberships.map(g => g.groupId);
  const direct = await tx.userRole.findMany({ where: { membershipId } });
  const temporary = await tx.temporaryRoleAssignment.findMany({
    where: { membershipId, startsAt: { lte: at }, expiresAt: { gt: at }, revokedAt: null },
  });
  const groupRoles = await tx.groupRole.findMany({ where: { groupId: { in: groups } } });
  const roles = await tx.role.findMany({
    where: { system: false }, include: { rolePermissions: { include: { permission: true } } },
  });
  const custom = new Set(roles.map(r => r.id));
  const roots = [...direct, ...temporary, ...groupRoles]
    .map(r => r.roleId).filter(roleId => custom.has(roleId));
  const edges = await tx.roleHierarchy.findMany();
  const expanded = expand(roots, roles.map(r => ({
    id: r.id, conflictSet: r.conflictSet,
    codes: r.rolePermissions.map(link => link.permission.code).filter(c => !c.startsWith("iam.")),
  })), edges.filter(e => custom.has(e.parentId) && custom.has(e.childId)));
  const policies = await tx.authorizationPolicy.findMany({
    where: { enabled: true }, include: { permission: true },
  });
  const subject = { userId: member.userId, groups, locale: member.user.userProfile?.locale };
  const rules = policies.map(p => ({ ...p, code: p.permission.code }));
  const inactive = member.suspendedAt || member.user.disabledAt || member.user.operatorDuty;
  const permissions = inactive ? [] : [...expanded.codes].filter(code =>
    decide(expanded.codes, rules, subject, code, resource)).sort();
  return { permissions, conflict: expanded.conflict };
}
