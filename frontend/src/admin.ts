import { apiOrigin } from "./api";

export type AdminDuty = "IDENTITY" | "ACCESS" | "REVIEW";
export type AdminSession = {
  token: string;
  sessionId: string;
  expiresAt: string;
  user: { id: string; email: string; duty: AdminDuty };
  scope: { tenantId: string; applicationId: string; platform: boolean };
};
export type AdminMethod = "get" | "post" | "patch" | "put" | "delete";
export type AdminOperation = {
  method: AdminMethod;
  path: string;
  duty: AdminDuty;
  platform?: boolean;
  body?: string;
};

export const adminOperations: AdminOperation[] = [
  { method: "get", path: "/users", duty: "IDENTITY", platform: true },
  { method: "post", path: "/users", duty: "IDENTITY", platform: true,
    body: '{"email":"new-user@example.invalid","profile":{"displayName":"New User"}}' },
  { method: "get", path: "/users/:userId", duty: "IDENTITY", platform: true },
  { method: "patch", path: "/users/:userId", duty: "IDENTITY", platform: true,
    body: '{"active":false}' },
  { method: "put", path: "/users/:userId/profile", duty: "IDENTITY", platform: true,
    body: '{"displayName":"New Name","locale":"en"}' },
  { method: "post", path: "/users/:userId/reset-password", duty: "IDENTITY", platform: true,
    body: '{"password":"replace-with-a-long-password"}' },
  { method: "get", path: "/users/:userId/sessions", duty: "IDENTITY" },
  { method: "delete", path: "/users/:userId/sessions", duty: "IDENTITY",
    body: undefined },
  { method: "delete", path: "/users/:userId/sessions/:sessionId", duty: "IDENTITY" },
  { method: "get", path: "/users/:userId/effective-permissions", duty: "REVIEW" },
  { method: "post", path: "/users/:userId/temporary-roles", duty: "ACCESS",
    body: '{"roleId":"00000000-0000-4000-8000-000000000000","expiresAt":"2030-01-01T00:00:00.000Z"}' },
  { method: "delete", path: "/users/:userId/temporary-roles/:assignmentId", duty: "ACCESS" },
  { method: "put", path: "/users/:userId/roles/:roleId", duty: "ACCESS" },
  { method: "delete", path: "/users/:userId/roles/:roleId", duty: "ACCESS" },
  { method: "get", path: "/groups", duty: "ACCESS", platform: true },
  { method: "post", path: "/groups", duty: "ACCESS", platform: true, body: '{"name":"Finance"}' },
  { method: "patch", path: "/groups/:groupId", duty: "ACCESS", platform: true, body: '{"name":"Finance"}' },
  { method: "delete", path: "/groups/:groupId", duty: "ACCESS", platform: true },
  { method: "put", path: "/groups/:groupId/members/:userId", duty: "ACCESS", platform: true },
  { method: "delete", path: "/groups/:groupId/members/:userId", duty: "ACCESS", platform: true },
  { method: "put", path: "/groups/:groupId/roles/:roleId", duty: "ACCESS" },
  { method: "delete", path: "/groups/:groupId/roles/:roleId", duty: "ACCESS" },
  { method: "get", path: "/roles", duty: "ACCESS" },
  { method: "post", path: "/roles", duty: "ACCESS", body: '{"name":"invoice-reader","rank":0}' },
  { method: "patch", path: "/roles/:roleId", duty: "ACCESS", body: '{"name":"invoice-reader"}' },
  { method: "delete", path: "/roles/:roleId", duty: "ACCESS" },
  { method: "get", path: "/permissions", duty: "ACCESS" },
  { method: "post", path: "/permissions", duty: "ACCESS", body: '{"resource":"invoice","action":"read"}' },
  { method: "put", path: "/roles/:roleId/permissions/:permissionId", duty: "ACCESS" },
  { method: "delete", path: "/roles/:roleId/permissions/:permissionId", duty: "ACCESS" },
  { method: "put", path: "/roles/:roleId/children/:childId", duty: "ACCESS" },
  { method: "delete", path: "/roles/:roleId/children/:childId", duty: "ACCESS" },
  { method: "get", path: "/policies", duty: "ACCESS" },
  { method: "post", path: "/policies", duty: "ACCESS",
    body: '{"name":"owner-only","permissionId":"00000000-0000-4000-8000-000000000000","effect":"ALLOW","conditions":{"owner":true}}' },
  { method: "delete", path: "/policies/:policyId", duty: "ACCESS" },
  { method: "post", path: "/simulate", duty: "REVIEW",
    body: '{"userId":"00000000-0000-4000-8000-000000000000","resource":"invoice","action":"read","attributes":{}}' },
];

export class AdminApiError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function request(path: string, init: RequestInit = {}) {
  const origin = apiOrigin(import.meta.env.VITE_API_ORIGIN);
  if (origin && origin !== window.location.origin) {
    throw new AdminApiError(0, "same_origin_required");
  }
  const response = await fetch(`${origin}${path}`, {
    cache: "no-store", credentials: "omit", redirect: "error", ...init,
  });
  let payload: unknown;
  try { payload = await response.json(); } catch { throw new AdminApiError(response.status, "invalid_response"); }
  if (!response.ok || typeof payload !== "object" || payload === null || !("data" in payload)) {
    const code = typeof payload === "object" && payload !== null && "error" in payload &&
      typeof payload.error === "string" ? payload.error : "request_failed";
    throw new AdminApiError(response.status, code);
  }
  return payload.data;
}

export async function signIn(input: {
  tenantId: string; applicationId: string; email: string; password: string;
}): Promise<AdminSession> {
  const data = await request("/api/admin/session", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  const duty = isRecord(data) && isRecord(data.user) ? data.user.duty : undefined;
  if (!isRecord(data) || typeof data.token !== "string" || typeof data.sessionId !== "string" ||
      typeof data.expiresAt !== "string" || !isRecord(data.user) || typeof data.user.id !== "string" ||
      typeof data.user.email !== "string" ||
      (duty !== "IDENTITY" && duty !== "ACCESS" && duty !== "REVIEW") ||
      !isRecord(data.scope) || typeof data.scope.tenantId !== "string" ||
      typeof data.scope.applicationId !== "string" || typeof data.scope.platform !== "boolean") {
    throw new AdminApiError(502, "invalid_response");
  }
  return {
    token: data.token, sessionId: data.sessionId, expiresAt: data.expiresAt,
    user: { id: data.user.id, email: data.user.email, duty },
    scope: { tenantId: data.scope.tenantId, applicationId: data.scope.applicationId, platform: data.scope.platform },
  };
}

export async function signOut(session: AdminSession) {
  await request("/api/admin/session", {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token}` },
    body: JSON.stringify({
      tenantId: session.scope.tenantId, applicationId: session.scope.applicationId,
    }),
  });
}

export async function adminRequest(
  session: AdminSession, operation: AdminOperation, pathValues: Record<string, string>, body: string,
) {
  const route = operation.path.replace(/:(\w+)/g, (_match, key: string) => {
    const value = pathValues[key];
    if (!value) throw new Error(`Enter ${key}.`);
    return encodeURIComponent(value);
  });
  const base = `/api/admin/tenants/${session.scope.tenantId}/applications/${session.scope.applicationId}`;
  const hasBody = operation.body !== undefined;
  let requestBody: string | undefined;
  if (hasBody) {
    try { requestBody = JSON.stringify(JSON.parse(body)); }
    catch { throw new Error("Request body must be valid JSON."); }
  }
  return request(base + route, {
    method: operation.method.toUpperCase(),
    headers: {
      Authorization: `Bearer ${session.token}`,
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
    },
    ...(requestBody ? { body: requestBody } : {}),
  });
}
