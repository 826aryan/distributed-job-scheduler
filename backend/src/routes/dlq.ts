import { Router } from "express";
import { query, withTransaction } from "../db/pool";
import { asyncHandler, parsePagination } from "../utils/http";
import { NotFound } from "../utils/errors";
import { requireAuth, requireRole } from "../middleware/auth";
import { assertQueueInOrg, assertJobInOrg } from "../services/scope";

export const dlqRouter = Router();
dlqRouter.use(requireAuth);

// GET /api/queues/:queueId/dlq — dead letter entries for a queue
dlqRouter.get(
  "/queues/:queueId/dlq",
  asyncHandler(async (req, res) => {
    await assertQueueInOrg(req.params.queueId, req.user!.org);
    const { limit, offset, page } = parsePagination(req.query);
    const { rows } = await query(
      `SELECT d.id, d.job_id AS "jobId", d.queue_id AS "queueId", d.type, d.payload,
              d.attempts, d.last_error AS "lastError", d.failed_at AS "failedAt",
              d.requeued_at AS "requeuedAt"
         FROM dead_letter_queue d
        WHERE d.queue_id = $1
        ORDER BY d.failed_at DESC
        LIMIT $2 OFFSET $3`,
      [req.params.queueId, limit, offset]
    );
    res.json({ data: rows, pagination: { page, limit } });
  })
);

// POST /api/dlq/:jobId/requeue — move a dead job back into its queue
dlqRouter.post(
  "/dlq/:jobId/requeue",
  requireRole("member"),
  asyncHandler(async (req, res) => {
    await assertJobInOrg(req.params.jobId, req.user!.org);
    const result = await withTransaction(async (client) => {
      const dlq = await client.query(
        "SELECT id FROM dead_letter_queue WHERE job_id = $1",
        [req.params.jobId]
      );
      if (dlq.rowCount === 0) return null;
      await client.query(
        `UPDATE jobs
            SET status = 'queued', run_at = now(), attempts = 0, claimed_by = NULL,
                claimed_at = NULL, locked_until = NULL, last_error = NULL,
                started_at = NULL, completed_at = NULL, updated_at = now()
          WHERE id = $1`,
        [req.params.jobId]
      );
      await client.query(
        "UPDATE dead_letter_queue SET requeued_at = now() WHERE job_id = $1",
        [req.params.jobId]
      );
      return true;
    });
    if (!result) throw NotFound("Dead letter entry not found");
    res.json({ requeued: true, jobId: req.params.jobId });
  })
);
