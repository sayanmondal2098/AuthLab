import request from "supertest";
import { describe, expect, it } from "vitest";
import { app } from "./app.js";

describe("GET /api/health", () => {
  it("reports that the API process is responding", async () => {
    const response = await request(app).get("/api/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("does not expose an authentication endpoint", async () => {
    const response = await request(app).post("/api/login");

    expect(response.status).toBe(404);
  });

  it("allows cross-origin access only to public probes", async () => {
    for (const path of ["/api/health", "/api/ready"]) {
      const response = await request(app).get(path).set("Origin", "https://console.example.invalid");
      expect(response.headers["access-control-allow-origin"]).toBe("*");
    }
    const response = await request(app).post("/api/login").set("Origin", "https://console.example.invalid");
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
