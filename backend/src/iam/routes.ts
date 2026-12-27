import { Router, json, type ErrorRequestHandler } from "express";
import { z } from "zod";
import type { OperatorDuty } from "../generated/client.js";
import type { Store } from "../platform/database.js";
import { type Tx, id } from "./authorization.js";
import { authorize, bearer, Failure, type Context } from "./security.js";

type Input = {
  tx: Tx; scope: Context; params: Record<string, string>;
};
type Route = {
  method: "get" | "post" | "patch" | "delete" | "put";
  path: string; operation: string; duty: OperatorDuty; platform: boolean;
  schema: z.ZodType;
  execute: (input: Input, body: unknown) => Promise<unknown>;
};
export const empty = z.strictObject({});
export function registrar(routes: Route[], duty: OperatorDuty, platform = false) {
  return function register<T extends z.ZodType>(
    method: Route["method"], path: string, operation: string, schema: T,
    handler: (input: Input, body: z.infer<T>) => Promise<unknown>,
  ) {
    routes.push({ method, path, operation, duty, platform, schema,
      execute: (input, body) => handler(input, schema.parse(body ?? {})) });
  };
}
export type Routes = Route[];
export const base = "/api/admin/tenants/:tenantId/applications/:applicationId";

export function adminRouter(routes: Routes, store?: Store) {
  const router = Router({ mergeParams: true });
  router.use((req, res, next) => {
    res.locals.digest = bearer(req.get("authorization"));
    next();
  }, json({ limit: "16kb", inflate: false }));
  for (const route of routes) {
    router[route.method](route.path, async (req, res) => {
      if (!store) throw new Failure(503, "unavailable");
      const params = z.record(z.string(), id).parse(req.params);
      const scope = { tenantId: params.tenantId, applicationId: params.applicationId };
      const resourceId = Object.entries(params).find(([key]) =>
        key !== "tenantId" && key !== "applicationId")?.[1];
      const data = await store.scoped(scope, async tx => {
        const actorId = await authorize(tx, scope, res.locals.digest, route.duty, route.platform, resourceId);
        const result = await route.execute({ tx, scope, params }, req.body);
        if (route.method !== "get" && route.duty !== "REVIEW") {
          await tx.auditLog.create({ data: { ...scope, actorId, action: route.operation,
            targetId: resourceId, outcome: "success" } });
        }
        return result;
      });
      res.json({ data });
    });
  }
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    let failure: Failure | undefined;
    if (error instanceof Failure) failure = error;
    else if (error instanceof z.ZodError || error?.type === "entity.parse.failed") {
      failure = new Failure(400, "invalid_request");
    } else if (error?.status === 413 || error?.status === 415) {
      failure = new Failure(error.status, "invalid_body");
    } else if (error?.code === "P2025") failure = new Failure(404, "not_found");
    else if (["P2002", "P2003", "P2034", "P2014"].includes(error?.code)) {
      failure = new Failure(409, "conflict");
    }
    if (!failure) return next(error);
    if (failure.status === 401) res.set("WWW-Authenticate", "Bearer");
    res.status(failure.status).json({ error: failure.message, requestId: res.locals.requestId });
  };
  router.use(errors);
  return router;
}
