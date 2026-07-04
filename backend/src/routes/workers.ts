import { Router } from "express";
import { query } from "../db/pool";
import { config } from "../config";
import { asyncHandler } from "../utils/http";
import { NotFound } from "../utils/errors";
import { requireAuth } from "../middleware/auth";

export const workersRouter = Router();
workersRouter.use(requireAuth);

// Liveness derived from last_heartbeat_at vs. staleMs threshold.
const liveExpr = `CASE
    WHEN w.status = 'offline' THEN 'offline'
    WHEN w.last_heartbeat_at < now() - make_interval(secs => ${Math.round(
      config.worker.staleMs / 1000
    )}) THEN 'stale'
    ELSE w.status END AS "liveness"`;

// GET /api/workers
workersRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT w.id, w.name, w.hostname, w.status, w.concurrency,
              w.active_jobs AS "activeJobs", w.project_id AS "projectId",
              w.last_heartbeat_at AS "lastHeartbeatAt", w.started_at AS "startedAt",
              w.metadata, ${liveExpr},
              (SELECT count(*) FROM jobs j WHERE j.claimed_by = w.id
                 AND j.status IN ('claimed','running')) AS "inFlight"
         FROM workers w
        ORDER BY w.last_heartbeat_at DESC`
    );
    res.json({ data: rows });
  })
);

// GET /api/workers/:id — with recent heartbeats
workersRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT w.id, w.name, w.hostname, w.status, w.concurrency,
              w.active_jobs AS "activeJobs", w.project_id AS "projectId",
              w.last_heartbeat_at AS "lastHeartbeatAt", w.started_at AS "startedAt",
              w.metadata, ${liveExpr}
         FROM workers w WHERE w.id = $1`,
      [req.params.id]
    );
    if (rows.length === 0) throw NotFound("Worker not found");
    const heartbeats = await query(
      `SELECT active_jobs AS "activeJobs", cpu_load AS "cpuLoad",
              mem_mb AS "memMb", created_at AS "createdAt"
         FROM worker_heartbeats WHERE worker_id = $1
        ORDER BY created_at DESC LIMIT 50`,
      [req.params.id]
    );
    res.json({ ...rows[0], heartbeats: heartbeats.rows });
  })
);
