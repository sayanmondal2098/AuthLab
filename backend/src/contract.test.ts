import { readFileSync } from "node:fs";
import request from "supertest";
import { it, expect } from "vitest";
import { parse } from "yaml";
import { operations } from "./iam/index.js";
import { base, empty } from "./iam/routes.js";
import { createApp } from "./app.js";

const contract = parse(readFileSync(new URL("../../packages/openapi.yaml", import.meta.url), "utf8"));
it("requires a session for every documented administrative operation", async () => {
  const app = createApp();
  for (const route of operations) {
    const path = (base + route.path).replace(/:(\w+)/g, "{$1}");
    const spec = contract.paths[path][route.method];
    expect(spec.operationId).toBe(route.operation);
    expect(spec.tags).toContain(route.duty);
    if (route.operation === "listGroupCandidates") {
      expect(route.platform).toBe(true);
      expect(spec.responses[200].$ref).toBe("#/components/responses/Candidates");
    }
    expect(spec.security).toEqual([{ session: [] }]);
    expect(!!spec.requestBody).toBe(route.schema !== empty);
    const actual = path.replace(/\{\w+\}/g, "54a7089c-1025-4e17-806e-65b0b5636f20");
    await request(app)[route.method](actual).expect(401);
  }
});

it("documents optional operator OIDC login and leaves it disabled by default", async () => {
  const app = createApp();
  for (const suffix of ["", "/start", "/finish"]) {
    const path = "/api/admin/oidc" + suffix;
    const method = suffix ? "post" : "get";
    expect(contract.paths[path][method].responses[200]).toBeDefined();
    await request(app)[method](path).expect(404);
  }
});

const connected = createApp({ check: async () => {}, close: async () => {} });

for (const [path, code, app] of [
  ["/api/health", 200, connected],
  ["/api/ready", 200, connected],
  ["/api/ready", 503, createApp()],
] as const) {
  it(`matches OpenAPI for ${path} ${code}`, async () => {
    const response = contract.paths[path].get.responses[code];
    const schema = response.content["application/json"].schema;
    await request(app).get(path).expect(code, { status: schema.properties.status.const });
  });
}
