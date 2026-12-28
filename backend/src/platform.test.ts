import pino from "pino";
import request from "supertest";
import { verify } from "argon2";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { readConfig } from "./platform/config.js";
import { createDatabase } from "./platform/database.js";
import { hashPassword } from "./platform/secrets.js";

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

  it("binds the release to its console origin and Neon endpoint", () => {
    const url = new URL("https://ep-demo-pooler.region.neon.tech/demo?sslmode=verify-full");
    const release = {
      NODE_ENV: "production", DATABASE_URL: url.href.replace("https:", "postgresql:"),
      EXPECTED_DB_HOST: "ep-demo.region.neon.tech", EXPECTED_DB_NAME: "demo",
      CONSOLE_CALLBACK: "https://console.example.invalid/AuthLab/",
      WEB_ORIGINS: "https://console.example.invalid", CONSOLE_OIDC: "{}",
    };
    expect(readConfig(release).CONSOLE_CALLBACK).toBe(release.CONSOLE_CALLBACK);
    for (const change of [{ EXPECTED_DB_HOST: "other.neon.tech" }, { EXPECTED_DB_NAME: "other" },
      { DATABASE_URL: release.DATABASE_URL.replace("verify-full", "disable") },
      { CONSOLE_CALLBACK: "https://untrusted.invalid/" }, { CONSOLE_OIDC: undefined }]) {
      expect(() => readConfig({ ...release, ...change })).toThrow();
    }
  });

  it("accepts only unique canonical HTTPS browser origins", () => {
    expect(readConfig({ WEB_ORIGINS: "https://console.example.invalid, https://admin.example.invalid" }).WEB_ORIGINS)
      .toEqual(["https://console.example.invalid", "https://admin.example.invalid"]);
    for (const WEB_ORIGINS of [
      "http://console.example.invalid",
      "https://console.example.invalid/",
      "https://user@console.example.invalid",
      "https://console.example.invalid,https://console.example.invalid",
    ]) expect(() => readConfig({ WEB_ORIGINS })).toThrow(/WEB_ORIGINS/);
  });

  it("accepts only canonical HTTPS issuer bases without credentials, query, or fragment", () => {
    expect(readConfig({ ISSUER_BASE_URL: "https://id.example.invalid/auth" }).ISSUER_BASE_URL)
      .toBe("https://id.example.invalid/auth");
    expect(readConfig({ ISSUER_BASE_URL: "https://id.example.invalid" }).ISSUER_BASE_URL)
      .toBe("https://id.example.invalid");
    for (const ISSUER_BASE_URL of [
      "http://id.example.invalid", "https://id.example.invalid/", "https://ID.example.invalid",
      "https://id.example.invalid:443", "https://user@id.example.invalid",
      "https://id.example.invalid/auth?x=1", "https://id.example.invalid/auth#fragment",
      "https://id.example.invalid/auth/../other", "https://id.example.invalid/%2f",
    ]) expect(() => readConfig({ ISSUER_BASE_URL })).toThrow(/Invalid configuration: ISSUER_BASE_URL/);
  });
});

describe("password storage", () => {
  it("uses salted Argon2id hashes that verify only the correct password", async () => {
    const password = "synthetic password for testing";
    const first = await hashPassword(password);
    const second = await hashPassword(password);
    expect(first).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(first).not.toBe(second);
    expect(await verify(first, password)).toBe(true);
    expect(await verify(first, "different synthetic password")).toBe(false);
    await expect(hashPassword("")).rejects.toThrow("Password required");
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
