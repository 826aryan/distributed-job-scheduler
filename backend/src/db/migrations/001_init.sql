-- =============================================================================
-- Distributed Job Scheduler — Migration 001: Core entities
-- PostgreSQL 14+
--
-- Ordering matters: parents before children so FKs resolve.
--   organizations -> users -> projects -> retry_policies -> queues
--   workers -> worker_heartbeats
--
-- Design notes:
--  * UUID PKs (gen_random_uuid) — globally unique, shard/worker safe.
--  * Enums modeled as VARCHAR + CHECK for portability & painless evolution.
--  * ON DELETE CASCADE follows the ownership aggregate
--    (org -> project -> queue -> job). SET NULL where the reference is
--    informational (e.g. created_by, claimed_by).
--  * updated_at is maintained by a shared trigger function.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";  -- gen_random_uuid()

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Organizations (top-level tenant)
-- ---------------------------------------------------------------------------
CREATE TABLE organizations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        VARCHAR(200) NOT NULL,
  slug        VARCHAR(120) NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_org_updated BEFORE UPDATE ON organizations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Users (belong to one organization; RBAC via role)
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email           VARCHAR(255) NOT NULL,
  password_hash   VARCHAR(255) NOT NULL,
  name            VARCHAR(200) NOT NULL,
  role            VARCHAR(20)  NOT NULL DEFAULT 'member'
                  CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, email)
);
CREATE INDEX idx_users_org ON users(organization_id);
CREATE TRIGGER trg_users_updated BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Projects (own multiple queues)
-- ---------------------------------------------------------------------------
CREATE TABLE projects (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            VARCHAR(200) NOT NULL,
  description     TEXT,
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name)
);
CREATE INDEX idx_projects_org ON projects(organization_id);
CREATE TRIGGER trg_projects_updated BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Retry policies (reusable per project; strategies fixed|linear|exponential)
-- ---------------------------------------------------------------------------
CREATE TABLE retry_policies (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name           VARCHAR(120) NOT NULL,
  strategy       VARCHAR(20) NOT NULL DEFAULT 'exponential'
                 CHECK (strategy IN ('fixed', 'linear', 'exponential')),
  max_attempts   INT NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  base_delay_ms  INT NOT NULL DEFAULT 1000 CHECK (base_delay_ms >= 0),
  max_delay_ms   INT NOT NULL DEFAULT 3600000 CHECK (max_delay_ms >= 0),
  backoff_factor NUMERIC(6,2) NOT NULL DEFAULT 2.0 CHECK (backoff_factor >= 1),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);
CREATE INDEX idx_retry_policies_project ON retry_policies(project_id);
CREATE TRIGGER trg_retry_policies_updated BEFORE UPDATE ON retry_policies
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Queues
-- ---------------------------------------------------------------------------
CREATE TABLE queues (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id             UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name                   VARCHAR(200) NOT NULL,
  description            TEXT,
  -- higher number = higher priority; used to order the claim query
  priority               INT NOT NULL DEFAULT 0,
  -- max jobs Running across all workers at once (0 = unlimited)
  concurrency_limit      INT NOT NULL DEFAULT 0 CHECK (concurrency_limit >= 0),
  is_paused              BOOLEAN NOT NULL DEFAULT false,
  retry_policy_id        UUID REFERENCES retry_policies(id) ON DELETE SET NULL,
  default_max_attempts   INT NOT NULL DEFAULT 3 CHECK (default_max_attempts >= 1),
  -- seconds a claimed/running job may hold its lock before reclamation
  visibility_timeout_sec INT NOT NULL DEFAULT 300 CHECK (visibility_timeout_sec > 0),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);
CREATE INDEX idx_queues_project ON queues(project_id);
CREATE TRIGGER trg_queues_updated BEFORE UPDATE ON queues
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Workers (poll queues; heartbeat liveness)
-- ---------------------------------------------------------------------------
CREATE TABLE workers (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name           VARCHAR(200) NOT NULL,
  hostname       VARCHAR(255),
  status         VARCHAR(20) NOT NULL DEFAULT 'online'
                 CHECK (status IN ('online','draining','offline')),
  concurrency    INT NOT NULL DEFAULT 1 CHECK (concurrency >= 1),
  -- current number of jobs the worker is actively running
  active_jobs    INT NOT NULL DEFAULT 0,
  -- optional scoping: which project's queues this worker serves (null = all)
  project_id     UUID REFERENCES projects(id) ON DELETE CASCADE,
  metadata       JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_workers_status ON workers(status);
CREATE INDEX idx_workers_heartbeat ON workers(last_heartbeat_at);
CREATE TRIGGER trg_workers_updated BEFORE UPDATE ON workers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Worker heartbeats — time-series liveness & load samples
-- ---------------------------------------------------------------------------
CREATE TABLE worker_heartbeats (
  id            BIGSERIAL PRIMARY KEY,
  worker_id     UUID NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  active_jobs   INT NOT NULL DEFAULT 0,
  cpu_load      NUMERIC(5,2),
  mem_mb        INT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_heartbeats_worker ON worker_heartbeats(worker_id, created_at);
