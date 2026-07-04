# API Reference

Base URL: `http://localhost:4000/api`

All responses are JSON. Errors use a consistent envelope:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "…", "details": {} } }
```

Authentication: send `Authorization: Bearer <token>` for every endpoint except
`/auth/register` and `/auth/login`. Tokens are obtained from those endpoints.

RBAC roles (ascending): `viewer < member < admin < owner`. Write endpoints
require at least `member`; deletes require `admin`.

Pagination: list endpoints accept `?page` (default 1) and `?limit` (default 20,
max 100) and return `{ data, pagination }`.

---

## Auth

### POST /auth/register
Creates an organization and its owner user.
```json
{ "organizationName": "Acme", "name": "Ada", "email": "ada@acme.dev", "password": "min8chars" }
```
→ `201 { token, user }`

### POST /auth/login
```json
{ "email": "ada@acme.dev", "password": "…" }
```
→ `200 { token, user }`

### GET /auth/me
→ `200 { user }`

---

## Projects

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/projects` | viewer | list (paginated) |
| POST | `/projects` | member | `{ name, description? }` |
| GET | `/projects/:id` | viewer | |
| PATCH | `/projects/:id` | member | partial |
| DELETE | `/projects/:id` | admin | cascades to queues/jobs |

---

## Retry policies

| Method | Path | Role |
|---|---|---|
| GET | `/retry-policies?projectId=` | viewer |
| POST | `/retry-policies` | member |
| DELETE | `/retry-policies/:id` | admin |

POST body:
```json
{ "projectId": "…", "name": "exp", "strategy": "exponential",
  "maxAttempts": 4, "baseDelayMs": 1000, "maxDelayMs": 60000, "backoffFactor": 2 }
```

---

## Queues

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/queues?projectId=` | viewer | includes live counts |
| POST | `/queues` | member | see body below |
| GET | `/queues/:id` | viewer | |
| GET | `/queues/:id/stats` | viewer | counts + 24h throughput |
| PATCH | `/queues/:id` | member | config (priority, concurrency, retry policy, …) |
| POST | `/queues/:id/pause` | member | stop claiming |
| POST | `/queues/:id/resume` | member | |
| DELETE | `/queues/:id` | admin | |

POST body:
```json
{ "projectId": "…", "name": "emails", "priority": 10,
  "concurrencyLimit": 5, "defaultMaxAttempts": 3,
  "visibilityTimeoutSec": 300, "retryPolicyId": null }
```

---

## Jobs

### POST /queues/:queueId/jobs — enqueue (role: member)
Discriminated on `kind`:

```jsonc
// immediate
{ "kind": "immediate", "type": "echo", "payload": { "x": 1 } }

// delayed (ms from now)
{ "kind": "delayed", "type": "sleep", "payload": {}, "delayMs": 5000 }

// scheduled (absolute ISO time)
{ "kind": "scheduled", "type": "report", "payload": {}, "runAt": "2026-01-01T00:00:00Z" }

// recurring (cron) -> creates a scheduled_jobs definition
{ "kind": "recurring", "type": "digest", "cron": "*/5 * * * *", "timezone": "UTC" }

// batch (parent + children)
{ "kind": "batch", "jobs": [ { "type": "echo", "payload": {} }, { "type": "sleep" } ] }
```
Optional per-job: `priority`, `maxAttempts`, `idempotencyKey`.

### GET /jobs
Filters: `queueId`, `status`, `kind`, `type`, plus pagination.
→ `{ data: Job[], pagination }`

### GET /jobs/:id
→ full job + `executions[]` (retry history) + recent `logs[]`.

### GET /jobs/:id/logs
→ `{ data: LogRow[] }` (chronological).

### POST /jobs/:id/retry  (member)
Requeues a `failed` / `dead` / `cancelled` job; clears the DLQ requeue marker.

### POST /jobs/:id/cancel  (member)
Cancels a `queued` / `scheduled` / `failed` job.

---

## Dead Letter Queue

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/queues/:queueId/dlq` | viewer | paginated dead entries |
| POST | `/dlq/:jobId/requeue` | member | reset attempts, requeue |

---

## Workers

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/workers` | viewer | liveness derived from heartbeat staleness |
| GET | `/workers/:id` | viewer | + recent heartbeats |

---

## Metrics

### GET /metrics
Org-wide snapshot for the dashboard:
```json
{
  "jobs": { "pending", "active", "completed", "failed", "dead", "total" },
  "workers": { "total", "online", "stale", "activeJobs" },
  "queues": { "total", "paused" },
  "performance": { "avgDurationMs", "maxDurationMs" },
  "throughput": [ { "hour": "…", "completed": "N" } ]
}
```

---

## Health

### GET /health (no auth)
→ `{ "status": "ok", "ts": "…" }`
