import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { User } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http.js";
import { permissionsFor, type Permission } from "../lib/rbac.js";
import { externalMayCall } from "../lib/external-access.js";
import { withFreshAccess } from "../services/external-access.js";
import { withCurrentOrgRole } from "../services/org-admin.js";

export const SESSION_COOKIE = "accesco_session";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

export function issueSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.JWT_SECRET, { expiresIn: "12h" });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: "lax",
    maxAge: 12 * 60 * 60 * 1000,
    path: "/",
  });
}

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE] ?? req.header("authorization")?.replace(/^Bearer /, "");
  if (!token) return next(new HttpError(401, "Not signed in"));
  let sub: string;
  try {
    ({ sub } = jwt.verify(token, config.JWT_SECRET) as { sub: string });
  } catch {
    return next(new HttpError(401, "Session expired"));
  }
  try {
    let user = await prisma.user.findUnique({ where: { id: sub } });
    if (!user || !user.active) return next(new HttpError(401, "Account disabled or missing"));
    if (user.orgAdmin && !user.external) user = await withCurrentOrgRole(user);
    if (user.external) {
      if (!externalMayCall(req.method, req.originalUrl, user.externalRole)) return next(new HttpError(403, "Not available to outside collaborators"));
      user = await withFreshAccess(user).catch((err: Error) => {
        console.warn(`Could not refresh repository access for ${sub}: ${err.message}`);
        throw new HttpError(503, "Couldn't confirm your repository access with GitHub. Try again shortly.");
      });
      if (!user.repoAccess.length) return next(new HttpError(401, "You no longer have access to a connected repository"));
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export function requirePermission(...permissions: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) return next(new HttpError(401, "Not signed in"));
    const missing = permissions.filter((p) => !permissionsFor(user).includes(p));
    if (missing.length) return next(new HttpError(403, `Missing permission: ${missing.join(", ")}`));
    next();
  };
}

export async function audit(req: Request, action: string, target?: string, metadata?: object) {
  await prisma.auditLog.create({
    data: { userId: req.user?.id, action, target, metadata: metadata as object | undefined, ip: req.ip },
  });
}
