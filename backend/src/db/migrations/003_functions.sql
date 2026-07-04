-- =============================================================================
-- Distributed Job Scheduler — Migration 003: Atomic claim & reaper functions
--
-- These functions are the reliability core of the system.
--
--  * claim_jobs()   — atomically reserves queued jobs for exactly one worker
--                     using SELECT ... FOR UPDATE SKIP LOCKED. Two workers can
--                     never claim the same row: the row lock makes concurrent
--                     transactions skip already-locked rows instead of blocking.
--
--  * reap_stale_jobs() — reclaims jobs whose worker died mid-execution
--                        (locked_until elapsed). Failed attempts are retried up
--                        to max_attempts, otherwise sent to the dead letter queue.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- claim_jobs: reserve up to p_limit queued & due jobs from one queue.
-- Honors queue pause state and concurrency_limit (0 = unlimited).
-- Returns the claimed job rows.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION claim_jobs(
  p_worker_id UUID,
  p_queue_id  UUID,
  p_limit     INT
) RETURNS SETOF jobs AS $$
DECLARE
  v_limit       INT := p_limit;
  v_concurrency INT;
  v_visibility  INT;
  v_paused      BOOLEAN;
  v_in_flight   INT;
  v_available   INT;
BEGIN
  SELECT concurrency_limit, visibility_timeout_sec, is_paused
    INTO v_concurrency, v_visibility, v_paused
    FROM queues
   WHERE id = p_queue_id;

  IF NOT FOUND OR v_paused THEN
    RETURN;  -- queue missing or paused: claim nothing
  END IF;

  -- Enforce queue concurrency: cap by remaining in-flight capacity.
  IF v_concurrency > 0 THEN
    SELECT count(*) INTO v_in_flight
      FROM jobs
     WHERE queue_id = p_queue_id
       AND status IN ('claimed', 'running');

    v_available := v_concurrency - v_in_flight;
    IF v_available <= 0 THEN
      RETURN;
    END IF;
    v_limit := LEAST(v_limit, v_available);
  END IF;

  IF v_limit <= 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE jobs j
     SET status       = 'claimed',
         claimed_by   = p_worker_id,
         claimed_at   = now(),
         locked_until = now() + make_interval(secs => v_visibility),
         updated_at   = now()
   WHERE j.id IN (
     SELECT id
       FROM jobs
      WHERE queue_id = p_queue_id
        AND status   = 'queued'
        AND run_at  <= now()
      ORDER BY priority DESC, run_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT v_limit
   )
  RETURNING j.*;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- reap_stale_jobs: recover jobs abandoned by dead/hung workers.
-- A job is stale if it is claimed/running and locked_until < now().
--   * attempts < max_attempts  -> requeue (status='queued', run_at=now)
--   * otherwise                 -> mark dead + insert into dead_letter_queue
-- Returns the number of jobs reaped.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION reap_stale_jobs() RETURNS INT AS $$
DECLARE
  v_count INT := 0;
  r RECORD;
BEGIN
  FOR r IN
    SELECT id, attempts, max_attempts, queue_id, type, payload
      FROM jobs
     WHERE status IN ('claimed', 'running')
       AND locked_until IS NOT NULL
       AND locked_until < now()
     FOR UPDATE SKIP LOCKED
  LOOP
    v_count := v_count + 1;

    -- Close any open execution row for observability.
    UPDATE job_executions
       SET status = 'timed_out',
           finished_at = now(),
           error = 'worker lease expired (reaped)'
     WHERE job_id = r.id AND status = 'running';

    IF r.attempts >= r.max_attempts THEN
      UPDATE jobs
         SET status = 'dead',
             last_error = 'worker lease expired; retries exhausted',
             claimed_by = NULL,
             locked_until = NULL,
             completed_at = now(),
             updated_at = now()
       WHERE id = r.id;

      INSERT INTO dead_letter_queue (job_id, queue_id, type, payload, attempts, last_error)
      VALUES (r.id, r.queue_id, r.type, r.payload, r.attempts,
              'worker lease expired; retries exhausted')
      ON CONFLICT (job_id) DO NOTHING;
    ELSE
      UPDATE jobs
         SET status = 'queued',
             claimed_by = NULL,
             claimed_at = NULL,
             locked_until = NULL,
             started_at = NULL,
             last_error = 'worker lease expired; requeued',
             run_at = now(),
             updated_at = now()
       WHERE id = r.id;
    END IF;
  END LOOP;

  RETURN v_count;
END;
$$ LANGUAGE plpgsql;
