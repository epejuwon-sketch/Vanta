# CI Operations & Dependency Update Guide

Last updated: 2026-12-29

## Workflows

1. **`.github/workflows/ci.yml`**
   - Triggers: `push` to `main`, `pull_request` to `main`, `workflow_dispatch`.
   - Service: `postgres:16-alpine` with `pg_isready` health check.
   - Steps: `npm ci --ignore-scripts` → PG readiness probe → `npm run typecheck` → `npm test` (SQLite + real PostgreSQL 16) → `npm run build` → `npm audit --audit-level=moderate`.
   - Security posture: `permissions: { contents: read }`, `persist-credentials: false`, concurrency cancellation enabled, **no auto-deploy steps**, and `--ignore-scripts` blocks untrusted lifecycle scripts (`@esbuild/*` native binaries ship via `optionalDependencies`).
   - Action pinning note: Currently pinned to official major tags (`actions/checkout@v4`, `actions/setup-node@v4`). When pushing to GitHub, pin these to verified commit SHAs for maximum supply-chain hardening.

2. **`.github/workflows/secret-scan.yml`**
   - Zero third-party scanning actions — runs inline Node/Git checks directly with `contents: read`.
   - Fails if `.env`, `.env.local`, `.sqlite`, `.dev-master.key`, `.pem`, or `.key` files are tracked, or if high-confidence secret regex patterns appear in tracked source/docs.

## Dependency Update & Advisory Review Process

1. Run `npm audit --audit-level=moderate` locally (now fails non-zero in `npm run audit:deps`).
2. Never blindly run `npm audit fix --force`. Inspect each advisory, check breaking changes, and upgrade explicitly with pinned versions.
3. Run `npm run typecheck && npm test && npm run build` (including `VANTA_TEST_DATABASE_URL` against local `postgres:16-alpine`).
4. Review `git diff package.json package-lock.json` before committing.
5. Never enable automated bots that deploy or publish changes directly without human review.

## Enabling Real CI Status in the VANTA Dashboard

Create a fine-grained read-only GitHub token with **`actions:read`** on `epejuwon-sketch/Vanta`, then set:
- `GITHUB_REPO=epejuwon-sketch/Vanta`
- `GITHUB_CI_READ_TOKEN=<token>`

Until configured, VANTA honestly displays `AWAITING_CONFIGURATION`.
