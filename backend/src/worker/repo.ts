import os from "os";
import { query, withTransaction } from "../db/pool";
import { computeBackoffMs, BackoffConfig, DEFAULT_BACKOFF } from "../services/backoff";

export interface ClaimedJob {
  id: string;
  queue_id: string;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

/** Register (or re-register) this worker instance. Returns its id. */
export async function registerWorker(opts: {
  id?: string;
  name: string;
  concurrency: number;
  projectId?: string | null;
}): Promise<string> {
  if (opts.id) {
    // Reuse a fixed id (upsert) for stable identity across restarts.
    const { rows } = await query<{ id: string }>(
      `INSERT INTO workers(id, name, hostname, status, concurrency, project_id, started_at, last_heartbeat_at)
       VALUES ($1,$2,$3,'online',$4,$5, now(), now())
       ON CONFLICT (id) DO UPDATE
         SET status='online', concurrency=EXCLUDED.concurrency,
             started_at=now(), last_heartbeat_at=now()
       RETURNING id`,
      [opts.id, opts.name, os.hostname(), opts.concurrency, opts.projectId ?? null]
    );
    return rows[0].id;
  }
  const { rows } = await query<{ id: string }>(
    `INSERT INTO workers(name, hostname, status, concurrency, project_id)
     VALUES ($1,$2,'online',$3,$4) RETURNING id`,
    [opts.name, os.hostname(), opts.concurrency, opts.projectId ?? null]
  );
  return rows[0].id;
}

export async function heartbeat(workerId: string, activeJobs: number): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(
      "UPDATE workers SET last_heartbeat_at = now(), active_jobs = $2 WHERE id = $1",
      [workerId, activeJobs]
    );
    await client.query(
      `INSERT INTO worker_heartbeats(worker_id, active_jobs, mem_mb)
       VALUES ($1, $2, $3)`,
      [workerId, activeJobs, Math.round(process.memoryUsage().rss / 1024 / 1024)]
    );
  });
}

export async function setWorkerStatus(
  workerId: string,
  status: "online" | "draining" | "offline"
): Promise<void> {
  await query("UPDATE workers SET status = $2 WHERE id = $1", [workerId, status]);
}

/** Queues (optionally within a project) that currently have due, queued jobs. */
export async function findPollableQueues(projectId?: string | null): Promise<string[]> {
  const { rows } = await query<{ queue_id: string }>(
    `SELECT DISTINCT j.queue_id
       FROM jobs j
       JOIN queues q ON q.id = j.queue_id
      WHERE j.status = 'queued'
        AND j.run_at <= now()
        AND q.is_paused = false
        AND ($1::uuid IS NULL OR q.project_id = $1)
      ORDER BY j.queue_id`,
    [projectId ?? null]
  );
  return rows.map((r) => r.queue_id);
}

/** Atomically claim up to `limit` jobs from a queue via the SKIP LOCKED function. */
export async function claimJobs(
  workerId: string,
  queueId: string,
  limit: number
): Promise<ClaimedJob[]> {
  const { rows } = await query<ClaimedJob>(
    `SELECT id, queue_id, type, payload, attempts, max_attempts
       FROM claim_jobs($1, $2, $3)`,
    [workerId, queueId, limit]
  );
  return rows;
}

/**
 * Transition a claimed job to running, increment attempts, open an execution row.
 * Returns { executionId, attempt } or null if the job was no longer claimable
 * (e.g. reaped by another process between claim and start).
 */
export async function startExecution(
  workerId: string,
  jobId: string
): Promise<{ executionId: string; attempt: number } | null> {
  return withTransaction(async (client) => {
    const upd = await client.query<{ attempts: number; visibility: number }>(
      `UPDATE jobs j
          SET status = 'running',
              attempts = j.attempts + 1,
              started_at = now(),
              locked_until = now() + make_interval(secs => q.visibility_timeout_sec),
              updated_at = now()
         FROM queues q
        WHERE j.id = $1 AND j.queue_id = q.id
          AND j.claimed_by = $2 AND j.status = 'claimed'
        RETURNING j.attempts AS attempts, q.visibility_timeout_sec AS visibility`,
      [jobId, workerId]
    );
    if (upd.rowCount === 0) return null;
    const attempt = upd.rows[0].attempts;
    const exec = await client.query<{ id: string }>(
      `INSERT INTO job_executions(job_id, worker_id, attempt, status)
       VALUES ($1, $2, $3, 'running') RETURNING id`,
      [jobId, workerId, attempt]
    );
    return { executionId: exec.rows[0].id, attempt };
  });
}

/** Extend the visibility lease for a long-running job owned by this worker. */
export async function extendLock(jobId: string, workerId: string): Promise<void> {
  await query(
    `UPDATE jobs j
        SET locked_until = now() + make_interval(secs => q.visibility_timeout_sec)
       FROM queues q
      WHERE j.id = $1 AND j.queue_id = q.id
        AND j.claimed_by = $2 AND j.status = 'running'`,
    [jobId, workerId]
  );
}

export async function completeJob(
  jobId: string,
  executionId: string,
  result: unknown,
  durationMs: number
): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE job_executions
          SET status='completed', finished_at=now(), duration_ms=$2, result=$3
        WHERE id=$1`,
      [executionId, durationMs, result === undefined ? null : JSON.stringify(result)]
    );
    await client.query(
      `UPDATE jobs
          SET status='completed', completed_at=now(), locked_until=NULL,
              result=$2, last_error=NULL, updated_at=now()
        WHERE id=$1`,
      [jobId, result === undefined ? null : JSON.stringify(result)]
    );
  });
}

/** Resolve the effective backoff config for a job's queue. */
async function resolveBackoff(queueId: string): Promise<BackoffConfig> {
  const { rows } = await query<{
    strategy: string;
    base_delay_ms: number;
    max_delay_ms: number;
    backoff_factor: string;
  }>(
    `SELECT rp.strategy, rp.base_delay_ms, rp.max_delay_ms, rp.backoff_factor
       FROM queues q
       JOIN retry_policies rp ON rp.id = q.retry_policy_id
      WHERE q.id = $1`,
    [queueId]
  );
  if (rows.length === 0) return DEFAULT_BACKOFF;
  const r = rows[0];
  return {
    strategy: r.strategy as BackoffConfig["strategy"],
    baseDelayMs: r.base_delay_ms,
    maxDelayMs: r.max_delay_ms,
    backoffFactor: Number(r.backoff_factor),
  };
}

/**
 * Record a failed attempt and decide the job's fate:
 *   attempts < max_attempts  -> reschedule with backoff (status='scheduled')
 *   otherwise                 -> mark 'dead' and mirror into dead_letter_queue
 * Returns the outcome for logging.
 */
export async function failJob(
  job: ClaimedJob,
  executionId: string,
  attempt: number,
  errorMessage: string,
  durationMs: number
): Promise<"retry" | "dead"> {
  const willRetry = attempt < job.max_attempts;
  const backoff = willRetry ? await resolveBackoff(job.queue_id) : DEFAULT_BACKOFF;
  const delayMs = willRetry ? computeBackoffMs(attempt, backoff) : 0;

  await withTransaction(async (client) => {
    await client.query(
      `UPDATE job_executions
          SET status='failed', finished_at=now(), duration_ms=$2, error=$3
        WHERE id=$1`,
      [executionId, durationMs, errorMessage]
    );

    if (willRetry) {
      await client.query(
        `UPDATE jobs
            SET status='scheduled', run_at = now() + make_interval(secs => $2),
                claimed_by=NULL, claimed_at=NULL, locked_until=NULL,
                started_at=NULL, last_error=$3, updated_at=now()
          WHERE id=$1`,
        [job.id, Math.round(delayMs / 1000), errorMessage]
      );
    } else {
      await client.query(
        `UPDATE jobs
            SET status='dead', completed_at=now(), claimed_by=NULL,
                locked_until=NULL, last_error=$2, updated_at=now()
          WHERE id=$1`,
        [job.id, errorMessage]
      );
      await client.query(
        `INSERT INTO dead_letter_queue(job_id, queue_id, type, payload, attempts, last_error)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (job_id) DO NOTHING`,
        [job.id, job.queue_id, job.type, JSON.stringify(job.payload), attempt, errorMessage]
      );
    }
  });

  return willRetry ? "retry" : "dead";
}

export async function writeLog(
  jobId: string,
  executionId: string | null,
  level: string,
  message: string,
  meta?: unknown
): Promise<void> {
  await query(
    `INSERT INTO job_logs(job_id, execution_id, level, message, meta)
     VALUES ($1,$2,$3,$4,$5)`,
    [jobId, executionId, level, message, meta === undefined ? null : JSON.stringify(meta)]
  );
}
