import { query } from "../db/pool";
import { NotFound } from "../utils/errors";

/** Ensure a project belongs to the caller's organization; returns project id. */
export async function assertProjectInOrg(projectId: string, orgId: string): Promise<void> {
  const { rowCount } = await query(
    "SELECT 1 FROM projects WHERE id = $1 AND organization_id = $2",
    [projectId, orgId]
  );
  if (rowCount === 0) throw NotFound("Project not found");
}

/** Ensure a queue belongs to the caller's org (via its project). Returns project id. */
export async function assertQueueInOrg(queueId: string, orgId: string): Promise<{ projectId: string }> {
  const { rows } = await query<{ project_id: string }>(
    `SELECT q.project_id
       FROM queues q
       JOIN projects p ON p.id = q.project_id
      WHERE q.id = $1 AND p.organization_id = $2`,
    [queueId, orgId]
  );
  if (rows.length === 0) throw NotFound("Queue not found");
  return { projectId: rows[0].project_id };
}

/** Ensure a job belongs to the caller's org (via queue -> project). */
export async function assertJobInOrg(jobId: string, orgId: string): Promise<{ queueId: string }> {
  const { rows } = await query<{ queue_id: string }>(
    `SELECT j.queue_id
       FROM jobs j
       JOIN queues q ON q.id = j.queue_id
       JOIN projects p ON p.id = q.project_id
      WHERE j.id = $1 AND p.organization_id = $2`,
    [jobId, orgId]
  );
  if (rows.length === 0) throw NotFound("Job not found");
  return { queueId: rows[0].queue_id };
}
