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

## Important Security & Environment Notes

- **Repository visibility:** `github.com/epejuwon-sketch/Vanta` is currently **PUBLIC**. Never commit secrets, `.env`, or real credentials.
- Push local `main` to `origin/main` only when you are ready to trigger Cloudflare Workers Builds and GitHub Actions CI.
- Once the Node.js backend is hosted separately, configure API proxying/routing (and matching `VANTA_ALLOWED_ORIGINS` + `VANTA_COOKIE_SECURE=true`) so `/api/v1/*` reaches the backend over HTTPS.
