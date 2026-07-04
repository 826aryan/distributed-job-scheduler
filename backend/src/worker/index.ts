/**
 * Worker service.
 *
 * Responsibilities:
 *   - Registers itself in the `workers` table and heartbeats periodically.
 *   - Polls queues and atomically claims jobs (SKIP LOCKED) up to its
 *     configured concurrency.
 *   - Executes each claimed job with a registered handler, renewing its lease
 *     for long-running jobs.
 *   - On success -> completes; on failure -> retry with backoff or dead-letter.
 *   - Supports graceful shutdown: stops claiming, drains in-flight jobs, marks
 *     itself offline, then exits.
 *
 * Run multiple instances for horizontal scale — atomic claiming guarantees a
 * job is executed by exactly one worker at a time.
 */
import os from "os";
import { config } from "../config";
import { pool, closePool } from "../db/pool";
import { logger } from "../utils/logger";
import { getHandler, JobContext } from "./handlers";
import {
  registerWorker,
  heartbeat,
  setWorkerStatus,
  findPollableQueues,
  claimJobs,
  startExecution,
  extendLock,
  completeJob,
  failJob,
  writeLog,
  ClaimedJob,
} from "./repo";

const WORKER_NAME = process.env.WORKER_NAME || `worker-${os.hostname()}-${process.pid}`;

let workerId = "";
let running = true;       // false once shutdown starts
let activeJobs = 0;       // in-flight count on this instance
const inFlight = new Set<Promise<void>>();

async function executeJob(job: ClaimedJob): Promise<void> {
  activeJobs++;
  const started = Date.now();
  const start = await startExecution(workerId, job.id);
  if (!start) {
    // Lost the race (reaped/cancelled). Nothing to do.
    activeJobs--;
    return;
  }
  const { executionId, attempt } = start;

  const ctx: JobContext = {
    jobId: job.id,
    attempt,
    log: (level, message, meta) => writeLog(job.id, executionId, level, message, meta),
  };

  // Renew the visibility lease periodically so long jobs aren't reaped.
  const renew = setInterval(() => {
    extendLock(job.id, workerId).catch(() => undefined);
  }, Math.max(1000, config.worker.heartbeatIntervalMs));

  try {
    const handler = getHandler(job.type);
    if (!handler) throw new Error(`No handler registered for job type '${job.type}'`);

    await writeLog(job.id, executionId, "info", `starting attempt ${attempt}`, { type: job.type });
    const result = await handler(job.payload, ctx);
    const duration = Date.now() - started;
    await completeJob(job.id, executionId, result, duration);
    await writeLog(job.id, executionId, "info", `completed in ${duration}ms`);
    logger.info("job completed", { jobId: job.id, type: job.type, attempt, durationMs: duration });
  } catch (err) {
    const duration = Date.now() - started;
    const message = err instanceof Error ? err.message : String(err);
    const outcome = await failJob(job, executionId, attempt, message, duration);
    await writeLog(job.id, executionId, "error", `attempt ${attempt} failed: ${message}`, { outcome });
    logger.warn("job failed", { jobId: job.id, type: job.type, attempt, outcome, err: message });
  } finally {
    clearInterval(renew);
    activeJobs--;
  }
}

async function pollOnce(): Promise<void> {
  const capacity = config.worker.concurrency - activeJobs;
  if (capacity <= 0) return;

  const queues = await findPollableQueues();
  for (const queueId of queues) {
    const remaining = config.worker.concurrency - activeJobs;
    if (remaining <= 0) break;
    const limit = Math.min(config.worker.claimBatch, remaining);
    const claimed = await claimJobs(workerId, queueId, limit);
    for (const job of claimed) {
      const p = executeJob(job).finally(() => inFlight.delete(p));
      inFlight.add(p);
    }
  }
}

async function pollLoop(): Promise<void> {
  while (running) {
    try {
      await pollOnce();
    } catch (err) {
      logger.error("poll error", { err: (err as Error).message });
    }
    await new Promise((r) => setTimeout(r, config.worker.pollIntervalMs));
  }
}

async function heartbeatLoop(): Promise<void> {
  while (running) {
    try {
      await heartbeat(workerId, activeJobs);
    } catch (err) {
      logger.error("heartbeat error", { err: (err as Error).message });
    }
    await new Promise((r) => setTimeout(r, config.worker.heartbeatIntervalMs));
  }
}

async function shutdown(signal: string): Promise<void> {
  if (!running) return;
  logger.info("worker draining", { signal, activeJobs });
  running = false;
  await setWorkerStatus(workerId, "draining").catch(() => undefined);

  // Wait for in-flight jobs to finish (bounded).
  const deadline = Date.now() + 30000;
  while (inFlight.size > 0 && Date.now() < deadline) {
    await Promise.race([...inFlight, new Promise((r) => setTimeout(r, 500))]);
  }
  await setWorkerStatus(workerId, "offline").catch(() => undefined);
  await closePool().catch(() => undefined);
  logger.info("worker stopped");
  process.exit(0);
}

async function main(): Promise<void> {
  await pool.query("SELECT 1");
  workerId = await registerWorker({
    id: config.worker.id || undefined,
    name: WORKER_NAME,
    concurrency: config.worker.concurrency,
  });
  logger.info("worker started", {
    workerId,
    name: WORKER_NAME,
    concurrency: config.worker.concurrency,
  });

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  await Promise.all([pollLoop(), heartbeatLoop()]);
}

main().catch((err) => {
  logger.error("worker fatal", { err: (err as Error).message });
  process.exit(1);
});
