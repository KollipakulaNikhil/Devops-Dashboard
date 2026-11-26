import { createServer } from "node:http";
import { config } from "./config.js";
import { createApp } from "./app.js";
import { initRealtime } from "./lib/realtime.js";
import { prisma } from "./lib/prisma.js";
import { startScheduler, stopScheduler } from "./services/scheduler.js";

const server = createServer(createApp());
initRealtime(server);

server.listen(config.API_PORT, () => {
  console.log(`Accesco API listening on ${config.API_URL} (GitHub App: ${config.githubAppConfigured ? "configured" : "not configured"})`);
  if (config.DEV_AUTH_BYPASS) console.warn("DEV_AUTH_BYPASS is enabled. Local development only.");
  startScheduler();
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    stopScheduler();
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  });
}
