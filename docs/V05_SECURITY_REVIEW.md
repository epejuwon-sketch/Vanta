# VANTA v0.5 Security Review

Last updated: 2026-12-29

## Controls Reviewed & Verified

1. **CI Supply-Chain Hardening:** `.github/workflows/ci.yml` and `secret-scan.yml` use `permissions: { contents: read }`, `persist-credentials: false`, concurrency cancellation, `npm ci --ignore-scripts`, zero auto-deploy steps, and strict `npm audit --audit-level=moderate` (`package.json` `audit:deps` no longer swallows errors with `|| true`).
2. **Staging / Production Isolation:** `loadConfig()` fails closed when `VANTA_ENV=staging` or `production` has ephemeral keys, SQLite, missing TLS, `PG_SSL_REJECT_UNAUTHORIZED=false`, insecure cookies, wildcard/non-HTTPS origins, or hosts matching `VANTA_PROD_HOST_DENYLIST`.
3. **Database TLS Enforcement:** `createDatabaseFromConfig()` rejects non-TLS remote PostgreSQL connections in `staging`/`production`.
4. **No Secret Leakage:** Verified zero secrets in API responses (`/diagnostics/readiness`, `/diagnostics/database`, `/diagnostics/ci`, `/integrations/:id/diagnostics`), startup readiness logs, audit records, or Git tracked files.
5. **Kill Switch & Autonomy Safety:** Global kill switch remains durable and active across instances; read-only diagnostics remain available during incident response while mutating actions return HTTP `409`; failed external side effects are never blindly retried; zero new permissions were granted.
6. **Honest CI & Live Provider Reporting:** `fetchCiStatus()` returns `awaiting_configuration` when unconfigured; smoke scripts exit `2` (`BLOCKED`) without credentials; `OverviewPage` no longer labels unverified external LLM keys as `operational`.

## Residual Risks

- GitHub Actions currently pin major tags (`@v4`) rather than immutable commit SHAs — pin SHAs when activating CI on GitHub.
- Real external services (Gemini, OAuth providers, hosted PostgreSQL/Supabase, CARAVAN API) remain unverified live pending authorised configuration.
- Hosted automated backups/PITR have not been provisioned or restore-drilled yet.
