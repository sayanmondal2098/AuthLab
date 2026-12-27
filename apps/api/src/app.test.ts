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
});
