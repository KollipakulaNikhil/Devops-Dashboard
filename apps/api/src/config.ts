import { readFileSync } from "node:fs";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().default(4000),
  WEB_URL: z.string().url().default("http://localhost:3000"),
  API_URL: z.string().url().default("http://localhost:4000"),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(8),
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i, "ENCRYPTION_KEY must be 64 hex chars"),
  DEV_AUTH_BYPASS: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  GITHUB_ORG: z.string().default(""),
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_SLUG: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY_PATH: z.string().optional(),
  GITHUB_WEBHOOK_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  // Module 5-12 integrations. All optional: features degrade with a clear message when unset.
  ANTHROPIC_API_KEY: z.string().optional(),
  AI_REVIEW_MODEL: z.string().default("claude-opus-5-5"),
  SMTP_URL: z.string().optional(),
  SMTP_FROM: z.string().default("Accesco DevOps <devops@localhost>"),
  PROMETHEUS_URL: z.string().url().optional(),
  LOKI_URL: z.string().url().optional(),
  GRAFANA_URL: z.string().url().optional(),
  SSH_PRIVATE_KEY_PATH: z.string().optional(),
  SCHEDULER_ENABLED: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const env = parsed.data;

if (env.NODE_ENV === "production" && env.DEV_AUTH_BYPASS) {
  console.error("DEV_AUTH_BYPASS must not be enabled in production.");
  process.exit(1);
}

if (env.NODE_ENV === "production" && env.GITHUB_CLIENT_ID && !env.GITHUB_ORG) {
  console.error("GITHUB_ORG is required in production: without it any GitHub account could sign in.");
  process.exit(1);
}

function loadPrivateKey(): string | undefined {
  if (env.GITHUB_APP_PRIVATE_KEY_PATH) {
    try {
      return readFileSync(env.GITHUB_APP_PRIVATE_KEY_PATH, "utf8");
    } catch {
      const mangled = /[\n\t\r]/.test(env.GITHUB_APP_PRIVATE_KEY_PATH);
      console.error(
        `Cannot read GITHUB_APP_PRIVATE_KEY_PATH (${JSON.stringify(env.GITHUB_APP_PRIVATE_KEY_PATH)}).` +
          (mangled
            ? "\nThe path contains a line break or tab: in .env, double quotes turn \\n and \\t into control characters." +
              "\nRemove the quotes, or use forward slashes, e.g. GITHUB_APP_PRIVATE_KEY_PATH=C:/Users/you/keys/app.pem"
            : "\nCheck that the file exists."),
      );
      process.exit(1);
    }
  }
  return env.GITHUB_APP_PRIVATE_KEY?.replace(/\\n/g, "\n") || undefined;
}

export const config = {
  ...env,
  isProd: env.NODE_ENV === "production",
  githubPrivateKey: loadPrivateKey(),
  get githubAppConfigured(): boolean {
    return Boolean(env.GITHUB_APP_ID && this.githubPrivateKey && env.GITHUB_WEBHOOK_SECRET);
  },
  get githubOAuthConfigured(): boolean {
    return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
  },
};

/**
 * CORS origin policy. The web app proxies /api through its own origin, so
 * CORS only matters for the Socket.IO connection. In development any origin
 * on port 3000 is accepted (localhost, 127.0.0.1, LAN IP); in production only WEB_URL.
 */
export function allowedOrigin(origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) {
  if (!origin || origin === config.WEB_URL) return cb(null, true);
  if (!config.isProd && /^https?:\/\/[^/]+:3000$/.test(origin)) return cb(null, true);
  cb(null, false);
}
