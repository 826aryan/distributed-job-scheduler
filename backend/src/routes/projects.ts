import { Router } from "express";
import { z } from "zod";
import { query } from "../db/pool";
import { asyncHandler, parsePagination } from "../utils/http";
import { NotFound } from "../utils/errors";
import { requireAuth, requireRole } from "../middleware/auth";

export const projectsRouter = Router();
projectsRouter.use(requireAuth);

const upsertSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
});

// GET /api/projects
projectsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = parsePagination(req.query);
    const orgId = req.user!.org;
    const [items, count] = await Promise.all([
      query(
        `SELECT p.id, p.name, p.description, p.created_at AS "createdAt",
                (SELECT count(*) FROM queues q WHERE q.project_id = p.id) AS "queueCount"
           FROM projects p
          WHERE p.organization_id = $1
          ORDER BY p.created_at DESC
          LIMIT $2 OFFSET $3`,
        [orgId, limit, offset]
      ),
      query<{ count: string }>(
        "SELECT count(*) FROM projects WHERE organization_id = $1",
        [orgId]
      ),
    ]);
    res.json({
      data: items.rows,
      pagination: { page, limit, total: Number(count.rows[0].count) },
    });
  })
);

// POST /api/projects
projectsRouter.post(
  "/",
  requireRole("member"),
  asyncHandler(async (req, res) => {
    const body = upsertSchema.parse(req.body);
    const { rows } = await query(
      `INSERT INTO projects(organization_id, name, description, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, description, created_at AS "createdAt"`,
      [req.user!.org, body.name, body.description ?? null, req.user!.sub]
    );
    res.status(201).json(rows[0]);
  })
);

// GET /api/projects/:id
projectsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT id, name, description, created_at AS "createdAt"
         FROM projects WHERE id = $1 AND organization_id = $2`,
      [req.params.id, req.user!.org]
    );
    if (rows.length === 0) throw NotFound("Project not found");
    res.json(rows[0]);
  })
);

// PATCH /api/projects/:id
projectsRouter.patch(
  "/:id",
  requireRole("member"),
  asyncHandler(async (req, res) => {
    const body = upsertSchema.partial().parse(req.body);
    const { rows } = await query(
      `UPDATE projects
          SET name = COALESCE($3, name),
              description = COALESCE($4, description)
        WHERE id = $1 AND organization_id = $2
        RETURNING id, name, description, created_at AS "createdAt"`,
      [req.params.id, req.user!.org, body.name ?? null, body.description ?? null]
    );
    if (rows.length === 0) throw NotFound("Project not found");
    res.json(rows[0]);
  })
);

// DELETE /api/projects/:id
projectsRouter.delete(
  "/:id",
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const { rowCount } = await query(
      "DELETE FROM projects WHERE id = $1 AND organization_id = $2",
      [req.params.id, req.user!.org]
    );
    if (rowCount === 0) throw NotFound("Project not found");
    res.status(204).send();
  })
);
