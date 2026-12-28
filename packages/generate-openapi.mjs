import { readFileSync, writeFileSync } from "node:fs";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { operations } from "../backend/src/iam/index.ts";
import { base, empty } from "../backend/src/iam/routes.ts";

const file = new URL("./openapi.yaml", import.meta.url);
const spec = parse(readFileSync(file, "utf8"));
spec.info = { title: "AuthLab API", version: "0.2.0" };
spec.paths = Object.fromEntries(Object.entries(spec.paths).filter(([p]) => !p.startsWith("/api/admin/")));
spec.components.securitySchemes = {
  session: { type: "http", scheme: "bearer", bearerFormat: "Opaque", description: "Operator session bound to tenant and application." },
};
spec.components.parameters = {};
const reference = (kind, key) => ({ $ref: "#/components/" + kind + "/" + key });
const object = properties => ({ type: "object", required: Object.keys(properties), properties });
const string = { type: "string" };
const boolean = { type: "boolean" };
const uuid = { type: "string", format: "uuid" };
const date = { type: "string", format: "date-time" };
const array = items => ({ type: "array", items });
const output = {
  Record: { type: "object", additionalProperties: true },
  Records: array({ type: "object", additionalProperties: true }),
  User: object({ id: uuid, email: string, disabledAt: { type: ["string","null"], format: "date-time" },
    userProfile: { type: ["object", "null"] } }),
  Candidates: array(object({ id: uuid, label: string, active: boolean })),
  Sessions: array(object({ id: uuid, createdAt: date, expiresAt: date })),
  Permissions: object({ permissions: array(string), conflict: boolean }),
  Decision: object({ allowed: boolean, conflict: boolean }),
  Reset: object({ reset: boolean }),
  Count: object({ count: { type: "integer" } }),
  Session: object({
    token: string, sessionId: uuid, expiresAt: date,
    user: object({ id: uuid, email: string, duty: { type: "string", enum: ["IDENTITY", "ACCESS", "REVIEW"] },
      duties: array({ type: "string", enum: ["IDENTITY", "ACCESS", "REVIEW"] }) }),
    scope: object({ tenantId: uuid, applicationId: uuid, platform: boolean }),
  }),
  SignedOut: object({ signedOut: boolean }),
};
output.Users = array(output.User);
function response(description, schema) {
  return { description, content: { "application/json": { schema } } };
}
for (const [key, schema] of Object.entries(output)) {
  spec.components.responses[key] = response("Operation succeeded", object({ data: schema }));
}
spec.components.responses.AdminError = response(
  "Invalid input (400), invalid session (401), forbidden (403), missing target (404), conflict (409), invalid body (413/415), busy (429), internal failure (500) or unavailable (503).",
  object({ error: string, requestId: uuid }),
);
for (const r of operations) {
  const params = [];
  const path = (base + r.path).replace(/:(\w+)/g, (_, name) => {
    spec.components.parameters[name] = { in: "path", name, required: true, schema: uuid };
    params.push(reference("parameters", name));
    return "{" + name + "}";
  });
  const key = ({
    listGroupCandidates: "Candidates", listUsers: "Users", createUser: "User", getUser: "User", updateUser: "User",
    listSessions: "Sessions", resetPassword: "Reset", revokeAppSessions: "Count",
    effectivePermissions: "Permissions", simulate: "Decision",
  })[r.operation] ?? (r.operation.startsWith("list") ? "Records" : "Record");
  const item = spec.paths[path] ??= { parameters: params };
  const op = item[r.method] = {
    operationId: r.operation, tags: [r.duty], security: [{ session: [] }],
    summary: r.operation.replace(/[A-Z]/g, x => " " + x.toLowerCase()),
    description: "Requires iam." + r.duty.toLowerCase() + (r.platform ? " in the tenant platform." : " in this scope."),
    responses: { 200: reference("responses", key), default: reference("responses", "AdminError") },
  };
  if (r.schema !== empty) {
    const { $schema, ...schema } = z.toJSONSchema(r.schema, { io: "input" });
    if (r.operation === "resetPassword") schema.properties.password.writeOnly = true;
    if (r.method === "patch") schema.minProperties = 1;
    op.requestBody = { required: true, content: { "application/json": { schema } } };
  }
}
spec.paths["/api/admin/session"] = {
  post: {
    operationId: "operatorSignIn", tags: ["ADMINISTRATION"],
    summary: "Sign in to the administrative console",
    requestBody: { required: true, content: { "application/json": { schema: object({
      tenantId: uuid, applicationId: uuid, email: { type: "string", format: "email", maxLength: 320 },
      password: { type: "string", minLength: 1, maxLength: 256, writeOnly: true },
    }) } } },
    responses: { 200: reference("responses", "Session"), default: reference("responses", "AdminError") },
  },
  delete: {
    operationId: "operatorSignOut", tags: ["ADMINISTRATION"], security: [{ session: [] }],
    summary: "Revoke the current administrative session",
    requestBody: { required: true, content: { "application/json": { schema: object({
      tenantId: uuid, applicationId: uuid,
    }) } } },
    responses: { 200: reference("responses", "SignedOut"), default: reference("responses", "AdminError") },
  },
};
const login = "/api/admin/oidc";
const json = schema => ({ "application/json": { schema } });
const success = properties => ({ description: "Success", content: json(object({ data: object(properties) })) });
for (const [suffix, operationId, input, output] of [
  ["", "consoleOidcConfiguration", null, success({ redirectUri: string })],
  ["/start", "startConsoleOidc", { type: "object" }, success({ url: string, state: string, verifier: string })],
  ["/finish", "completeConsoleOidc", {
    ...object({ state: string, verifier: string, code: string, iss: string }),
    required: ["state", "verifier", "code"], additionalProperties: false,
  }, reference("responses", "Session")],
]) {
  spec.paths[login + suffix] = { [input ? "post" : "get"]: {
    operationId, tags: ["ADMINISTRATION"],
    ...(input ? { requestBody: { required: true, content: json(input) } } : {}),
    responses: { 200: output, default: { description: "OIDC disabled, unavailable or login rejected" } },
  } };
}
writeFileSync(file, stringify(spec, { aliasDuplicateObjects: false, lineWidth: 110 }));
console.log("Documented", operations.length, "administrative operations");
