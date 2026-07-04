-- =============================================================================
-- Distributed Job Scheduler — Migration 002: Jobs & lifecycle tables
--
-- Depends on 001 (workers, queues must already exist).
--   jobs -> job_executions -> job_logs
--   scheduled_jobs, dead_letter_queue
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Jobs — central table driving the whole lifecycle.
--
-- status transitions:
--   queued      : ready to be claimed now
--   scheduled   : waiting for run_at (delayed / scheduled / recurring child)
--   claimed     : reserved by a worker, not started yet
--   running     : actively executing
--   completed   : finished successfully (terminal)
--   failed      : an attempt failed, awaiting retry (transient)
--   dead        : retries exhausted -> mirrored into dead_letter_queue (terminal)
--   cancelled   : cancelled by a user (terminal)
-- ---------------------------------------------------------------------------
CREATE TABLE jobs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id         UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  type             VARCHAR(150) NOT NULL,               -- handler name
  payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key  VARCHAR(255),                         -- dedupe within a queue
  status           VARCHAR(20) NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued','scheduled','claimed','running',
                                     'completed','failed','dead','cancelled')),
  priority         INT NOT NULL DEFAULT 0,
  kind             VARCHAR(20) NOT NULL DEFAULT 'immediate'
                   CHECK (kind IN ('immediate','delayed','scheduled','recurring','batch')),
  run_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts         INT NOT NULL DEFAULT 0,
  max_attempts     INT NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  -- worker reservation / visibility timeout
  claimed_by       UUID REFERENCES workers(id) ON DELETE SET NULL,
  claimed_at       TIMESTAMPTZ,
  locked_until     TIMESTAMPTZ,
  started_at       TIMESTAMPTZ,
  completed_at     TIMESTAMPTZ,
  last_error       TEXT,
  result           JSONB,
  batch_id         UUID REFERENCES jobs(id) ON DELETE CASCADE,        -- batch parent
  -- FK to scheduled_jobs is added after that table is created (avoids cycle)
  scheduled_job_id UUID,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Hot-path claim index: worker filters status='queued' & run_at<=now, orders priority.
CREATE INDEX idx_jobs_claim
  ON jobs (queue_id, priority DESC, run_at)
  WHERE status = 'queued';

-- Scheduler promotes due 'scheduled' rows.
CREATE INDEX idx_jobs_scheduled_due
  ON jobs (run_at)
  WHERE status = 'scheduled';

-- Reaper reclaims stale claimed/running rows past locked_until.
CREATE INDEX idx_jobs_locked_until
  ON jobs (locked_until)
  WHERE status IN ('claimed','running');

CREATE INDEX idx_jobs_queue_status ON jobs (queue_id, status);
CREATE INDEX idx_jobs_batch ON jobs (batch_id) WHERE batch_id IS NOT NULL;
CREATE UNIQUE INDEX idx_jobs_idempotency
  ON jobs (queue_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TRIGGER trg_jobs_updated BEFORE UPDATE ON jobs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Job executions — one row per attempt (full retry history + metrics)
-- ---------------------------------------------------------------------------
CREATE TABLE job_executions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id        UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  worker_id     UUID REFERENCES workers(id) ON DELETE SET NULL,
  attempt       INT NOT NULL,
  status        VARCHAR(20) NOT NULL
                CHECK (status IN ('running','completed','failed','timed_out')),
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ,
  duration_ms   INT,
  error         TEXT,
  result        JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_executions_job ON job_executions(job_id, attempt);
CREATE INDEX idx_executions_worker ON job_executions(worker_id);

-- ---------------------------------------------------------------------------
-- Job logs — structured per-job execution logs
-- ---------------------------------------------------------------------------
CREATE TABLE job_logs (
  id            BIGSERIAL PRIMARY KEY,
  job_id        UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  execution_id  UUID REFERENCES job_executions(id) ON DELETE CASCADE,
  level         VARCHAR(10) NOT NULL DEFAULT 'info'
                CHECK (level IN ('debug','info','warn','error')),
  message       TEXT NOT NULL,
  meta          JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_job_logs_job ON job_logs(job_id, created_at);

-- ---------------------------------------------------------------------------
-- Scheduled jobs — definitions for recurring (cron) / future one-shot jobs.
-- The scheduler materializes concrete rows into `jobs` from these.
-- ---------------------------------------------------------------------------
CREATE TABLE scheduled_jobs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id      UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  type          VARCHAR(150) NOT NULL,
  payload       JSONB NOT NULL DEFAULT '{}'::jsonb,
  cron_expr     VARCHAR(120),           -- recurring; null => one-shot future job
  timezone      VARCHAR(64) NOT NULL DEFAULT 'UTC',
  priority      INT NOT NULL DEFAULT 0,
  max_attempts  INT NOT NULL DEFAULT 3,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  next_run_at   TIMESTAMPTZ NOT NULL,
  last_run_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_scheduled_due ON scheduled_jobs (next_run_at) WHERE is_active;
CREATE TRIGGER trg_scheduled_updated BEFORE UPDATE ON scheduled_jobs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Now that scheduled_jobs exists, (re)add the FK from jobs.
ALTER TABLE jobs
  ADD CONSTRAINT fk_jobs_scheduled_job
  FOREIGN KEY (scheduled_job_id) REFERENCES scheduled_jobs(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Dead letter queue — jobs that permanently failed after exhausting retries.
-- ---------------------------------------------------------------------------
CREATE TABLE dead_letter_queue (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id        UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  queue_id      UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  type          VARCHAR(150) NOT NULL,
  payload       JSONB NOT NULL,
  attempts      INT NOT NULL,
  last_error    TEXT,
  failed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  requeued_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (job_id)
);
CREATE INDEX idx_dlq_queue ON dead_letter_queue(queue_id, failed_at);
