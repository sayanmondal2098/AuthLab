import { readFileSync } from "node:fs";
import { rotate } from "../backend/src/oidc/keys.js";

try {
  const [command, tenantId] = process.argv.slice(2);
  if (process.stdout.isTTY || !tenantId) throw new Error();
  const previous = command === "init" ? undefined : readFileSync(0, "utf8");
  process.stdout.write(JSON.stringify(await rotate(command, tenantId, previous)));
} catch {
  console.error("Key operation failed. Check tenant, transition, overlap time and secure output pipe.");
  process.exitCode = 1;
}
