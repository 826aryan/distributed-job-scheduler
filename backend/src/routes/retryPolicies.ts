import { Router } from "express";
import { z } from "zod";
import { query } from "../db/pool";
import { asyncHandler } from "../utils/http";
import { NotFound } from "../utils/errors";
import { requireAuth, requireRole } from "../middleware/auth";
import { assertProjectInOrg } from "../services/scope";

export const retryPoliciesRouter = Router();
retryPoliciesRouter.use(requireAuth);

const schema = z.object({
  projectId: z.string().uuid(),
  name: z.string().min(1).max(120),
  strategy: z.enum(["fixed", "linear", "exponential"]),
  maxAttempts: z.number().int().min(1).max(50),
  baseDelayMs: z.number().int().min(0),
  maxDelayMs: z.number().int().min(0),
  backoffFactor: z.number().min(1).max(100),
});

// GET /api/retry-policies?projectId=...
retryPoliciesRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const projectId = String(req.query.projectId ?? "");
    await assertProjectInOrg(projectId, req.user!.org);
    const { rows } = await query(
      `SELECT id, project_id AS "projectId", name, strategy,
              max_attempts AS "maxAttempts", base_delay_ms AS "baseDelayMs",
              max_delay_ms AS "maxDelayMs", backoff_factor AS "backoffFactor"
         FROM retry_policies WHERE project_id = $1 ORDER BY name`,
      [projectId]
    );
    res.json({ data: rows });
  })
);

// POST /api/retry-policies
retryPoliciesRouter.post(
  "/",
  requireRole("member"),
  asyncHandler(async (req, res) => {
    const b = schema.parse(req.body);
    await assertProjectInOrg(b.projectId, req.user!.org);
    const { rows } = await query(
      `INSERT INTO retry_policies(project_id, name, strategy, max_attempts,
                                  base_delay_ms, max_delay_ms, backoff_factor)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, project_id AS "projectId", name, strategy,
                 max_attempts AS "maxAttempts", base_delay_ms AS "baseDelayMs",
                 max_delay_ms AS "maxDelayMs", backoff_factor AS "backoffFactor"`,
      [b.projectId, b.name, b.strategy, b.maxAttempts, b.baseDelayMs, b.maxDelayMs, b.backoffFactor]
    );
    res.status(201).json(rows[0]);
  })
);

// DELETE /api/retry-policies/:id
retryPoliciesRouter.delete(
  "/:id",
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const { rows } = await query<{ project_id: string }>(
      `SELECT rp.project_id FROM retry_policies rp
         JOIN projects p ON p.id = rp.project_id
        WHERE rp.id = $1 AND p.organization_id = $2`,
      [req.params.id, req.user!.org]
    );
    if (rows.length === 0) throw NotFound("Retry policy not found");
    await query("DELETE FROM retry_policies WHERE id = $1", [req.params.id]);
    res.status(204).send();
  })
);
