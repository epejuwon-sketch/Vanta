# VANTA v0.6 Security Review

Last updated: 2026-12-29

## Findings & Verification

1. **GitHub Actions Supply-Chain Hardening (Resolved):** Both `.github/workflows/ci.yml` and `secret-scan.yml` now pin third-party actions to verified 40-char commit SHAs resolved directly via GitHub API (`actions/checkout` → `11d5960a326750d5838078e36cf38b85af677262`, `actions/setup-node` → `49933ea5288caeca8642d1e84afbd3f7d6820020`). Permissions stay `contents: read`, `persist-credentials: false`, and `--ignore-scripts` remains enforced.
2. **Backup Readiness False-Positive Guard (Resolved):** Backup configuration env vars alone no longer satisfy `stagingReady`. `VANTA_LAST_RESTORE_DRILL_AT` must be explicitly recorded after a real restore drill before `database_backup` transitions from `configured_unverified` to `verified`.
3. **Staging Preflight Secret Safety (Verified):** `npm run staging:check` inspects env var validity and keyring round-trip without printing raw key bytes, URLs with passwords, or tokens.
4. **Dashboard Indicator Honesty (Verified):** `StatusBadge.tsx`, `OverviewPage.tsx`, and `IntegrationsPage.tsx` never display emerald green success badges for unverified, unconfigured, or mocked services.
5. **Autonomy & Kill Switch Controls (Verified):** E2E regression tests confirmed prompt guard, fail-closed policy denials, duplicate suppression, provider outage fallback, worker restart lease recovery, uncertain external side-effect blocking, kill-switch halt, and database outage detection.
6. **Zero Push / Zero External Mutation (Verified):** No commits were pushed, no infrastructure was purchased or modified, no external messages were sent, and zero secrets exist in tracked files.
