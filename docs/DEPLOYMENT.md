# studNet — Deployment Guide

Operational reference for the three environments. Written after auditing the live
configuration on 2026-11-29; anything marked **BLOCKED** is not deployed or not verified.

## 1. Architecture

| Layer | Provider | Production | Staging |
|---|---|---|---|
| Web (Next.js) | Vercel | `studnet-one.vercel.app` | Vercel preview / separate project |
| API (NestJS) | Fly.io | app `studnet-api` (`fly.api.toml`) | app `studnet-api-staging` (`fly.api.staging.toml`) |
| Worker (BullMQ) | Fly.io | app `studnet-worker` (`fly.worker.toml`) | app `studnet-worker-staging` (`fly.worker.staging.toml`) |
| PostgreSQL | Neon | production branch/database | separate database or Neon branch |
| Redis | Upstash | production database | separate database |
| Object storage | Cloudflare R2 | `studnet-media` | `studnet-media-staging` |
| Errors/traces | Sentry | project + `production` env | same project + `staging` env |

Traffic path:

```
browser ──HTTPS──> Vercel (Next.js) ──fetch + cookies──> Fly API (8080)
                                                ├──> Neon Postgres (Prisma, pooled)
                                                ├──> Upstash Redis (rate limits, Socket.IO adapter)
                                                └──> BullMQ queue ──> Fly worker ──> Neon / R2
browser ──WSS──> Fly API (Socket.IO, same origin as API)
```

Operationally important:

- The API is **single-region and always-on** (`min_machines_running = 1`,
  `auto_stop_machines = false`) because Socket.IO needs long-lived connections.
- The worker exposes **no public HTTP service**; only internal probes on `WORKER_HEALTH_PORT`.
- `NEXT_PUBLIC_API_ORIGIN` is baked into the Next.js bundle at build time. Changing the API
  hostname requires a **web redeploy**, not just a Vercel env edit.

## 2. Environments

| | Development | Staging | Production |
|---|---|---|---|
| Purpose | local work | pre-release verification | real users |
| Web | `localhost:3000` | Vercel preview deployment | `studnet-one.vercel.app` |
| API | `localhost:4000` | `studnet-api-staging.fly.dev` | `studnet-api.fly.dev` |
| Database | local Docker Postgres | separate Neon database | Neon production database |
| Redis | local Docker Redis | separate Upstash database | Upstash production database |
| JWT secrets | dev defaults in code | staging-only values | production-only values |
| Trigger | manual | push to `main` (auto) | manual dispatch + approval |

Isolation rules that must not be relaxed:

1. **Never** point `DATABASE_URL` at the production database from a laptop, a test run, or
   CI. `scripts/api-integration.sh` only ever uses a throwaway Postgres service container.
2. `prisma migrate dev` / `prisma migrate reset` are **development-only**. Against staging or
   production use `prisma migrate deploy` (wired into `fly.api*.toml` as a release command).
3. Each environment has its own JWT secrets. Rotating one must not rotate the others.
4. Staging uses a separate R2 bucket; never share the production bucket.

## 3. Configuration map

| File | Purpose |
|---|---|
| `.env.example` | local development |
| `.env.staging.example` | staging values (placeholders only) |
| `.env.production.example` | production values (placeholders only) |
| `fly.api.toml` / `fly.api.staging.toml` | API machine, health checks, release command |
| `fly.worker.toml` / `fly.worker.staging.toml` | worker machine, internal probes |
| `.github/workflows/ci.yml` | validation, API integration tests, Playwright e2e |
| `.github/workflows/deploy.yml` | staging on merge, production by approval |
| `vercel.json` | build command, output directory |

No file in this repo may contain a real secret; secrets live in Fly secrets, Vercel
environment variables, or GitHub Actions secrets.

## 4. Environment variable reference

API (`apps/api`):

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | Neon **pooled** string (`-pooler` host, `?pgbouncer=true&sslmode=require`) |
| `DATABASE_URL_UNPOOLED` | recommended | direct host, used for migrations |
| `REDIS_URL` | yes in production | `rediss://` for Upstash; boot fails in production without it |
| `JWT_ACCESS_SECRET` | yes | ≥32 random chars, distinct per environment |
| `JWT_REFRESH_SECRET` | yes | independent from the access secret |
| `APP_ORIGIN` | yes | web origin(s) allowed by CORS (comma-separated) |
| `WEB_ORIGIN` | optional | extra web origin(s), defaults to `APP_ORIGIN` |
| `CORS_EXTRA_ORIGINS` | optional | additional comma-separated allowlist entries |
| `API_ORIGIN` | optional | public API origin for absolute links |
| `PORT` | no | defaults to `8080` |
| `NODE_ENV` | yes | `production` on Fly (fails closed on missing secrets) |
| `TRUST_PROXY_HOPS` | recommended | `1` behind Fly so rate limits see the real client IP |
| `CROSS_SITE_COOKIES` | production | `true` → `SameSite=None; Secure` for Vercel↔Fly cookies |
| `SESSION_COOKIE_SECURE` | production | forced `true` when `NODE_ENV=production` |
| `SESSION_COOKIE_DOMAIN` | no | leave unset unless web and API share a registrable domain |
| `SOCKET_REDIS_ADAPTER` | optional | on by default; `false` forces single-instance mode |
| `SENTRY_DSN` | optional | enables `@sentry/node` reporting |
| `SENTRY_ENVIRONMENT` | optional | `production` / `staging`; falls back to `NODE_ENV` |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_URL` | for uploads | without them `POST /uploads/sign` returns 400 |
| `AUTH_SHORT_LIMIT`, `AUTH_MEDIUM_LIMIT`, `THROTTLE_SHORT_LIMIT`, `THROTTLE_MEDIUM_LIMIT` | optional | rate-limit tuning |
| `ALLOW_DEV_SEED` | dev only | seeding needs `true` and a non-production `NODE_ENV` |

Worker (`apps/worker`): `REDIS_URL`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT`,
`WORKER_HEALTH_PORT`, `NODE_ENV`.

Web (`apps/web`): `NEXT_PUBLIC_API_ORIGIN`, `NEXT_PUBLIC_SENTRY_DSN`.

Set sensitive values with `flyctl secrets set` rather than `[env]`; `[env]` values are stored
in the app's machine configuration.

## 5. Database (Neon)

Connection requirements:

- SSL is mandatory: Neon rejects plaintext. Use `sslmode=require` (add `&channel_binding=require`
  if the driver supports it).
- Prisma through PgBouncer needs `pgbouncer=true` on the pooled URL and **no** prepared
  statement caching; keep migrations on the direct host.
- Prisma 6 connects fine to Neon over the pooled endpoint; the direct endpoint is only needed
  for migrate/introspect.

Migrations:

```bash
npx prisma migrate status  --schema apps/api/prisma/schema.prisma   # read-only, safe anywhere
flyctl deploy --config fly.api.toml --remote-only                  # release_command runs migrate deploy
```

`release_command` runs **before** traffic shifts to the new version, so a failing migration
aborts the release instead of shipping a half-migrated app. Verify with:

```bash
flyctl ssh console -a studnet-api -C 'npx prisma migrate status'
```

Current migration history: `20260101000000_init`, `20260102000000_content`,
`20260103000000_follow`, `20261125120000_search_trgm`, `20261129130000_foundation_indexes`.

Indexes already defined in `schema.prisma` cover the hot paths: `Post(createdAt)`,
`Post(authorId)`, `Message(conversationId, createdAt)`, `Conversation(updatedAt)`,
`Notification(userId, read)`, `Follow(followerId, followingId)` unique + `Follow(followingId)`,
`PostLike`/`PostSave` composite uniques, plus trigram search indexes from the trgm migration.

Backups, restore and recovery drills: see [OPERATIONS.md](OPERATIONS.md#3-backups-and-restore).

## 6. Backend deployment (Fly.io API)

One-time setup:

```bash
flyctl apps create studnet-api
flyctl secrets set -a studnet-api \
  DATABASE_URL=... DATABASE_URL_UNPOOLED=... REDIS_URL=... \
  JWT_ACCESS_SECRET=... JWT_REFRESH_SECRET=... \
  APP_ORIGIN=https://studnet-one.vercel.app API_ORIGIN=https://studnet-api.fly.dev \
  CROSS_SITE_COOKIES=true SESSION_COOKIE_SECURE=true TRUST_PROXY_HOPS=1 \
  SENTRY_DSN=... SENTRY_ENVIRONMENT=production \
  R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... \
  R2_BUCKET=studnet-media R2_PUBLIC_URL=...
```

Deploy and verify:

```bash
flyctl deploy --config fly.api.toml --remote-only
flyctl status -a studnet-api            # machines healthy, checks passing
curl -fsS https://studnet-api.fly.dev/api/v1/health
curl -fsS https://studnet-api.fly.dev/api/v1/health/ready   # database + redis
flyctl logs -a studnet-api
```

The container runs `node apps/api/dist/main.js`, binds the platform-provided `PORT`, and
trusts `TRUST_PROXY_HOPS` proxies so secure cookies and rate limits use the real client IP.

## 7. Worker deployment (Fly.io)

```bash
flyctl apps create studnet-worker
flyctl secrets set -a studnet-worker \
  REDIS_URL=... SENTRY_DSN=... SENTRY_ENVIRONMENT=production
flyctl deploy --config fly.worker.toml --remote-only
flyctl machines list -a studnet-worker   # expect exactly one started machine
```

The worker does **not** imply working just because Redis answers: `/ready` returns 503 unless
Redis responds to `PING` **and** the BullMQ `Worker` reports `isRunning()`. Unknown job names
throw, which BullMQ retries with backoff; failures are reported to Sentry and logged as
`job.failed`.

## 8. Frontend connection (Vercel)

Required project environment variables:

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_API_ORIGIN` | `https://studnet-api.fly.dev` (staging: `https://studnet-api-staging.fly.dev`) |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry DSN for the web project |

`vercel.json` builds `apps/web` with `npm run build:shared && npm run prisma:generate && npm run build:web`.
Because `NEXT_PUBLIC_*` values are inlined at build time, **redeploy after changing them**.

The single API client is `apps/web/lib/api.ts`:

- every request uses `credentials: 'include'` so HttpOnly cookies are sent cross-site;
- `401` triggers exactly one `POST /auth/refresh` retry before surfacing the error;
- requests time out after 10s and throw `ApiError` instead of hanging;
- there is no second client — do not add one.

Checklist: `APP_ORIGIN` on the API must contain the deployed Vercel origin, otherwise CORS
blocks the request and `SameSite=None` cookies are dropped.

## 9. Realtime (Socket.IO)

- Transport: WebSocket with long-polling fallback on the API host.
- Auth: handshake `auth.accessToken`; the server verifies the JWT, requires `type === 'access'`,
  reloads the user and rejects inactive accounts.
- Membership: `conversation:join` and `message:send` re-check `ConversationParticipant` before
  emitting; messages are written in a transaction before broadcast.
- Multi-instance: `@socket.io/redis-adapter` fans events through Upstash when `REDIS_URL` is
  set and `SOCKET_REDIS_ADAPTER` is not `false`. Emission targets each participant's
  `user:<id>` room so recipients get messages before opening a thread.
- Fly must keep `auto_stop_machines = false` and `min_machines_running = 1`; a suspended
  machine drops every socket. Scaling past one machine is safe **because** the adapter is on —
  confirm the adapter connected (no "Redis adapter unavailable" log) before scaling.

## 10. Deployment automation

```
feature branch ─PR─> CI (typecheck · build · API integration · Playwright) ─> review
merge to main ────> deploy.yml: validate ─> deploy staging ─> smoke staging
release ──────────> manual workflow_dispatch(environment=production,
                     confirm=deploy-production) ─> GitHub Environment
                     "production" required reviewers ─> deploy prod ─> smoke prod
```

GitHub settings required (one-time, manual):

1. Secret `FLY_API_TOKEN` (Fly org deploy token).
2. Environments `staging` and `production`; add required reviewers to `production`.
3. Branch protection on `main`: require the CI workflow to pass before merge.

## 11. Launching staging, step by step

1. **Neon**: create a database (or branch) for staging; copy the pooled + direct strings.
   Do not reuse production.
2. **Upstash**: create a second Redis database; copy the `rediss://` URL.
3. **R2**: create the `studnet-media-staging` bucket plus an API token with object read/write.
4. **Sentry**: add environments `staging`/`production` to the existing project; copy the DSN.
5. **Fly apps**:
   ```bash
   flyctl apps create studnet-api-staging
   flyctl apps create studnet-worker-staging
   ```
6. **Fly secrets for staging** (new JWT secrets, never production's):
   ```bash
   flyctl secrets set -a studnet-api-staging DATABASE_URL=... DATABASE_URL_UNPOOLED=... \
     REDIS_URL=... JWT_ACCESS_SECRET=... JWT_REFRESH_SECRET=... \
     APP_ORIGIN=https://<staging-web> API_ORIGIN=https://studnet-api-staging.fly.dev \
     CROSS_SITE_COOKIES=true TRUST_PROXY_HOPS=1 \
     SENTRY_DSN=... SENTRY_ENVIRONMENT=staging \
     R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=studnet-media-staging
   flyctl secrets set -a studnet-worker-staging REDIS_URL=... SENTRY_DSN=... SENTRY_ENVIRONMENT=staging
   ```
7. **First staging deploy**: merge to `main`, or run the workflow manually with
   `environment=staging`. `release_command` migrates the empty staging database.
8. **Verify**: `curl -fsS https://studnet-api-staging.fly.dev/api/v1/health/ready`,
   `flyctl machines list -a studnet-worker-staging`, then exercise login/upload/messaging.
9. **Vercel staging**: deploy a preview with
   `NEXT_PUBLIC_API_ORIGIN=https://studnet-api-staging.fly.dev`, add that origin to the
   staging `APP_ORIGIN`, and redeploy the API.

## 12. Status after the 2026-11-29 recovery

**Production is operational** (verified against the deployed services, not assumed):

| Item | State |
|---|---|
| API machines | 1 in `iad`, both health checks passing |
| `GET /api/v1/health` | 200 |
| `GET /api/v1/health/ready` | 200 — `database: up`, `redis: up` |
| Worker | 1 machine, `worker-ready` passing, processes jobs |
| Migrations | `Database schema is up to date!` (5/5, incl. `20261129130000_foundation_indexes`) |
| Auth | register 201 · login 200 · refresh 200 (rotation) · me 200 · logout 204 · me-after-logout 401 |
| Uploads | `POST /uploads/sign` 201 with a presigned R2 URL |
| Realtime | WebSocket connect OK; non-member `conversation:join` → `Forbidden` |
| Background | enqueued `email` job → worker logged `job.completed` |
| CORS | preflight allows `https://studnet-one.vercel.app` with credentials |
| Frontend | rebuilt; bundle contains `studnet-api.fly.dev` |

**Staging is live** (API only — see item 1 below):

| Item | State |
|---|---|
| `studnet-api-staging.fly.dev` | 1 machine in `lhr`, `2/2` checks passing |
| Database | Neon `staging` branch (schema-only, no production data), migrations reconciled |
| Redis | separate Upstash database, `rediss://` (TLS is mandatory; plain `redis://` fails) |
| `GET /api/v1/health` | 200 |
| `GET /api/v1/health/ready` | 200 — `database: up`, `redis: up` |
| Auth | register 201 · login 200 · refresh 200 · me 200 · logout 204 · me-after 401 |
| Worker | not deployed (Fly Free plan machine limit) |

Two root causes were fixed (both were invisible to code review):

1. **`app.use(cookieParser)` instead of `app.use(cookieParser())`** — `cookie-parser` exports a
   factory, so the factory ran as middleware, never called `next()`, and *every* HTTP request
   hung forever. The process listened and logged "API listening", which is why the outage looked
   like a platform problem.
2. **Nested `.env` files baked into the image** — `.dockerignore` had `.env` / `.env.*`, which only
   match the repo root. `apps/api/.env` (with `SESSION_COOKIE_DOMAIN=localhost`) shipped inside the
   image and overrode production config, so cookies were issued for `Domain=localhost` and no
   client on a real domain could authenticate. Now excluded with `**/.env` / `**/.env.*`.

Still open (needs credentials or dashboards I do not have):

1. **Staging worker blocked by the Fly Free plan.** The account allows 3 machines: production API
   (1) + production worker (1) + staging API (1) = 3/3, so `studnet-worker-staging` cannot be
   created. Background jobs are untested in staging until either the plan is upgraded
   (`fly.io/change-plan/.../pay-as-you-go-plan`) or a production machine is removed. Staging API,
   database and Redis are all live and healthy regardless.
2. **Staging R2 access keys.** `R2_ACCOUNT_ID` is set on the staging API from the S3 endpoint
   (`c024f3a7…`), but `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` were not supplied, so
   `POST /uploads/sign` returns 400 in staging. Also confirm the bucket name — the endpoint path
   reads `/studnet`, while production uses `studnet-media`.
3. **Staging web origin.** `APP_ORIGIN` on the staging API currently points at the production web
   origin. After the first staging Vercel deployment, set it to that origin and redeploy.
4. **GitHub settings** — `gh` is not installed here, so these need the web UI: secret
   `FLY_API_TOKEN`, environments `staging` + `production` (required reviewers on `production`),
   branch protection on `main`.
5. **Sentry** — `SENTRY_DSN` is set on both Fly apps and `SENTRY_ENVIRONMENT` separates staging
   from production; confirm a test error appears in the dashboard and set `NEXT_PUBLIC_SENTRY_DSN`
   in Vercel.
6. **Secret hygiene** — `apps/api/.env` was baked into previously deployed images, and the staging
   Redis credential was shared in plain text. Rotate the Neon password, the production JWT secrets,
   and the staging Redis password when convenient.
7. **Region mismatch** — production Fly `iad` vs Neon `eu-west-2`; staging runs in `lhr` (close to
   Neon). Aligning production is a separate change.
8. **Staging scale-to-zero** — `fly.api.staging.toml` uses `min_machines_running = 0` with
   `auto_stop_machines = 'suspend'`, so the first request after idle has a cold start.





