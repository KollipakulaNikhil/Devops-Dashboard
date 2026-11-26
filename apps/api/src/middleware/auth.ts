import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { User } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http.js";
import { can, type Permission } from "../lib/rbac.js";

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
  try {
    const { sub } = jwt.verify(token, config.JWT_SECRET) as { sub: string };
    const user = await prisma.user.findUnique({ where: { id: sub } });
    if (!user || !user.active) return next(new HttpError(401, "Account disabled or missing"));
    req.user = user;
    next();
  } catch {
    next(new HttpError(401, "Session expired"));
  }
}

export function requirePermission(...permissions: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) return next(new HttpError(401, "Not signed in"));
    const missing = permissions.filter((p) => !can(user.role, p));
    if (missing.length) return next(new HttpError(403, `Missing permission: ${missing.join(", ")}`));
    next();
  };
}

export async function audit(req: Request, action: string, target?: string, metadata?: object) {
  await prisma.auditLog.create({
    data: { userId: req.user?.id, action, target, metadata: metadata as object | undefined, ip: req.ip },
  });
}
