# Creating the Accesco GitHub App

The platform talks to GitHub only through a GitHub App owned by the Accesco
organization. The App reads repositories, receives webhooks and publishes the
"Accesco PR Report" check. **Human actions (reviews, approvals, merges) use the
signed-in person's own GitHub token**, so GitHub attributes them to that person
and enforces their repository permissions. The App never approves or merges.

## 1. Create the App

Organization **Settings → Developer settings → GitHub Apps → New GitHub App**

| Field | Value |
|---|---|
| Homepage URL | `https://devops.accesco.com` |
| Callback URL | `https://devops.accesco.com/api/auth/github/callback` (local: `http://localhost:3000/api/auth/github/callback`) |
| Expire user authorization tokens | on |
| Webhook URL | `https://devops.accesco.com/api/webhooks/github` |
| Webhook secret | a long random string → `GITHUB_WEBHOOK_SECRET` |
| Where can this App be installed? | Only on this account |

For local webhook testing, use a forwarding tool such as `smee.io` or
`gh webhook forward` and point it at `http://localhost:4000/api/webhooks/github`.

### Repository permissions

| Permission | Access | Why |
|---|---|---|
| Contents | Read | commits, branches, diffs |
| Pull requests | Read & write | PR data; user tokens submit reviews and merges |
| Checks | Read & write | publish the consolidated "Accesco PR Report" check |
| Actions | Read & write | re-run PR check workflows |
| Administration | Read & write | apply the merge-policy ruleset (optional: omit to manage rulesets by hand) |
| Deployments | Read | deployment history |
| Metadata | Read | required |

### Organization permissions

| Permission | Access | Why |
|---|---|---|
| Members | Read | restrict sign-in to organization members |

### Subscribe to events

`Pull request`, `Pull request review`, `Push`, `Workflow run`, `Deployment`,
`Deployment status`, `Repository`, `Installation target`. Installation events are always delivered.

## 2. Configure the platform

```
GITHUB_ORG=accesco
GITHUB_APP_ID=<App ID>
GITHUB_APP_SLUG=<app-slug>
GITHUB_APP_PRIVATE_KEY_PATH=/run/secrets/github-app.pem   # generate a private key on the App page
GITHUB_WEBHOOK_SECRET=<secret>
GITHUB_CLIENT_ID=<Client ID>
GITHUB_CLIENT_SECRET=<generate a client secret>
```

## 3. Install and import

1. Install the App on the organization (all repositories, or a selected set).
2. Sign in to the platform with GitHub. The **first** user to sign in becomes Super Admin.
3. **Settings → Import repositories**, then register projects and link repositories.

## 4. Enforce merges on GitHub

For each repository, **Projects → <project> → Apply merge policy** creates an
active ruleset on the default branch:

- pull request required, 1 approval, stale approvals dismissed on push, last push must be approved
- required status checks: `Accesco PR Report` (published by the platform)

If you call the reusable workflow from a job named `checks`, you can also
require `checks / report` so merges stay blocked even if the platform is down.
