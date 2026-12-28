import request from "supertest";
import { describe, expect, it } from "vitest";
import { app, createApp } from "./app.js";

describe("GET /api/health", () => {
  it("reports that the API process is responding", async () => {
    const response = await request(app).get("/api/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("rejects malformed operator sign-in requests without a database", async () => {
    const response = await request(app).post("/api/admin/session").send({});
    expect(response.status).toBe(400);
    expect(response.body.error).toBe("invalid_request");
  });

  it("does not expose operator sign-in to cross-origin browser clients", async () => {
    const response = await request(app).post("/api/admin/session")
      .set("Origin", "https://console.example.invalid")
      .send({ tenantId: "54a7089c-1025-4e17-806e-65b0b5636f20",
        applicationId: "54a7089c-1025-4e17-806e-65b0b5636f20",
        email: "operator@example.invalid", password: "not-a-real-password" });
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    expect(response.status).toBe(503);
  });

  it("allows cross-origin access only to public probes", async () => {
    for (const path of ["/api/health", "/api/ready"]) {
      const response = await request(app).get(path).set("Origin", "https://console.example.invalid");
      expect(response.headers["access-control-allow-origin"]).toBe("*");
    }
    const response = await request(app).post("/api/admin/session").set("Origin", "https://console.example.invalid");
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("allows exact-origin preflights for bearer requests without cookies", async () => {
    const origin = "https://console.example.invalid";
    const api = createApp(undefined, undefined, undefined, [origin]);
    const preflight = await request(api).options("/api/admin/session")
      .set("Origin", origin)
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "authorization,content-type")
      .expect(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe(origin);
    expect(preflight.headers["access-control-allow-methods"]).toContain("POST");
    expect(preflight.headers["access-control-allow-headers"]).toBe("Authorization, Content-Type");
    expect(preflight.headers["access-control-allow-credentials"]).toBeUndefined();

    const response = await request(api).post("/api/admin/session")
      .set("Origin", origin).send({});
    expect(response.headers["access-control-allow-origin"]).toBe(origin);
    expect(response.status).toBe(400);
  });

  it("rejects non-allowlisted origins and preflight headers", async () => {
    const api = createApp(undefined, undefined, undefined, ["https://console.example.invalid"]);
    const wrongOrigin = await request(api).options("/api/admin/session")
      .set("Origin", "https://other.example.invalid")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "authorization")
      .expect(403);
    expect(wrongOrigin.headers["access-control-allow-origin"]).toBeUndefined();

    const wrongHeader = await request(api).options("/api/admin/session")
      .set("Origin", "https://console.example.invalid")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "authorization,x-unexpected")
      .expect(403);
    expect(wrongHeader.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
