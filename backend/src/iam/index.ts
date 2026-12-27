import { identity } from "./identity.js";
import { access } from "./access.js";
import { groups } from "./groups.js";
import type { Routes } from "./routes.js";

export const operations: Routes = [];
identity(operations);
groups(operations);
access(operations);
