# Distributed Job Scheduler

A production-inspired distributed job scheduling platform: multi-tenant projects
and queues, a reliable worker pool with **atomic job claiming**, configurable
retries with backoff, a **dead letter queue**, cron/delayed/batch scheduling, and
a live observability dashboard.

> Stack: **Node.js + TypeScript + Express + PostgreSQL** (backend, worker,
> scheduler) and **React + Vite + Recharts** (dashboard).

---

## Why these choices

- **PostgreSQL as the queue backend.** Correct, duplicate-free claiming is the
  hardest reliability requirement. Postgres `SELECT … FOR UPDATE SKIP LOCKED`
  gives us atomic, lock-free-for-readers claiming without an external broker,
  while the same transactional store holds all job/observability data. See
  [docs/design-decisions.md](docs/design-decisions.md).
- **Three separable processes** — API, Worker, Scheduler — that scale
  independently and share only the database. Run N workers for throughput; the
  claim function guarantees each job runs on exactly one worker at a time.

---

## Architecture

```
        ┌───────────┐        ┌──────────────┐
Browser │  React    │  REST  │   API server │
────────▶  Dashboard├────────▶ (Express)    ├──────┐
        └───────────┘        └──────────────┘      │
                                                    ▼
        ┌───────────┐  SKIP LOCKED claim   ┌────────────────┐
        │  Worker(s)│◀─────────────────────│                │
        │  pool     │─ heartbeat / result ─▶   PostgreSQL   │
        └───────────┘                      │  (jobs, queues,│
        ┌───────────┐  promote/cron/reap   │   workers, …)  │
        │ Scheduler │◀─────────────────────│                │
        └───────────┘                      └────────────────┘
```

Full diagrams: [docs/architecture.md](docs/architecture.md),
ER diagram: [docs/er-diagram.md](docs/er-diagram.md),
API reference: [docs/api.md](docs/api.md).

---

## Quick start

### 1. Start PostgreSQL

```powershell
docker compose up -d
```

(or point `DATABASE_URL` at any PostgreSQL 14+ instance)

### 2. Backend — migrate, seed, run services

```powershell
cd backend
copy ..\.env.example .env      # adjust if needed
npm install
npm run migrate                # apply schema + claim/reaper functions
npm run seed                   # demo org, project, queues, jobs

# in three terminals (or use a process manager):
npm run dev                    # API on http://localhost:4000
npm run worker                 # a worker instance (run several for scale)
npm run scheduler              # promotes delayed/cron jobs, reaps stale jobs
```

### 3. Frontend

```powershell
cd frontend
npm install
npm run dev                    # dashboard on http://localhost:5173
```

Log in with the seeded account: **admin@demo.dev / password123** (or register a
new organization from the UI).

---

## Core capabilities

| Requirement | Where |
|---|---|
| Auth + organizations/projects | [backend/src/routes/auth.ts](backend/src/routes/auth.ts), [projects.ts](backend/src/routes/projects.ts) |
| Queue config (priority, concurrency, pause, retry policy, stats) | [backend/src/routes/queues.ts](backend/src/routes/queues.ts) |
| Job kinds: immediate / delayed / scheduled / recurring / batch | [backend/src/routes/jobs.ts](backend/src/routes/jobs.ts) |
| **Atomic claim (SKIP LOCKED)** | [backend/src/db/migrations/003_functions.sql](backend/src/db/migrations/003_functions.sql) |
| Worker: concurrency, heartbeat, lease renewal, graceful shutdown | [backend/src/worker/index.ts](backend/src/worker/index.ts) |
| Retry (fixed/linear/exponential) + **DLQ** | [backend/src/worker/repo.ts](backend/src/worker/repo.ts), [services/backoff.ts](backend/src/services/backoff.ts) |
| Stale-worker recovery (reaper) | [003_functions.sql](backend/src/db/migrations/003_functions.sql), [scheduler](backend/src/scheduler/index.ts) |
| Execution logs, retry history, metrics | [jobs table + job_executions/job_logs](backend/src/db/migrations/002_jobs.sql) |
| Dashboard (health, workers, explorer, DLQ, throughput) | [frontend/src](frontend/src) |

---

## Tests

```powershell
cd backend
npm test
```

- [backend/src/services/backoff.test.ts](backend/src/services/backoff.test.ts) — retry backoff math (no DB).
- [backend/src/worker/claiming.test.ts](backend/src/worker/claiming.test.ts) — **concurrent claiming never double-claims** and respects concurrency limits (requires a migrated DB; no-ops if unavailable).

---

## Project layout

```
backend/
  src/
    config/         env config
    db/             pool, migrations, migrate/seed runners
    middleware/     auth (JWT + RBAC), error handling
    routes/         REST endpoints
    services/       scope guards, retry backoff
    worker/         worker service + job handlers + claim/retry/DLQ repo
    scheduler/      promote/cron/reaper loop
    app.ts server.ts
frontend/
  src/              React dashboard (pages, api client, auth)
docs/               architecture, ER, API, design decisions
docker-compose.yml  PostgreSQL
```
