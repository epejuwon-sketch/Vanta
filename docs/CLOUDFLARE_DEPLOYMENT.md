# Cloudflare Workers Deployment Guide (Frontend Static Assets)

## Why the First Cloudflare Build Failed

1. **Unpushed GitHub branch:** `origin/main` on GitHub (`epejuwon-sketch/Vanta`) only contained `README.md` (`dcaabc5`), so Cloudflare cloned an empty repo with no `package.json` or frontend code.
2. **Missing Wrangler config:** There was no `wrangler.jsonc` pointing Cloudflare Workers Static Assets to `./dist/client`.
3. **Missing build command:** Cloudflare Workers Builds ran `npx wrangler deploy` without first installing dependencies and building the Vite frontend.

## Required Architecture Note

- **Frontend (`src/client` -> `dist/client`)**: React 19 + Vite static SPA. Deploys directly to **Cloudflare Workers Static Assets** using [`wrangler.jsonc`](../wrangler.jsonc).
- **Backend (`src/server/index.ts`)**: Long-running **Node.js 22** server using `@hono/node-server`, `node:sqlite` / TCP `pg`, `node:fs` migrations, and `setInterval` (`WorkerRuntime`). It **cannot** run directly inside a Cloudflare Worker isolate without refactoring (or hosting it on a Node.js runtime such as Cloud Run, Render, Railway, Fly.io, or a VPS and routing `/api/v1/*` to it).

## Cloudflare Workers Builds Dashboard Settings

In **Workers & Pages -> your Worker -> Settings -> Build**:

- **Build command:** `npm ci --ignore-scripts && npm run build:client`
- **Deploy command:** `npx wrangler deploy`
- **Root directory:** `/` (repo root)
- **Worker name:** Ensure `"name"` in `wrangler.jsonc` matches your Worker's exact name in the Cloudflare dashboard.

## How the Cloudflare Worker Works Now

[`src/worker.ts`](../src/worker.ts) runs a **self-contained Hono API** directly inside the Cloudflare Worker (zero Node.js built-ins):

- **Sign-in temporarily disabled:** Controlled by `"VANTA_DISABLE_AUTH_TEMP": "true"` in `wrangler.jsonc`. Flip to `"false"` to re-enable sign-in. Even while bypassed, `isAdultAuthorizer` stays `false`, so financial/legal/adult-only actions remain blocked.
- **Storage honesty:** Edge state currently lives in **temporary Worker isolate memory** (resets on cold starts / across edge nodes). It is **not** durable PostgreSQL/D1 storage.
- **Optional live AI:** Add `GEMINI_API_KEY` in **Cloudflare Worker -> Settings -> Variables & Secrets** (as an encrypted Secret) to enable live Gemini planning on `/api/v1/command`. Otherwise VANTA uses the deterministic local planner honestly.
- **Optional full backend upgrade:** Set `BACKEND_ORIGIN` (`https://<your-node-server>`) in Cloudflare Worker Variables & Secrets to automatically proxy all `/api/*` requests to the full Node.js + PostgreSQL server (`src/server/index.ts`) with zero code changes.

## Important Security & Environment Notes

- **Repository visibility:** `github.com/epejuwon-sketch/Vanta` is currently **PUBLIC**. Never commit secrets, passwords, `.env`, or real credentials.
- Do **not** enter real secrets or sensitive customer data while `VANTA_DISABLE_AUTH_TEMP` is `"true"`.
- Always create real owner accounts via the `/auth/setup` form (or `VANTA_BOOTSTRAP_*` server environment variables) once durable auth is re-enabled.
