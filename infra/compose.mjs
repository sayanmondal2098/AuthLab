import { createHmac, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

// Keep the development password stable across restarts of the named volume.
const file = "infra/local.env";
try {
  writeFileSync(file, "AUTHLAB_LOCAL_PASSWORD=" + randomBytes(32).toString("hex") + "\n",
    { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error;
}
delete process.env.AUTHLAB_LOCAL_PASSWORD;
const secret = /^AUTHLAB_LOCAL_PASSWORD=([a-f0-9]{64})$/m.exec(readFileSync(file, "utf8"));
if (!secret) throw new Error("Invalid local Compose settings");
// A separate runtime password also works with existing development volumes.
process.env.AUTHLAB_RUNTIME_PASSWORD = createHmac("sha256", secret[1]).update("runtime").digest("hex");
const result = spawnSync("docker", [
  "compose", "--env-file", file, "-f", "compose.yaml", ...process.argv.slice(2),
], { stdio: "inherit" });
if (result.error) console.error("Docker Compose is required.");
process.exitCode = result.status ?? 1;
