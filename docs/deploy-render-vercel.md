# Deploy: web app on Vercel, API and database on Render

| Part | Where | Configured by |
|---|---|---|
| API and PostgreSQL | Render | `render.yaml` |
| Web app | Vercel | Project settings below |

Prometheus, Loki, Grafana and SSH operations are not part of this setup. The Servers and Logs pages say they aren't configured.

The new database starts empty. Projects and repositories from your local database are not copied.

## Before you start

Make a new encryption key and keep it somewhere safe. If it changes, stored GitHub tokens can't be read.

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Check the current limits of Render's free plans. A free service sleeps when idle, which pauses monitors and alert rules and can make GitHub webhooks time out. A free database expires. Vercel's Hobby plan is for non-commercial use.

## 1. Render (API and database)

1. In Render, choose **New → Blueprint** and select the `Devops-Dashboard` repository.
2. Enter the values it asks for:

| Variable | Value |
|---|---|
| `ENCRYPTION_KEY` | The key you generated above |
| `WEB_URL` | The Vercel address. Enter your expected one, such as `https://accesco-devops.vercel.app`, and correct it after step 2 |
| `API_URL` | `https://accesco-api.onrender.com`. Correct it if Render gives the service another address |
| `GITHUB_APP_ID`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | From the GitHub App's settings |
| `GITHUB_APP_PRIVATE_KEY` | The whole contents of the App's `.pem` file |
| `GITHUB_WEBHOOK_SECRET` | A new secret; enter the same one in the GitHub App |

3. Apply. When it finishes, open `<API address>/api/health`. It should show `"ok": true` and `"github": true`.

## 2. Vercel (web app)

1. Choose **Add New → Project** and import the same repository.
2. Set **Root Directory** to `apps/web`. The framework is Next.js.
3. Add these environment variables, both set to the Render API address, without a trailing slash:
   - `API_INTERNAL_URL`
   - `NEXT_PUBLIC_SOCKET_URL`
4. Deploy. Both values are read at build time, so redeploy after changing them.
5. In Render, make sure `WEB_URL` matches the production address exactly.

Preview deployments get other addresses, so sign-in and live updates work only on the production one.

## 3. GitHub App

In the App's settings (see `github-app.md` for permissions):

- **Callback URL:** add `<Vercel address>/api/auth/github/callback`. Keep the localhost one for local work.
- **Webhook URL:** `<API address>/api/webhooks/github`
- **Webhook secret:** the same value as `GITHUB_WEBHOOK_SECRET`.
- **Organization permissions → Members: Read** is required to sign in.

## 4. First sign-in

1. Open the Vercel address and sign in with GitHub **yourself first**: the first account becomes Super Admin.
2. Members of the `GITHUB_ORG` organization get a platform role, and its GitHub admins are Super Admin for as long as they stay admins. Other people can sign in only if they collaborate on a synced repository: they see pull requests and check reports for those repositories, read-only unless an administrator makes them Developer on **Team & access** (reviews and re-running checks).
   - For them to sign in, the GitHub App must be public (App settings → **Advanced** → **Make public**), otherwise GitHub shows them a 404. Installations by other accounts are ignored.
   - Their access is checked against GitHub again every 10 minutes.
3. Sync repositories from GitHub and create your projects.

## 5. Connect the PR checks

On each repository that runs the checks:

- Add the Actions **variable** `ACCESCO_URL`, set to the API address.
- Add the Actions **secret** `ACCESCO_INGEST_TOKEN`, set to the project's ingest token. Never save a token as a variable.
