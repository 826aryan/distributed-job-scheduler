import dotenv from "dotenv";
import path from "path";

// Load .env from the repo root (one level above backend/)
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
// Also allow a backend-local .env to override
dotenv.config();

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return v;
}

function int(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? fallback : n;
}

export const config = {
  env: process.env.NODE_ENV ?? "development",
  port: int("PORT", 4000),
  databaseUrl: required(
    "DATABASE_URL",
    "postgresql://djs:djs_password@localhost:5432/job_scheduler"
  ),
  pgPoolMax: int("PGPOOL_MAX", 10),
  jwt: {
    secret: required("JWT_SECRET", "dev_secret_change_me"),
    expiresIn: process.env.JWT_EXPIRES_IN ?? "7d",
  },
  bcryptRounds: int("BCRYPT_ROUNDS", 10),
  worker: {
    id: process.env.WORKER_ID || "",
    concurrency: int("WORKER_CONCURRENCY", 5),
    pollIntervalMs: int("WORKER_POLL_INTERVAL_MS", 1000),
    heartbeatIntervalMs: int("WORKER_HEARTBEAT_INTERVAL_MS", 5000),
    claimBatch: int("WORKER_CLAIM_BATCH", 5),
    staleMs: int("WORKER_STALE_MS", 30000),
  },
  scheduler: {
    intervalMs: int("SCHEDULER_INTERVAL_MS", 2000),
  },
} as const;
