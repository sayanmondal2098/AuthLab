import pino from "pino";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { readConfig } from "./platform/config.js";
import { createDatabase } from "./platform/database.js";

describe("runtime configuration", () => {
  it("keeps development local and unconfigured by default", () => {
    const config = readConfig({});
    expect(config).toMatchObject({ HOST: "127.0.0.1", PORT: 3001 });
    expect(createDatabase(config)).toBeUndefined();
  });

  it.each([{ PORT: "0" }, { PORT: "65536" }, { PORT: "abc" },
    { LOG_LEVEL: "verbose" }, { NODE_ENV: "prod" }, { HOST: "example.org" },
    { DATABASE_URL: "confidential" }, { DATABASE_URL: "https://example.org/db" },
    { NODE_ENV: "production" }])("rejects invalid settings %#", env => {
    expect(() => readConfig(env)).toThrow(/Invalid configuration|DATABASE_URL required/);
    expect(() => readConfig(env)).not.toThrow(/confidential/);
  });

  it("accepts an injected port and uses all interfaces in production", () => {
    const url = new URL("https://localhost/test");
    const DATABASE_URL = url.href.replace("https:", "postgresql:");
    expect(readConfig({ DATABASE_URL, NODE_ENV: "production", PORT: "8080" }))
      .toMatchObject({ HOST: "0.0.0.0", PORT: 8080 });
    expect(() => readConfig({ DATABASE_URL, LOCAL_DB_PASSWORD: "x" })).toThrow(/Ambiguous/);
  });
});

describe("probes and error handling", () => {
  it("only queries the database for readiness", async () => {
    const check = vi.fn(async () => {});
    const api = createApp({ check, close: async () => {} });
    await request(api).get("/api/health").expect(200, { status: "ok" });
    expect(check).not.toHaveBeenCalled();
    await request(api).get("/api/ready").expect(200, { status: "ready" });
    expect(check).toHaveBeenCalledOnce();
    await request(createApp()).get("/api/ready").expect(503, { status: "unavailable" });
  });

  it("correlates logs without exposing request or database secrets", async () => {
    const lines: string[] = [];
    const log = pino({}, { write: line => { lines.push(line); } });
    const api = createApp({
      async check() { throw new Error("confidential"); },
      async close() {},
    }, log);
    await request(api).get("/api/ready?token=confidential")
      .set("Authorization", "confidential").expect(503, { status: "unavailable" });
    const result = await request(api).get("/confidential").expect(404);
    expect(result.body).toEqual({ error: "not_found", requestId: result.headers["x-request-id"] });
    expect(lines.join("")).toContain(result.body.requestId);
    expect(lines.join("")).not.toContain("confidential");
  });

  it("sanitizes unexpected exceptions", async () => {
    const api = createApp();
    const json = api.response.json;
    vi.spyOn(api.response, "json").mockImplementationOnce(function () {
      throw new Error("private failure");
    }).mockImplementation(json);
    const result = await request(api).get("/api/health").expect(500);
    expect(result.body).toEqual({ error: "internal_error", requestId: result.headers["x-request-id"] });
  });
});
