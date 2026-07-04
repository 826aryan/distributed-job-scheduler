# Getting Started — Run, Use & Test Guide

A complete walkthrough for running the Distributed Job Scheduler, using every
feature, and verifying all functionality. Follow the sections in order.

- Backend, worker, scheduler: Node + TypeScript + Express + PostgreSQL
- Dashboard: React + Vite
- Default login (after seeding): **admin@demo.dev / password123**

---

## 0. Prerequisites

| Tool | Version | Check |
|---|---|---|
| Node.js | 18+ | `node --version` |
| npm | 9+ | `npm --version` |
| Docker Desktop | any recent | `docker --version` |

> No Docker? You can point `DATABASE_URL` at any PostgreSQL 14+ instance and skip step 1.

All commands below are run from the repository root:

---

## 1. Start PostgreSQL

```powershell
docker compose up -d
```

Wait until it reports healthy:

```powershell
docker ps            # STATUS should show "healthy" for djs_postgres
```

If Docker Desktop isn't running, launch it first, then re-run the command.

---

## 2. Configure & prepare the backend

```powershell
cd backend
copy ..\.env.example .env     # only needed once
npm install
```

Apply the database schema (tables, indexes, and the atomic-claim / reaper SQL
functions), then load demo data:

```powershell
npm run migrate               # applies 001_init, 002_jobs, 003_functions
npm run seed                  # demo org, project, 2 queues, sample jobs
```

Expected output ends with:

```
Migrations complete.
Seed complete.
  Login: admin@demo.dev / password123
```

---

## 3. Run the three backend services

Open **three separate terminals** (each stays running). From `backend/`:

| Terminal | Command | Purpose |
|---|---|---|
| 1 | `npm run dev` | REST API on http://localhost:4000 |
| 2 | `npm run worker` | Claims & executes jobs (start several for scale) |
| 3 | `npm run scheduler` | Promotes delayed/cron jobs, reaps dead workers |

Health check (in a 4th terminal):

```powershell
curl http://localhost:4000/health     # {"status":"ok",...}
```

> **Scale test:** open another terminal and run `npm run worker` again. Multiple
> workers share the load and never double-process a job (proven in step 7).

---

## 4. Run the dashboard

```powershell
cd frontend
npm install
npm run dev                   # http://localhost:5173
```

Open **http://localhost:5173** and sign in with **admin@demo.dev / password123**
(or click **Create org** to register a fresh organization).

---

## 5. Feature tour (using the dashboard)

### 5.1 Dashboard (system health)
- Live tiles: pending, active, failed, dead, completed, workers online, avg exec time.
- Throughput chart: completed jobs per hour (last 24h).
- Refreshes every 3s.

### 5.2 Projects
- **Projects** → create a project (name + description).
- Each project can own multiple queues and retry policies.

### 5.3 Queues
- **Queues** → pick a project → **+ New queue**.
- Set **priority** (higher runs first), **concurrency limit** (0 = unlimited),
  **default max attempts**.
- **Pause/Resume** a queue from the list — paused queues stop being claimed but
  keep their jobs.

### 5.4 Enqueue every job kind
Open a queue → **Enqueue** tab. Try each `kind`:

| Kind | Fields | Behavior |
|---|---|---|
| immediate | type, payload | runs now |
| delayed | + delayMs | runs after N ms (becomes `scheduled`, promoted by scheduler) |
| scheduled | + runAt | runs at an absolute time |
| recurring | + cron | creates a recurring definition; scheduler materializes runs |

Handlers available for `type`: `echo`, `sleep` (payload `{"ms":N}`),
`flaky` (payload `{"failRate":0..1}`), `always_fail` (always dead-letters).

### 5.5 Watch execution & retries
- **Jobs** tab of the queue, or the global **Jobs Explorer** (filter by status/kind).
- Click a job to see: payload, result, **execution history (every retry attempt)**,
  and **logs**.
- Enqueue a `flaky` job to see retries with exponential backoff; `echo` completes first try.

### 5.6 Dead Letter Queue (DLQ)
- Enqueue an `always_fail` job → after it exhausts `max_attempts` it appears in
  the queue's **Dead Letter** tab (status `dead`).
- Click **Requeue** to send it back to the queue (attempts reset).

### 5.7 Workers
- **Workers** page shows each worker's **liveness** (online / stale / offline),
  **in-flight** count, concurrency, and last heartbeat. Updates every 2s.
- Stop a worker (Ctrl+C in its terminal) and watch it flip to `stale`/`offline`;
  any job it was running is reaped and retried by the scheduler.

### 5.8 Retry policies (optional, per project)
- Reusable retry strategies (`fixed` / `linear` / `exponential`) can be attached
  to a queue so its jobs use custom backoff. Manage via the API (see step 6).

---

## 6. Using the REST API directly (optional)

Get a token and call endpoints. Full reference: [docs/api.md](docs/api.md).

```powershell
# Login -> token
$login = Invoke-RestMethod http://localhost:4000/api/auth/login -Method Post `
  -ContentType application/json `
  -Body '{"email":"admin@demo.dev","password":"password123"}'
$h = @{ Authorization = "Bearer $($login.token)" }

# List queues
$q = (Invoke-RestMethod http://localhost:4000/api/queues -Headers $h).data |
     Where-Object { $_.name -eq "emails" }

# Enqueue one of each kind
Invoke-RestMethod "http://localhost:4000/api/queues/$($q.id)/jobs" -Method Post -Headers $h `
  -ContentType application/json -Body '{"kind":"immediate","type":"echo","payload":{"hi":1}}'
Invoke-RestMethod "http://localhost:4000/api/queues/$($q.id)/jobs" -Method Post -Headers $h `
  -ContentType application/json -Body '{"kind":"delayed","type":"sleep","payload":{"ms":200},"delayMs":3000}'
Invoke-RestMethod "http://localhost:4000/api/queues/$($q.id)/jobs" -Method Post -Headers $h `
  -ContentType application/json -Body '{"kind":"batch","jobs":[{"type":"echo"},{"type":"echo"}]}'
Invoke-RestMethod "http://localhost:4000/api/queues/$($q.id)/jobs" -Method Post -Headers $h `
  -ContentType application/json -Body '{"kind":"recurring","type":"echo","cron":"*/5 * * * *"}'

# Metrics snapshot
Invoke-RestMethod http://localhost:4000/api/metrics -Headers $h | ConvertTo-Json -Depth 4

# Dead letter queue for a queue, then requeue the first entry
$dlq = (Invoke-RestMethod "http://localhost:4000/api/queues/$($q.id)/dlq" -Headers $h).data
if ($dlq.Count) { Invoke-RestMethod "http://localhost:4000/api/dlq/$($dlq[0].jobId)/requeue" -Method Post -Headers $h }
```

---

## 7. Automated tests

```powershell
cd backend
npm test
```

Expected: **7 passing** across 2 suites.

| Test | Proves |
|---|---|
| `src/services/backoff.test.ts` | fixed/linear/exponential backoff math + cap + jitter (no DB) |
| `src/worker/claiming.test.ts` | concurrent workers **never double-claim** a job; queue concurrency limit enforced (needs migrated DB) |

> The claiming test connects to the DB from step 1. If no DB is reachable it
> no-ops so the suite still passes in CI without Postgres.

---

## 8. Verify results directly in the database

```powershell
docker exec djs_postgres psql -U djs -d job_scheduler `
  -c "SELECT type, status, attempts, max_attempts FROM jobs WHERE kind <> 'batch' ORDER BY type;" `
  -c "SELECT type, attempts, last_error FROM dead_letter_queue;" `
  -c "SELECT count(*) AS executions FROM job_executions;"
```

Expected after the seeded run: `echo`/`sleep` = `completed`, `always_fail`/`flaky`
= `dead` with matching DLQ rows, and multiple `job_executions` (one per attempt).

---

## 9. Manual reliability checks

| Scenario | How to trigger | Expected |
|---|---|---|
| No duplicate execution | Run 2+ workers, enqueue many jobs | each job runs once (unique `claimed_by`) |
| Retry with backoff | Enqueue `flaky` (`{"failRate":0.7}`) | retries, delay grows, eventually completes or dead-letters |
| Dead letter | Enqueue `always_fail` | ends `dead`, appears in DLQ |
| Crash recovery | Kill a worker mid-`sleep` job | scheduler reaps expired lease → job retried |
| Backpressure | Set queue concurrency = 1, enqueue several `sleep` | only 1 runs at a time |
| Pause | Pause a queue, enqueue jobs | jobs stay `queued`, none claimed until resumed |

---

## 10. Shut down

```powershell
# Ctrl+C in each Node terminal (API, worker(s), scheduler, frontend)
docker compose down          # stop Postgres (keeps data volume)
docker compose down -v       # stop Postgres AND delete data
```

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `ECONNREFUSED ...:5432` | Postgres not up — `docker compose up -d`, wait for healthy |
| API 500 on startup | Run `npm run migrate` before starting services |
| Dashboard shows "Loading…" forever | Ensure API is running on :4000; check the browser console/network tab |
| No jobs ever run | Start `npm run worker`; ensure the queue isn't paused |
| Delayed/cron jobs never start | Start `npm run scheduler` |
| Login fails | Run `npm run seed`, or register a new org from the UI |
