import { randomUUID } from "node:crypto";
import express, { type Router, type ErrorRequestHandler } from "express";
import type { Logger } from "pino";
import { operations } from "./iam/index.js";
import { operatorSessionRouter } from "./iam/operator-session.js";
import { adminRouter, base } from "./iam/routes.js";
import type { Database, Store } from "./platform/database.js";

export function createApp(database?: Database, log?: Logger, issuers?: Router) {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    res.locals.requestId = requestId;
    res.set({ "X-Request-Id": requestId, "Cache-Control": "no-store" });
    res.on("finish", () => {
      log?.info({
        requestId, method: req.method, route: req.route?.path ?? "unknown",
        status: res.statusCode, durationMs: Math.round(performance.now() - started),
      }, "request");
    });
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
