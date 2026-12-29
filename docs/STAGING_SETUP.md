# Staging Environment Setup Guide

Last updated: 2026-12-29

## Isolation Rules

Staging must NEVER share credentials, encryption keys, databases, or API endpoints with production.

1. Set **`VANTA_ENV=staging`**.
2. Set **`VANTA_PROD_HOST_DENYLIST`** to a comma-separated list of production hostnames (e.g., `prod-db.example.com,api.prod.example.com`). Startup refuses to boot if staging `DATABASE_URL` or `CARAVAN_API_BASE_URL` matches a denylisted host.
3. Generate dedicated staging keyring keys (never reuse prod keys):
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
   Configure `VANTA_KEYRING_JSON` and `VANTA_ACTIVE_KEY_ID`.

## Mandatory Staging Environment Variables

| Variable | Requirement in `VANTA_ENV=staging` |
|---|---|
| `VANTA_ENV` | `staging` |
| `DB_DIALECT` | `postgres` |
| `DATABASE_URL` | Valid `postgresql://...` pointing to isolated staging DB |
| `PG_SSL` | `true` *(unless `localhost` + explicit `VANTA_ALLOW_INSECURE_LOCAL_DB=true`)* |
| `PG_SSL_REJECT_UNAUTHORIZED` | `true` |
| `VANTA_KEYRING_JSON` / `VANTA_ACTIVE_KEY_ID` | Dedicated 32-byte staging key(s); ephemeral keys blocked |
| `VANTA_COOKIE_SECURE` | `true` |
| `VANTA_ALLOWED_ORIGINS` | Explicit HTTPS origin(s); wildcards (`*`) blocked |
| `VANTA_PROD_HOST_DENYLIST` | Comma-separated production hostnames to block accidental reuse |

## Verifying Readiness

After starting VANTA in staging:
1. Check server logs for `vanta.startup_readiness` (counts only; no secrets).
2. Authenticate and inspect **`GET /api/v1/diagnostics/readiness`** or **Integrations & Readiness**.
3. Confirm each required check shows `verified` (not `invalid_configuration` or `operational_failure`).
