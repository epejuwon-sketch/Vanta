# Live Smoke Tests Runbook

Last updated: 2026-12-29

All smoke checks are **strictly read-only**, consume **zero paid tokens** by default, redact sensitive strings, and exit cleanly with code `2` (`BLOCKED`) when required credentials are unset.

## 1. Gemini Live Verification

```bash
npm run smoke:gemini
```

- Uses `GeminiProvider.healthCheck()` (`GET /v1beta/models/<model>`, `x-goog-api-key`, `redirect: 'error'`, `6s` timeout).
- Validates `GEMINI_MODEL` against the approved allowlist (`gemini-2.0-flash`, `gemini-2.5-flash`, `gemini-2.5-pro`).
- Exit codes:
  - `0`: `LIVE VERIFIED`
  - `1`: `FAILED` (auth error, rate limit, outage, timeout, or disallowed model)
  - `2`: `BLOCKED — GEMINI_API_KEY not configured`
- Current status in this workspace: **`BLOCKED — GEMINI_API_KEY not configured`**.

## 2. CARAVAN Read-Only Staging Verification

```bash
npm run smoke:caravan
```

- Uses `CaravanReadOnlyConnector` (`GET`-only, `redirect: 'error'`, `256 KiB` cap, deep JSON prompt-injection detection, secret redaction) and strict Zod schema validation.
- Reads only explicitly configured env paths (`CARAVAN_HEALTH_PATH`, `CARAVAN_OPPORTUNITIES_PATH`).
- Exit codes:
  - `0`: `LIVE VERIFIED`
  - `1`: `FAILED` (HTTP error, malformed JSON, schema mismatch, or unsafe redirect)
  - `2`: `BLOCKED — CARAVAN_API_BASE_URL and/or CARAVAN_API_TOKEN not configured` (or missing verified paths)
- Current status in this workspace: **`BLOCKED — CARAVAN API spec and credentials unavailable`**.

## Missing CARAVAN API Contract Checklist

To complete live CARAVAN staging verification, provide:
- [ ] Staging base URL (`https://...`)
- [ ] Scoped read-only bearer token (`CARAVAN_API_TOKEN`)
- [ ] Exact documented `GET` path for operational health
- [ ] Exact documented `GET` path and response shape for verified funding opportunities
- [ ] Confirmation of rate limits and token expiry/rotation rules
- [ ] Exact documented `GET` path for aggregate usage metrics (optional)
