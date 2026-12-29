# Staging Activation Runbook (Manual Operator Steps)

Last updated: 2026-12-29

Because VANTA never purchases infrastructure, pushes commits, or touches external accounts without explicit human authorisation, follow these exact steps when activating your isolated staging environment.

## Step 1 — Activate GitHub Actions CI

1. Review local commits (`git log origin/main..HEAD --oneline`).
2. When approved, push `main`: `git push origin main`.
3. Open **GitHub → Actions** on `epejuwon-sketch/Vanta` and manually inspect both:
   - `VANTA CI` (confirm `postgres:16-alpine` service, `typecheck`, `npm test`, `build`, and `npm audit` all pass green).
   - `VANTA Secret Scan` (confirm zero forbidden files or secret patterns).
4. Optional dashboard feed: create a fine-grained read-only GitHub token with **`actions:read`** and set `GITHUB_REPO=epejuwon-sketch/Vanta` and `GITHUB_CI_READ_TOKEN`.

## Step 2 — Provision Isolated Staging PostgreSQL (Authorised Adult Account Required)

1. Create a **staging-only** PostgreSQL 16 (or Supabase) project with TLS enabled.
2. Enable automated daily snapshots + PITR.
3. Configure staging env vars in your secret manager (never commit to Git):
   - `VANTA_ENV=staging`
   - `DB_DIALECT=postgres`
   - `DATABASE_URL=<staging-postgres-url>`
   - `PG_SSL=true`
   - `PG_SSL_REJECT_UNAUTHORIZED=true`
   - `VANTA_PROD_HOST_DENYLIST=<comma-separated-prod-hosts>`
   - `VANTA_KEYRING_JSON={"k1":"<64-hex-staging-key>"}`
   - `VANTA_ACTIVE_KEY_ID=k1`
   - `VANTA_COOKIE_SECURE=true`
   - `VANTA_ALLOWED_ORIGINS=https://<your-staging-domain>`
   - `VANTA_BACKUP_PROVIDER=<provider>`
   - `VANTA_BACKUP_SCHEDULE=<schedule>`

## Step 3 — Run Preflight & Restore Drill

1. Run **`npm run staging:check`** and verify zero `SECURITY_BLOCKED` / `INVALID_CONFIGURATION` entries.
2. Perform a staging backup restore into a fresh temporary DB, confirm keyring decrypts restored records, and set `VANTA_LAST_RESTORE_DRILL_AT=<ISO-timestamp>`.

## Step 4 — Run Read-Only Live Smoke Tests

1. Set staging `GEMINI_API_KEY` (and `GEMINI_MODEL=gemini-2.5-flash`) → run **`npm run smoke:gemini`** → expect `LIVE VERIFIED`.
2. Attach the CARAVAN API specification, set `CARAVAN_API_BASE_URL`, `CARAVAN_API_TOKEN`, `CARAVAN_HEALTH_PATH`, and `CARAVAN_OPPORTUNITIES_PATH` → run **`npm run smoke:caravan`** → expect `LIVE VERIFIED`.
3. Open **Integrations & Readiness** in the VANTA UI and confirm dashboard badges match real evidence.
