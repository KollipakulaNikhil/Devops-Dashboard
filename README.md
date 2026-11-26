# Accesco DevOps Platform

A centralized engineering platform for Accesco. It connects GitHub repositories,
pull requests, automated code-quality and security checks, CI/CD, deployments,
servers, logs and monitoring behind one role-based web UI.

**Hybrid model:** scanning, testing, build validation and reporting are automated.
PR approval, production deployment approval and sensitive admin actions stay
human. The checker produces evidence, people decide, and GitHub rulesets enforce it.

## Modules

| Module | What it does |
|---|---|
| 1. Overview dashboard | Totals, build/deploy charts, quality score, vulnerabilities, project health, activity |
| 2. Projects & repositories | GitHub App connect/import, projects, owners, members, environments, branches, commits, health score, integration toggles |
| 3. PR & code review | PR list/detail, diffs with inline findings, reviews as the signed-in user, reviewer assignment, merge gate, live updates |
| 4. Automated PR checker | Reusable workflow (Prettier, ESLint, Semgrep, Gitleaks, OSV-Scanner, tests + coverage, build, Trivy, jscpd, optional SonarQube), quality score, GitHub check run, merge blocking |
| 5. CI/CD | GitHub Actions runs across repos, job/step/log viewer with failed-stage detection, re-run / cancel / dispatch, success-rate and duration analytics, pipeline templates |
| 6. Deployments | Environment board, deploy / rollback / restart requests, production approval by someone other than the requester, deploy workflow callbacks, post-deploy health checks, variables and secret *references* |
| 7. Servers | Prometheus metrics (CPU, memory, disk, network, uptime) with history, cAdvisor containers, allow-listed SSH operations with pinned host keys |
| 8. Logs & monitoring | Loki search and live tail, HTTP uptime monitors, Prometheus / monitor-down alert rules, PromQL explorer, Grafana link |
| 9. Security | Vulnerability register from default-branch scans (auto-fixed when gone), ignore with reason, per-project merge policy, access review, CSV export |
| 10. Team & RBAC | Roles, permissions, user admin, teams with leads, audit log |
| 11. Notifications | In-app (live bell) and email, per-user preferences per event type |
| 12. Reports | DORA metrics, weekly trends for PRs, pipelines, quality and vulnerabilities, contributors, CSV export and print-to-PDF |
| AI review | Optional Claude review of a PR diff. Suggestions are advisory only and never affect the score or the gate |

Optional integrations are off until configured; see [docs/operations.md](docs/operations.md).

## Architecture

```
apps/web    Next.js 16 + React 19 + TypeScript + Tailwind 4 + Recharts (UI, port 3000)
apps/api    Node + Express 5 + TypeScript + Prisma/PostgreSQL + Octokit + Socket.IO (port 4000)
.github/workflows/accesco-pr-checks.yml   reusable PR checker engine
scripts/pr-checks/                        check runner + consolidated report builder
templates/accesco-pr-checks.caller.yml    3-line caller each repo adds
```

```
Developer opens PR ─▶ GitHub Actions (accesco-pr-checks)
   format · lint · tests · build · sast · secrets · deps · image · license · duplication
                       │ each job = its own GitHub check
                       ▼
                 report job ── consolidated report.json ──▶ POST /api/checks/report
                       │                                        │ score + merge gate
                       │ fails if mandatory checks fail         ▼
                       ▼                              "Accesco PR Report" check on GitHub
             Branch ruleset requires checks + 1 human approval ─▶ reviewer approves ─▶ merge
```

Key design decisions:

- **GitHub App for machine access, user tokens for human actions.** Reviews and merges are made with the person's own GitHub token (stored AES-256-GCM encrypted), so GitHub attributes and authorizes them. The platform cannot approve anything by itself.
- **Platform RBAC is separate from GitHub permissions.** Roles: Super Admin, DevOps Engineer, Team Lead, Security Engineer, Developer, Viewer (`apps/api/src/lib/rbac.ts`).
- **Merge gate = automated gate + human readiness** (`apps/api/src/services/scoring.ts`). Running/failed mandatory checks, critical/high security findings, conflicts, drafts, requested changes and missing approvals all block. AI findings are always advisory and never affect the score or gate.
- **Webhooks are HMAC-verified** against the raw body before parsing; CI uploads use a per-project ingest token stored as a SHA-256 hash.

## Quick start (local)

Prerequisites: Node 22+, Docker.

```bash
cp .env.example .env          # DEV_AUTH_BYPASS=true lets you sign in without GitHub
npm install
npm run db:up                 # Postgres + Redis
npm run db:migrate            # create schema
npm run db:seed               # demo projects, PRs, check reports, pipelines
npm run dev                   # api :4000 + web :3000
```

Open http://localhost:3000 and use **Local development sign-in** (try different
roles to see RBAC). Set real values for `JWT_SECRET` and `ENCRYPTION_KEY` before
sharing the instance with anyone.

To connect GitHub, follow [docs/github-app.md](docs/github-app.md).

## Enabling checks on a repository

1. Copy `templates/accesco-pr-checks.caller.yml` into the repo's `.github/workflows/`.
2. On the project page, generate an ingest token and store it as the `ACCESCO_INGEST_TOKEN` secret.
3. Click **Apply merge policy** (or configure the ruleset by hand) to require `Accesco PR Report` and one approval.

Repos should expose `npm run test:ci` that writes `coverage/coverage-summary.json`
(Vitest: `--coverage.reporter=json-summary`; Jest: `--coverageReporters=json-summary`).
Checks that don't apply to a repo (no Dockerfile, no ESLint config, …) report `SKIPPED`.

## Production (single Ubuntu VPS)

```bash
docker compose --profile full up -d --build
```

Put Nginx in front (TLS via Certbot), proxying `/api` and `/socket.io` (with
WebSocket upgrade headers) to `api:4000`, and everything else to `web:3000`. Set
`NODE_ENV=production`, `DEV_AUTH_BYPASS=false`, real secrets, and
`WEB_URL`/`API_URL` to the public URL.

## Scripts

| Command | |
|---|---|
| `npm run dev` | API + web in watch mode |
| `npm test` | API unit tests (scoring, merge gate, crypto) |
| `npm run typecheck` | Type-check both apps |
| `npm run db:migrate` / `db:seed` | Prisma migrations / demo data |
