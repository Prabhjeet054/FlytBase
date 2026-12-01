# Live Incident Response

pnpm workspace for Live Incident Response, a FlytBase hiring assignment. Outsiders join one live incident by link and share a single live picture with the drone operator's team.

## Setup

1. Install Node.js 20.19 or newer (`nvm use` reads `.nvmrc`).
2. Enable pnpm (`corepack enable`, or install pnpm 10).
3. Start Postgres: `docker compose up -d`
4. Install dependencies: `pnpm i`
5. Copy env: `cp .env.example .env` and replace the `change-me` secrets.
6. Start the server, web app, and simulator: `pnpm dev`

- Web: http://localhost:5173
- Server health: http://localhost:3001/health
- Simulator: logs `simulator ready` and waits

## Scripts

| Script           | What it does                                 |
| ---------------- | -------------------------------------------- |
| `pnpm dev`       | Runs server, web, and simulator in parallel  |
| `pnpm build`     | Builds `@lir/shared`, then the apps          |
| `pnpm lint`      | ESLint and Prettier                          |
| `pnpm typecheck` | `tsc --noEmit` in every package              |
| `pnpm test`      | Vitest                                       |
| `pnpm test:e2e`  | Placeholder until Playwright lands in `e2e/` |

## Layout

- `apps/server` — Fastify and Socket.IO
- `apps/web` — Vite, React 18, TypeScript, Tailwind, React Router, Zustand, and TanStack Query. The shell includes operator, participant, join, and lazy-loaded review views; it caches only the app shell/static assets for offline reloads and does not ask users to install an app.
- `apps/simulator` — drone simulator and participant bots
- `packages/shared` — types, Zod schemas, and the freshness engine (`@lir/shared`)
- `e2e/` — Playwright, added later
- `docs/` — PRD, architecture, and decisions

Dev imports `@lir/shared` from source through the TypeScript path alias. `pnpm build` emits `packages/shared/dist` for the Node apps.
