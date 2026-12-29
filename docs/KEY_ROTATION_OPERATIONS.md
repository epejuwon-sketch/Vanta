# Key Rotation Operations Guide

Last updated: 2026-12-29

This runbook explains how to manage and rotate VANTA's multi-version AES-256-GCM keyring (`src/server/crypto/keyring.ts`) safely without downtime or credential loss.

## Key Format & Environment Variables

- `VANTA_KEYRING_JSON`: JSON object mapping key IDs (`^[a-zA-Z0-9_-]{1,32}$`) to **32-byte** keys encoded as either 64 hex characters or canonical 32-byte base64.
- `VANTA_ACTIVE_KEY_ID`: Key ID used to encrypt new credentials and rotation targets (must exist in `VANTA_KEYRING_JSON`).
- `VANTA_MASTER_KEY`: Legacy single-key fallback (maps to `k1` unless `VANTA_ACTIVE_KEY_ID` is set). Prefer `VANTA_KEYRING_JSON` for production.

Generate a new 32-byte hex key locally (never commit or paste into chat/logs):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Envelope Versions

- **Current (`v2`):** `v2:<keyId>:<iv_b64>:<tag_b64>:<ciphertext_b64>`
  - `keyId` is bound as AES-256-GCM Additional Authenticated Data (`vanta:v2:<keyId>`).
  - Tampering with the key ID in the database causes decryption to fail authentication.
- **Legacy (`v1`):** `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>`
  - Read using `legacyKeyId` (default `k1`) and automatically re-encrypted as `v2:<activeKeyId>:...` during rotation.

## Standard Zero-Downtime Rotation Procedure

1. **Back up the database** before rotating production keys.
2. **Add the new key** (for example `k2`) alongside the existing key (`k1`) in `VANTA_KEYRING_JSON`, keeping `VANTA_ACTIVE_KEY_ID=k1` temporarily if rolling out across multiple instances so all nodes can decrypt `k2`.
3. **Switch active key** by setting `VANTA_ACTIVE_KEY_ID=k2` and restarting/reloading all instances.
   - New writes now encrypt with `k2`.
   - Existing `k1` (and legacy `v1`) records remain readable.
4. **Trigger rotation** (requires authenticated session and inactive global kill switch):
   - `POST /api/v1/integrations/keyring/rotate`
   - Rotation acquires advisory lock `vanta:key_rotation`.
   - For each non-current row, VANTA decrypts with the old key, re-encrypts with `k2`, performs a **mandatory round-trip decrypt verification**, and executes a conditional update (`WHERE id = ? AND encrypted_credentials = ?`).
   - An audit event `vault.key_rotation` is recorded with counts only (never secret values).
5. **Verify retirement safety** before removing `k1`:
   - `GET /api/v1/integrations/keyring/can-retire/k1`
   - Only remove `k1` when `canRetire === true` and `dependentIntegrations` is empty.
6. **Retire the old key** by removing `k1` from `VANTA_KEYRING_JSON` and restarting all instances.

## Interrupted or Partial Rotation Recovery

If rotation is interrupted (crash, timeout, or concurrent row update):
- Each row is updated atomically only after round-trip verification succeeds.
- Rows that were not yet rotated still hold valid `k1` ciphertext (and `k1` must remain in `VANTA_KEYRING_JSON`).
- Simply re-run `POST /api/v1/integrations/keyring/rotate`: already-rotated rows are counted under `alreadyCurrent` and skipped, and remaining rows rotate cleanly.

## Kill Switch Behavior

- When the global emergency kill switch is active, `POST /api/v1/integrations/keyring/rotate` returns **HTTP 409**.
- Read-only keyring inspection (`GET /api/v1/integrations/keyring` and `GET /api/v1/integrations/keyring/can-retire/:keyId`) remains accessible.

## Production Fail-Closed Behavior

- In `NODE_ENV=production`, VANTA refuses to start with an ephemeral in-memory key unless `VANTA_ALLOW_EPHEMERAL_KEY=true` is explicitly set (intended only for non-persistent smoke environments).
- At startup, `loadKeyring()` executes a self-test encrypt/decrypt round-trip on the configured keyring.
