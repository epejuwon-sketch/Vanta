# Integration Security Model (v0.3)

Last updated: 2026-12-29

This document summarizes the security controls protecting external integrations, OAuth flows, stored credentials, health probes, and the CARAVAN connector in VANTA v0.3.

## 1. Cross-Agent Credential Isolation

- Agents never read `integrations.encrypted_credentials` or raw encryption keys.
- `IntegrationsVault.decryptForAuthorizedAgent(id, agentId, action)` checks:
  1. Stored credential exists and `auth_status !== 'expired'`.
  2. `token_expires_at` has not passed (if passed, marks integration `expired` and denies access).
  3. An explicit row exists in `integration_permissions` for `(integration_id, agent_id)`.
  4. The requested `action` is explicitly listed in `allowed_actions_json`.
- Denied accesses are logged to `audit_events` with `outcome: 'denied'`.
- `decryptForSystemLifecycle(id)` is reserved strictly for internal server lifecycle operations (token refresh, revocation, read-only health probes).

## 2. Read-Only Enforcement (v0.3)

- `IntegrationsVault.storeCredentials` strips any permission matching `/write|send|publish|delete|admin|spend|transfer/i`.
- `OAUTH_PROVIDER_SPECS` requests only read-only scopes:
  - `gmail`: `https://www.googleapis.com/auth/gmail.readonly`
  - `google_calendar`: `https://www.googleapis.com/auth/calendar.readonly`
  - `google_ads`: `https://www.googleapis.com/auth/adwords` *(Google Ads has a single OAuth scope; VANTA enforces read-only operations in application code)*
  - `meta_ads`: `ads_read`
  - `github`: `read:user`
- `CaravanReadOnlyConnector` allows only `GET` requests and unconditionally throws from `writeForbidden()` and any non-`GET` method.

## 3. OAuth 2.0 Lifecycle Protections

- **PKCE (S256):** Enabled for Google OAuth providers (`gmail`, `google_calendar`, `google_ads`).
- **State Hashing & Single-Use Binding:**
  - Random 32-byte `state` tokens are stored only as SHA-256 hashes in `oauth_states`.
  - Each row binds `integration_id`, `user_id`, `redirect_uri`, `requested_scopes`, and a 10-minute `expires_at`.
  - Callback handling executes inside a database transaction and atomically marks `used_at = now WHERE state_hash = ? AND used_at IS NULL`, blocking replay, cross-user, cross-integration, and expired callbacks.
- **Redirect URI Validation:** Requires `https://` (allowing `localhost` / `127.0.0.1` for local dev).
- **Token Exchange & Redirect Safety:** All upstream token requests set `redirect: 'error'`.
- **Revocation & Disconnect:** Calls official provider revocation endpoint where available (`oauth2.googleapis.com/revoke`) and **always** wipes local ciphertext, `key_version`, `token_expires_at`, and `granted_permissions_json` even if remote revocation fails.
- **PKCE Verifier Note:** `oauth_states.code_verifier` is stored briefly (10-minute TTL, single-use) in `oauth_states`, which is protected by default-deny RLS on PostgreSQL.

## 4. Untrusted Upstream Response & Prompt-Injection Protection

- External HTTP responses and error messages are treated as untrusted input.
- `IntegrationHealthProbeRunner` runs `inspectUntrustedText` on provider error text; when flagged, the error message is replaced with `[REDACTED_UNTRUSTED_PROVIDER_ERROR: <reasons>]` before saving to `integrations.last_error` or `health_probe_history`.
- `CaravanReadOnlyConnector` enforces a `256 KiB` body cap, parses JSON first, recursively inspects and sanitizes every string field via `inspectUntrustedText` (skipping `__proto__`, `constructor`, `prototype`), and passes the result through `redactObject` to mask accidental secret keys.
- Health probe outcomes never alter `agent_permissions` or `integration_permissions`.

## 5. Health Probe Abuse & Outage Controls

- Protected by distributed advisory lock `vanta:health_probes` to prevent multi-instance stampedes.
- Exponential backoff (base 60s, capped at 6h) prevents repeatedly polling failing providers.
- Honors numeric HTTP `Retry-After` headers (bounded 0–3600s).
- Blocked with HTTP `409` while the global kill switch is active.

## 6. Database-Level Protection (PostgreSQL / Supabase)

- `oauth_states` and `health_probe_history` both enable PostgreSQL Row Level Security (`ENABLE ROW LEVEL SECURITY`) with default-deny posture (no permissive `TO authenticated` blanket policies).
- Server-side VANTA accesses PostgreSQL over its privileged backend connection pool; database credentials and encryption keys are never sent to the browser.

## 7. Secret Redaction & Logging

- Raw API keys, OAuth tokens, refresh tokens, client secrets, and keyring bytes are never written to `audit_events`, notifications, or API responses.
- `GET /api/v1/integrations/keyring` returns only key IDs and active key ID.
