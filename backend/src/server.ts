import { createApp } from "./app";
import { config } from "./config";
import { pool, closePool } from "./db/pool";
import { logger } from "./utils/logger";

async function main() {
  // Fail fast if the database is unreachable.
  await pool.query("SELECT 1");
  const app = createApp();
  const server = app.listen(config.port, () => {
    logger.info("API listening", { port: config.port, env: config.env });
  });

  const shutdown = async (signal: string) => {
    logger.info("Shutting down API", { signal });
    server.close(async () => {
      await closePool();
      process.exit(0);
    });
    // Force-exit if it hangs.
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.error("Fatal startup error", { err: (err as Error).message });
  process.exit(1);
});
