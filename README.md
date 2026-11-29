# studNet

The four-pillar student network: Feed, Academics, Messages, Opportunities.

## Architecture

- `apps/web` - Next.js 16 App Router web app
- `apps/api` - NestJS API, Prisma/PostgreSQL, cookie auth, Socket.IO, R2 signed uploads
- `apps/worker` - BullMQ worker
- `packages/shared` - shared types and constants

External services: Neon PostgreSQL, Upstash Redis, Cloudflare R2, Sentry.

## Local setup

```powershell
npm install
npm run prisma:generate
docker compose up -d postgres redis
copy .env.example .env
npm run prisma:deploy
npm run dev
```

Web: `http://localhost:3000`; API health: `http://localhost:4000/api/v1/health`; worker probes:
`http://localhost:8081/health` and `http://localhost:8081/ready` (start it separately with
`npm run dev:worker`).
Registration is open in local development. Seeding is disabled unless `ALLOW_DEV_SEED=true` and no demo
accounts are created.

## Environments

| | Local | Staging | Production |
|---|---|---|---|
| Web | `localhost:3000` | Vercel preview | `studnet-one.vercel.app` |
| API | `localhost:4000` | `studnet-api-staging.fly.dev` | `studnet-api.fly.dev` |
| Worker | `npm run dev:worker` | `studnet-worker-staging` | `studnet-worker` |
| Database / Redis | Docker | separate Neon + Upstash | Neon + Upstash |

Each environment has its own database, Redis, and JWT secrets. Use `.env.example` locally,
`.env.staging.example` / `.env.production.example` as checklists. Full detail:
**[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** · **[docs/OPERATIONS.md](docs/OPERATIONS.md)**.

## Deployment

- **Backend (Fly.io)**: `flyctl deploy --config fly.api.toml --remote-only` and
  `--config fly.worker.toml`. `prisma migrate deploy` runs as a Fly `release_command`, so a
  failing migration aborts the release before traffic shifts. Staging equivalents:
  `fly.api.staging.toml` / `fly.worker.staging.toml`.
- **Automation**: pull requests run CI only (typecheck, build, API integration against a
  throwaway Postgres, Playwright). Merging to `main` deploys staging and smoke-tests it.
  Production ships only through a manual `workflow_dispatch` with the `production` GitHub
  Environment approval. Set `FLY_API_TOKEN` as a GitHub secret.
- **Frontend (Vercel)**: builds `apps/web` with `NEXT_PUBLIC_API_ORIGIN=https://studnet-api.fly.dev`
  and `NEXT_PUBLIC_SENTRY_DSN`. `NEXT_PUBLIC_*` values are baked in at build time, so redeploy
  after changing them. Add the Vercel domain to `APP_ORIGIN` on the API so CORS and
  cross-site cookies work.

Required API secrets (Fly secrets): `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `REDIS_URL`,
`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `APP_ORIGIN`, `API_ORIGIN`. Optional: `SENTRY_DSN` +
`SENTRY_ENVIRONMENT` for error reporting, and `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_URL` for presigned media uploads (uploads return
400 when unset). The API fails closed if `DATABASE_URL` or production `REDIS_URL`/JWT secrets are
absent.

`WORKER_HEALTH_PORT` (default `8081`) exposes the worker's `/health` (liveness) and `/ready`
(Redis + BullMQ state) probes; `fly.worker*.toml` and `docker-compose.yml` wire them to platform
checks.

Socket.IO uses the Upstash Redis adapter and must run on a persistent API machine
(`auto_stop_machines = false`, `min_machines_running = 1`).

## Security defaults

- HttpOnly cookies with refresh token rotation
- Argon2id password hashing
- Helmet security headers, CORS allowlist, rate limiting
- Backend authorization on private resources
- Zod input validation
- No hardcoded demo users or fallback auth in production

## Verification

```powershell
npm run typecheck
npm run build
npm run test:api       # API integration: needs Postgres + Redis (Docker), runs migrations first
npm run smoke          # needs the dev server (web + API) running
npm run test:e2e       # Playwright; needs API + Postgres running
```

`npm run test:api` (`scripts/api-integration.sh`) applies every migration to an empty database,
boots the compiled API, then checks health/readiness, registration + cookies, session
persistence, logout invalidation, refresh rotation, 401 on protected routes, and that error
bodies carry no stack traces. CI runs it with throwaway Postgres/Redis service containers, so it
never touches a real database.

`npm run test:e2e` drives the Next.js app against a live API, so start `npm run dev` (or
`docker compose up`) with Postgres/Redis first.