# VANTA v0.4 Security & Autonomy Safety Review

Last updated: 2026-12-29

## 1. Full Autonomy Lifecycle Audit

Audited flow: **Objective → Plan → Delegate → Policy Check → Execute → Verify → Record → Report**

| Stage | Control Verified | Result |
|---|---|---|
| Objective | `inspectUntrustedText` runs before model planning in `submitCommand()`. | **Verified** |
| Plan | Structured JSON validated by `ExecutionPlanSchema`; top-level AND every step evaluated by `PolicyEngine` (strictest rule wins). | **Verified** |
| Delegate | `agents.denied_actions_json` now explicitly checked before step execution (`autonomyEngine.ts`). | **Hardened in v0.4** |
| Policy Check | `PolicyEngine` executes strictly outside AI models; unknown actions fail closed (`POL-UNKNOWN-ACTION-DENY`). | **Verified** |
| Kill Switch | Read directly from shared durable `kill_switch_state`; blocks `submitCommand`, `executeTaskNow`, `/ai/providers/:id/verify`, `/caravan/intelligence/fetch`, key rotation, and probes. Mid-step `KillSwitchError` now preserves `agents.status = 'paused'`. | **Hardened in v0.4** |
| Execute & Retries | `external_effect_state IN ('in_flight', 'unknown')` now blocks auto-retry in **both** `recoverExpiredLeases()` AND `executeClaimedTask()`. | **Hardened in v0.4** |
| Verify & Record | Fenced completion (`lease_token` + `fence_version`); durable `execution_logs`, `audit_events`, `provider_verifications`, `caravan_intelligence_snapshots`. | **Verified** |
| Duplicate Prevention | Unique `idempotency_key` constraint handles concurrent duplicate submissions safely; `outbound_idempotency` blocks duplicate external sends. | **Verified** |

## 2. Integration & Provider Security Controls

- **Truthful readiness:** Unverified API keys never show as `operational`.
- **No secret exposure:** Keyring metadata, database diagnostics, provider verifications, integration diagnostics, and CARAVAN snapshots never expose raw API keys, OAuth tokens, refresh tokens, or `DATABASE_URL`.
- **Prompt-injection containment:** Upstream errors in `healthProbe.ts` are redacted on detection; CARAVAN intelligence payloads are deep-scanned per JSON string field and flagged in provenance snapshots.
- **Unsafe redirect & schema protection:** `redirect: 'error'` enforced on Gemini, OAuth, health probes, and CARAVAN requests; Zod rejects malformed/unexpected CARAVAN responses.
- **Adult-authorizer boundaries:** `PROVIDER_REGISTRY` explicitly marks integrations requiring adult-owned billing, legal, or business accounts (`gmail`, `whatsapp`, `google_calendar`, `metricool`, `meta_ads`, `google_ads`, `cloudflare`, `supabase`, `vercel`).

## 3. Remaining Open Risks

- No automated CI pipeline (`.github/workflows/`) exists yet.
- Hosted PostgreSQL/Supabase PITR backups are not yet provisioned (must be verified independently with restore drills).
- Live external provider calls remain untested until real scoped credentials are configured.
- Isolated headless browser worker runtime is not yet implemented (`planned`).
