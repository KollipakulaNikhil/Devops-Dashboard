import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import { allowedOrigin, config } from "./config.js";
import { errorHandler, jsonReplacer } from "./lib/http.js";
import { authenticate } from "./middleware/auth.js";
import { authRouter } from "./routes/auth.js";
import { checksRouter } from "./routes/checks.js";
import { dashboardRouter } from "./routes/dashboard.js";
import { deploymentCallbackRouter, deploymentsRouter } from "./routes/deployments.js";
import { monitoringRouter } from "./routes/monitoring.js";
import { notificationsRouter } from "./routes/notifications.js";
import { pipelinesRouter } from "./routes/pipelines.js";
import { projectsRouter } from "./routes/projects.js";
import { pullRequestsRouter } from "./routes/pull-requests.js";
import { reportsRouter } from "./routes/reports.js";
import { repositoriesRouter } from "./routes/repositories.js";
import { securityRouter } from "./routes/security.js";
import { serversRouter } from "./routes/servers.js";
import { teamsRouter } from "./routes/teams.js";
import { activityRouter, usersRouter } from "./routes/users.js";
import { webhooksRouter } from "./routes/webhooks.js";
import { aiConfigured } from "./services/ai-review.js";
import { emailConfigured } from "./services/notify.js";
import { lokiConfigured, prometheusConfigured } from "./services/observability.js";
import { sshConfigured } from "./services/ssh.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1); // behind Nginx
  app.set("json replacer", jsonReplacer);
  app.disable("x-powered-by");

  app.use(helmet());
  app.use(cors({ origin: allowedOrigin, credentials: true }));

  // Raw body for signature verification. Must come before express.json().
  app.use("/api/webhooks", webhooksRouter);

  app.use(express.json({ limit: "5mb" }));
  app.use(cookieParser());

  app.get("/api/health", (_req, res) => res.json({ ok: true, github: config.githubAppConfigured }));

  // Machine-to-machine endpoints (project ingest token, checked inside).
  app.use("/api/auth", authRouter);
  app.use("/api/checks", checksRouter);
  app.use("/api/deployments", deploymentCallbackRouter);

  app.use("/api", authenticate);
  app.get("/api/platform/integrations", (_req, res) =>
    res.json({
      github: config.githubAppConfigured,
      ai: aiConfigured(),
      email: emailConfigured(),
      prometheus: prometheusConfigured(),
      loki: lokiConfigured(),
      grafanaUrl: config.GRAFANA_URL ?? null,
      ssh: sshConfigured(),
    }),
  );
  app.use("/api/dashboard", dashboardRouter);
  app.use("/api/projects", projectsRouter);
  app.use("/api/repositories", repositoriesRouter);
  app.use("/api/pull-requests", pullRequestsRouter);
  app.use("/api/pipelines", pipelinesRouter);
  app.use("/api/deployments", deploymentsRouter);
  app.use("/api/servers", serversRouter);
  app.use("/api/monitoring", monitoringRouter);
  app.use("/api/security", securityRouter);
  app.use("/api/teams", teamsRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use("/api/reports", reportsRouter);
  app.use("/api/users", usersRouter);
  app.use("/api/activity", activityRouter);

  app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }));
  app.use(errorHandler);
  return app;
}
