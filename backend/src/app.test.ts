import request from "supertest";
import { describe, expect, it } from "vitest";
import { app } from "./app.js";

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
});
