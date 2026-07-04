# Design Decisions & Trade-offs

## 1. PostgreSQL as the queue, not Redis/RabbitMQ/Kafka

**Decision.** Use Postgres `SELECT … FOR UPDATE SKIP LOCKED` for job claiming and
keep all state (jobs, executions, logs, workers, DLQ) in the same database.

**Why.** The assignment's highest-weighted reliability requirement is
duplicate-free, atomic claiming. Postgres gives that natively with strong
transactional guarantees, while a single store keeps job data and observability
consistent (no dual-write between broker and DB). It's operationally simple and
easy to reason about for correctness.

**Trade-off.** A dedicated broker (Redis Streams, SQS, Kafka) can push higher
raw throughput and offloads polling. We accept a polling model and DB load in
exchange for correctness, transactional retries/DLQ, and rich queryability. The
claim path is index-backed and batched to keep polling cheap; the architecture
can later shard `jobs` by `queue_id` or scope workers by project.

## 2. Lease-based visibility timeout for crash recovery

**Decision.** A claimed/running job carries `locked_until = now + visibility_timeout`.
Workers renew the lease while running long jobs; a reaper reclaims jobs whose
lease expired.

**Why.** Workers can crash mid-execution. Without a lease, those jobs would be
stuck `running` forever. The lease turns "worker died" into "lease expired →
retry or DLQ", giving **at-least-once** execution.

**Trade-off.** At-least-once means a job may run more than once (crash after side
effect, before commit). We document that handlers should be **idempotent** and
provide an `idempotency_key` for enqueue-side dedupe. Exactly-once end-to-end is
not attempted — it's impractical without cooperation from the job's side effects.

## 3. Retry accounting as rows, backoff computed in code

**Decision.** Each attempt is a row in `job_executions`; the next-retry delay is
computed by `services/backoff.ts` (fixed / linear / exponential + jitter) using
the queue's retry policy.

**Why.** Row-per-attempt makes retry history, durations, and failure rates
directly queryable and drives dashboard metrics. Computing backoff in code keeps
strategy logic unit-testable (`backoff.test.ts`) and easy to extend. Jitter
avoids retry thundering herds.

**Trade-off.** Slightly more writes than a single mutable counter, but the
observability payoff is large and `job_executions` is separated from the hot
`jobs` row to limit bloat.

## 4. Separate API / Worker / Scheduler processes

**Decision.** Three processes sharing the DB, each independently runnable and
scalable.

**Why.** Different scaling profiles (API = request-bound, Worker = job-bound) and
fault isolation. Multiple workers scale throughput; the claim function keeps them
from colliding. The scheduler's promote/cron/reap loops also use `SKIP LOCKED`,
so it too can run in multiple replicas safely.

**Trade-off.** More moving parts than a monolith. Mitigated by shared code
(config, pool, logger) and a single migration path.

## 5. Enums as VARCHAR + CHECK

**Decision.** Model statuses/roles/strategies as `VARCHAR` with `CHECK`
constraints instead of native PG enums.

**Why.** Adding a value to a native enum requires DDL with locking caveats;
`CHECK` constraints evolve painlessly and stay portable. Still fully validated at
the DB boundary.

## 6. Concurrency control inside the claim function

**Decision.** `claim_jobs()` enforces `is_paused` and `concurrency_limit`
server-side, capping claims by remaining in-flight capacity for the queue.

**Why.** Enforcing limits in one atomic place prevents races where several
workers each independently think there's capacity. It also makes pause/resume
instantaneous and cluster-wide.

**Trade-off.** A per-claim `count(*)` of in-flight jobs. It's cheap against the
partial status index and only runs when a queue has due work; the correctness
guarantee is worth it.

## 7. Polling dashboard (not WebSockets)

**Decision.** The React dashboard polls REST endpoints (2–5s) for live updates.

**Why.** Simple, robust, and sufficient for operational visibility; no sticky
sessions or socket infrastructure. Endpoints are cheap aggregate reads.

**Trade-off.** Not instant and slightly chattier than push. WebSockets are a
listed bonus and can be layered on top of the same read models later.

## 8. Security posture

- Passwords hashed with bcrypt; JWT bearer auth; Helmet + CORS on the API.
- Every resource query is **scoped to the caller's organization** via join
  guards (`services/scope.ts`) — no cross-tenant access.
- Input validated with Zod at the boundary; parameterized SQL everywhere (no
  string interpolation of user input) to prevent injection.
