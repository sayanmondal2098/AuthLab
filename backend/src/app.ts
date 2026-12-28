import { randomUUID } from "node:crypto";
import express, { type Router, type ErrorRequestHandler } from "express";
import type { Logger } from "pino";
import { operations } from "./iam/index.js";
import { operatorSessionRouter } from "./iam/operator-session.js";
import { adminRouter, base } from "./iam/routes.js";
import type { Database, Store } from "./platform/database.js";

const crossOriginMethods = new Set(["GET", "POST", "PATCH", "PUT", "DELETE"]);
const crossOriginHeaders = new Set(["authorization", "content-type"]);

export function createApp(database?: Database, log?: Logger, issuers?: Router, webOrigins: readonly string[] = []) {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    res.locals.requestId = requestId;
    if (process.env.K_REVISION) res.set("X-AuthLab-Revision", process.env.K_REVISION);
    res.set({ "X-Request-Id": requestId, "Cache-Control": "no-store" });
    res.on("finish", () => {
      log?.info({
        requestId, method: req.method, route: req.route?.path ?? "unknown",
        status: res.statusCode, durationMs: Math.round(performance.now() - started),
      }, "request");
    });
    next();
  });

  const allowedOrigins = new Set(webOrigins);
  app.use("/api", (req, res, next) => {
    const origin = req.get("Origin");
    if (!origin || !allowedOrigins.has(origin)) {
      if (req.method === "OPTIONS" && req.get("Access-Control-Request-Method")) {
        return res.status(403).end();
      }
      return next();
    }
    if (req.method === "OPTIONS") {
      const method = req.get("Access-Control-Request-Method")?.toUpperCase();
      const headers = (req.get("Access-Control-Request-Headers") ?? "")
        .split(",").map(header => header.trim().toLowerCase()).filter(Boolean);
      if (!method || !crossOriginMethods.has(method) || headers.some(header => !crossOriginHeaders.has(header))) {
        return res.status(403).end();
      }
      res.vary("Origin");
      res.set({
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": [...crossOriginMethods].join(", "),
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
      });
      return res.status(204).end();
    }
    res.vary("Origin");
    res.set("Access-Control-Allow-Origin", origin);
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.json({ status: "ok" });
  });

  app.get("/api/ready", async (_req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (database) {
      try {
        await database.check();
        res.json({ status: "ready" });
        return;
      } catch {
        log?.warn({ requestId: res.locals.requestId }, "database check failed");
      }
    }
    res.status(503).json({ status: "unavailable" });
  });

  if (issuers) app.use(issuers);
  const store = database && "scoped" in database ? database as Store : undefined;
  app.use(operatorSessionRouter(store));
  app.use(base, adminRouter(operations, store));

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found", requestId: res.locals.requestId });
  });
  const handleError: ErrorRequestHandler = (_error, _req, res, _next) => {
    log?.error({ requestId: res.locals.requestId }, "unhandled request error");
    if (res.headersSent) return res.destroy();
    res.status(500).json({ error: "internal_error", requestId: res.locals.requestId });
  };
  app.use(handleError);
  return app;
}

export const app = createApp();
