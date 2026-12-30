# VANTA Capability Status Matrix

Last verified: 2026-12-30

Every capability is labelled strictly by its actual verified state.

| Capability | Status | Notes |
|---|---|---|
| Owner auth, scrypt hashing, hashed DB sessions, lockout, RBAC | **Operational** | Verified by automated tests. |
| CSRF origin protection, security headers, rate limiting | **Operational** | Verified by automated tests. |
| Independent Policy Engine & Adult Authorizer gating | **Operational** | Executes strictly outside AI models. |
| Global Emergency Kill Switch | **Operational** | Stops new tasks & scheduled dispatches, cancels active/queued tasks, pauses worker heartbeat, gates reactivation. |
| Autonomy Engine (5 modes, durable leasing, fencing, heartbeats, recovery) | **Partially operational** | Durable leases, `FOR UPDATE SKIP LOCKED`, stale-worker fencing & startup recovery verified on real `postgres:16-alpine`. Continuous 24/7 execution requires deployed hosted worker. |
| Persistent Scheduler & Managed Worker Runtime (v0.7) | **Verified locally / Not hosted 24/7** | `once`, `interval`, and IANA timezone-aware `recurring` cron subset; advisory-locked dispatch + `UNIQUE(job_id, scheduled_for)`; safe misfire policies; retry backoff & dead-letter recovery; bounded concurrency, DB-outage tolerance, graceful shutdown, RBAC API & Arctic Aurora `Scheduler` UI. Verified on SQLite (including restart) & real Docker `postgres:16-alpine`. Continuous 24/7 operation awaits hosted deployment. |
| 8 Specialist Agents (Growth, Sales, Marketing, Research, Engineering, Finance, Customer Ops, Governance) | **Operational** | Real internal DB/read-only inspection execution, isolated permission matrices, inter-agent messaging. |
| Deterministic Local Planner | **Operational** | Zero fabricated LLM calls; clearly labelled in UI & task records. |
| Google Gemini / OpenAI / Anthropic Adapters | **Implemented (mock-tested) / Awaiting credentials** | Distinct `configured`/`connected`/`healthy`/`verified` states. Gemini live verification workflow (`metadata_health_check` + bounded `minimal_prompt_probe`), allowlist, cost cap, redaction & DB evidence implemented. Awaiting API keys for live tests. |
| Local Persistent Database (SQLite WAL via Node 22 `node:sqlite`) | **Operational** | Versioned migrations (`0001`–`0006`), foreign keys, FTS5 memory search, diagnostics & schema check. |
| Production Database Adapter (PostgreSQL `pg@8.23.1` + RLS + GIN FTS) | **Operational (code) / Awaiting infra** | Verified against real `postgres:16-alpine` (Docker): 5 advisory-locked migrations (`0001`–`0005`), checksum drift detection, full default-deny RLS on 30+ tables, `collectDatabaseDiagnostics()` latency/pool/backup/recovery checks. Awaiting hosted `DATABASE_URL` / Supabase project. |
| Multi-Version AES-256-GCM Keyring & Key Rotation | **Operational** | `v2` envelopes with GCM AAD key-ID binding, legacy `v1` decryption, advisory-locked rotation with round-trip check, interrupted-rotation recovery, safe retirement check, secret-free audit logs. Verified on SQLite & real Postgres. |
| OAuth 2.0 Read-Only Lifecycle (`gmail`, `google_calendar`, `google_ads`, `meta_ads`, `github`) | **Implemented (mock-tested) / Awaiting credentials** | Official endpoints, read-only scopes, PKCE S256 (Google), SHA-256 single-use `oauth_states` replay protection, refresh, revoke, guaranteed local wipe. Awaiting OAuth client credentials. |
| Scheduled Read-Only Health Probe Runner | **Operational (code) / Mock-tested** | Advisory-locked (`vanta:health_probes`), skips disabled integrations, exponential backoff, `Retry-After`, latency/failure history, alert notifications, prompt-injection redaction, zero permission elevation. |
| CARAVAN Read-Only Connector & Intelligence Layer | **Implemented (mock-tested) / Awaiting configuration** | Strictly `GET`-only (`writeForbidden()` throws), HTTPS enforcement in prod, path/redirect guards, `256 KiB` cap, deep JSON prompt-injection detection, secret redaction, Zod schema validation & provenance snapshots. Zero invented endpoints; awaiting CARAVAN API spec & token. |
| Integration Observability UI & Provider Registry | **Operational** | Filters (`healthy`, `unhealthy`, `awaiting_configuration`, `awaiting_authorisation`, `disabled`, `unverified`), disable toggle, adult-account flags, secret-free diagnostics modal, AI readiness & DB diagnostics panels. |
| 4-Category Memory System + Secret Blocking + Prompt-Injection Guard | **Operational** | FTS5 search, provenance tracking, assumption protection, API-key block. |
| CARAVAN Pre-Launch Workspace & ₦100,000 Financial Governance Centre | **Operational** | Honest pre-launch posture, billing disabled, unavailable analytics shown as unavailable, approval-gated expenses. |
| GitHub Local Read-Only Repo Inspection | **Partially operational** | Local repo check operational; remote GitHub API awaits fine-grained token. |
| Gmail, WhatsApp Business, Google Calendar, Metricool, Meta Ads, Google Ads, CARAVAN Backend, Cloudflare, Supabase, Vercel | **Awaiting configuration** | Honest capability descriptors + versioned AES-256-GCM keyring ready. Zero fabricated connections or write permissions. |
| Isolated Browser Automation | **Planned** | No isolated headless browser worker runtime attached. |
| Live CARAVAN Analytics & Billing | **Unavailable** | CARAVAN is pre-launch with billing disabled. |
| Staging Config Profile, Preflight (`staging:check`) & Readiness Report | **Operational** | Strict `VANTA_ENV=staging`/`production` validation (TLS, cookies, keyring, origin, `VANTA_PROD_HOST_DENYLIST`), `npm run staging:check` CLI (`READY`/`CONFIGURATION_REQUIRED`/`INVALID_CONFIGURATION`/`SECURITY_BLOCKED`/`UNVERIFIED`), restore-drill evidence required before marking backups `verified`. |
| Smoke Test CLIs (`smoke:gemini`, `smoke:caravan`) | **Operational (CLI) / Blocked (creds)** | Executed directly: both exited `2` (`BLOCKED`) honestly because env vars are unset. Zero-token Gemini metadata check and `GET`-only CARAVAN Zod check ready for staging creds. |
| CI Pipeline (`.github/workflows/ci.yml`, `secret-scan.yml`) | **Implemented / Blocked (unpushed)** | YAML validated (`YAML_VALID`), actions pinned to verified 40-char commit SHAs, `contents: read`, `npm ci --ignore-scripts`, real `postgres:16-alpine` service, zero auto-deploy. Remote `origin/main` is at `dcaabc5` (0 workflow runs until pushed). |
| Production Dependency Audit (`npm audit`) | **Operational** | `0 vulnerabilities` (`@hono/node-server@2.2.0`, `zod@4.6.7`, `pg@8.23.1`). `audit:deps` fails non-zero on moderate+ advisories. |
| Automated Test Suite (`npm test`) | **Operational** | `70/70` passing across `18` suites (SQLite + real Docker `postgres:16-alpine`). |


