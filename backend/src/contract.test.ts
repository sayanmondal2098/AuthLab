import { readFileSync } from "node:fs";
import request from "supertest";
import { it, expect } from "vitest";
import { parse } from "yaml";
import { createApp } from "./app.js";

const contract = parse(readFileSync(new URL("../../packages/openapi.yaml", import.meta.url), "utf8"));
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
