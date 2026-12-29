# VANTA — Autonomous AI Operating System for CARAVAN

> **Intelligence that executes. Autonomy with control.**

VANTA is a secure, modular, model-agnostic AI operating system designed to coordinate CARAVAN's permitted daily operations through specialist AI agents, independent policy enforcement, persistent memory, human approvals, and financial governance.

CARAVAN is currently in **development and pre-launch readiness**. Billing is disabled and unavailable live analytics are explicitly displayed as unavailable.

## Quick Start (Local, Zero External Credentials Required)

```bash
npm install
npm run build
npm start
```

Open `http://localhost:4320`, create the initial owner account via the setup screen, and begin testing:
- Command Centre with the Arctic Aurora **VANTA Orb**, natural-language instructions, autonomy modes, and voice input (where browser-supported).
- 8 specialist agents with least-privilege permission matrices and inter-agent messages.
- Independent Policy Engine & Global Emergency Kill Switch.
- CARAVAN pre-launch workspace (Business overview, Growth, Outreach with opt-out rules, Marketing drafts, Funding Intelligence, Tech Ops, and ₦100,000 Financial Governance Centre).
- 4-category Memory system with FTS5 search, provenance, assumption separation, and secret-blocking guard.
- Integrations Registry with AES-256-GCM encrypted credential vault and real local read-only Git repo inspection.

## Environment Configuration

Copy `.env.example` to `.env` (never commit `.env`):

- `VANTA_MASTER_KEY` — 32-byte hex key for AES-256-GCM credential vault encryption.
- `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` — optional live AI providers (UI honestly shows *Awaiting configuration* when absent and uses the built-in Deterministic Local Planner).
- `DATABASE_URL` — optional production PostgreSQL / Supabase target (SQL migration ready at `db/migrations/postgres/0001_initial_schema.sql`).

## Verification

```bash
npm run typecheck
npm test
npm run build
```

See [docs/PHASE_0_AUDIT.md](docs/PHASE_0_AUDIT.md) and [docs/CAPABILITY_STATUS.md](docs/CAPABILITY_STATUS.md) for the full audit, risk register, and honest capability status matrix.