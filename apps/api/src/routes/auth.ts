import { Router } from "express";
import { randomBytes } from "node:crypto";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { encrypt, safeEqual } from "../lib/crypto.js";
import { HttpError } from "../lib/http.js";
import { orgRole } from "../lib/github.js";
import { disconnectUser, issueSocketToken } from "../lib/realtime.js";
import { collaboratorRepositories } from "../services/external-access.js";
import { orgAdminRole, permissionsFor, roleLabelFor } from "../lib/rbac.js";
import { SESSION_COOKIE, audit, authenticate, issueSession } from "../middleware/auth.js";

export const authRouter = Router();

const STATE_COOKIE = "accesco_oauth_state";

authRouter.get("/providers", (_req, res) => {
  res.json({ github: config.githubOAuthConfigured, devBypass: Boolean(config.DEV_AUTH_BYPASS) });
});

authRouter.get("/github", (_req, res) => {
  if (!config.githubOAuthConfigured) throw new HttpError(503, "GitHub OAuth is not configured");
  const state = randomBytes(16).toString("hex");
  res.cookie(STATE_COOKIE, state, { httpOnly: true, sameSite: "lax", secure: config.isProd, maxAge: 10 * 60 * 1000 });
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", config.GITHUB_CLIENT_ID!);
  url.searchParams.set("redirect_uri", `${config.WEB_URL}/api/auth/github/callback`);
  url.searchParams.set("state", state);
  res.redirect(url.toString());
});

authRouter.get("/github/callback", async (req, res) => {
  const { code, state } = req.query as { code?: string; state?: string };
  const expected = req.cookies?.[STATE_COOKIE];
  res.clearCookie(STATE_COOKIE);
  if (!code || !state || !expected || !safeEqual(state, expected)) {
    return res.redirect(`${config.WEB_URL}/login?error=state`);
  }

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: config.GITHUB_CLIENT_ID,
      client_secret: config.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: `${config.WEB_URL}/api/auth/github/callback`,
    }),
  });
  const token = (await tokenRes.json()) as { access_token?: string; error?: string };
  if (!token.access_token) return res.redirect(`${config.WEB_URL}/login?error=oauth`);

  const ghUser = (await (
    await fetch("https://api.github.com/user", {
      headers: { Authorization: `Bearer ${token.access_token}`, Accept: "application/vnd.github+json" },
    })
  ).json()) as { id: number; login: string; name: string | null; email: string | null; avatar_url: string };

  if (!ghUser.login) return res.redirect(`${config.WEB_URL}/login?error=oauth`);

  // Organization members get their platform role. Anyone else must collaborate on a
  // connected repository, and is then limited to those repositories.
  let member: boolean;
  let admin = false;
  let repoAccess: string[] = [];
  try {
    const role = config.GITHUB_ORG ? await orgRole(config.GITHUB_ORG, ghUser.login) : "member";
    member = role !== null;
    admin = role === "admin";
    if (!member) repoAccess = await collaboratorRepositories(ghUser.login);
  } catch (err) {
    console.warn(`Could not check GitHub access for ${ghUser.login}: ${(err as Error).message}`);
    return res.redirect(`${config.WEB_URL}/login?error=github_check`);
  }
  if (!member && !repoAccess.length) return res.redirect(`${config.WEB_URL}/login?error=not_member`);
  const access = { external: !member, repoAccess, accessCheckedAt: new Date() };

  const isFirstUser = (await prisma.user.count({ where: { githubId: { not: null }, external: false } })) === 0;
  const tokenEnc = encrypt(token.access_token, config.ENCRYPTION_KEY);
  const existing = await prisma.user.findUnique({ where: { githubId: ghUser.id }, select: { role: true, orgAdmin: true, roleBeforeOrgAdmin: true } });
  const current = existing ?? {
    role: !member ? ("VIEWER" as const) : isFirstUser ? ("SUPER_ADMIN" as const) : ("DEVELOPER" as const),
    orgAdmin: false,
    roleBeforeOrgAdmin: null,
  };
  const adminRole = orgAdminRole(current, admin);
  const user = await prisma.user.upsert({
    where: { githubId: ghUser.id },
    create: {
      githubId: ghUser.id,
      login: ghUser.login,
      name: ghUser.name,
      email: ghUser.email,
      avatarUrl: ghUser.avatar_url,
      role: current.role,
      ...adminRole,
      ...access,
      githubTokenEnc: tokenEnc,
      lastLoginAt: new Date(),
    },
    update: {
      ...adminRole,
      ...access,
      login: ghUser.login,
      name: ghUser.name,
      avatarUrl: ghUser.avatar_url,
      githubTokenEnc: tokenEnc,
      lastLoginAt: new Date(),
    },
  });
  if (!user.active) return res.redirect(`${config.WEB_URL}/login?error=disabled`);

  issueSession(res, user.id);
  req.user = user;
  await audit(req, "auth.login", user.login, { method: "github", external: user.external });
  // Drop live connections opened while this account still had full access.
  if (user.external) disconnectUser(user.id);
  res.redirect(user.external ? `${config.WEB_URL}/pull-requests` : config.WEB_URL);
});

/** Local development only. Signs in as a seeded user without GitHub. */
authRouter.post("/dev-login", async (req, res) => {
  if (!config.DEV_AUTH_BYPASS) throw new HttpError(404, "Not found");
  const login = (req.body?.login as string | undefined) ?? "admin";
  const user = await prisma.user.findUnique({ where: { login } });
  if (!user) throw new HttpError(404, `No seeded user "${login}". Run npm run db:seed.`);
  issueSession(res, user.id);
  req.user = user;
  await audit(req, "auth.login", user.login, { method: "dev-bypass" });
  res.json({ ok: true });
});

authRouter.post("/logout", (_req, res) => {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.json({ ok: true });
});

/** Short-lived token for the Socket.IO connection, which may be on another domain than the session cookie. */
authRouter.get("/socket-token", authenticate, (req, res) => {
  res.set("Cache-Control", "no-store").json({ token: issueSocketToken(req.user!.id) });
});

authRouter.get("/me", authenticate, (req, res) => {
  const { githubTokenEnc, ...user } = req.user!;
  res.json({
    user: { ...user, hasGithubToken: Boolean(githubTokenEnc) },
    roleLabel: roleLabelFor(user),
    permissions: permissionsFor(user),
  });
});
