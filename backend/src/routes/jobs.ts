import { Router } from "express";
import { z } from "zod";
import parser from "cron-parser";
import { query, withTransaction } from "../db/pool";
import { asyncHandler, parsePagination } from "../utils/http";
import { BadRequest, NotFound } from "../utils/errors";
import { requireAuth, requireRole } from "../middleware/auth";
import { assertQueueInOrg, assertJobInOrg } from "../services/scope";

export const jobsRouter = Router();
jobsRouter.use(requireAuth);

// Column projection with camelCase aliases. `pfx` prefixes each column with a
// table alias (e.g. "j.") for joined queries.
function jobFieldList(pfx = ""): string {
  return `${pfx}id, ${pfx}queue_id AS "queueId", ${pfx}type, ${pfx}payload, ${pfx}status,
  ${pfx}priority, ${pfx}kind, ${pfx}run_at AS "runAt", ${pfx}attempts,
  ${pfx}max_attempts AS "maxAttempts", ${pfx}claimed_by AS "claimedBy",
  ${pfx}claimed_at AS "claimedAt", ${pfx}locked_until AS "lockedUntil",
  ${pfx}started_at AS "startedAt", ${pfx}completed_at AS "completedAt",
  ${pfx}last_error AS "lastError", ${pfx}result, ${pfx}batch_id AS "batchId",
  ${pfx}scheduled_job_id AS "scheduledJobId", ${pfx}idempotency_key AS "idempotencyKey",
  ${pfx}created_at AS "createdAt", ${pfx}updated_at AS "updatedAt"`;
}
const jobFields = jobFieldList();

const baseJob = z.object({
  type: z.string().min(1).max(150),
  payload: z.record(z.unknown()).optional(),
  priority: z.number().int().optional(),
  maxAttempts: z.number().int().min(1).max(50).optional(),
  idempotencyKey: z.string().max(255).optional(),
});

const createSchema = z.discriminatedUnion("kind", [
  baseJob.extend({ kind: z.literal("immediate") }),
  baseJob.extend({ kind: z.literal("delayed"), delayMs: z.number().int().min(0) }),
  baseJob.extend({ kind: z.literal("scheduled"), runAt: z.string().datetime() }),
  baseJob.extend({ kind: z.literal("recurring"), cron: z.string().min(1), timezone: z.string().optional() }),
  z.object({
    kind: z.literal("batch"),
    jobs: z.array(baseJob).min(1).max(1000),
  }),
]);

// POST /api/queues/:queueId/jobs — enqueue a job (any kind)
jobsRouter.post(
  "/queues/:queueId/jobs",
  requireRole("member"),
  asyncHandler(async (req, res) => {
    const queueId = req.params.queueId;
    await assertQueueInOrg(queueId, req.user!.org);

    const queue = await query<{ default_max_attempts: number }>(
      "SELECT default_max_attempts FROM queues WHERE id = $1",
      [queueId]
    );
    const defaultMax = queue.rows[0].default_max_attempts;

    const body = createSchema.parse(req.body);

    // ---- Recurring: store a definition; scheduler materializes runs ----
    if (body.kind === "recurring") {
      let next: Date;
      try {
        next = parser.parseExpression(body.cron, { tz: body.timezone ?? "UTC" }).next().toDate();
      } catch {
        throw BadRequest("Invalid cron expression");
      }
      const { rows } = await query(
        `INSERT INTO scheduled_jobs(queue_id, type, payload, cron_expr, timezone,
                                    priority, max_attempts, next_run_at)
         VALUES ($1,$2,$3,$4,$5,COALESCE($6::int,0),COALESCE($7::int,$8),$9)
         RETURNING id, queue_id AS "queueId", type, payload, cron_expr AS "cronExpr",
                   timezone, priority, max_attempts AS "maxAttempts",
                   is_active AS "isActive", next_run_at AS "nextRunAt"`,
        [
          queueId, body.type, body.payload ?? {}, body.cron, body.timezone ?? "UTC",
          body.priority ?? null, body.maxAttempts ?? null, defaultMax, next,
        ]
      );
      res.status(201).json({ kind: "recurring", scheduledJob: rows[0] });
      return;
    }

    // ---- Batch: insert a parent + children in one transaction ----
    if (body.kind === "batch") {
      const created = await withTransaction(async (client) => {
        const parent = await client.query<{ id: string }>(
          `INSERT INTO jobs(queue_id, type, kind, status, payload, max_attempts)
           VALUES ($1, 'batch', 'batch', 'completed', '{}'::jsonb, 1)
           RETURNING id`,
          [queueId]
        );
        const batchId = parent.rows[0].id;
        const childIds: string[] = [];
        for (const child of body.jobs) {
          const r = await client.query<{ id: string }>(
            `INSERT INTO jobs(queue_id, type, payload, priority, max_attempts,
                              idempotency_key, batch_id, status, kind, run_at)
             VALUES ($1,$2,$3,COALESCE($4::int,0),COALESCE($5::int,$6),$7,$8,'queued','immediate',now())
             RETURNING id`,
            [
              queueId, child.type, child.payload ?? {}, child.priority ?? null,
              child.maxAttempts ?? null, defaultMax, child.idempotencyKey ?? null, batchId,
            ]
          );
          childIds.push(r.rows[0].id);
        }
        return { batchId, childIds };
      });
      res.status(201).json({ kind: "batch", batchId: created.batchId, jobIds: created.childIds, count: created.childIds.length });
      return;
    }

    // ---- Single job: immediate / delayed / scheduled ----
    let runAt = new Date();
    let status: "queued" | "scheduled" = "queued";
    if (body.kind === "delayed") {
      runAt = new Date(Date.now() + body.delayMs);
      if (body.delayMs > 0) status = "scheduled";
    } else if (body.kind === "scheduled") {
      runAt = new Date(body.runAt);
      if (runAt.getTime() > Date.now()) status = "scheduled";
    }

    const { rows } = await query(
      `INSERT INTO jobs(queue_id, type, payload, priority, kind, status, run_at,
                        max_attempts, idempotency_key)
       VALUES ($1,$2,$3,COALESCE($4::int,0),$5,$6,$7,COALESCE($8::int,$9),$10)
       RETURNING ${jobFields}`,
      [
        queueId, body.type, body.payload ?? {}, body.priority ?? null, body.kind,
        status, runAt, body.maxAttempts ?? null, defaultMax, body.idempotencyKey ?? null,
      ]
    );
    res.status(201).json(rows[0]);
  })
);

// GET /api/jobs?queueId=&status=&kind=&type=
jobsRouter.get(
  "/jobs",
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = parsePagination(req.query);
    const orgId = req.user!.org;

    const clauses = ["p.organization_id = $1"];
    const params: unknown[] = [orgId];
    const push = (frag: string, val: unknown) => {
      params.push(val);
      clauses.push(frag.replace("?", `$${params.length}`));
    };
    if (req.query.queueId) push("j.queue_id = ?", String(req.query.queueId));
    if (req.query.status) push("j.status = ?", String(req.query.status));
    if (req.query.kind) push("j.kind = ?", String(req.query.kind));
    if (req.query.type) push("j.type = ?", String(req.query.type));

    params.push(limit, offset);
    const rows = await query(
      `SELECT ${jobFieldList("j.")}
         FROM jobs j
         JOIN queues q ON q.id = j.queue_id
         JOIN projects p ON p.id = q.project_id
        WHERE ${clauses.join(" AND ")}
        ORDER BY j.created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json({ data: rows.rows, pagination: { page, limit } });
  })
);

// GET /api/jobs/:id — full detail with executions + recent logs
jobsRouter.get(
  "/jobs/:id",
  asyncHandler(async (req, res) => {
    await assertJobInOrg(req.params.id, req.user!.org);
    const job = await query(`SELECT ${jobFields} FROM jobs WHERE id = $1`, [req.params.id]);
    const executions = await query(
      `SELECT id, attempt, worker_id AS "workerId", status,
              started_at AS "startedAt", finished_at AS "finishedAt",
              duration_ms AS "durationMs", error, result
         FROM job_executions WHERE job_id = $1 ORDER BY attempt DESC`,
      [req.params.id]
    );
    const logs = await query(
      `SELECT id, level, message, meta, created_at AS "createdAt"
         FROM job_logs WHERE job_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [req.params.id]
    );
    res.json({ ...job.rows[0], executions: executions.rows, logs: logs.rows });
  })
);

// GET /api/jobs/:id/logs
jobsRouter.get(
  "/jobs/:id/logs",
  asyncHandler(async (req, res) => {
    await assertJobInOrg(req.params.id, req.user!.org);
    const { rows } = await query(
      `SELECT id, level, message, meta, created_at AS "createdAt"
         FROM job_logs WHERE job_id = $1 ORDER BY created_at ASC`,
      [req.params.id]
    );
    res.json({ data: rows });
  })
);

// POST /api/jobs/:id/retry — requeue a failed/dead/cancelled job
jobsRouter.post(
  "/jobs/:id/retry",
  requireRole("member"),
  asyncHandler(async (req, res) => {
    await assertJobInOrg(req.params.id, req.user!.org);
    const { rows } = await query<{ status: string }>(
      "SELECT status FROM jobs WHERE id = $1",
      [req.params.id]
    );
    if (!["failed", "dead", "cancelled"].includes(rows[0].status)) {
      throw BadRequest(`Cannot retry a job in status '${rows[0].status}'`);
    }
    const updated = await withTransaction(async (client) => {
      const j = await client.query(
        `UPDATE jobs
            SET status = 'queued', run_at = now(), claimed_by = NULL,
                claimed_at = NULL, locked_until = NULL, last_error = NULL,
                started_at = NULL, completed_at = NULL, updated_at = now()
          WHERE id = $1
          RETURNING ${jobFields}`,
        [req.params.id]
      );
      // If it was dead-lettered, mark the DLQ row as requeued.
      await client.query(
        "UPDATE dead_letter_queue SET requeued_at = now() WHERE job_id = $1 AND requeued_at IS NULL",
        [req.params.id]
      );
      return j.rows[0];
    });
    res.json(updated);
  })
);

// POST /api/jobs/:id/cancel
jobsRouter.post(
  "/jobs/:id/cancel",
  requireRole("member"),
  asyncHandler(async (req, res) => {
    await assertJobInOrg(req.params.id, req.user!.org);
    const { rows } = await query(
      `UPDATE jobs SET status = 'cancelled', updated_at = now()
        WHERE id = $1 AND status IN ('queued','scheduled','failed')
        RETURNING ${jobFields}`,
      [req.params.id]
    );
    if (rows.length === 0) throw BadRequest("Job cannot be cancelled in its current state");
    res.json(rows[0]);
  })
);
