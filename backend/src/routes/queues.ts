import { Router } from "express";
import { z } from "zod";
import { query } from "../db/pool";
import { asyncHandler, parsePagination } from "../utils/http";
import { NotFound } from "../utils/errors";
import { requireAuth, requireRole } from "../middleware/auth";
import { assertProjectInOrg, assertQueueInOrg } from "../services/scope";

export const queuesRouter = Router();
queuesRouter.use(requireAuth);

const createSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  priority: z.number().int().optional(),
  concurrencyLimit: z.number().int().min(0).optional(),
  defaultMaxAttempts: z.number().int().min(1).max(50).optional(),
  visibilityTimeoutSec: z.number().int().min(1).max(86400).optional(),
  retryPolicyId: z.string().uuid().nullable().optional(),
});

const updateSchema = createSchema.omit({ projectId: true }).partial().extend({
  isPaused: z.boolean().optional(),
});

// GET /api/queues?projectId=...
queuesRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = parsePagination(req.query);
    const orgId = req.user!.org;
    const projectId = req.query.projectId ? String(req.query.projectId) : null;
    if (projectId) await assertProjectInOrg(projectId, orgId);

    const params: unknown[] = [orgId];
    let where = "p.organization_id = $1";
    if (projectId) {
      params.push(projectId);
      where += ` AND q.project_id = $${params.length}`;
    }
    params.push(limit, offset);

    const items = await query(
      `SELECT q.id, q.project_id AS "projectId", q.name, q.description,
              q.priority, q.concurrency_limit AS "concurrencyLimit",
              q.is_paused AS "isPaused", q.default_max_attempts AS "defaultMaxAttempts",
              q.visibility_timeout_sec AS "visibilityTimeoutSec",
              q.retry_policy_id AS "retryPolicyId", q.created_at AS "createdAt",
              COALESCE(s.queued,0)    AS "queuedCount",
              COALESCE(s.running,0)   AS "runningCount",
              COALESCE(s.completed,0) AS "completedCount",
              COALESCE(s.failed,0)    AS "failedCount",
              COALESCE(s.dead,0)      AS "deadCount"
         FROM queues q
         JOIN projects p ON p.id = q.project_id
    LEFT JOIN LATERAL (
           SELECT
             count(*) FILTER (WHERE status IN ('queued','scheduled')) AS queued,
             count(*) FILTER (WHERE status IN ('claimed','running'))  AS running,
             count(*) FILTER (WHERE status = 'completed')             AS completed,
             count(*) FILTER (WHERE status = 'failed')                AS failed,
             count(*) FILTER (WHERE status = 'dead')                  AS dead
           FROM jobs WHERE jobs.queue_id = q.id
         ) s ON true
        WHERE ${where}
        ORDER BY q.priority DESC, q.created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json({ data: items.rows, pagination: { page, limit } });
  })
);

// POST /api/queues
queuesRouter.post(
  "/",
  requireRole("member"),
  asyncHandler(async (req, res) => {
    const body = createSchema.parse(req.body);
    await assertProjectInOrg(body.projectId, req.user!.org);
    const { rows } = await query(
      `INSERT INTO queues(project_id, name, description, priority, concurrency_limit,
                          default_max_attempts, visibility_timeout_sec, retry_policy_id)
       VALUES ($1,$2,$3,COALESCE($4,0),COALESCE($5,0),COALESCE($6,3),COALESCE($7,300),$8)
       RETURNING id, project_id AS "projectId", name, description, priority,
                 concurrency_limit AS "concurrencyLimit", is_paused AS "isPaused",
                 default_max_attempts AS "defaultMaxAttempts",
                 visibility_timeout_sec AS "visibilityTimeoutSec",
                 retry_policy_id AS "retryPolicyId", created_at AS "createdAt"`,
      [
        body.projectId,
        body.name,
        body.description ?? null,
        body.priority ?? null,
        body.concurrencyLimit ?? null,
        body.defaultMaxAttempts ?? null,
        body.visibilityTimeoutSec ?? null,
        body.retryPolicyId ?? null,
      ]
    );
    res.status(201).json(rows[0]);
  })
);

// GET /api/queues/:id
queuesRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    await assertQueueInOrg(req.params.id, req.user!.org);
    const { rows } = await query(
      `SELECT q.id, q.project_id AS "projectId", q.name, q.description, q.priority,
              q.concurrency_limit AS "concurrencyLimit", q.is_paused AS "isPaused",
              q.default_max_attempts AS "defaultMaxAttempts",
              q.visibility_timeout_sec AS "visibilityTimeoutSec",
              q.retry_policy_id AS "retryPolicyId", q.created_at AS "createdAt"
         FROM queues q WHERE q.id = $1`,
      [req.params.id]
    );
    res.json(rows[0]);
  })
);

// GET /api/queues/:id/stats — detailed statistics
queuesRouter.get(
  "/:id/stats",
  asyncHandler(async (req, res) => {
    await assertQueueInOrg(req.params.id, req.user!.org);
    const { rows } = await query(
      `SELECT
         count(*) FILTER (WHERE status = 'queued')    AS queued,
         count(*) FILTER (WHERE status = 'scheduled') AS scheduled,
         count(*) FILTER (WHERE status = 'claimed')   AS claimed,
         count(*) FILTER (WHERE status = 'running')   AS running,
         count(*) FILTER (WHERE status = 'completed') AS completed,
         count(*) FILTER (WHERE status = 'failed')    AS failed,
         count(*) FILTER (WHERE status = 'dead')      AS dead,
         count(*) FILTER (WHERE status = 'cancelled') AS cancelled,
         count(*)                                     AS total
       FROM jobs WHERE queue_id = $1`,
      [req.params.id]
    );
    // throughput last 24h grouped by hour
    const throughput = await query(
      `SELECT date_trunc('hour', completed_at) AS hour,
              count(*) AS completed
         FROM jobs
        WHERE queue_id = $1 AND status = 'completed'
          AND completed_at > now() - interval '24 hours'
        GROUP BY 1 ORDER BY 1`,
      [req.params.id]
    );
    res.json({ counts: rows[0], throughput: throughput.rows });
  })
);

// PATCH /api/queues/:id
queuesRouter.patch(
  "/:id",
  requireRole("member"),
  asyncHandler(async (req, res) => {
    await assertQueueInOrg(req.params.id, req.user!.org);
    const b = updateSchema.parse(req.body);
    const { rows } = await query(
      `UPDATE queues SET
          name = COALESCE($2, name),
          description = COALESCE($3, description),
          priority = COALESCE($4, priority),
          concurrency_limit = COALESCE($5, concurrency_limit),
          default_max_attempts = COALESCE($6, default_max_attempts),
          visibility_timeout_sec = COALESCE($7, visibility_timeout_sec),
          retry_policy_id = COALESCE($8, retry_policy_id),
          is_paused = COALESCE($9, is_paused)
        WHERE id = $1
        RETURNING id, project_id AS "projectId", name, description, priority,
                  concurrency_limit AS "concurrencyLimit", is_paused AS "isPaused",
                  default_max_attempts AS "defaultMaxAttempts",
                  visibility_timeout_sec AS "visibilityTimeoutSec",
                  retry_policy_id AS "retryPolicyId", created_at AS "createdAt"`,
      [
        req.params.id,
        b.name ?? null,
        b.description ?? null,
        b.priority ?? null,
        b.concurrencyLimit ?? null,
        b.defaultMaxAttempts ?? null,
        b.visibilityTimeoutSec ?? null,
        b.retryPolicyId ?? null,
        b.isPaused ?? null,
      ]
    );
    res.json(rows[0]);
  })
);

// POST /api/queues/:id/pause  &  /resume
for (const [path, paused] of [["pause", true], ["resume", false]] as const) {
  queuesRouter.post(
    `/:id/${path}`,
    requireRole("member"),
    asyncHandler(async (req, res) => {
      await assertQueueInOrg(req.params.id, req.user!.org);
      const { rows } = await query(
        `UPDATE queues SET is_paused = $2 WHERE id = $1
         RETURNING id, is_paused AS "isPaused"`,
        [req.params.id, paused]
      );
      res.json(rows[0]);
    })
  );
}

// DELETE /api/queues/:id
queuesRouter.delete(
  "/:id",
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    await assertQueueInOrg(req.params.id, req.user!.org);
    await query("DELETE FROM queues WHERE id = $1", [req.params.id]);
    res.status(204).send();
  })
);
