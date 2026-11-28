/** API calls go to this same origin (/api is proxied by next.config.ts rewrites). */
export const API_URL = "";

/**
 * Socket.IO connects to the API directly (Next rewrites don't proxy WebSocket
 * upgrades). Defaults to the page's host on port 4000.
 */
export function socketUrl(): string {
  if (process.env.NEXT_PUBLIC_SOCKET_URL) return process.env.NEXT_PUBLIC_SOCKET_URL;
  return `${window.location.protocol}//${window.location.hostname}:4000`;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const res = await fetch(`${API_URL}/api${path}`, {
    credentials: "include",
    ...rest,
    headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? res.statusText, body.details);
  return body as T;
}

/* ---------------------------------------------------------------- types */

export type Role = "SUPER_ADMIN" | "DEVOPS_ENGINEER" | "TEAM_LEAD" | "SECURITY_ENGINEER" | "DEVELOPER" | "VIEWER";
export type CheckStatus = "QUEUED" | "RUNNING" | "PASSED" | "FAILED" | "SKIPPED" | "ERROR";
export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFO";

export interface Me {
  user: { id: string; login: string; name: string | null; avatarUrl: string | null; role: Role; hasGithubToken: boolean; external: boolean };
  roleLabel: string;
  permissions: string[];
}

export interface ActivityEvent {
  id: string;
  type: string;
  title: string;
  actorLogin: string | null;
  repoFullName: string | null;
  url: string | null;
  severity: "info" | "success" | "warning" | "error";
  createdAt: string;
}

export interface Overview {
  totals: Record<
    | "projects"
    | "repositories"
    | "activeUsers"
    | "teams"
    | "openPrs"
    | "runningPipelines"
    | "failedPipelines"
    | "successfulDeployments"
    | "failedDeployments",
    number
  >;
  rates: { buildSuccess: number | null; avgQualityScore: number | null };
  vulnerabilities: { critical: number; high: number; medium: number; low: number };
  series: { date: string; buildsPassed: number; buildsFailed: number; deploysPassed: number; deploysFailed: number }[];
  deployments: { id: string; repository: string; environment: string; ref: string; sha: string; state: string; creator: string | null; createdAt: string }[];
  projectHealth: { id: string; key: string; name: string; repositories: number; openPrs: number; avgScore: number | null; passRate: number | null; health: string }[];
  activity: ActivityEvent[];
  servers: null;
}

export interface PrListItem {
  id: string;
  number: number;
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  authorLogin: string;
  authorAvatarUrl: string | null;
  headRef: string;
  baseRef: string;
  htmlUrl: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  mergeableState: string | null;
  requestedReviewers: string[];
  labels: string[];
  openedAt: string;
  repository: { id: string; fullName: string; project: { key: string; name: string } | null };
  checks: { status: CheckStatus; qualityScore: number | null; coverage: number | null; failed: number; total: number } | null;
  approvals: number;
  mergeReady: boolean;
  blockers: string[];
}

export interface CheckResult {
  id: string;
  key: string;
  tool: string;
  mandatory: boolean;
  status: CheckStatus;
  durationMs: number | null;
  summary: string | null;
  log: string | null;
  metrics: Record<string, unknown> | null;
}

export interface Finding {
  id: string;
  category: "SECURITY" | "SECRET" | "DEPENDENCY" | "QUALITY" | "STYLE" | "TEST" | "LICENSE" | "AI_SUGGESTION";
  severity: Severity;
  tool: string;
  ruleId: string | null;
  title: string;
  message: string | null;
  file: string | null;
  line: number | null;
  advisory: boolean;
}

/** One row of GET /checks/latest. */
export interface LatestReport {
  reportId: string;
  repository: { id: string; fullName: string };
  prNumber: number | null;
  pullRequest: { id: string; title: string; authorLogin: string } | null;
  headSha: string;
  branch: string | null;
  status: CheckStatus;
  qualityScore: number | null;
  completedAt: string;
  runUrl: string | null;
  checks: Pick<CheckResult, "key" | "tool" | "status" | "mandatory" | "summary">[];
  hasBaseline: boolean;
  findings: Partial<Record<Severity, number>>;
  alreadyOnMain: number;
}

export interface PrDetail extends Omit<PrListItem, "checks" | "approvals" | "mergeReady" | "blockers" | "repository"> {
  body: string | null;
  headSha: string;
  mergeable: boolean | null;
  closedAt: string | null;
  mergedAt: string | null;
  firstReviewAt: string | null;
  repository: { id: string; fullName: string; owner: string; name: string; htmlUrl: string; defaultBranch: string };
  reviews: { id: string; reviewerLogin: string; state: string; body: string | null; submittedAt: string }[];
  report: {
    id: string;
    status: CheckStatus;
    qualityScore: number | null;
    coverage: number | null;
    mergeEligible: boolean;
    summary: string | null;
    runUrl: string | null;
    createdAt: string;
    completedAt: string | null;
    results: CheckResult[];
    findings: Finding[];
  } | null;
  reportHistory: { id: string; headSha: string; status: CheckStatus; qualityScore: number | null; createdAt: string; runUrl: string | null }[];
  gate: { passed: boolean; reasons: string[] };
  readiness: { passed: boolean; reasons: string[]; approvals: number };
  latestReviews: { reviewerLogin: string; state: string }[];
  reviewResponseMinutes: number | null;
}

export interface PrFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string | null;
  previousFilename: string | null;
}

export interface RepositoryItem {
  id: string;
  fullName: string;
  name: string;
  owner: string;
  description: string | null;
  private: boolean;
  defaultBranch: string;
  language: string | null;
  htmlUrl: string;
  archived: boolean;
  pushedAt: string | null;
  project: { id: string; key: string; name: string } | null;
  _count: { pullRequests: number };
  healthScore: number | null;
  lastCheck: CheckStatus | null;
}

export interface ProjectItem {
  id: string;
  key: string;
  name: string;
  description: string | null;
  status: "ACTIVE" | "PAUSED" | "ARCHIVED";
  owner: { id: string; login: string; name: string | null; avatarUrl: string | null } | null;
  team: { id: string; name: string } | null;
  _count: { members: number };
  repositories: { id: string; fullName: string; language: string | null; _count: { pullRequests: number } }[];
  healthScore: number | null;
  hasIngestToken: boolean;
  integrations: Record<string, boolean>;
  deployWorkflow: string | null;
  deployRepositoryId: string | null;
}

export interface UserItem {
  id: string;
  login: string;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
  role: Role;
  active: boolean;
  external: boolean;
  externalRole: Role;
  orgAdmin: boolean;
  lastLoginAt: string | null;
}

// ---------------------------------------------------------------- Modules 5-12

export interface Integrations {
  github: boolean;
  ai: boolean;
  email: boolean;
  prometheus: boolean;
  loki: boolean;
  grafanaUrl: string | null;
  ssh: boolean;
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  url: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface WorkflowRunItem {
  id: string;
  githubId: string;
  name: string;
  event: string;
  branch: string | null;
  headSha: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  actorLogin: string | null;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  repository: { id: string; fullName: string };
}

export type ReleaseStatus = "PENDING_APPROVAL" | "REJECTED" | "QUEUED" | "IN_PROGRESS" | "SUCCESS" | "FAILURE" | "CANCELLED";
export type EnvironmentKind = "DEVELOPMENT" | "STAGING" | "PRODUCTION";

export interface UserRef {
  id: string;
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface ReleaseItem {
  id: string;
  projectId: string;
  environmentId: string;
  repositoryId: string;
  action: "DEPLOY" | "ROLLBACK" | "RESTART";
  ref: string;
  sha: string | null;
  version: string | null;
  status: ReleaseStatus;
  notes: string | null;
  requestedById: string;
  approvedById: string | null;
  approvedAt: string | null;
  rejectedReason: string | null;
  runUrl: string | null;
  healthStatus: string | null;
  healthDetail: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  project: { id: string; key: string; name: string };
  environment: { id: string; name: string; kind: EnvironmentKind };
  requestedBy: UserRef | null;
  approvedBy: UserRef | null;
}

export interface EnvironmentBoardItem {
  id: string;
  projectId: string;
  kind: EnvironmentKind;
  name: string;
  url: string | null;
  branch: string | null;
  requiresApproval: boolean;
  approvalRequired: boolean;
  healthUrl: string | null;
  serverId: string | null;
  project: { id: string; key: string; name: string; deployWorkflow: string | null };
  server: { id: string; name: string } | null;
  _count: { variables: number };
  current: ReleaseItem | null;
  active: ReleaseItem | null;
}

export interface NodeMetrics {
  up: number | null;
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  netIn: number | null;
  netOut: number | null;
  uptime: number | null;
  load1: number | null;
}

export interface ServerItem {
  id: string;
  name: string;
  host: string;
  sshUser: string | null;
  sshPort: number;
  hostKeySha256: string | null;
  nodeExporterTarget: string | null;
  cadvisorTarget: string | null;
  environment: string | null;
  tags: string[];
  status: string;
  lastSeenAt: string | null;
  apps: { projectId: string; containerName: string | null; project: { id: string; key: string; name: string } }[];
  metrics: NodeMetrics | null;
}

export interface MonitorItem {
  id: string;
  name: string;
  url: string;
  method: string;
  expectedStatus: number;
  intervalSec: number;
  timeoutMs: number;
  enabled: boolean;
  status: string;
  lastCheckedAt: string | null;
  lastChangeAt: string | null;
  uptime24h: number | null;
  avgLatencyMs: number | null;
  projectId: string | null;
  serverId: string | null;
}

export interface AlertRuleItem {
  id: string;
  name: string;
  kind: "monitor_down" | "prometheus";
  query: string | null;
  comparator: string;
  threshold: number | null;
  forMinutes: number;
  severity: "info" | "warning" | "critical";
  monitorId: string | null;
  enabled: boolean;
  pendingSince: string | null;
  lastValue: number | null;
  lastEvaluatedAt: string | null;
}

export interface AlertItem {
  id: string;
  ruleId: string | null;
  title: string;
  severity: string;
  status: "firing" | "resolved";
  value: number | null;
  startedAt: string;
  resolvedAt: string | null;
}

export interface VulnerabilityItem {
  id: string;
  fingerprint: string;
  category: "SECURITY" | "SECRET" | "DEPENDENCY" | "LICENSE";
  severity: Severity;
  tool: string;
  ruleId: string | null;
  title: string;
  file: string | null;
  status: "OPEN" | "FIXED" | "IGNORED";
  firstSeenAt: string;
  lastSeenAt: string;
  fixedAt: string | null;
  ignoreReason: string | null;
  repository: { id: string; fullName: string; htmlUrl: string; defaultBranch: string };
}

export interface SecurityPolicy {
  blockSeverity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  blockCategories: string[];
  blockOnAnySecret: boolean;
  minQualityScore: number;
}

export interface TeamItem {
  id: string;
  name: string;
  description: string | null;
  members: { teamId: string; userId: string; isLead: boolean; user: UserRef & { role: Role; active: boolean } }[];
  projects: { id: string; key: string; name: string }[];
}
