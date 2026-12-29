# VANTA v0.3 Architecture

Last updated: 2026-12-29

VANTA v0.3 advances the runtime from durable infrastructure (v0.2, commit `df5c611`) to a security-hardened, integration-ready architecture with versioned credential encryption, an upgraded Gemini provider adapter, official OAuth 2.0 lifecycle management, read-only health probes, and a strictly read-only CARAVAN connector interface.

## Components Added / Upgraded

1. **Multi-Version AES-256-GCM Keyring (`src/server/crypto/keyring.ts`)**
   - Current envelope format: `v2:<keyId>:<iv_b64>:<tag_b64>:<ciphertext_b64>` with AES-GCM AAD `vanta:v2:<keyId>` so swapping the envelope key ID fails tag verification.
   - Legacy envelope compatibility: `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>` decrypts under `legacyKeyId` (default `k1`) and seamlessly upgrades to `v2` on rotation.
   - `Keyring.fromEnv` supports `VANTA_KEYRING_JSON`, `VANTA_ACTIVE_KEY_ID`, and legacy `VANTA_MASTER_KEY`.
   - `toJSON()` returns only `{ activeKeyId, keyIds }` — raw key bytes are never serialized or logged.

2. **Integrations Vault (`src/server/integrations/vault.ts`)**
   - Uses `Keyring` for all encryption/decryption and tracks `key_version` and `token_expires_at`.
   - Strips write-like permission strings (`/write|send|publish|delete|admin|spend|transfer/i`) during v0.3 read-only posture.
   - Separates `decryptForAuthorizedAgent(id, agentId, action)` (enforces expiry, cross-agent isolation, action scopes, and audit logging) from `decryptForSystemLifecycle(id)` (internal refresh, revocation, and read-only health probes only).
   - Implements advisory-locked `rotateEncryptionKeys` with mandatory decrypt round-trip verification and conditional `WHERE id = ? AND encrypted_credentials = ?` updates so interrupted rotations remain recoverable.
   - Implements `canRetireKey(keyId)` to refuse retiring the active key or any key still referenced by persisted rows.

3. **Upgraded Gemini Adapter (`src/server/ai/providers/gemini.ts`)**
   - Introduces `ProviderRequestError` with typed categories (`auth`, `rate_limit`, `outage`, `timeout`, `invalid_response`, `config`) and parsed `retryAfterSeconds`.
   - Validates model names against `^[a-z0-9][a-z0-9._-]{1,64}$`.
   - Implements read-only `healthCheck()` (`GET /v1beta/models/<model>` with `x-goog-api-key` header and `redirect: 'error'`).
   - Uses a published informational pricing map for `gemini-2.0-flash`, `gemini-2.5-flash`, and `gemini-2.5-pro`; unknown models return `0` instead of fabricating pricing.
   - Retains `64 KiB` completion size cap, `redirect: 'error'`, and timeout handling. OpenAI and Anthropic adapters remain intact.

4. **OAuth 2.0 Lifecycle Service (`src/server/integrations/oauthService.ts`)**
   - Configured with official endpoints and least-privilege read-only scopes for `gmail`, `google_calendar`, `google_ads`, `meta_ads`, and `github`.
   - Uses PKCE S256 where officially supported (Google OAuth providers).
   - Persists only SHA-256 hashes of random 32-byte `state` tokens in `oauth_states` with a 10-minute TTL.
   - Claims `state` atomically inside a database transaction (`UPDATE ... WHERE used_at IS NULL`) to stop replay, cross-user, cross-integration, and expired callbacks.
   - Supports token refresh (marking integration `expired` on HTTP `400`/`401`), remote revocation where supported, and guaranteed local credential wipe on disconnect.

5. **Read-Only Health Probe Runner (`src/server/integrations/healthProbe.ts`)**
   - Protected by distributed advisory lock `vanta:health_probes`.
   - Exponential backoff (default base 60s, cap 6h) and respects HTTP `Retry-After`.
   - Persists check outcomes and latency to `health_probe_history`.
   - Emits warning notifications on token expiry or HTTP `401`/`403` auth failures.
   - Default live probes only target verified read-only endpoints (`github`: `GET https://api.github.com/user`, `cloudflare`: `GET https://api.cloudflare.com/client/v4/user/tokens/verify`). Providers without a verified read-only probe endpoint return `skipped`.
   - Redacts flagged prompt-injection text inside upstream error strings before persisting to DB/alerts.
   - Never modifies `agent_permissions` or `integration_permissions`.

6. **CARAVAN Read-Only Connector (`src/server/integrations/caravanConnector.ts`)**
   - Unconditionally rejects non-`GET` methods and exposes `writeForbidden()` which always throws during v0.3.
   - Enforces HTTPS in production (`requireHttps: true`, allowing `localhost`/`127.0.0.1` for local development).
   - Blocks path traversal (`..` and `//`), disables redirects (`redirect: 'error'`), enforces request timeout and `256 KiB` response cap.
   - Parses JSON first, then recursively runs `inspectUntrustedText` on string values (dropping `__proto__`/`constructor`/`prototype` keys) and `redactObject` to flag prompt injection and redact accidental secret fields.
   - Returns `status: 'awaiting_configuration'` honestly when `CARAVAN_API_BASE_URL` or `CARAVAN_API_TOKEN` is absent.

## Database Migrations

- **SQLite:** `0004_v03_keyring_oauth_probes` in `src/server/db/migrations.ts`
- **PostgreSQL:** `db/migrations/postgres/0003_v03_keyring_oauth_probes.sql`
- Additive changes only (no drops):
  - `integrations`: `key_version`, `token_expires_at`, `last_probe_at`, `next_probe_at`, `probe_backoff_failures`, `last_probe_latency_ms`
  - New tables: `oauth_states` and `health_probe_history` (both indexed and protected by default-deny `ENABLE ROW LEVEL SECURITY` on PostgreSQL).

## API Routes Added (`src/server/app.ts`)

- `GET /api/v1/integrations/keyring`
- `POST /api/v1/integrations/keyring/rotate` *(blocked with HTTP 409 when global kill switch is active)*
- `GET /api/v1/integrations/keyring/can-retire/:keyId`
- `GET /api/v1/integrations/probes/history`
- `POST /api/v1/integrations/probes/run` *(blocked with HTTP 409 when global kill switch is active)*
- `POST /api/v1/integrations/:id/oauth/begin`
- `POST /api/v1/integrations/:id/oauth/callback`
- `POST /api/v1/integrations/:id/oauth/refresh`
- `POST /api/v1/integrations/:id/revoke`
- `GET /api/v1/caravan/connector-status`

## Verification Status

- Live AI, live OAuth callbacks, and live CARAVAN connectivity remain **awaiting credentials** because no external API keys, OAuth client credentials, or CARAVAN API URL/token are configured in this environment.
- All v0.3 cryptographic, rotation, OAuth security, probe backoff, CARAVAN guard, and PostgreSQL SQL parity behaviors are verified via automated tests (`44/44` passing including real `postgres:16-alpine`).
