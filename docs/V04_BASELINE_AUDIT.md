# VANTA v0.4 Baseline Audit

Date: 2026-12-29
Repository: `/home/antigravity/epejuwon-sketch/Vanta`
Branch: `main`
Baseline commit: `ee90525` (`VANTA v0.3: versioned AES keyring, key rotation, Gemini upgrades, read-only OAuth lifecycle, health probes, and CARAVAN connector`)

## 1. Baseline Check Results (Verified Directly)

- **Git working tree:** Clean at `ee90525`.
- **History:** `ee90525` (v0.3) ← `df5c611` (v0.2) ← `6ed594d` (v0.1 security) ← `72e3ed0` (v0.1 initial) ← `dcaabc5`.
- **TypeScript typecheck (`npm run typecheck`):** Passed (0 errors across client and server tsconfigs).
- **Production build (`npm run build`):** Passed (Vite client `311.66 kB` / gzip `88.55 kB`; server `tsc` compiled cleanly).
- **Dependency audit (`npm audit`):** `0 vulnerabilities` (`@hono/node-server@2.2.0`, `zod@4.6.7`, `pg@8.23.1`).
- **Automated tests at v0.3 exit:** `44/44` passing including real `postgres:16-alpine` Docker parity tests.
- **CI configuration (`.github/workflows/`):** **Missing.** No automated CI pipeline exists in the repository.

## 2. Verified Working Components (Preserved)

- Owner auth (`scrypt` hashing, SHA-256 hashed DB sessions, lockout, RBAC, adult-authorizer gating).
- CSRF origin checks, security headers, rate limiting (with safe proxy trust flag).
- Independent `PolicyEngine` executing outside AI models, fail-closed unknown-action denials, persistent global kill switch across instances.
- `AutonomyEngine` with 5 operational modes, durable PostgreSQL `FOR UPDATE SKIP LOCKED` leasing, fencing tokens, heartbeats, dead-lettering, and startup recovery.
- 8 specialist agents with isolated permission matrices and internal read-only DB/repo execution.
- Multi-version AES-256-GCM `Keyring` (`v2` envelopes with GCM AAD key-ID binding, legacy `v1` compatibility, advisory-locked rotation, round-trip verification, safe retirement checks).
- `OAuthLifecycleService` with official endpoints, read-only scopes, PKCE S256 (Google), SHA-256 single-use `oauth_states`, refresh, revocation, and local wipe.
- `IntegrationHealthProbeRunner` with `vanta:health_probes` advisory lock, exponential backoff, `Retry-After`, alert notifications, and prompt-injection redaction.
- `CaravanReadOnlyConnector` enforcing `GET`-only, `writeForbidden()`, HTTPS in prod, path-traversal blocking, `256 KiB` cap, deep JSON prompt-injection detection, and secret redaction.
- 4-category memory system with FTS5 (SQLite) / GIN FTS (PostgreSQL) and secret blocking.
- CARAVAN pre-launch workspace & ₦100,000 marketing budget proposal (billing disabled, unavailable analytics honestly labelled).

## 3. Architectural Weaknesses & Security Concerns Found

1. **AI provider readiness conflated `configured` with `operational`:** In `src/server/ai/router.ts`, `listProviderStatuses()` returned `capabilityStatus: 'operational'` merely because an API key env var was non-empty. Fixed in v0.4 by separating `configured`, `connected`, `healthy`, and `verified`.
2. **Default Gemini model mismatch:** `src/server/config.ts` defaulted to `gemini-2.0-flash`, while `.env.example` referenced `gemini-2.5-flash`. Aligned to `gemini-2.5-flash` while retaining allowlist support for both.
3. **No durable Gemini live-verification workflow:** `GeminiProvider.healthCheck()` existed but was not wired into `AIRouter`, persistent verification records, or API/UI diagnostics.
4. **Incomplete PostgreSQL schema compatibility check & DB diagnostics:** `REQUIRED_TABLES` in `src/server/db/pgMigrations.ts` omitted `oauth_states` and `health_probe_history`. `/api/v1/health` lacked query latency, migration status/drift reporting, and backup/recovery readiness state.
5. **Uncertain external side effect retry gap in `AutonomyEngine.executeClaimedTask`:** While `recoverExpiredLeases()` blocked auto-retry for `external_effect_state IN ('in_flight', 'unknown')`, an error caught inside `executeClaimedTask()` could still re-queue the task for retry without checking `external_effect_state`.
6. **Kill-switch agent status overwrite:** If `KillSwitchError` fired mid-step in `executeClaimedTask()`, the failure handler reset `agents.status = 'idle'`, overriding the `'paused'` state set by `activateKillSwitch()`.
7. **Denied-action defense-in-depth:** `executeClaimedTask()` evaluated `PolicyEngine`, but did not explicitly check `agents.denied_actions_json` as an extra safeguard against agent/action mismatch.
8. **Missing observability metadata & UI filters:** `IntegrationsPage.tsx` lacked filters (`healthy`, `unhealthy`, `awaiting_configuration`, `awaiting_authorisation`, `disabled`, `unverified`), last probe latency, failure category, permission level, next recommended action, and a diagnostics detail view.
9. **Missing CARAVAN schema-validated read-only intelligence layer:** Only the generic HTTP wrapper existed; no Zod-validated provenance-tracked intelligence fetcher existed (still must NOT invent undocumented CARAVAN endpoints).
10. **No CI workflow:** `.github/workflows/` is absent.

## 4. Missing Credentials & External Infrastructure (Checked Safely — Values Never Printed)

All of the following environment variables are **UNSET** in this environment:

- AI Providers: `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`
- Hosted Database: `DATABASE_URL`, `SUPABASE_URL`
- Keyring: `VANTA_KEYRING_JSON`, `VANTA_MASTER_KEY`
- OAuth Clients: `GOOGLE_OAUTH_CLIENT_ID`, `META_APP_ID`, `GITHUB_OAUTH_CLIENT_ID`
- CARAVAN Backend: `CARAVAN_API_BASE_URL`, `CARAVAN_API_TOKEN`
- External Infra: No hosted PostgreSQL/Supabase project, no persistent scheduler, no isolated headless browser worker, no attached CARAVAN repository or OpenAPI specification.

## 5. Mock-Tested vs Live-Tested Features

- **Verified locally (real runtime):** Auth, RBAC, policy engine, kill switch, SQLite adapter, real Docker `postgres:16-alpine` adapter, advisory-locked migrations, RLS enablement, durable task leasing/fencing/recovery, keyring rotation, OAuth state replay protection, local repo inspection.
- **Mock-tested only:** Gemini/OpenAI/Anthropic HTTP adapters, OAuth token exchange/refresh/revocation, external GitHub/Cloudflare health probes, CARAVAN connector HTTP responses.
- **Live-tested externally:** None (no authorised external credentials or CARAVAN API exist in this environment).
