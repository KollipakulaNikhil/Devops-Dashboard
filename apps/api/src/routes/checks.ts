import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { sha256, safeEqual } from "../lib/crypto.js";
import { HttpError, notFound } from "../lib/http.js";
import { authenticate, requirePermission } from "../middleware/auth.js";
import { ingestReport, renderMarkdown, reportSchema } from "../services/checks.js";
import { latestReports } from "../services/check-overview.js";
import { knownFingerprints, markIntroduced } from "../services/security.js";
import { canSeeRepo, repoScope } from "../lib/external-access.js";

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

checksRouter.get("/latest", authenticate, requirePermission("checks:read"), async (req, res) => {
  const { scope } = z.object({ scope: z.enum(["pr", "main"]) }).parse(req.query);
  res.json(await latestReports(scope, repoScope(req.user!)));
});

checksRouter.get("/reports/:id", authenticate, requirePermission("checks:read"), async (req, res) => {
  const report = await prisma.checkReport.findUnique({
    where: { id: String(req.params.id) },
    include: { results: true, findings: true, repository: { select: { fullName: true } } },
  });
  if (!report || !canSeeRepo(req.user!, report.repositoryId)) throw notFound("Report");
  // For a pull request, say which findings it adds to what is already on the default branch.
  const findings = report.prNumber ? markIntroduced(report.findings, await knownFingerprints(report.repositoryId)) : report.findings;
  res.json({ ...report, findings, markdown: renderMarkdown(report) });
});
