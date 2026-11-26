import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { sha256, safeEqual } from "../lib/crypto.js";
import { HttpError, notFound } from "../lib/http.js";
import { authenticate, requirePermission } from "../middleware/auth.js";
import { ingestReport, renderMarkdown, reportSchema } from "../services/checks.js";

export const checksRouter = Router();

/**
 * CI upload endpoint. Authenticated with the project's ingest token
 * (Authorization: Bearer accesco_...), not a user session.
 */
checksRouter.post("/report", async (req, res) => {
  const token = req.header("authorization")?.replace(/^Bearer /, "");
  if (!token) throw new HttpError(401, "Missing ingest token");
  const input = reportSchema.parse(req.body);

  const repository = await prisma.repository.findUnique({
    where: { fullName: input.repository },
    include: { project: { select: { ingestTokenHash: true, integrations: true } } },
  });
  const hash = repository?.project?.ingestTokenHash;
  if (!repository || !hash || !safeEqual(hash, sha256(token))) {
    throw new HttpError(401, "Invalid ingest token for repository");
  }
  const { project, ...repo } = repository;
  const { report, score, gate } = await ingestReport(repo, input);
  res.status(201).json({ id: report.id, status: report.status, qualityScore: score, gate });
});

checksRouter.get("/reports/:id", authenticate, requirePermission("checks:read"), async (req, res) => {
  const report = await prisma.checkReport.findUnique({
    where: { id: String(req.params.id) },
    include: { results: true, findings: true, repository: { select: { fullName: true } } },
  });
  if (!report) throw notFound("Report");
  res.json({ ...report, markdown: renderMarkdown(report) });
});
