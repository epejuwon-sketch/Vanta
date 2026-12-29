# Live Integration Setup Guide

Last updated: 2026-12-29

Never paste credentials into chat, commit them to Git, or store them in frontend `VITE_*` variables. Configure all secrets via server environment variables or your host's secret manager.

## 1. Encryption Keyring (Mandatory Before Storing Any Real Secret)

Generate two 32-byte hex keys locally (one active, one ready for rotation testing):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Set in server environment:

- `VANTA_KEYRING_JSON={"k1":"<64-hex-key>"}`
- `VANTA_ACTIVE_KEY_ID=k1`

## 2. Google Gemini Live Verification

1. **Adult-account note:** Google Cloud billing / paid tiers require an authorised adult account holder.
2. Create a scoped Gemini API key in Google AI Studio / Google Cloud.
3. Set `GEMINI_API_KEY` and `GEMINI_MODEL=gemini-2.5-flash` in the server environment.
4. Restart VANTA. Notice Gemini reports `configured: true`, `verified: false`, `capabilityStatus: partially_operational` until verified.
5. Open **Integrations & Readiness → Verify Gemini** (or `POST /api/v1/ai/providers/gemini/verify` with `{"mode":"metadata_health_check"}`).
   - This sends a zero-cost `GET /v1beta/models/gemini-2.5-flash` request using `x-goog-api-key`.
   - On HTTP 200, Gemini transitions to `verified: true`, `connected: true`, `capabilityStatus: operational`.
   - On HTTP 401/403/429/5xx, VANTA logs the failure category without exposing your key.

## 3. OpenAI & Anthropic (Optional Fallback Providers)

- OpenAI: `OPENAI_API_KEY`, `OPENAI_MODEL=gpt-4o-mini` *(requires authorised adult billing account)*.
- Anthropic: `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL=claude-3-5-sonnet-latest` *(subject to regional/legal availability and authorised adult account)*.

## 4. OAuth 2.0 Read-Only Integrations

| Provider | Required Env Vars | Scopes Requested | Adult Account Required |
|---|---|---|---|
| Gmail | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | `https://www.googleapis.com/auth/gmail.readonly` | Yes |
| Google Calendar | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | `https://www.googleapis.com/auth/calendar.readonly` | Yes |
| Google Ads | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | `https://www.googleapis.com/auth/adwords` *(read-only enforced in app)* | Yes (billing account) |
| Meta Ads | `META_APP_ID`, `META_APP_SECRET` | `ads_read` | Yes (Meta Business / ad account) |
| GitHub | `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` | `read:user` | No |

Register exact HTTPS callback URLs in each provider console (`http://localhost:*` permitted only in local dev).

## 5. Token-Based Health Probes

- **GitHub:** Store a fine-grained read-only token in the vault; run **Run Health Probes** to verify via `GET https://api.github.com/user`.
- **Cloudflare:** Store a scoped read-only API token in the vault; run **Run Health Probes** to verify via `GET https://api.cloudflare.com/client/v4/user/tokens/verify`.
- Other providers (`whatsapp`, `metricool`, `vercel`) require adult-owned accounts and verified read-only API endpoints before automated health probes are enabled.
