# CARAVAN Read-Only Connector Setup

Last updated: 2026-12-29

## Current Status

- **Missing external dependency:** No CARAVAN repository or OpenAPI/API specification is attached in this workspace (`epejuwon-sketch/Vanta` is the only mounted repo).
- **Zero invented endpoints:** VANTA does **not** hardcode or assume CARAVAN URL paths.
- **Strictly read-only:** `CaravanReadOnlyConnector` denies all non-`GET` methods and throws from `writeForbidden()`.

## Required Environment Variables (Once CARAVAN API Exists)

| Variable | Description | Required |
|---|---|---|
| `CARAVAN_API_BASE_URL` | Base origin (`https://...`; `localhost`/`127.0.0.1` permitted locally) | Yes |
| `CARAVAN_API_TOKEN` | Scoped **read-only** bearer token issued by CARAVAN | Yes |
| `CARAVAN_HEALTH_PATH` | Verified relative `GET` path for health status (e.g. `/api/health`) | Optional |
| `CARAVAN_OPPORTUNITIES_PATH` | Verified relative `GET` path for funding opportunities | Optional |
| `CARAVAN_METRICS_PATH` | Verified relative `GET` path for aggregate usage metrics | Optional |

## Expected Generic Read-Only Response Envelopes

When a path is configured, `CaravanIntelligenceService` validates responses strictly with Zod (unavailable optional fields default to `null` — never invented):

- **Health (`health`):** `{ status: "ok"|"degraded"|"unavailable"|"unknown", environment?, version?, timestamp? }`
- **Opportunities (`opportunities`):** `{ opportunities: [{ id, title, provider?, category?, deadline?, eligibility?, applicantCategories?, verificationStatus?, sourceUrl?, updatedAt? }], sourceTimestamp? }`
- **Metrics (`metrics`):** `{ visitors?, registrations?, activeUsers?, verifiedOpportunities?, billingEnabled?, periodLabel?, asOf? }`

## Security Guarantees

- Rejects non-HTTPS URLs in production (`requireHttps: true`).
- Rejects path traversal (`..`, `//`) and unsafe redirects (`redirect: 'error'`).
- Enforces `8s` timeout and `256 KiB` maximum response size.
- Parses JSON first, then recursively runs `inspectUntrustedText` on every string field (dropping `__proto__`, `constructor`, `prototype`) and `redactObject` to mask accidental secrets.
- Persists provenance snapshots in `caravan_intelligence_snapshots` (origin, path, timestamp, HTTP status, schema validity, prompt-injection flags/reasons).
- Blocked with HTTP `409` whenever the global kill switch is active.

## Next Step to Go Live

Attach the actual CARAVAN repository or API contract (and configure a read-only staging token) so verified paths and any field mappings can be added and live-tested.
