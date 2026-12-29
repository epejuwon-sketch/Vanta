# VANTA v0.6 Baseline Audit

Date: 2026-12-29
Repository: `/home/antigravity/epejuwon-sketch/Vanta`
Branch: `main` (ahead 6 from `origin/main`)
Starting commit: `352745e` (`VANTA v0.5: CI pipeline, staging readiness, and live integration verification`)
Remote `origin`: `https://github.com/epejuwon-sketch/Vanta.git` (`main` currently at `dcaabc5`)

## Directly Verified Environment Evidence

- **Working tree:** Clean at `352745e`.
- **GitHub Actions remote status (read-only `gh` query):** Zero workflow runs exist on GitHub because local commits `72e3ed0`–`352745e` have **not** been pushed (`origin/main` is still `dcaabc5`).
- **GitHub account repos (`gh repo list epejuwon-sketch`):** Only `epejuwon-sketch/Vanta` exists (public). **No CARAVAN repository exists** on the connected account.
- **Environment variable presence (names only — never values):**
  - All 16 checked staging/external vars (`VANTA_ENV`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DATABASE_URL`, `SUPABASE_URL`, `CARAVAN_API_BASE_URL`, `CARAVAN_API_TOKEN`, `CARAVAN_HEALTH_PATH`, `CARAVAN_OPPORTUNITIES_PATH`, `VANTA_KEYRING_JSON`, `VANTA_MASTER_KEY`, `GITHUB_REPO`, `GITHUB_CI_READ_TOKEN`, `VANTA_BACKUP_PROVIDER`, `VANTA_BACKUP_SCHEDULE`) are **`UNSET`**.
- **Smoke CLIs executed directly:**
  - `npm run smoke:gemini` → exit `2`: `BLOCKED — GEMINI_API_KEY not configured`
  - `npm run smoke:caravan` → exit `2`: `BLOCKED — CARAVAN_API_BASE_URL and/or CARAVAN_API_TOKEN not configured`
- **Workflow YAML validity:** Both `.github/workflows/ci.yml` and `.github/workflows/secret-scan.yml` validated with Ruby `YAML.load_file` (`YAML_VALID`).
- **Key gap fixed in v0.6:** Both workflows used floating `@v4` tags — now pinned to verified full 40-char commit SHAs resolved directly from GitHub API; no explicit `npm run staging:check` CLI existed; backup metadata env vars previously allowed `stagingReady: true` without restore-drill evidence (`VANTA_LAST_RESTORE_DRILL_AT`).
