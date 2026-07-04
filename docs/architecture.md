# Architecture

## Components

The system is split into three independently deployable Node processes plus a
React SPA, all coordinating through a single PostgreSQL database.

```mermaid
flowchart LR
  subgraph Client
    UI[React Dashboard]
  end
  subgraph Services
    API[API Server<br/>Express + JWT]
    W1[Worker 1]
    W2[Worker N]
    SCH[Scheduler]
  end
  DB[(PostgreSQL)]

  UI -- REST/JSON --> API
  API -- SQL --> DB
  W1 -- claim SKIP LOCKED / results / heartbeat --> DB
  W2 -- claim SKIP LOCKED / results / heartbeat --> DB
  SCH -- promote / cron / reap --> DB
```

### API server
Stateless Express app. Handles auth (JWT), org/project/queue/job CRUD,
filtering + pagination, and read models for the dashboard. Horizontally
scalable behind a load balancer.

### Worker
Polls queues and **atomically claims** due jobs via the `claim_jobs()` SQL
function (`FOR UPDATE SKIP LOCKED`). Executes jobs concurrently up to a
configured limit, renews its visibility lease for long jobs, records execution
rows/logs, and applies retry-or-DLQ on failure. Emits heartbeats. Drains
in-flight work on `SIGTERM`/`SIGINT` before exiting. Run many instances for
throughput — a job is never executed by two workers simultaneously.

### Scheduler
A light periodic loop performing three maintenance tasks:
1. **Promote** `scheduled` jobs whose `run_at` has passed → `queued`.
2. **Materialize** recurring (cron) definitions into concrete jobs and advance
   `next_run_at`.
3. **Reap** jobs whose worker died (lease `locked_until` expired) → retry or DLQ.

All three use `FOR UPDATE SKIP LOCKED`, so multiple scheduler replicas are safe.

## Job lifecycle

```mermaid
stateDiagram-v2
  [*] --> queued: immediate/batch
  [*] --> scheduled: delayed/scheduled/recurring
  scheduled --> queued: run_at reached (scheduler)
  queued --> claimed: worker claim (SKIP LOCKED)
  claimed --> running: worker starts (attempts++)
  running --> completed: handler ok
  running --> scheduled: failure & attempts < max (backoff)
  running --> dead: failure & attempts >= max
  claimed --> queued: lease expired (reaper, retry left)
  running --> queued: lease expired (reaper, retry left)
  running --> dead: lease expired (reaper, no retries)
  dead --> queued: manual requeue from DLQ
  queued --> cancelled: user cancel
  completed --> [*]
  dead --> [*]
```

## Reliability guarantees

- **Exactly-once claiming.** Row locks with `SKIP LOCKED` mean two concurrent
  workers can never claim the same row; contended rows are skipped, not blocked.
- **At-least-once execution.** If a worker dies mid-job, the lease
  (`locked_until`) expires and the reaper requeues the job. Handlers should be
  idempotent. Each attempt is recorded in `job_executions`.
- **Bounded retries → DLQ.** After `max_attempts`, a job is marked `dead` and
  mirrored into `dead_letter_queue` for inspection and manual requeue.
- **Backpressure.** Per-queue `concurrency_limit` caps in-flight jobs across the
  whole cluster; `pause`/`resume` stops claiming without losing jobs.

## Scaling notes

- Throughput scales with worker count; the claim query is index-backed
  (`idx_jobs_claim` partial index on `status='queued'`).
- The API and scheduler are stateless/idempotent and can run multiple replicas.
- Queue sharding (bonus) can be added by partitioning `jobs` by `queue_id` or by
  scoping workers to `project_id` (already supported on the `workers` table).
