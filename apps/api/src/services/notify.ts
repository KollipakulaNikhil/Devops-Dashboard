import nodemailer, { type Transporter } from "nodemailer";
import type { Role } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { emit } from "../lib/realtime.js";

/**
 * Notification types. Each has a default channel setting that users can
 * override in their preferences (NotificationPreference).
 */
export const NOTIFICATION_TYPES = {
  "pr.review_requested": { label: "Review requested from you", email: true },
  "pr.checks_failed": { label: "Checks failed on your pull request", email: true },
  "pr.approved": { label: "Your pull request was approved", email: false },
  "pr.changes_requested": { label: "Changes requested on your pull request", email: true },
  "pipeline.failed": { label: "Pipeline failed", email: false },
  "deploy.approval_needed": { label: "Production deployment waiting for approval", email: true },
  "deploy.finished": { label: "Deployment finished", email: false },
  "server.down": { label: "Server or monitor down", email: true },
  "alert.firing": { label: "Alert firing", email: true },
  "security.critical": { label: "New critical vulnerability", email: true },
} as const;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;

export interface NotifyInput {
  type: NotificationType;
  title: string;
  body?: string;
  /** Path inside the web app, e.g. /deployments/abc */
  url?: string;
  /** Direct recipients (platform user ids). */
  userIds?: string[];
  /** GitHub logins, resolved to platform users who have signed in with GitHub. */
  logins?: (string | null | undefined)[];
  /** Everyone with one of these roles. */
  roles?: Role[];
  /** Never notify this user (usually the person who caused the event). */
  excludeUserId?: string;
}

let transporter: Transporter | null | undefined;
function mailer(): Transporter | null {
  if (transporter === undefined) transporter = config.SMTP_URL ? nodemailer.createTransport(config.SMTP_URL) : null;
  return transporter;
}

export const emailConfigured = () => Boolean(config.SMTP_URL);

/** Route a notification to the right people, in-app and (if enabled) by email. Never throws. */
export async function notify(input: NotifyInput): Promise<number> {
  try {
    const logins = (input.logins ?? []).filter((l): l is string => Boolean(l));
    const users = await prisma.user.findMany({
      where: {
        active: true,
        external: false,
        OR: [
          ...(input.userIds?.length ? [{ id: { in: input.userIds } }] : []),
          ...(logins.length ? [{ login: { in: logins } }] : []),
          ...(input.roles?.length ? [{ role: { in: input.roles } }] : []),
        ],
      },
      select: { id: true, email: true, name: true, login: true, notificationPrefs: { where: { type: input.type } } },
    });
    if (!users.length) return 0;

    const defaults = NOTIFICATION_TYPES[input.type];
    let sent = 0;
    for (const u of users) {
      if (u.id === input.excludeUserId) continue;
      const pref = u.notificationPrefs[0];
      const inApp = pref?.inApp ?? true;
      const email = pref?.email ?? defaults.email;
      if (!inApp && !email) continue;

      const n = await prisma.notification.create({
        data: {
          userId: u.id,
          type: input.type,
          title: input.title.slice(0, 300),
          body: input.body?.slice(0, 2000),
          url: input.url,
          // Hidden from the bell when the user only wants email.
          readAt: inApp ? null : new Date(),
        },
      });
      if (inApp) emit("notification", n, `user:${u.id}`);
      sent++;

      if (email && u.email && mailer()) {
        const link = input.url ? `${config.WEB_URL}${input.url}` : config.WEB_URL;
        mailer()!
          .sendMail({
            from: config.SMTP_FROM,
            to: u.email,
            subject: `[Accesco] ${input.title}`,
            text: `${input.title}\n\n${input.body ?? ""}\n\n${link}\n\nChange notification settings: ${config.WEB_URL}/notifications`,
          })
          .then(() => prisma.notification.update({ where: { id: n.id }, data: { emailedAt: new Date() } }))
          .catch((err) => console.warn(`Email to user ${u.id} failed:`, (err as Error).message));
      }
    }
    return sent;
  } catch (err) {
    console.warn("notify failed:", (err as Error).message);
    return 0;
  }
}
