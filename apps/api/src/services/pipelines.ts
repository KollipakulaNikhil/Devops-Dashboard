import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { octokitForRepo } from "./sync.js";

/** Minimal shape of a GitHub workflow run that we persist. */
export interface GhRun {
  id: number;
  name?: string | null;
  event: string;
  head_branch: string | null;
  head_sha: string;
  status: string | null;
  conclusion: string | null;
  html_url: string;
  actor?: { login: string } | null;
  run_started_at?: string | null;
  created_at: string;
  updated_at: string;
}

export async function upsertRun(repositoryId: string, run: GhRun) {
  const data = {
    repositoryId,
    name: run.name ?? "workflow",
    event: run.event,
    branch: run.head_branch ?? null,
    headSha: run.head_sha,
    status: run.status ?? "queued",
    conclusion: run.conclusion ?? null,
    htmlUrl: run.html_url,
    actorLogin: run.actor?.login ?? null,
    startedAt: new Date(run.run_started_at ?? run.created_at),
    completedAt: run.status === "completed" ? new Date(run.updated_at) : null,
  };
  return prisma.workflowRun.upsert({
    where: { githubId: BigInt(run.id) },
    create: { githubId: BigInt(run.id), ...data },
    update: data,
  });
}

/** Pull the latest runs of a repository into the database (webhooks keep it fresh after that). */
export async function syncRuns(repositoryId: string, perPage = 50) {
  const { octokit, owner, repo } = await octokitForRepo(repositoryId);
  const { data } = await octokit.rest.actions.listWorkflowRunsForRepo({ owner, repo, per_page: perPage });
  for (const run of data.workflow_runs) await upsertRun(repositoryId, run as GhRun);
  return data.workflow_runs.length;
}

export interface JobStep {
  name: string;
  status: string;
  conclusion: string | null;
  number: number;
  started_at?: string | null;
  completed_at?: string | null;
}

/** The first failing step across jobs, i.e. "where did the pipeline break". */
export function failedStage(jobs: { name: string; conclusion: string | null; steps?: JobStep[] }[]) {
  for (const job of jobs) {
    if (job.conclusion !== "failure") continue;
    const step = job.steps?.find((s) => s.conclusion === "failure");
    return { job: job.name, step: step?.name ?? null, stepNumber: step?.number ?? null };
  }
  return null;
}

// ---------------------------------------------------------------- templates

export interface TemplateOptions {
  nodeVersion?: string;
  packageManager?: "npm" | "pnpm" | "yarn";
  branches?: string[];
  image?: string;
  dockerfile?: string;
  platformUrl?: string;
}

export const PIPELINE_TEMPLATES = {
  "node-ci": {
    name: "Node.js CI",
    description: "Install, lint, test with coverage and build on every push and pull request.",
    path: ".github/workflows/ci.yml",
  },
  "docker-build": {
    name: "Docker build and push",
    description: "Build the Dockerfile and push the image to GitHub Container Registry, tagged with the commit SHA.",
    path: ".github/workflows/docker.yml",
  },
  "accesco-pr-checks": {
    name: "Accesco PR checks",
    description: "Run the platform's consolidated quality and security checks on pull requests.",
    path: ".github/workflows/accesco-pr-checks.yml",
  },
  "accesco-deploy": {
    name: "Accesco deploy",
    description: "Deployment workflow the platform dispatches after approval. Reports status back to Accesco.",
    path: ".github/workflows/accesco-deploy.yml",
  },
} as const;

export type TemplateKey = keyof typeof PIPELINE_TEMPLATES;

const PLATFORM_REPO = process.env.ACCESCO_PLATFORM_REPO ?? "KollipakulaNikhil/Devops-Dashboard";

export function renderTemplate(key: TemplateKey, o: TemplateOptions = {}): string {
  const node = o.nodeVersion ?? "22";
  const pm = o.packageManager ?? "npm";
  const branches = (o.branches?.length ? o.branches : ["main"]).map((b) => JSON.stringify(b)).join(", ");
  const install = pm === "npm" ? "npm ci" : pm === "pnpm" ? "pnpm install --frozen-lockfile" : "yarn install --frozen-lockfile";
  const run = (s: string) => (pm === "npm" ? `npm run ${s}` : `${pm} ${s}`);

  switch (key) {
    case "node-ci":
      return `name: CI
on:
  push:
    branches: [${branches}]
  pull_request:
permissions:
  contents: read
concurrency:
  group: ci-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
${pm === "pnpm" ? "      - uses: pnpm/action-setup@v4\n" : ""}      - uses: actions/setup-node@v4
        with:
          node-version: "${node}"
          cache: ${pm}
      - name: Install
        run: ${install}
      - name: Lint
        run: ${run("lint")} --if-present
      - name: Test
        run: ${run("test")} --if-present
      - name: Build
        run: ${run("build")} --if-present
`;
    case "docker-build":
      return `name: Docker
on:
  push:
    branches: [${branches}]
  workflow_dispatch:
permissions:
  contents: read
  packages: write
jobs:
  image:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: \${{ github.actor }}
          password: \${{ secrets.GITHUB_TOKEN }}
      - uses: docker/build-push-action@v6
        with:
          context: .
          file: ${o.dockerfile ?? "Dockerfile"}
          push: true
          tags: |
            ghcr.io/\${{ github.repository }}:\${{ github.sha }}
            ghcr.io/\${{ github.repository }}:latest
          cache-from: type=gha
          cache-to: type=gha,mode=max
`;
    case "accesco-pr-checks":
      return `name: Accesco PR checks
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  # A daily scan of the default branch lets the platform mark vulnerabilities as fixed.
  schedule:
    - cron: "30 23 * * *" # every day at 05:00 India time (GitHub cron is UTC)
  workflow_dispatch:
permissions:
  contents: read
  pull-requests: read
jobs:
  checks:
    uses: ${PLATFORM_REPO}/.github/workflows/accesco-pr-checks.yml@main
    with:
      platform-url: ${o.platformUrl ?? config.API_URL}
      node-version: "${node}"
    secrets:
      ACCESCO_INGEST_TOKEN: \${{ secrets.ACCESCO_INGEST_TOKEN }}
`;
    case "accesco-deploy":
      return DEPLOY_TEMPLATE;
  }
}

/**
 * Deploy workflow dispatched by the platform (workflow_dispatch). The actual
 * rollout step is intentionally a placeholder: replace it with your own
 * (docker compose pull/up over SSH, kubectl, etc.). Status is reported back to
 * POST /api/deployments/callback with the project ingest token.
 */
export const DEPLOY_TEMPLATE = `name: Accesco deploy
on:
  workflow_dispatch:
    inputs:
      environment: { description: "development | staging | production", required: true, type: string }
      ref: { description: "Git ref or SHA to deploy", required: true, type: string }
      release_id: { description: "Accesco release id", required: true, type: string }
      action: { description: "deploy | rollback | restart", required: false, type: string, default: deploy }
permissions:
  contents: read
  packages: read
concurrency:
  group: deploy-\${{ inputs.environment }}
  cancel-in-progress: false
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: \${{ inputs.environment }} # GitHub environment protection rules still apply
    timeout-minutes: 30
    env:
      ACCESCO_URL: \${{ vars.ACCESCO_URL }}
      ACCESCO_INGEST_TOKEN: \${{ secrets.ACCESCO_INGEST_TOKEN }}
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ inputs.ref }}
      - name: Report start
        run: |
          curl -fsS -X POST "$ACCESCO_URL/api/deployments/callback" \\
            -H "Authorization: Bearer $ACCESCO_INGEST_TOKEN" -H "Content-Type: application/json" \\
            -d "{\\"releaseId\\":\\"\${{ inputs.release_id }}\\",\\"status\\":\\"IN_PROGRESS\\",\\"sha\\":\\"$(git rev-parse HEAD)\\",\\"runId\\":\${{ github.run_id }},\\"runUrl\\":\\"\${{ github.server_url }}/\${{ github.repository }}/actions/runs/\${{ github.run_id }}\\"}"
      - name: Deploy
        id: deploy
        run: |
          echo "Deploying $(git rev-parse --short HEAD) to \${{ inputs.environment }} (\${{ inputs.action }})"
          # Replace with your rollout, for example:
          # ssh deploy@host "cd /srv/app && IMAGE_TAG=$(git rev-parse HEAD) docker compose pull && docker compose up -d"
          echo "version=$(git rev-parse --short HEAD)" >> "$GITHUB_OUTPUT"
      - name: Report result
        if: always()
        run: |
          STATUS=\${{ job.status == 'success' && 'SUCCESS' || 'FAILURE' }}
          curl -fsS -X POST "$ACCESCO_URL/api/deployments/callback" \\
            -H "Authorization: Bearer $ACCESCO_INGEST_TOKEN" -H "Content-Type: application/json" \\
            -d "{\\"releaseId\\":\\"\${{ inputs.release_id }}\\",\\"status\\":\\"$STATUS\\",\\"version\\":\\"\${{ steps.deploy.outputs.version }}\\",\\"runId\\":\${{ github.run_id }}}"
`;
