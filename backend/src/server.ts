import { issuerRouter } from "./oidc/setup.js";
import pino from "pino";
import { createApp } from "./app.js";
import { ConfigError, readConfig } from "./platform/config.js";
import { createDatabase } from "./platform/database.js";

const log = pino({ base: { service: "authlab" } });

async function start() {
  const config = readConfig(process.env);
  log.level = config.LOG_LEVEL;
  const database = createDatabase(config);
  const issuers = await issuerRouter(config, database, process.env);
  const server = createApp(database, log, issuers, config.WEB_ORIGINS).listen(config.PORT, config.HOST, () => {
    log.info({ port: config.PORT, databaseConfigured: !!database }, "listening");
  });
  server.on("error", () => {
    log.error("listen failed");
    process.exitCode = 1;
  });
  function shutdown() {
    log.info("shutting down");
    setTimeout(() => process.exit(1), 8000).unref();
    server.close(async () => {
      try {
        await database?.close();
      } catch {
        log.error("database shutdown failed");
        process.exitCode = 1;
      }
    });
  }
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

try {
  await start();
} catch (error) {
  log.fatal(error instanceof ConfigError
    ? error.message : "startup failed");
  process.exitCode = 1;
}
