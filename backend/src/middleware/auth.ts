import { Request, Response, NextFunction } from "express";
import { verifyToken, JwtPayload } from "../utils/jwt";
import { Unauthorized, Forbidden } from "../utils/errors";

// Augment Express Request with the authenticated user.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

/** Require a valid Bearer token; attaches req.user. */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    throw Unauthorized("Missing or malformed Authorization header");
  }
  const token = header.slice("Bearer ".length).trim();
  try {
    req.user = verifyToken(token);
    next();
  } catch {
    throw Unauthorized("Invalid or expired token");
  }
}

/**
 * Role-based access control. Roles are ordered:
 *   viewer < member < admin < owner
 * Pass the minimum role required.
 */
const RANK: Record<string, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

export function requireRole(minRole: keyof typeof RANK) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const role = req.user?.role ?? "viewer";
    if ((RANK[role] ?? -1) < RANK[minRole]) {
      throw Forbidden(`Requires ${minRole} role or higher`);
    }
    next();
  };
}
