import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = "Resource") => new HttpError(404, `${what} not found`);

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: "Validation failed", details: err.flatten() });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, details: err.details });
  }
  // Octokit RequestError carries a status.
  const status = (err as { status?: number })?.status;
  if (typeof status === "number" && status >= 400 && status < 600) {
    return res.status(status === 401 ? 502 : status).json({ error: `GitHub: ${(err as Error).message}` });
  }
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
}

/** JSON replacer so Prisma BigInt columns serialize cleanly. */
export function jsonReplacer(_key: string, value: unknown) {
  return typeof value === "bigint" ? value.toString() : value;
}
