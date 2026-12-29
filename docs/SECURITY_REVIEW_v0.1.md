# VANTA v0.1 — Security Remediation & Architecture Verification

**Baseline Commit:** `72e3ed0` (`main`)  
**Verification Date:** 2026-12-29

---

## 1. Dependency Remediation Summary

| Package | Before | After | Advisories Resolved | Compatibility Notes |
|---|---|---|---|---|
| `@hono/node-server` | `1.19.9` | `2.2.0` | `GHSA-wc8c-qw6v-h7f6` (High, CWE-863), `GHSA-92pp-h63x-v22m` (Moderate, CWE-22), `GHSA-frvp-7c67-39w9` (Moderate, CWE-22), `GHSA-jpvv-r467-5p4w` (Moderate, CWE-436), `GHSA-rmxm-3fg6-px4f` (Moderate) | Peer dependency `"hono": "^4 \|\| ^5.0.0-0"` satisfied by `hono@4.13.28`. `serve` and `serveStatic` verified by build & typecheck. |
| `zod` | `3.25.76` | `4.6.7` | `GHSA-mrhx-c7xc-m3w5` (High, CWE-770: memory exhaustion on oversized constrained collections) | SemVer major upgrade. All schemas in `src/shared/schemas.ts` and `src/server/ai/providerTypes.ts` pass strict `tsc` and all 27 automated tests. |

Result: `npm audit` and `npm audit --omit=dev` both report **0 vulnerabilities**.

---

## 2. Security Vulnerabilities Found & Remediated

| ID | Severity | Affected Files | Finding | Fix Applied | Regression Test |
|---|---|---|---|---|---|
| S1 | **Critical** | `src/server/policy/policyEngine.ts` | Fail-open default allowed unrecognized `actionType` values (e.g. `shell.exec`) when `requiredPermissions` was empty. | Added explicit `ALLOWED_AUTONOMOUS_INTERNAL_ACTIONS` allowlist; unknown actions fail closed (`POL-UNKNOWN-ACTION-DENY`). | `blocks unknown actionType with empty requiredPermissions` |
| S2 | **Critical** | `src/server/engine/autonomyEngine.ts` | Top-level-only policy evaluation + `executeTaskNow` checked only `!allowed` and ignored `requiresApproval`, enabling step-level approval bypass if a model hid a sensitive step under a benign top-level action. | Evaluate policy across **every planned step** at `submitCommand()` (strictest wins) and fail closed on `!allowed \|\| requiresApproval` at execution time. | `prevents step-level approval bypass when top-level action is benign` |
| S3 | **High** | `src/server/engine/autonomyEngine.ts` | Task claim ran `UPDATE tasks SET status = 'running' WHERE id = ?` without `AND status = 'queued'`, risking duplicate concurrent execution. | Atomic conditional claim (`WHERE id = ? AND status = 'queued'`) verifying `changes === 1`. | `prevents duplicate concurrent task execution via atomic queued->running claim` |
| S4 | **High** | `src/server/engine/autonomyEngine.ts` | `decideApproval()` checked `status === 'pending'` outside the transaction, did not re-check budget headroom on approval (multi-proposal overshoot), used `OR category = ?` (risking multi-row updates), and allowed approving during an active kill switch. | Moved `pending` check, conditional `UPDATE ... AND status = 'pending'`, and budget headroom re-check inside `BEGIN IMMEDIATE` transaction; targeted exact `line_item_id` when present; blocked `approved` decisions while kill switch is active (`rejected` remains allowed). | `prevents double-budget overshoot`, `blocks approval decisions and budget limit changes while kill switch is active` |
| S5 | **High** | `src/server/auth/authService.ts` | `registerInitialOwner()` checked `userCount() === 0` outside a transaction (first-owner race condition). | Wrapped check + owner creation in `BEGIN IMMEDIATE` transaction. | Baseline auth tests pass |
| S6 | **Medium** | `src/server/auth/authService.ts` | Unknown email skipped `scrypt` verification, creating a timing side-channel for email enumeration. | Added dummy `scrypt` verification using module-level `DUMMY_PASSWORD_HASH`. | Baseline auth tests pass |
| S7 | **Medium** | `src/server/auth/middleware.ts`, `src/server/config.ts` | `rateLimitMiddleware()` trusted spoofable `X-Forwarded-For` unconditionally and held an unbounded in-memory `Map` (DoS risk). | Added `TRUST_PROXY=true` gating and periodic expiry pruning with a 10,000-bucket hard cap. | Baseline + CSRF/auth tests pass |
| S8 | **Medium** | `src/server/crypto.ts`, `src/server/logger.ts`, `src/server/audit.ts` | String-level regex redaction on JSON strings risked malformed JSON on quoted secrets and missed unprefixed sensitive field names (`apiKey`, `authorization`, `refresh_token`, etc.). | Added recursive JSON-safe `redactObject()` combining sensitive key-name redaction and value-pattern redaction before serialization; added `Bearer` header pattern. | `redacts sensitive field names recursively and safely handles quotes in log values` |
| S9 | **Medium** | `src/shared/schemas.ts`, `src/server/app.ts` | `POST /memory/documents` lacked Zod validation; `sourceUrl` accepted `javascript:` / `data:` URLs; `ConnectIntegrationSchema` did not reject `__proto__`/`constructor`/`prototype` keys; prospect opt-out lacked 404 check. | Added `HttpUrlSchema` (`http:`/`https:` only), `IngestDocumentSchema` (max 50 KB), `finite()` number checks, forbidden-key check, and `changes === 0` → `404` on opt-out. | `rejects javascript: URLs, prototype-pollution keys, and missing prospect opt-out returns 404` |
| S10 | **Medium** | `src/server/ai/router.ts`, `src/server/ai/providers/*.ts` | `dailyAiCostCapUsd` setting was never enforced before calling external paid providers; provider `fetch()` lacked `redirect: 'error'`, HTTP error classification, and response size cap. | Enforced daily spend check before calling paid providers; added `redirect: 'error'`, safe status classification (401/403/429/5xx without echoing raw bodies), and 64 KiB `rawText` cap. | `enforces dailyAiCostCapUsd`, `verifies Gemini, OpenAI, and Anthropic adapters` |
| S11 | **Low/Med** | `src/server/config.ts` | `loadMasterKey()` silently fell back to an ephemeral local key even when `NODE_ENV=production`. | Fails closed in production if `VANTA_MASTER_KEY` is missing (unless `VANTA_ALLOW_EPHEMERAL_KEY=true`). | Typecheck & build pass |
| S12 | **Low** | `src/server/engine/autonomyEngine.ts` | Retryability relied on string matching (`msg.includes('policy')`). | Introduced typed `PolicyBlockError` and `KillSwitchError`. | Regression tests pass |

---

## 3. Production Architecture Review (Honest Readiness Gaps)

VANTA v0.1 is **suitable for local/single-instance development and verification — NOT yet production-ready for multi-instance or unattended 24/7 autonomous operation.**

| Area | Current State | Production Requirement / Risk |
|---|---|---|
| **SQLite vs PostgreSQL** | Runtime uses local WAL-mode SQLite (`node:sqlite`, experimental in Node 22). PostgreSQL/Supabase migration SQL exists at `db/migrations/postgres/0001_initial_schema.sql`, not yet wired at runtime. | SQLite cannot provide multi-instance consistency, horizontal scaling, or HA failover. Implement a `pg` runtime adapter before multi-instance production deployment. |
| **Background Worker Durability** | In-process `setInterval` loop inside the Node server. | Tasks in memory or interrupted mid-step are not recovered automatically across crashes/restarts. Running tasks stuck in `running` status after a hard crash need startup stale-lease recovery or a durable external queue (e.g., Trigger.dev / Inngest / Cloudflare Workflows / pg-boss). |
| **24/7 Continuous Execution** | Runs only while the Node process stays alive. | Requires persistent compute hosting or scheduled trigger infrastructure. |
| **Session Security** | SHA-256 hashed opaque tokens in DB, `HttpOnly`, `SameSite=Lax`, configurable `Secure`. | Add session rotation on privilege change, idle timeout, and `revokeAllSessions()` on password/role changes. |
| **Encryption Key Rotation** | AES-256-GCM ciphertext tagged `v1:...`. | Key rotation is not implemented yet. Add multi-key keyring support (`v1`, `v2` key IDs) + re-encryption command before production secrets rotate. |
| **Backup & Recovery** | Manual file copy for SQLite; no automated backup schedule. | Configure automated PITR/backups once migrated to PostgreSQL/Supabase; add startup schema check. |
| **Integration Token Lifecycle** | Encrypted storage + manual `markExpired` / `disconnect`. | OAuth authorization code flow, automatic token refresh, and live health-probe workers are not yet implemented. |
| **Observability** | Structured JSON logs with secret redaction + DB audit table. | Add OpenTelemetry / external error monitoring, uptime alerting, and immutable off-host audit log export. |
| **CSP Header** | Includes `'unsafe-inline'` for `script-src`/`style-src`. | Tighten CSP using nonces or hash-based policy for production hardening. |
