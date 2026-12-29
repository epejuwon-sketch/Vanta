# VANTA Capability Status Matrix

Last verified: 2026-12-29

Every capability is labelled strictly by its actual verified state.

| Capability | Status | Notes |
|---|---|---|
| Owner auth, scrypt hashing, hashed DB sessions, lockout, RBAC | **Operational** | Verified by automated tests. |
| CSRF origin protection, security headers, rate limiting | **Operational** | Verified by automated tests. |
| Independent Policy Engine & Adult Authorizer gating | **Operational** | Executes strictly outside AI models. |
| Global Emergency Kill Switch | **Operational** | Stops new tasks, cancels active/queued tasks, gates reactivation. |
| Autonomy Engine (5 modes, durable leasing, fencing, heartbeats, recovery) | **Partially operational** | Durable leases, `FOR UPDATE SKIP LOCKED`, stale-worker fencing & startup recovery verified on real `postgres:16-alpine`. Continuous 24/7 execution requires persistent hosting/scheduler. |
| 8 Specialist Agents (Growth, Sales, Marketing, Research, Engineering, Finance, Customer Ops, Governance) | **Operational** | Real internal DB/read-only inspection execution, isolated permission matrices, inter-agent messaging. |
| Deterministic Local Planner | **Operational** | Zero fabricated LLM calls; clearly labelled in UI & task records. |
| Google Gemini / OpenAI / Anthropic Adapters | **Awaiting configuration** | Real HTTP adapters implemented with Zod validation, timeouts & fallbacks. Awaiting server-side API keys. |
| Local Persistent Database (SQLite WAL via Node 22 `node:sqlite`) | **Operational** | Versioned migrations (`0001`–`0003`), foreign keys, FTS5 memory search, serialized async transactions. |
| Production Database Adapter (PostgreSQL `pg@8.23.1` + RLS + GIN FTS) | **Operational (code) / Awaiting infra** | Verified against real `postgres:16-alpine` (Docker): advisory-locked migrations, checksum drift detection, full default-deny RLS on 23+ tables, multi-instance safety. Awaiting hosted `DATABASE_URL` / Supabase project. |
| 4-Category Memory System + Secret Blocking + Prompt-Injection Guard | **Operational** | FTS5 search, provenance tracking, assumption protection, API-key block. |
| CARAVAN Pre-Launch Workspace & ₦100,000 Financial Governance Centre | **Operational** | Honest pre-launch posture, billing disabled, unavailable analytics shown as unavailable, approval-gated expenses. |
| GitHub Local Read-Only Repo Inspection | **Partially operational** | Local repo check operational; remote GitHub API awaits fine-grained token. |
| Gmail, WhatsApp Business, Google Calendar, Metricool, Meta Ads, Google Ads, CARAVAN Backend, Cloudflare, Supabase, Vercel | **Awaiting configuration** | Honest capability descriptors + AES-256-GCM encrypted vault ready. Zero fabricated connections. |
| Isolated Browser Automation | **Planned** | No isolated headless browser worker runtime attached. |
| Live CARAVAN Analytics & Billing | **Unavailable** | CARAVAN is pre-launch with billing disabled. |
| Production Dependency Audit (`npm audit`) | **Operational** | `0 vulnerabilities` (`@hono/node-server@2.2.0`, `zod@4.6.7`). See `docs/SECURITY_REVIEW_v0.1.md`. |

