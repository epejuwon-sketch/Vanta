# Provider & Integration Configuration Guide

Last updated: 2026-12-29

All credentials are **server-side environment variables only**. Never expose them in frontend bundles, `VITE_*` variables, git commits, or chat logs. Leave any unconfigured variable blank — VANTA honestly reports those integrations as `awaiting_configuration`.

## 1. Encryption Keyring (Required in Production)

| Variable | Purpose | Notes |
|---|---|---|
| `VANTA_KEYRING_JSON` | JSON map of key ID → 32-byte key (64 hex chars or base64) | Recommended for production rotation |
| `VANTA_ACTIVE_KEY_ID` | Active key ID for new encryptions | Must exist in `VANTA_KEYRING_JSON` |
| `VANTA_MASTER_KEY` | Legacy single-key fallback | Maps to `k1` unless `VANTA_ACTIVE_KEY_ID` is set |
| `VANTA_ALLOW_EPHEMERAL_KEY` | Explicit dev/smoke override in prod | Keep unset/`false` in real deployments |

## 2. AI Providers

| Provider | Variables | Supported Models (Pricing Tracked) | Live Status in This Environment |
|---|---|---|---|
| Google Gemini | `GEMINI_API_KEY`, `GEMINI_MODEL` | `gemini-2.0-flash`, `gemini-2.5-flash`, `gemini-2.5-pro` *(unknown models report `$0` estimated cost rather than fabricating pricing)* | **Awaiting credentials** |
| OpenAI | `OPENAI_API_KEY`, `OPENAI_MODEL` | Existing adapter preserved (`gpt-4o-mini` default) | **Awaiting credentials** |
| Anthropic | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Existing adapter preserved (`claude-3-5-sonnet-latest` default) | **Awaiting credentials** |

*Note:* The built-in deterministic Local Rule Planner remains available as an explicit fallback when no AI provider key is configured.

## 3. OAuth 2.0 Providers (Read-Only in v0.3)

| Provider | Environment Variables | Official Scopes Requested | PKCE / Refresh / Revoke |
|---|---|---|---|
| Gmail | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | `https://www.googleapis.com/auth/gmail.readonly` | PKCE S256 / Refresh / Revoke |
| Google Calendar | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | `https://www.googleapis.com/auth/calendar.readonly` | PKCE S256 / Refresh / Revoke |
| Google Ads | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | `https://www.googleapis.com/auth/adwords` *(read-only enforced in app)* | PKCE S256 / Refresh / Revoke |
| Meta Ads | `META_APP_ID`, `META_APP_SECRET` | `ads_read` | No PKCE / No refresh / Local wipe on disconnect |
| GitHub | `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` | `read:user` | No PKCE / No refresh / Local wipe on disconnect |

*Callback security:* Register exact HTTPS callback URLs matching your VANTA deployment (`localhost`/`127.0.0.1` permitted for local development only).

## 4. Token-Based Read-Only Health Probes

No additional client secret env vars are needed when storing tokens in the encrypted vault via the Integrations UI/API:
- **GitHub:** `GET https://api.github.com/user` (Bearer token)
- **Cloudflare:** `GET https://api.cloudflare.com/client/v4/user/tokens/verify` (Bearer token)

Other providers (`metricool`, `supabase`, `vercel`, `whatsapp`, etc.) are not probed until an official, verified read-only probe endpoint and credentials are explicitly configured.

## 5. CARAVAN Read-Only Connector

| Variable | Purpose | Notes |
|---|---|---|
| `CARAVAN_API_BASE_URL` | Base HTTPS URL for CARAVAN API | Must use `https://` in production (`localhost`/`127.0.0.1` allowed locally) |
| `CARAVAN_API_TOKEN` | Scoped read-only bearer token | Read-only only; v0.3 rejects all non-`GET` methods |

*Status:* No CARAVAN repository or live API specification exists in this workspace. The connector interface and security guards are implemented, and live connectivity remains **awaiting configuration**.

## 6. Database & Runtime

| Variable | Purpose |
|---|---|
| `DB_DIALECT` | `sqlite` (local dev) or `postgres` (production) |
| `VANTA_DB_PATH` | SQLite file path when using `sqlite` |
| `DATABASE_URL` | PostgreSQL connection string (auto-selects `postgres` if set) |
| `PG_POOL_MAX`, `PG_IDLE_TIMEOUT_MS`, `PG_CONNECTION_TIMEOUT_MS`, `PG_STATEMENT_TIMEOUT_MS`, `PG_SSL`, `PG_SSL_REJECT_UNAUTHORIZED` | PostgreSQL pool and TLS tuning |
| `VANTA_WORKER_ID`, `VANTA_TASK_LEASE_MS`, `VANTA_TASK_HEARTBEAT_MS` | Durable task worker identity and lease tuning |
