# VANTA — Phase 0: Repository & Architecture Audit

**Audit Date:** 2026-12-29  
**Repository:** `epejuwon-sketch/Vanta` (`/home/antigravity/epejuwon-sketch/Vanta`)  
**Status:** Complete — Ready for Phase 1 Foundation

---

## 1. What Already Exists

| Item | Details |
|---|---|
| Repository | Clean public GitHub repository (`origin/main`) with a single commit (`dcaabc5 Initial commit`). |
| Files | Only `README.md` (7 bytes: `# Vanta`). No application code, package manifests, database schemas, CI workflows, or environment files exist. |
| GitHub Account | Only `Vanta` repository is present; no `CARAVAN` repository is attached or visible in the connected GitHub account. |
| Local Toolchain | Node.js `v22.23.5` (with native `node:sqlite`), npm `12.2.2`, pnpm `12.21.0`, yarn `1.22.22`, Python `3.12.16`, Docker `29.10.0`, `git`, `gh`, `sqlite3`. |
| Host Capacity | 4 vCPU, 15 GiB RAM, 85 GiB free disk space. |
| Configured AI / Cloud Secrets | None present in environment (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `DATABASE_URL`, Supabase, Vercel, Cloudflare tokens are absent). |

---

## 2. What Can Be Reused

- Existing Git repository and `main` branch remote wiring (`origin`).
- `README.md` (will be expanded with accurate setup, architecture, capability status, and security documentation).
- Preinstalled Node.js 22 runtime (`node:sqlite`, `node:crypto` for `scrypt`, `AES-256-GCM`, `SHA-256`, native `fetch`, `node:test`).
- Connected workspace CLI capabilities are intentionally **not** assumed as app runtime credentials; VANTA stores and manages its own encrypted integration credentials independently.

---

## 3. What Is Broken or Missing

Because this is a greenfield repository, all operational layers are missing:

- No frontend shell, component library, design system, or responsive navigation.
- No backend API server, authentication, RBAC, session management, or CSRF/rate-limit middleware.
- No database schema, migrations, or persistence layer.
- No AI provider abstraction layer or model routing.
- No VANTA Core executive planner or task lifecycle engine.
- No specialist agent registry, permission profiles, or inter-agent communication protocol.
- No independent policy enforcement engine, human-approval queue, or global kill switch.
- No durable background task queue with idempotency, retries, and exponential backoff.
- No memory/knowledge store with provenance, confidence, verification status, or secret blocking.
- No CARAVAN pre-launch workspace, funding intelligence tracker, outreach manager, or marketing module.
- No financial governance centre (₦100,000 planning proposal, alerts, reconciliation, AI usage cost tracking).
- No integration registry with real capability descriptors and encrypted credential vault.
- No automated tests, type checking, linting, or CI pipeline.

---

## 4. Recommended Architecture

A clean, modular TypeScript full-stack architecture — minimal moving parts, zero fabricated mocks, and production-portable:

- **Frontend (`src/client/`)**: React 19 + TypeScript + Vite + Tailwind CSS v4 implementing the **Arctic Aurora** design system (light grey surfaces, frosted glass, icy blue accents, minimal borders, central VANTA orb, responsive mobile-first shell). All 9 sections: Command, Overview, Agents, Activity, CARAVAN, Memory, Integrations, Control, Settings.
- **Backend API & Engine (`src/server/`)**: Fastify (or Express/Hono — we will use **Express 5** or **Hono** with `@hono/node-server` for clean typed routes, minimal overhead, and Web-standard compatibility) exposing structured JSON endpoints under `/api/v1/*`, security headers, strict origin/CSRF validation, rate limiting, Zod validation, and structured audit logging.
- **Shared Domain Layer (`src/shared/`)**: Single source of truth for TypeScript types, Zod schemas, capability status enums, task lifecycle states, agent IDs, and policy action definitions.
- **Database Layer (`src/server/db/` + `db/migrations/`)**:
  - **Local / Zero-Credential Runtime**: Persistent, ACID, WAL-mode SQLite via Node 22 native `node:sqlite` (`data/vanta.sqlite`, gitignored), with foreign keys enforced, versioned migrations, and FTS5 full-text search for memory retrieval.
  - **Production PostgreSQL / Supabase Target**: Version-controlled SQL migrations in `db/migrations/postgres/0001_initial_schema.sql` covering all 21+ required tables, constraints, indexes, RLS policies, and optional `pgvector` embeddings column. Clearly labelled as *Awaiting configuration* until `DATABASE_URL` / Supabase credentials are supplied.
- **Independent Policy Engine (`src/server/policy/`)**: Pure application-code enforcement executing *outside* any AI model. Checks kill switch, RBAC role (including `adult_authorizer` gating for legal/payment/contract/financial actions), agent permission matrix, risk tier, budget limits, opt-out compliance, and idempotency keys.
- **AI Provider Abstraction (`src/server/ai/`)**: Real HTTP adapters for Google Gemini, OpenAI, and Anthropic with timeouts, retries, usage/cost estimation, health checks, fallback routing, and strict Zod output validation. Plus an explicitly labelled **Deterministic Local Planner** (`local_rule_planner`) when no external LLM key is configured, so core workflows remain genuinely testable without fabricating AI calls.
- **Autonomy Engine (`src/server/engine/`)**: Real in-process background worker executing queued tasks through the full lifecycle (`queued` → `planning` → `awaiting_approval` → `running` → `completed` / `failed` / `blocked` / `cancelled`), with idempotency, exponential backoff retries, verification evidence recording, and safe recovery.

---

## 5. Proposed Directory Structure

```text
Vanta/
├── docs/
│   ├── PHASE_0_AUDIT.md
│   ├── ARCHITECTURE.md
│   └── CAPABILITY_STATUS.md
├── db/
│   └── migrations/
│       └── postgres/
│           └── 0001_initial_schema.sql
├── src/
│   ├── shared/
│   │   ├── types.ts
│   │   ├── schemas.ts
│   │   ├── constants.ts
│   │   └── security.ts
│   ├── server/
│   │   ├── config.ts
│   │   ├── crypto.ts
│   │   ├── logger.ts
│   │   ├── db/
│   │   │   ├── database.ts
│   │   │   ├── migrations.ts
│   │   │   └── seed.ts
│   │   ├── auth/
│   │   │   ├── authService.ts
│   │   │   └── middleware.ts
│   │   ├── policy/
│   │   │   ├── policyEngine.ts
│   │   │   └── promptGuard.ts
│   │   ├── ai/
│   │   │   ├── providerTypes.ts
│   │   │   ├── providers/
│   │   │   │   ├── gemini.ts
│   │   │   │   ├── openai.ts
│   │   │   │   ├── anthropic.ts
│   │   │   │   └── localPlanner.ts
│   │   │   └── router.ts
│   │   ├── agents/
│   │   │   ├── definitions.ts
│   │   │   └── runner.ts
│   │   ├── engine/
│   │   │   ├── autonomyEngine.ts
│   │   │   ├── planner.ts
│   │   │   └── verifier.ts
│   │   ├── memory/
│   │   │   └── memoryService.ts
│   │   ├── integrations/
│   │   │   ├── registry.ts
│   │   │   └── vault.ts
│   │   ├── finance/
│   │   │   └── financeService.ts
│   │   ├── routes/
│   │   │   ├── auth.ts
│   │   │   ├── command.ts
│   │   │   ├── tasks.ts
│   │   │   ├── agents.ts
│   │   │   ├── caravan.ts
│   │   │   ├── memory.ts
│   │   │   ├── integrations.ts
│   │   │   ├── finance.ts
│   │   │   ├── control.ts
│   │   │   └── settings.ts
│   │   ├── app.ts
│   │   └── index.ts
│   └── client/
│       ├── index.html
│       ├── main.tsx
│       ├── index.css
│       ├── lib/
│       │   └── api.ts
│       ├── components/
│       │   ├── VantaOrb.tsx
│       │   ├── StatusBadge.tsx
│       │   ├── AppShell.tsx
│       │   └── Modal.tsx
│       ├── pages/
│       │   ├── CommandPage.tsx
│       │   ├── OverviewPage.tsx
│       │   ├── AgentsPage.tsx
│       │   ├── ActivityPage.tsx
│       │   ├── CaravanPage.tsx
│       │   ├── MemoryPage.tsx
│       │   ├── IntegrationsPage.tsx
│       │   ├── ControlPage.tsx
│       │   └── SettingsPage.tsx
│       └── App.tsx
├── tests/
│   └── vanta.test.ts
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
├── tsconfig.server.json
├── vite.config.ts
├── eslint.config.js
└── README.md
```

---

## 6. Risk Register

| ID | Risk | Severity | Mitigation |
|---|---|---|---|
| R1 | AI model attempts to bypass permissions or approve its own actions | Critical | Policy engine lives purely in deterministic TypeScript outside LLM prompts; every write/consequential action checks DB permissions & approvals independently. |
| R2 | Minor / unauthorized user triggers legal, financial, or contractual action | Critical | Explicit `adult_authorizer` role requirement enforced in policy engine & DB approval state; no bypass or age-verification workaround exists. |
| R3 | Prompt injection from untrusted webpages, emails, or external docs | High | External content is flagged untrusted, scanned/neutralized by `promptGuard`, and never allowed to alter policy rules, permissions, or execute privileged tools. |
| R4 | Secret leakage in frontend, logs, git, or AI memory | High | `.env` gitignored; AES-256-GCM encrypted vault; secret pattern detector blocks storing keys/tokens in memory; server strips credentials before returning API responses. |
| R5 | Duplicate task execution or duplicate external outreach | High | Unique `idempotency_key` constraint on tasks & outbound records; atomic claim/lock transitions in SQLite/Postgres; opt-out enforcement before outreach. |
| R6 | Fabricated operational state / fake metrics | High | Zero synthetic analytics; unavailable metrics explicitly display `Unavailable`; CARAVAN seeded strictly as pre-launch with billing disabled. |
| R7 | Continuous execution expectations on non-persistent hosts | Medium | In-process worker reports real runtime heartbeat and explicitly documents that 24/7 operation requires persistent hosting/scheduler infrastructure. |
| R8 | Native `node:sqlite` experimental flag in Node 22 | Medium | Verified working in Node `22.23.5`; abstracted behind a dedicated DB module with versioned PostgreSQL/Supabase migration scripts for production migration. |

---

## 7. Exact Implementation Sequence

1. **Phase 0 — Audit & Architecture** (complete)
2. **Phase 1 — Foundation**: `package.json`, TypeScript/Vite/Tailwind/ESLint configs, `.env.example`, shared types/schemas, SQLite persistence layer + PostgreSQL/Supabase migrations, crypto vault, auth (`scrypt` + hashed DB sessions + RBAC + CSRF + rate limits), audit logging.
3. **Phase 2 — VANTA Core**: AI provider abstraction (Gemini, OpenAI, Anthropic, Local Rule Planner), router with timeouts/retries/fallbacks/cost tracking, intent interpretation, task planner, structured responses.
4. **Phase 3 — Specialist Agent Framework**: All 8 specialist agents with role definitions, permission profiles, tool allowlists, limits, structured inter-agent messages, claim verification status, execution history.
5. **Phase 4 — Autonomy Engine & Governance**: Full 5-mode autonomy engine, background queue worker with exponential backoff & idempotency, independent policy engine, human & `adult_authorizer` approval queue, global emergency kill switch, verification evidence recording.
6. **Phase 5 — CARAVAN Workspace & Integrations**: Real CRUD for CARAVAN pre-launch overview, growth dashboard (honest unavailable metrics), outreach with opt-out rules, marketing calendar, funding intelligence, technical operations, and 12-service integration registry with encrypted vault & real local read-only Git repo inspection.
7. **Phase 6 — Memory & Financial Governance**: 4-category memory system with FTS5 search, provenance/confidence/verification/review policies, secret blocking; Financial Control Centre with configurable ₦100,000 CARAVAN planning proposal, threshold alerts, daily reconciliation, AI usage cost tracking.
8. **Phase 7 — Arctic Aurora UI**: Complete responsive React UI across all 9 navigation sections with central animated VANTA orb, glassmorphic icy-blue aesthetic, voice input support where browser API is available, mobile drawer navigation, and WCAG-conscious contrast/semantics.
9. **Phase 8 — Hardening & Release Verification**: Automated test suite covering all 24 required test scenarios (auth failures, unauthorized agent access, duplicate execution, expired creds, invalid model output, provider outage, DB failure, network interruption, prompt injection, budget exceeded, unapproved financial/external action, kill switch stop/reactivate, etc.), typecheck, lint, security scan, production build, and live browser verification.

---

## 8. Credentials & External Dependencies Breakdown

### Can Be Built & Verified Without Credentials (Now)
- Full-stack application shell, Arctic Aurora responsive UI, all 9 screens.
- Auth, RBAC, `adult_authorizer` gating, session security, CSRF, rate limiting, headers, encrypted credential vault.
- Local persistent SQLite database + full PostgreSQL/Supabase migration SQL.
- All 8 specialist agents, inter-agent messaging, permissions, limits, metrics.
- Independent policy engine, approval queue, kill switch, audit log.
- Background task queue with idempotency, retries, backoff, verification.
- Deterministic local planner + real Gemini/OpenAI/Anthropic HTTP adapters.
- 4-category memory system with FTS5 search and secret-detection guard.
- Full CARAVAN pre-launch workspace & ₦100,000 financial governance centre.
- Integration registry with real capability schemas and local Git repo inspection.
- Automated test suite, typecheck, lint, and production build.

### Requires Your Action / Credentials Later
- **AI Provider API Key(s)**: `GEMINI_API_KEY`, `OPENAI_API_KEY`, and/or `ANTHROPIC_API_KEY` for live LLM reasoning.
- **Production Database**: Supabase project or PostgreSQL `DATABASE_URL` (+ `pgvector` extension enabled) for cloud persistence.
- **Production Secret**: Strong random `VANTA_MASTER_KEY` (32-byte hex/base64) for AES-256-GCM secret vault encryption.
- **Hosting / Background Runtime**: Persistent compute host (e.g., Cloud Run / Fly / Render / Railway / VPS) or managed durable queue (Trigger.dev / Inngest / Cloudflare Workflows) for 24/7 execution.
- **External Integrations (OAuth / API tokens)**: Gmail, WhatsApp Business API (authorised provider), Google Calendar, Metricool, Meta Ads, Google Ads, CARAVAN backend API URL + token, Cloudflare, Vercel, GitHub fine-grained token.
- **Adult Authorization Account**: For legal, payment, contract, financial-account, and ad-spend execution approvals where required.

---

## 9. Complexity Estimate

- **Overall Complexity:** High (multi-agent orchestration, policy enforcement outside the model, durable task lifecycle, financial controls, secure auth/vault, 9-view responsive UI, dual SQLite/Postgres schema).
- **Strategy:** Deliver a rock-solid, strictly honest, fully tested operational foundation in controlled phases with zero fake capabilities.
