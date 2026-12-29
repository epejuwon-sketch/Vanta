# Integration Recovery Runbook

Last updated: 2026-12-29

## 1. AI Provider Failure (Gemini / OpenAI / Anthropic)

- **`auth` (HTTP 401/403):** Rotate the API key in the provider console, update server env, restart, and re-run `npm run smoke:gemini` (or `Verify Gemini` in UI). Never retry `401`/`403` automatically.
- **`rate_limit` (HTTP 429):** Respect provider quota / `Retry-After`. VANTA falls back cleanly to the next configured provider or deterministic Local Rule Planner.
- **`outage` / `timeout` (5xx / network):** Bounded single retry runs on metadata checks. If persistent, keep the deterministic planner active and inspect provider status pages.

## 2. Database Outage or Checksum Drift

- **Connection loss:** `GET /api/v1/health` returns HTTP `503`. Check host status, TLS cert expiry, and pool exhaustion (`pool.waiting`).
- **Migration checksum drift:** Startup halts safely. **Never** bypass checksum verification. Restore or reconcile the modified SQL file against `schema_migrations`.
- **Restore event:** Activate the global kill switch before restoring, verify `schemaCompatible: true` and keyring decryption on restored rows, inspect `expiredRunningTasks` and `blockedUnknownEffectTasks`, and reconcile manually before reactivating.

## 3. OAuth Token Expiry / Revocation

- If `healthProbe` returns HTTP `401`/`403`, VANTA marks the integration `expired`, raises an alert, and blocks agent credential access.
- Use `POST /api/v1/integrations/:id/oauth/refresh` (Google providers) or disconnect (`POST /api/v1/integrations/:id/revoke`) and re-authorise via `oauth/begin`.

## 4. CARAVAN Read-Only Connector Failures

- **`schema_error`:** CARAVAN response contract changed. Inspect `caravan_intelligence_snapshots` (no secrets stored) and update Zod schema only after reviewing the updated API contract.
- **`injection_flagged: true`:** Treat payload as untrusted. Inspect `injectionReasons` before feeding downstream; never convert flagged text into executable instructions.

## 5. Uncertain External Side Effects

- Any task whose `external_effect_state` is `'in_flight'` or `'unknown'` moves to **`blocked`** (`failure_class = 'unknown_external_effect'`) on error or lease expiry.
- **Never** blindly re-queue. Check the target system manually to confirm whether the action executed, then record the resolution in `audit_events`.
