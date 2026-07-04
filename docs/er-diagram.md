# ER Diagram & Schema Design

```mermaid
erDiagram
  organizations ||--o{ users : has
  organizations ||--o{ projects : owns
  projects ||--o{ retry_policies : defines
  projects ||--o{ queues : contains
  retry_policies ||--o{ queues : "default for"
  queues ||--o{ jobs : holds
  queues ||--o{ scheduled_jobs : "recurring defs"
  queues ||--o{ dead_letter_queue : "failures"
  scheduled_jobs ||--o{ jobs : materializes
  jobs ||--o{ jobs : "batch parent"
  jobs ||--o{ job_executions : "attempts"
  jobs ||--o{ job_logs : logs
  jobs ||--o{ dead_letter_queue : "dead-letters"
  job_executions ||--o{ job_logs : "per attempt"
  workers ||--o{ jobs : "claims"
  workers ||--o{ job_executions : "runs"
  workers ||--o{ worker_heartbeats : emits

  organizations {
    uuid id PK
    varchar name
    varchar slug UK
  }
  users {
    uuid id PK
    uuid organization_id FK
    varchar email
    varchar password_hash
    varchar role "owner|admin|member|viewer"
  }
  projects {
    uuid id PK
    uuid organization_id FK
    varchar name
    uuid created_by FK
  }
  retry_policies {
    uuid id PK
    uuid project_id FK
    varchar strategy "fixed|linear|exponential"
    int max_attempts
    int base_delay_ms
    int max_delay_ms
    numeric backoff_factor
  }
  queues {
    uuid id PK
    uuid project_id FK
    int priority
    int concurrency_limit
    bool is_paused
    uuid retry_policy_id FK
    int default_max_attempts
    int visibility_timeout_sec
  }
  jobs {
    uuid id PK
    uuid queue_id FK
    varchar type
    jsonb payload
    varchar status
    varchar kind
    int priority
    timestamptz run_at
    int attempts
    int max_attempts
    uuid claimed_by FK
    timestamptz locked_until
    uuid batch_id FK
    uuid scheduled_job_id FK
  }
  job_executions {
    uuid id PK
    uuid job_id FK
    uuid worker_id FK
    int attempt
    varchar status
    int duration_ms
  }
  job_logs {
    bigserial id PK
    uuid job_id FK
    uuid execution_id FK
    varchar level
    text message
  }
  scheduled_jobs {
    uuid id PK
    uuid queue_id FK
    varchar cron_expr
    timestamptz next_run_at
    bool is_active
  }
  workers {
    uuid id PK
    varchar status "online|draining|offline"
    int concurrency
    timestamptz last_heartbeat_at
  }
  worker_heartbeats {
    bigserial id PK
    uuid worker_id FK
    int active_jobs
  }
  dead_letter_queue {
    uuid id PK
    uuid job_id FK UK
    uuid queue_id FK
    int attempts
    text last_error
  }
```

## Design rationale

### Keys
- **UUID primary keys** everywhere (`gen_random_uuid()`): globally unique, safe
  to generate on any node/shard, and non-enumerable in URLs. `job_logs` and
  `worker_heartbeats` use `BIGSERIAL` — they are high-volume append-only tables
  where a monotonic integer is cheaper and ordering by id is useful.

### Foreign keys & cascade behavior
- Ownership follows the aggregate **org → project → queue → job**, all with
  `ON DELETE CASCADE`: deleting a project cleanly removes its queues, jobs,
  executions, logs, and DLQ entries.
- Informational references use `ON DELETE SET NULL`: `projects.created_by`,
  `jobs.claimed_by`, `job_executions.worker_id`, `queues.retry_policy_id`,
  `jobs.scheduled_job_id`. A worker or policy can be removed without destroying
  historical job data.
- `dead_letter_queue.job_id` is **UNIQUE** — a job appears at most once in the DLQ.

### Normalization
- 3NF: config (retry policies), definitions (scheduled_jobs), runtime state
  (jobs), and per-attempt facts (job_executions) are separate tables. Retry
  history is modeled as rows in `job_executions` rather than a JSON blob so it is
  queryable and aggregatable (avg/max duration, failure counts).
- Enums are `VARCHAR + CHECK` constraints rather than native PG enums for easy,
  migration-free evolution and portability.

### Indexes (performance)
The hot path is the claim query. Targeted **partial** indexes keep it cheap:
- `idx_jobs_claim (queue_id, priority DESC, run_at) WHERE status='queued'` —
  drives `claim_jobs()`; the partial predicate keeps the index small and hot.
- `idx_jobs_scheduled_due (run_at) WHERE status='scheduled'` — scheduler promotion.
- `idx_jobs_locked_until (locked_until) WHERE status IN ('claimed','running')` —
  reaper scan for expired leases.
- `idx_jobs_idempotency (queue_id, idempotency_key) WHERE idempotency_key IS NOT NULL`
  — unique dedupe of enqueues.
- Supporting indexes on every FK used in joins/filters (`idx_users_org`,
  `idx_queues_project`, `idx_executions_job`, `idx_job_logs_job`, `idx_dlq_queue`,
  `idx_workers_heartbeat`, …).

### Concurrency-relevant columns
- `jobs.status`, `attempts`, `max_attempts` — lifecycle & retry accounting.
- `jobs.claimed_by`, `claimed_at`, `locked_until` — the worker lease /
  visibility timeout used for atomic claiming and stale recovery.
- `queues.concurrency_limit`, `is_paused`, `visibility_timeout_sec` — backpressure
  controls enforced inside `claim_jobs()`.

### Performance considerations
- `updated_at` maintained by a shared trigger (`set_updated_at`) — no app-side bookkeeping.
- High-churn append tables (`job_logs`, `worker_heartbeats`) are separated from
  the mutated `jobs` row to reduce bloat/vacuum pressure on the hot table.
- Throughput/metrics queries use `date_trunc` bucketing and `FILTER` aggregates
  over indexed columns.
