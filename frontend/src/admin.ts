import { apiOrigin } from "./api";

export type AdminDuty = "IDENTITY" | "ACCESS" | "REVIEW";
export type AdminSession = {
  token: string;
  sessionId: string;
  expiresAt: string;
  user: { id: string; email: string; duty: AdminDuty; duties?: AdminDuty[] };
  scope: { tenantId: string; applicationId: string; platform: boolean };
};
export function hasDuty(session: AdminSession, duty: AdminDuty) {
  return session.user.duty === duty || (session.scope.platform && duty !== "IDENTITY" &&
    session.user.duties?.includes(duty) === true);
}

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
  { method: "get", path: "/group-candidates", duty: "ACCESS", platform: true },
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
  { method: "delete", path: "/permissions/:permissionId", duty: "ACCESS" },
  { method: "get", path: "/permissions", duty: "ACCESS" },
  { method: "post", path: "/permissions", duty: "ACCESS", body: '{"resource":"invoice","action":"read"}' },
  { method: "put", path: "/roles/:roleId/permissions/:permissionId", duty: "ACCESS" },
  { method: "delete", path: "/roles/:roleId/permissions/:permissionId", duty: "ACCESS" },
  { method: "put", path: "/roles/:roleId/children/:childId", duty: "ACCESS" },
  { method: "delete", path: "/roles/:roleId/children/:childId", duty: "ACCESS" },
  { method: "get", path: "/policies", duty: "ACCESS" },
  { method: "post", path: "/policies", duty: "ACCESS",
    body: '{"name":"owner-only","permissionId":"00000000-0000-4000-8000-000000000000","effect":"ALLOW","conditions":{"owner":true}}' },
  { method: "patch", path: "/policies/:policyId", duty: "ACCESS", body: '{"enabled":false}' },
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
  return parseSession(data);
}

function parseSession(data: unknown): AdminSession {
  const duty = isRecord(data) && isRecord(data.user) ? data.user.duty : undefined;
  if (!isRecord(data) || typeof data.token !== "string" || typeof data.sessionId !== "string" ||
      typeof data.expiresAt !== "string" || !isRecord(data.user) || typeof data.user.id !== "string" ||
      typeof data.user.email !== "string" ||
      (duty !== "IDENTITY" && duty !== "ACCESS" && duty !== "REVIEW") ||
      !isRecord(data.scope) || typeof data.scope.tenantId !== "string" ||
      typeof data.scope.applicationId !== "string" || typeof data.scope.platform !== "boolean") {
    throw new AdminApiError(502, "invalid_response");
  }
  const duties: AdminDuty[] = [duty];
  if (data.scope.platform && Array.isArray(data.user.duties)) {
    for (const extra of ["ACCESS", "REVIEW"] as const) {
      if (extra !== duty && data.user.duties.includes(extra)) duties.push(extra);
    }
  }
  return {
    token: data.token, sessionId: data.sessionId, expiresAt: data.expiresAt,
    user: { id: data.user.id, email: data.user.email, duty, duties },
    scope: { tenantId: data.scope.tenantId, applicationId: data.scope.applicationId, platform: data.scope.platform },
  };
}

const loginKey = "authlab.oidc.login";

export async function supportsOidc() {
  try {
    const data = await request("/api/admin/oidc");
    return isRecord(data) && data.redirectUri === location.origin + location.pathname;
  } catch { return false; }
}

export async function beginOidc() {
  const data = await request("/api/admin/oidc/start", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  if (!isRecord(data) || typeof data.url !== "string" || !data.url.startsWith("https://") ||
      typeof data.state !== "string" || typeof data.verifier !== "string") throw new Error("Invalid issuer");
  sessionStorage.setItem(loginKey, JSON.stringify({ state: data.state, verifier: data.verifier }));
  location.assign(data.url);
}

export async function completeOidc() {
  const query = new URLSearchParams(location.search);
  if (!(query.has("code") || query.has("error"))) return;
  const saved = sessionStorage.getItem(loginKey);
  sessionStorage.removeItem(loginKey);
  history.replaceState(null, "", location.pathname);
  const login = saved && JSON.parse(saved);
  if (!login || query.getAll("iss").length > 1 || query.has("error") || query.getAll("code").length !== 1 ||
      query.getAll("state").length !== 1 || query.get("state") !== login.state) throw new Error("Invalid callback");
  return parseSession(await request("/api/admin/oidc/finish", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...login, code: query.get("code"), iss: query.get("iss") ?? undefined }),
  }));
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
