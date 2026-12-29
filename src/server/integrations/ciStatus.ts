import { redactSecrets } from '../crypto.js';

export interface CiWorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  branch: string;
  url: string;
  updatedAt: string;
}

export interface CiStatusSummary {
  status: 'awaiting_configuration' | 'ok' | 'error';
  repository: string | null;
  buildVerificationStatus: 'awaiting_configuration' | 'passing' | 'failing' | 'in_progress' | 'unknown';
  latestRun: CiWorkflowRun | null;
  lastSuccessfulRun: CiWorkflowRun | null;
  lastFailedRun: CiWorkflowRun | null;
  checkedAt: string;
  note: string;
}

const REPO_PATTERN = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;

/**
 * Fetches real GitHub Actions CI run status when authorised read-only credentials exist.
 * NEVER fabricates CI results — returns `awaiting_configuration` when unconfigured.
 */
export async function fetchCiStatus(options: {
  githubRepo: string | null;
  githubToken: string | null;
  timeoutMs?: number;
}): Promise<CiStatusSummary> {
  const checkedAt = new Date().toISOString();
  const repo = options.githubRepo?.trim() || null;
  const token = options.githubToken?.trim() || null;

  if (!repo || !token) {
    return {
      status: 'awaiting_configuration',
      repository: repo,
      buildVerificationStatus: 'awaiting_configuration',
      latestRun: null,
      lastSuccessfulRun: null,
      lastFailedRun: null,
      checkedAt,
      note: 'AWAITING_CONFIGURATION — Set GITHUB_REPO (owner/repo) and a read-only GitHub token (actions:read) to display real CI run status.',
    };
  }

  if (!REPO_PATTERN.test(repo)) {
    return {
      status: 'error',
      repository: null,
      buildVerificationStatus: 'unknown',
      latestRun: null,
      lastSuccessfulRun: null,
      lastFailedRun: null,
      checkedAt,
      note: 'Invalid GITHUB_REPO format. Expected owner/repo.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 6_000);
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/runs?per_page=10`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'VANTA-OS-CI-Status',
      },
      redirect: 'error',
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        status: 'error',
        repository: repo,
        buildVerificationStatus: 'unknown',
        latestRun: null,
        lastSuccessfulRun: null,
        lastFailedRun: null,
        checkedAt,
        note: `GitHub Actions API returned HTTP ${res.status}. Check token scope (actions:read).`,
      };
    }

    const data = (await res.json()) as {
      workflow_runs?: Array<{
        id?: number;
        name?: string;
        status?: string;
        conclusion?: string | null;
        head_branch?: string;
        html_url?: string;
        updated_at?: string;
      }>;
    };

    const runs: CiWorkflowRun[] = (data.workflow_runs ?? [])
      .filter((r) => typeof r.id === 'number' && typeof r.html_url === 'string')
      .map((r) => ({
        id: r.id!,
        name: String(r.name ?? 'CI'),
        status: String(r.status ?? 'unknown'),
        conclusion: r.conclusion ?? null,
        branch: String(r.head_branch ?? ''),
        url: r.html_url!,
        updatedAt: String(r.updated_at ?? checkedAt),
      }));

    const latestRun = runs[0] ?? null;
    const lastSuccessfulRun = runs.find((r) => r.conclusion === 'success') ?? null;
    const lastFailedRun = runs.find((r) => r.conclusion === 'failure' || r.conclusion === 'timed_out') ?? null;

    const buildVerificationStatus: CiStatusSummary['buildVerificationStatus'] = !latestRun
      ? 'unknown'
      : latestRun.status !== 'completed'
        ? 'in_progress'
        : latestRun.conclusion === 'success'
          ? 'passing'
          : latestRun.conclusion === 'failure' || latestRun.conclusion === 'timed_out'
            ? 'failing'
            : 'unknown';

    return {
      status: 'ok',
      repository: repo,
      buildVerificationStatus,
      latestRun,
      lastSuccessfulRun,
      lastFailedRun,
      checkedAt,
      note: latestRun
        ? `Retrieved ${runs.length} workflow run(s) from GitHub Actions API.`
        : 'Connected to GitHub Actions API, but no workflow runs found yet.',
    };
  } catch (err) {
    return {
      status: 'error',
      repository: repo,
      buildVerificationStatus: 'unknown',
      latestRun: null,
      lastSuccessfulRun: null,
      lastFailedRun: null,
      checkedAt,
      note: redactSecrets((err as Error).name === 'AbortError' ? 'GitHub Actions API timed out.' : 'Failed to reach GitHub Actions API.'),
    };
  } finally {
    clearTimeout(timer);
  }
}
