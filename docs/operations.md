# Operating the platform: modules 5–12

Everything below is optional. A module whose integration isn't configured still loads
and tells you which variable to set. **Settings → Integrations** shows what's connected.
After changing `.env`, restart the API.

## CI/CD (module 5)

- Runs arrive by webhook (`workflow_run`, `workflow_job`). **Pipelines → Sync from GitHub** backfills the latest 50 runs per repository.
- Re-run, cancel and dispatch use the GitHub App, which needs **Actions: Read and write**.
- **Templates** generate workflow YAML and a "Create on GitHub" link. The platform never commits code; a person does.

## Security checks without a public deployment

GitHub Actions can't reach a platform on localhost. Until the platform is deployed, run the security checks on your own machine:

```powershell
$env:ACCESCO_INGEST_TOKEN = "<the project's ingest token>"
npm run checks:local -- C:path	oepository
```

- Needs Docker Desktop and Node. The first run downloads the scanner images and takes longer.
- Runs Gitleaks (secrets), OSV-Scanner (dependencies), Semgrep (code) and Trivy (licences). Choose some with `--only secrets,deps`. The repository is mounted read-only.
- The repository must belong to a project in the platform, and the API must be running (`npm run dev:api`). Without a token, the report is only written to your temp folder.
- A clean checkout of the default branch fills the **Security** register. With uncommitted changes, or on another branch, it doesn't.
- Add `--pr 12` to show the report against a pull request.
- Format, lint, tests and build are not run. A local report never makes a pull request mergeable and is not posted to GitHub.

## Deployments (module 6)

1. Add `templates/accesco-deploy.yml` to the repository as `.github/workflows/accesco-deploy.yml`. Replace the `Deploy` step with your real deploy commands.
2. In the repository, set the Actions secret `ACCESCO_INGEST_TOKEN` (the project ingest token from the project page) and the variable `ACCESCO_URL` (the platform's public URL).
3. On **Deployments**, open *Deploy settings* for the project and set the workflow file name.
4. Optionally, set a health-check URL and a server for each environment.

Rules:
- Production always needs approval, and the requester can't approve their own request. Staging can opt in.
- Only one release per environment runs at a time. Requests waiting longer than 2 hours expire.
- Rollback redeploys the previous successful SHA.
- Restart uses SSH (`docker restart <container>`) when the environment's server has a container. Otherwise it dispatches the workflow with `action=restart`.
- GitHub environment protection rules still apply on top of the platform's approval.
- Variables marked secret store only a reference (`github:secrets.NAME`, `vault:…`, `aws-sm:…`, `env:…`), never the value.

## Servers, logs and monitoring (modules 7–8)

```bash
docker compose --profile observability up -d
```

This starts the following services:

| Service | Port | Notes |
|---|---|---|
| Prometheus | 9090 | |
| Loki | 3100 | |
| Promtail | – | Ships this host's Docker logs |
| node-exporter | – | |
| cAdvisor | – | |
| Grafana | 3001 | Default login admin/admin; change it on first sign-in |

Then set `PROMETHEUS_URL`, `LOKI_URL` and `GRAFANA_URL` (see `.env.example`).

- **Real servers:** run node-exporter (port 9100) and cAdvisor on each host, then add them to `infra/observability/prometheus.yml`.
  - When registering the server, set its targets to the same `host:port`. The platform matches on Prometheus's `instance` label.
  - For logs, run Promtail on each host as well, pointing at Loki.
- **Windows / Docker Desktop:** node-exporter and cAdvisor report the Docker VM rather than Windows itself, and cAdvisor's mounts may not work there. Use a Linux host for real numbers.
- **SSH:** set `SSH_PRIVATE_KEY_PATH` to a key that the servers' deploy user trusts.
  - Only allow-listed commands run: `docker ps`, `docker stats`, uptime/df/free, `docker logs` and `docker restart` on a validated container name.
  - The host key is pinned on first connection. A later mismatch is refused until someone clicks *Reset host key*.
  - Every operation is written to the audit log.
- **Scheduler:** runs inside the API.
  - Monitors are checked on their own interval; two consecutive failures mean the monitor is down.
  - Server status is checked every minute.
  - Alert rules are evaluated every minute.
  - Set `SCHEDULER_ENABLED=false` to turn it off, for example when running more than one API instance; keep exactly one instance running it.

## Security (module 9)

- The register is filled from **default-branch** scans only: the PR-checks workflow scans it every day at 05:00 India time (and when run by hand from the Actions tab). It doesn't run on pushes to `main`.
- Every pull request is checked when it is opened or updated. **Security → Pull requests** and **Reports** list the latest report of each open one, with the findings it adds to what is already on `main`.
- A vulnerability that a later scan by the same tool no longer reports is marked fixed automatically. Findings in open PRs appear separately until they merge.
- Ignoring a vulnerability requires a reason and is audited.
- **Merge policy** is set per project: the severity threshold, categories, any secret, and an optional minimum quality score.
  - It decides only whether the automated gate passes.
  - It never approves or merges.
  - AI suggestions never block.

## Notifications (module 11)

- In-app notifications always work, and the bell updates live.
- For email, set `SMTP_URL` and `SMTP_FROM`. A person also needs an email address on their account; for GitHub sign-in, their GitHub email must be visible.
- Each person chooses, per event type, whether to get it in-app and/or by email under **Notifications → Preferences**.

## Reports (module 12)

The four DORA metrics are calculated from the following data:

| Metric | Calculated from |
|---|---|
| Deployment frequency | Successful production releases from the platform. For repositories the platform doesn't deploy, GitHub `production` deployments are used instead. |
| Lead time | Time from merge to the first production deploy containing that commit. |
| Change failure rate | Failed or rolled-back production deploys divided by all production deploys. |
| Time to restore | Time from a failed production deploy to the next successful one. |

- CSV exports are available for weekly trends, contributors and DORA.
- *PDF* uses the browser's print dialog.

## AI review (advisory)

1. Set `ANTHROPIC_API_KEY`. `AI_REVIEW_MODEL` defaults to `claude-opus-5-5`.
2. Enable **AI-assisted review** on the project page.
3. On a PR, click **AI review**.

How it works:
- Claude reads the diff, treating it as untrusted content.
- Lock files and generated files are skipped, and the result lists any skipped files.
- Suggestions are saved as `AI_SUGGESTION` findings marked advisory. They never change the quality score, the gate or GitHub status.
- Each run is audited. The diff is sent to Anthropic's API, so enable this only for repositories where that's acceptable.
