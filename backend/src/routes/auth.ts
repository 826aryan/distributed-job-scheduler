import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { withTransaction, query } from "../db/pool";
import { config } from "../config";
import { signToken } from "../utils/jwt";
import { asyncHandler } from "../utils/http";
import { BadRequest, Unauthorized } from "../utils/errors";
import { requireAuth } from "../middleware/auth";

export const authRouter = Router();

const registerSchema = z.object({
  organizationName: z.string().min(2).max(200),
  name: z.string().min(1).max(200),
  email: z.string().email().max(255),
  password: z.string().min(8).max(200),
});

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "")
      .slice(0, 100) || "org"
  );
}

// POST /api/auth/register — creates an organization and its owner user.
authRouter.post(
  "/register",
  asyncHandler(async (req, res) => {
    const body = registerSchema.parse(req.body);
    const passwordHash = await bcrypt.hash(body.password, config.bcryptRounds);

    const result = await withTransaction(async (client) => {
      const baseSlug = slugify(body.organizationName);
      // Ensure slug uniqueness by appending a short suffix on collision.
      let slug = baseSlug;
      for (let i = 0; i < 5; i++) {
        const exists = await client.query("SELECT 1 FROM organizations WHERE slug = $1", [slug]);
        if (exists.rowCount === 0) break;
        slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;
      }

      const org = await client.query<{ id: string }>(
        "INSERT INTO organizations(name, slug) VALUES ($1, $2) RETURNING id",
        [body.organizationName, slug]
      );
      const orgId = org.rows[0].id;

      const user = await client.query<{ id: string; role: string }>(
        `INSERT INTO users(organization_id, email, password_hash, name, role)
         VALUES ($1, $2, $3, $4, 'owner')
         RETURNING id, role`,
        [orgId, body.email.toLowerCase(), passwordHash, body.name]
      );
      return { orgId, userId: user.rows[0].id, role: user.rows[0].role };
    });

    const token = signToken({
      sub: result.userId,
      org: result.orgId,
      role: result.role,
      email: body.email.toLowerCase(),
    });
    res.status(201).json({
      token,
      user: { id: result.userId, name: body.name, email: body.email.toLowerCase(), role: result.role, organizationId: result.orgId },
    });
  })
);

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// POST /api/auth/login
authRouter.post(
  "/login",
  asyncHandler(async (req, res) => {
    const body = loginSchema.parse(req.body);
    const { rows } = await query<{
      id: string;
      organization_id: string;
      role: string;
      name: string;
      password_hash: string;
    }>(
      `SELECT id, organization_id, role, name, password_hash
         FROM users WHERE email = $1 LIMIT 1`,
      [body.email.toLowerCase()]
    );
    const user = rows[0];
    if (!user) throw Unauthorized("Invalid credentials");
    const ok = await bcrypt.compare(body.password, user.password_hash);
    if (!ok) throw Unauthorized("Invalid credentials");

    const token = signToken({
      sub: user.id,
      org: user.organization_id,
      role: user.role,
      email: body.email.toLowerCase(),
    });
    res.json({
      token,
      user: { id: user.id, name: user.name, email: body.email.toLowerCase(), role: user.role, organizationId: user.organization_id },
    });
  })
);

// GET /api/auth/me
authRouter.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT id, name, email, role, organization_id AS "organizationId"
         FROM users WHERE id = $1`,
      [req.user!.sub]
    );
    if (rows.length === 0) throw BadRequest("User no longer exists");
    res.json({ user: rows[0] });
  })
);
