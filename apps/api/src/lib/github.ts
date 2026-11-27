import { App, Octokit } from "octokit";
import { config } from "../config.js";
import { decrypt } from "./crypto.js";
import { HttpError } from "./http.js";

let app: App | null = null;

/** The Accesco GitHub App. Installation tokens are used for reads, sync and check publishing. */
export function githubApp(): App {
  if (!config.githubAppConfigured) {
    throw new HttpError(503, "GitHub App is not configured. Set GITHUB_APP_* in .env.");
  }
  app ??= new App({
    appId: config.GITHUB_APP_ID!,
    privateKey: config.githubPrivateKey!,
    webhooks: { secret: config.GITHUB_WEBHOOK_SECRET! },
    oauth: config.githubOAuthConfigured
      ? { clientId: config.GITHUB_CLIENT_ID!, clientSecret: config.GITHUB_CLIENT_SECRET! }
      : undefined,
  });
  return app;
}

export async function installationOctokit(installationGithubId: number): Promise<Octokit> {
  return githubApp().getInstallationOctokit(installationGithubId);
}

/**
 * Whether `username` belongs to the organization. Asks GitHub for the App's
 * installation, so it works on an empty database. Fails closed: any error
 * (App not configured or installed, missing Members permission) means "no".
 */
export async function isOrgMember(org: string, username: string): Promise<boolean> {
  try {
    const { data } = await githubApp().octokit.rest.apps.getOrgInstallation({ org });
    const octokit = await installationOctokit(data.id);
    await octokit.rest.orgs.checkMembershipForUser({ org, username });
    return true;
  } catch (err) {
    console.warn(`Could not confirm that ${username} belongs to ${org}: ${(err as Error).message}`);
    return false;
  }
}

/**
 * Octokit acting as the signed-in human. Reviews and merges go through this
 * so GitHub attributes them to the person, and GitHub's own permission and
 * branch-protection checks apply to them.
 */
export function userOctokit(user: { githubTokenEnc: string | null }): Octokit {
  if (!user.githubTokenEnc) {
    throw new HttpError(403, "Sign in with GitHub to perform this action as yourself.");
  }
  return new Octokit({ auth: decrypt(user.githubTokenEnc, config.ENCRYPTION_KEY) });
}
