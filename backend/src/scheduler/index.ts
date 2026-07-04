/**
 * Scheduler service.
 *
 * A single lightweight loop that runs three periodic maintenance tasks:
 *   1. promoteDueJobs()   — flips 'scheduled' jobs whose run_at has passed to
 *                           'queued' so workers can claim them.
 *   2. materializeCron()  — for each active recurring definition whose
 *                           next_run_at has passed, enqueues a concrete job and
 *                           advances next_run_at using the cron expression.
 *   3. reapStaleJobs()    — reclaims jobs abandoned by dead workers (via the
 *                           reap_stale_jobs() SQL function).
 *
 * Rows are locked with FOR UPDATE SKIP LOCKED so multiple scheduler instances
 * can run safely without double-processing.
 */
import parser from "cron-parser";
import { config } from "../config";
import { pool, query, withTransaction, closePool } from "../db/pool";
import { logger } from "../utils/logger";

let running = true;

async function promoteDueJobs(): Promise<number> {
  const { rowCount } = await query(
    `UPDATE jobs
        SET status='queued', updated_at=now()
      WHERE id IN (
        SELECT id FROM jobs
         WHERE status='scheduled' AND run_at <= now()
         FOR UPDATE SKIP LOCKED
         LIMIT 500
      )`
  );
  return rowCount ?? 0;
}

async function materializeCron(): Promise<number> {
  let created = 0;
  await withTransaction(async (client) => {
    const due = await client.query<{
      id: string;
      queue_id: string;
      type: string;
      payload: Record<string, unknown>;
      cron_expr: string | null;
      timezone: string;
      priority: number;
      max_attempts: number;
    }>(
      `SELECT id, queue_id, type, payload, cron_expr, timezone, priority, max_attempts
         FROM scheduled_jobs
        WHERE is_active = true AND next_run_at <= now()
        FOR UPDATE SKIP LOCKED
        LIMIT 200`
    );

    for (const s of due.rows) {
      // Enqueue a concrete job for this occurrence.
      await client.query(
        `INSERT INTO jobs(queue_id, type, payload, priority, kind, status, run_at,
                          max_attempts, scheduled_job_id)
         VALUES ($1,$2,$3,$4,'recurring','queued',now(),$5,$6)`,
        [s.queue_id, s.type, s.payload, s.priority, s.max_attempts, s.id]
      );
      created++;

      // Advance next_run_at (or deactivate one-shot definitions).
      let nextRun: Date | null = null;
      if (s.cron_expr) {
        try {
          nextRun = parser
            .parseExpression(s.cron_expr, { tz: s.timezone, currentDate: new Date() })
            .next()
            .toDate();
        } catch {
          nextRun = null;
        }
      }
      if (nextRun) {
        await client.query(
          "UPDATE scheduled_jobs SET last_run_at=now(), next_run_at=$2 WHERE id=$1",
          [s.id, nextRun]
        );
      } else {
        await client.query(
          "UPDATE scheduled_jobs SET last_run_at=now(), is_active=false WHERE id=$1",
          [s.id]
        );
      }
    }
  });
  return created;
}

async function reapStaleJobs(): Promise<number> {
  const { rows } = await query<{ reap_stale_jobs: number }>("SELECT reap_stale_jobs()");
  return rows[0]?.reap_stale_jobs ?? 0;
}

async function tick(): Promise<void> {
  const [promoted, materialized, reaped] = await Promise.all([
    promoteDueJobs(),
    materializeCron(),
    reapStaleJobs(),
  ]);
  if (promoted || materialized || reaped) {
    logger.info("scheduler tick", { promoted, materialized, reaped });
  }
}

async function loop(): Promise<void> {
  while (running) {
    try {
      await tick();
    } catch (err) {
      logger.error("scheduler tick error", { err: (err as Error).message });
    }
    await new Promise((r) => setTimeout(r, config.scheduler.intervalMs));
  }
}

async function shutdown(signal: string): Promise<void> {
  logger.info("scheduler shutting down", { signal });
  running = false;
  await closePool().catch(() => undefined);
  process.exit(0);
}

async function main(): Promise<void> {
  await pool.query("SELECT 1");
  logger.info("scheduler started", { intervalMs: config.scheduler.intervalMs });
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  await loop();
}

main().catch((err) => {
  logger.error("scheduler fatal", { err: (err as Error).message });
  process.exit(1);
});
