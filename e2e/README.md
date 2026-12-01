# End-to-end tests

Run `pnpm test:e2e` to execute the Playwright projects:

- `desktop-chrome` — Chromium desktop
- `pixel-7` — Chromium with Pixel 7 mobile emulation
- `iphone-14` — WebKit with iPhone 14 emulation

Set `BASE_URL` to change the preview URL (default `http://127.0.0.1:4173`). Global setup starts Postgres with Docker Compose when `E2E_EXTERNAL_POSTGRES` is not `true`, applies Prisma migrations, builds and serves the web app, starts the API and starts the simulator with `SIMULATOR_MODE=test`. It tears down the processes and any Postgres container it started. Set `E2E_EXTERNAL_POSTGRES=true` when using a CI Postgres service.

Use `pnpm e2e:report` to run the suite and write `e2e/report/moments.md`. The configured HTML report is written to `e2e/playwright-report/index.html`. The report reads moment rows from `docs/PRD.md`; only the supplied `9898: Bot report` moment is currently present, so add the remaining §6 entries there when available. The current join and operator routes are UI-shell previews; `createIncidentAsOperator` and `joinAs` drive those routes until server endpoints and registration fields are available.
