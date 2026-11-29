# studNet — Operations Runbook

Day-two operations: health checks, logs, monitoring, backups, recovery, rollback.

## 1. Health and availability

| Endpoint | Meaning | Expected |
|---|---|---|
| `GET https://studnet-api.fly.dev/api/v1/health` | liveness, no dependencies | `200 {"status":"ok"}` |
| `GET .../api/v1/health/ready` | Postgres + Redis | `200` when both up, `503` otherwise |
| `http://<worker>:8081/health` | worker process alive | `200` |
| `http://<worker>:8081/ready` | Redis `PING` + BullMQ running | `200`, else `503` |

Fly runs the API health check every 15s and readiness every 30s; the worker's `/ready` is
checked every 15s. A machine that fails readiness is pulled from the proxy pool.

Quick triage:

```bash
flyctl status -a studnet-api
flyctl checks list -a studnet-api
flyctl machines list -a studnet-worker
curl -fsS https://studnet-api.fly.dev/api/v1/health/ready
```

## 2. Logs and monitoring

Backend logs (structured JSON lines, plus Nest route mapping on boot):

```bash
flyctl logs -a studnet-api                 # follow live
flyctl logs -a studnet-api --no-tail       # history
flyctl logs -a studnet-worker
flyctl ssh console -a studnet-api -C 'npx prisma migrate status'
```

Frontend logs: Vercel dashboard → project → **Deployments → Functions → Logs**, or
`vercel logs <deployment-url>`.

Sentry (once `SENTRY_DSN` is set):

- API: unhandled exceptions (`Sentry.captureException` in the bootstrap catch and the global
  exception filter) with `environment` from `SENTRY_ENVIRONMENT`.
- Worker: failed jobs and unhandled rejections, plus a breadcrumb per processed job.
- Web: `NEXT_PUBLIC_SENTRY_DSN` for browser errors.
- Filter by `environment:production` / `environment:staging` to separate releases.

What to watch:

| Signal | Where | Action |
|---|---|---|
| `health/ready` 503 | curl / Fly checks | check Neon + Upstash status pages |
| "could not find a good candidate" | Fly proxy logs | no healthy machine — redeploy or restart |
| `job.failed` repeated | worker logs | inspect job name + error, check queue depth |
| 429 spikes | API logs / Sentry | confirm rate limits and client IP via `TRUST_PROXY_HOPS` |
| `Redis adapter unavailable` | API boot log | adapter fell back to single instance |

## 3. Backups and restore

Neon provides automatic continuous backups and point-in-time restore for the retention window
of the project plan (check **Project → Settings → Backup & Restore** for the exact window).
Backups are managed by Neon; there is no backup job in this repo to maintain.

On-demand logical backup (safe, read-only source):

```bash
pg_dump --format=custom --no-owner --no-privileges \
  --file "studnet-$(date +%F).dump" \
  "$DATABASE_URL_UNPOOLED"
```

Restore into a **new** database (never overwrite production in place):

```bash
createdb -h <new-host> -U <user> studnet_restore
pg_restore --no-owner --no-privileges --dbname "postgresql://<user>:<pass>@<new-host>/studnet_restore" studnet-2026-11-29.dump
# point a staging API at it, verify, then swap production only if approved
```

Point-in-time restore (data loss/corruption):

1. Neon console → **Branches → Restore** → choose timestamp → restore into a new branch.
2. Validate the branch (`prisma migrate status`, spot-check rows).
3. Repoint `DATABASE_URL`/`DATABASE_URL_UNPOOLED` Fly secrets at the restored branch and redeploy.
   This is a production change and needs approval.

Recovery drill (do this quarterly, on staging): restore yesterday's branch, run
`prisma migrate status`, boot a staging API against it, and confirm login + feed load.
Never run `prisma migrate reset` against staging or production — it drops the schema.

## 4. Rollback

Backend (image rollback, no rebuild):

```bash
flyctl releases -a studnet-api
flyctl releases rollback <version> -a studnet-api    # e.g. flyctl releases rollback 12 -a studnet-api
flyctl status -a studnet-api
```

Worker: same commands with `-a studnet-worker`, plus `flyctl machines list -a studnet-worker`
to confirm one machine is running afterwards.

Frontend: Vercel → **Deployments → previous deployment → Promote to Production** (instant
rollback, no rebuild).

Database migrations are **forward-only**. A rollback reverts application code, not schema. If
a release shipped a bad migration, write a corrective migration and deploy it forward; never
hand-edit `_prisma_migrations` and never restore an older schema over newer data.

## 5. Incident runbooks

**API is unreachable (`connection refused` / "could not find a good candidate")**

1. `flyctl status -a studnet-api` — machines `started` but checks `critical` means the process
   is not listening on `PORT`.
2. `flyctl logs -a studnet-api --no-tail` — look for the last "API listening on" line, a crash,
   or a boot failure (`JWT_ACCESS_SECRET must be configured`, `REDIS_URL must be configured`).
3. `flyctl checks list -a studnet-api` for the exact check output.
4. Recover with `flyctl apps restart studnet-api` (or redeploy). If boot fails, fix the secret
   or config first — a restart will not fix a missing secret.

**Worker not processing jobs**

1. `flyctl machines list -a studnet-worker` — zero machines means it was never deployed.
2. `curl` the internal `/ready` via `flyctl logs`; 503 with `redis: down` points at Upstash.
3. Check Upstash dashboard for connection limits; BullMQ requires `maxRetriesPerRequest: null`.
4. Inspect failed jobs in the queue (`studnet-jobs`) before requeueing — a poison job will loop.

**Database connection errors**

1. `GET /api/v1/health/ready` → `{"checks":{"database":"down"}}`.
2. Neon console → compute status, connection count (pooler saturation), storage.
3. Verify `DATABASE_URL` still has the pooled host + `sslmode=require`.
4. Suspend non-critical traffic; do not restart-loop the API against a saturated pooler.

**Redis/Upstash down**

Rate limiting and the Socket.IO adapter degrade; HTTP keeps serving. Confirm with `/ready`
(`redis: down`), check Upstash limits, and avoid scaling API machines until Redis recovers.

## 6. Security checklist

- [x] HTTPS enforced by Fly (`force_https = true`) and Vercel.
- [x] JWT cookies are `HttpOnly`; `Secure` forced in production; `SameSite=None` only when
      `CROSS_SITE_COOKIES=true` (required for Vercel↔Fly domains).
- [x] Refresh tokens rotate and are stored hashed per session; logout revokes the session.
- [x] CORS is an explicit allowlist (`APP_ORIGIN`, `WEB_ORIGIN`, `CORS_EXTRA_ORIGINS`) with
      `credentials: true`; localhost is only added outside production.
- [x] Rate limiting via `@nestjs/throttler` with tighter auth limits.
- [x] Helmet headers; `TRUST_PROXY_HOPS` set so client IPs are real.
- [x] Secrets only in Fly secrets / Vercel env / GitHub secrets. `.env`, `.vercel/`, `.neon`,
      `.fly-token` are gitignored.
- [x] Production error responses are sanitised by `AllExceptionsFilter` (no stack traces).
- [x] Upload signing requires auth, restricts content types to png/jpeg/webp/gif, caps size at
      10 MB, and scopes keys to `uploads/<userId>/`.
- [ ] Confirm the R2 bucket is not publicly writable and that read access matches intent.
- [ ] Confirm no production secrets appear in CI logs.
- [ ] Rotate any secret that has ever been pasted into a chat or log file.

## 7. Test matrix — deployed services (2026-11-29, post-recovery)

| Check | Local | Deployed production |
|---|---|---|
| typecheck / build | ✅ passes | deployed via `flyctl deploy` |
| Fly config validity (4 files) | ✅ valid | applied |
| API liveness | ✅ 200 in-process | ✅ `200 {"status":"ok"}` |
| API readiness | ✅ 503 without DB (expected) | ✅ `200 database:up redis:up` |
| Registration | ✅ in-process harness | ✅ `201` |
| Login | — | ✅ `200` + HttpOnly cookies (no `Domain`) |
| Refresh rotation | — | ✅ `200` |
| Session persistence (`/auth/me`) | — | ✅ `200`, email matched |
| Logout invalidation | — | ✅ `204`, then `/auth/me` → `401` |
| Protected route without auth | — | ✅ `401` |
| R2 signed upload | — | ✅ `201` with presigned URL |
| Realtime WebSocket | — | ✅ connected; non-member join → `Forbidden` |
| Background job | — | ✅ `job.completed` in worker logs |
| CORS preflight | — | ✅ allow-origin + credentials |
| Frontend bundle API origin | — | ✅ contains `studnet-api.fly.dev` |
| Worker health probe | — | ✅ `worker-ready` passing (1/1) |
| Migrations | — | ✅ schema up to date (5/5) |
| `scripts/api-integration.sh` | ⚠️ needs Docker (unavailable here) | runs in CI |
| Playwright e2e | ⚠️ needs Docker (unavailable here) | runs in CI |

Note: two clearly-labelled probe accounts (`qa.probe.*@example.test`) were created during
verification and remain in the production database; they can be deleted on request.

