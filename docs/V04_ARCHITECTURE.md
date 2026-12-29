# VANTA v0.4 Architecture — Live Operations Readiness & CARAVAN Intelligence

Last updated: 2026-12-29
Baseline: `ee90525` (v0.3)

## Objectives

VANTA v0.4 builds truthful operational readiness on top of v0.1–v0.3 without inventing external APIs, fabricating live connections, or bypassing independent security controls.

## New & Upgraded Subsystems

1. **Truthful Provider Registry (`src/server/integrations/providerRegistry.ts`)**
   - Declares `authMode`, required environment variable names (never values), `verifiedReadOnlyProbeAvailable`, `requiresAdultAccount`, `reconnectGuidance`, and truthful capability descriptions for all 12 integrations.
   - `checkProviderEnvPresence()` performs boolean existence checks only.

2. **AI Provider Readiness & Live Verification (`src/server/ai/router.ts`)**
   - Explicitly distinguishes **`configured`**, **`connected`**, **`healthy`**, and **`verified`**.
   - A configured API key is **never** reported as `operational` until a real authenticated check succeeds.
   - `verifyProviderLive()` implements safe live verification for Gemini (`metadata_health_check`: zero-cost `GET /v1beta/models/<model>` with `redirect: 'error'`, model allowlist check, timeout cap, and secret redaction; optional `minimal_prompt_probe` bounded to `32` output tokens and guarded by `dailyAiCostCapUsd`).
   - Persists verification evidence to `provider_verifications` and `audit_events`, and hydrates state on server startup (`src/server/index.ts`).
   - Aligned default Gemini model in `src/server/config.ts` to `gemini-2.5-flash`.

3. **Hosted Database Readiness Diagnostics (`src/server/db/diagnostics.ts`, `src/server/db/pgMigrations.ts`)**
   - Added `oauth_states`, `health_probe_history`, `provider_verifications`, and `caravan_intelligence_snapshots` to PostgreSQL `REQUIRED_TABLES`.
   - Added read-only `inspectPostgresMigrationStatus()` checking applied vs expected migrations, pending IDs, SHA-256 checksum drift, missing tables, and missing leasing columns.
   - `collectDatabaseDiagnostics()` reports engine, latency, pool stats, migration status, backup configuration posture (`configured: false` unless explicitly declared), and lease recovery metrics — without exposing `DATABASE_URL` or credentials.
   - Enriched `GET /api/v1/health` with query `latencyMs` and added authenticated `GET /api/v1/diagnostics/database`.

4. **CARAVAN Read-Only Intelligence Layer (`src/server/integrations/caravanIntelligence.ts`)**
   - Wraps `CaravanReadOnlyConnector` with strict Zod schemas for `opportunities`, `health`, and `metrics`.
   - Missing optional fields remain `null` (never fabricated).
   - **Does not invent CARAVAN API paths:** paths must be supplied explicitly via `CARAVAN_HEALTH_PATH`, `CARAVAN_OPPORTUNITIES_PATH`, and `CARAVAN_METRICS_PATH`.
   - Persists provenance records (origin, path, timestamp, HTTP status, schema validity, prompt-injection flags/reasons, sanitized payload) in `caravan_intelligence_snapshots`.

5. **Integration Observability UI & API (`src/client/pages/IntegrationsPage.tsx`, `src/server/integrations/vault.ts`)**
   - Added `POST /api/v1/integrations/:id/toggle` (operator disable/enable; health probes skip disabled rows).
   - Added `GET /api/v1/integrations/:id/diagnostics` (secret-free metadata, env presence, probe history, audit trail).
   - Added filter chips: `All`, `Healthy`, `Unhealthy`, `Awaiting configuration`, `Awaiting authorisation`, `Disabled`, `Unverified`.
   - Added AI Provider Readiness panel (with `Verify Gemini` action) and Database Diagnostics summary panel.

6. **Autonomy Safety Hardening (`src/server/engine/autonomyEngine.ts`)**
   - Enforces `agents.denied_actions_json` before step execution as defense-in-depth alongside `PolicyEngine`.
   - Blocks automatic retries in `executeClaimedTask()` whenever `external_effect_state` is `'in_flight'` or `'unknown'`.
   - Preserves `agents.status = 'paused'` if `KillSwitchError` fires mid-step (previously reset to `'idle'`).

## Additive Migrations

- PostgreSQL: `db/migrations/postgres/0004_v04_readiness_observability.sql` (adds `integrations.{last_verified_at,last_failure_category,disabled}`, creates RLS-protected `provider_verifications` and `caravan_intelligence_snapshots`).
- SQLite: `0005_v04_readiness_observability` in `src/server/db/migrations.ts`.
