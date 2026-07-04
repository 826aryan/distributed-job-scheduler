/**
 * Seed demo data: an organization, an admin user, a project, two queues, a
 * retry policy, and a handful of jobs (immediate, delayed, flaky, always-fail).
 *
 * Usage: npm run seed
 * Login afterwards with  admin@demo.dev / password123
 */
import bcrypt from "bcryptjs";
import { pool, withTransaction, closePool } from "./pool";
import { config } from "../config";

async function seed(): Promise<void> {
  const passwordHash = await bcrypt.hash("password123", config.bcryptRounds);

  await withTransaction(async (client) => {
    // Idempotent-ish: skip if the demo org already exists.
    const existing = await client.query("SELECT id FROM organizations WHERE slug = 'demo'");
    if (existing.rowCount && existing.rowCount > 0) {
      console.log("Demo data already present; skipping.");
      return;
    }

    const org = await client.query<{ id: string }>(
      "INSERT INTO organizations(name, slug) VALUES ('Demo Org', 'demo') RETURNING id"
    );
    const orgId = org.rows[0].id;

    const user = await client.query<{ id: string }>(
      `INSERT INTO users(organization_id, email, password_hash, name, role)
       VALUES ($1, 'admin@demo.dev', $2, 'Demo Admin', 'owner') RETURNING id`,
      [orgId, passwordHash]
    );
    const userId = user.rows[0].id;

    const project = await client.query<{ id: string }>(
      `INSERT INTO projects(organization_id, name, description, created_by)
       VALUES ($1, 'Default Project', 'Seeded demo project', $2) RETURNING id`,
      [orgId, userId]
    );
    const projectId = project.rows[0].id;

    const policy = await client.query<{ id: string }>(
      `INSERT INTO retry_policies(project_id, name, strategy, max_attempts, base_delay_ms, max_delay_ms, backoff_factor)
       VALUES ($1, 'exp-3x', 'exponential', 4, 2000, 60000, 2) RETURNING id`,
      [projectId]
    );
    const policyId = policy.rows[0].id;

    const emails = await client.query<{ id: string }>(
      `INSERT INTO queues(project_id, name, description, priority, concurrency_limit, default_max_attempts, retry_policy_id)
       VALUES ($1, 'emails', 'Transactional email jobs', 10, 5, 3, $2) RETURNING id`,
      [projectId, policyId]
    );
    const emailsQueue = emails.rows[0].id;

    const reports = await client.query<{ id: string }>(
      `INSERT INTO queues(project_id, name, description, priority, concurrency_limit, default_max_attempts)
       VALUES ($1, 'reports', 'Report generation jobs', 5, 2, 3) RETURNING id`,
      [projectId]
    );
    const reportsQueue = reports.rows[0].id;

    // Seed jobs of various kinds.
    await client.query(
      `INSERT INTO jobs(queue_id, type, payload, kind, status, run_at) VALUES
        ($1, 'echo',  '{"to":"a@demo.dev"}', 'immediate', 'queued', now()),
        ($1, 'sleep', '{"ms":800}',          'immediate', 'queued', now()),
        ($1, 'flaky', '{"failRate":0.6}',    'immediate', 'queued', now()),
        ($2, 'sleep', '{"ms":1500}',         'delayed',   'scheduled', now() + interval '10 seconds'),
        ($2, 'always_fail', '{}',            'immediate', 'queued', now())`,
      [emailsQueue, reportsQueue]
    );

    console.log("Seed complete.");
    console.log("  Login: admin@demo.dev / password123");
    console.log("  Org:", orgId);
    console.log("  Project:", projectId);
  });
}

seed()
  .then(() => closePool())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error(err);
    await closePool();
    process.exit(1);
  });
