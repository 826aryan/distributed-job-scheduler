import { Router } from "express";
import { query } from "../db/pool";
import { config } from "../config";
import { asyncHandler } from "../utils/http";
import { requireAuth } from "../middleware/auth";

export const metricsRouter = Router();
metricsRouter.use(requireAuth);

const staleSec = Math.round(config.worker.staleMs / 1000);

// GET /api/metrics — org-wide system health snapshot for the dashboard
metricsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const orgId = req.user!.org;

    const jobCounts = await query(
      `SELECT
         count(*) FILTER (WHERE j.status IN ('queued','scheduled')) AS "pending",
         count(*) FILTER (WHERE j.status IN ('claimed','running'))  AS "active",
         count(*) FILTER (WHERE j.status = 'completed')             AS "completed",
         count(*) FILTER (WHERE j.status = 'failed')                AS "failed",
         count(*) FILTER (WHERE j.status = 'dead')                  AS "dead",
         count(*)                                                   AS "total"
       FROM jobs j
       JOIN queues q ON q.id = j.queue_id
       JOIN projects p ON p.id = q.project_id
      WHERE p.organization_id = $1`,
      [orgId]
    );

    const workers = await query(
      `SELECT
         count(*)                                                        AS "total",
         count(*) FILTER (WHERE last_heartbeat_at >= now() - make_interval(secs => $1)
                          AND status <> 'offline')                       AS "online",
         count(*) FILTER (WHERE last_heartbeat_at <  now() - make_interval(secs => $1)) AS "stale",
         COALESCE(sum(active_jobs),0)                                    AS "activeJobs"
       FROM workers`,
      [staleSec]
    );

    const queues = await query(
      `SELECT count(*) AS "total",
              count(*) FILTER (WHERE is_paused) AS "paused"
         FROM queues q
         JOIN projects p ON p.id = q.project_id
        WHERE p.organization_id = $1`,
      [orgId]
    );

    // throughput: completed jobs per hour over last 24h
    const throughput = await query(
      `SELECT date_trunc('hour', j.completed_at) AS "hour", count(*) AS "completed"
         FROM jobs j
         JOIN queues q ON q.id = j.queue_id
         JOIN projects p ON p.id = q.project_id
        WHERE p.organization_id = $1 AND j.status = 'completed'
          AND j.completed_at > now() - interval '24 hours'
        GROUP BY 1 ORDER BY 1`,
      [orgId]
    );

    // average execution duration (last 1000 completed executions)
    const perf = await query(
      `SELECT COALESCE(avg(duration_ms),0)::int AS "avgDurationMs",
              COALESCE(max(duration_ms),0)      AS "maxDurationMs"
         FROM (
           SELECT e.duration_ms
             FROM job_executions e
             JOIN jobs j ON j.id = e.job_id
             JOIN queues q ON q.id = j.queue_id
             JOIN projects p ON p.id = q.project_id
            WHERE p.organization_id = $1 AND e.status = 'completed'
            ORDER BY e.finished_at DESC NULLS LAST LIMIT 1000
         ) sub`,
      [orgId]
    );

    res.json({
      jobs: jobCounts.rows[0],
      workers: workers.rows[0],
      queues: queues.rows[0],
      performance: perf.rows[0],
      throughput: throughput.rows,
    });
  })
);
