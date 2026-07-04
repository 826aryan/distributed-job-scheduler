import { useParams, Link } from "react-router-dom";
import { api } from "../api";
import { usePolling, timeAgo } from "../components/hooks";
import { Badge } from "../components/Layout";

interface Execution {
  id: string; attempt: number; workerId?: string; status: string;
  startedAt: string; finishedAt?: string; durationMs?: number; error?: string;
}
interface LogRow { id: number; level: string; message: string; createdAt: string; }
interface JobDetailData {
  id: string; type: string; status: string; kind: string; queueId: string;
  attempts: number; maxAttempts: number; payload: unknown; result: unknown;
  runAt: string; createdAt: string; lastError?: string; claimedBy?: string;
  executions: Execution[]; logs: LogRow[];
}

export default function JobDetail() {
  const { id } = useParams<{ id: string }>();
  const { data, refetch } = usePolling<JobDetailData>(() => api.get(`/jobs/${id}`), 2500, [id]);

  if (!data) return <div className="muted">Loading…</div>;

  return (
    <>
      <div className="topbar">
        <h2>
          <Link to="/jobs" className="muted">Jobs</Link> / <span className="mono">{data.type}</span>{" "}
          <Badge value={data.status} />
        </h2>
        <div className="row">
          {["failed", "dead", "cancelled"].includes(data.status) && (
            <button onClick={async () => { await api.post(`/jobs/${id}/retry`); refetch(); }}>Retry</button>
          )}
          {["queued", "scheduled", "failed"].includes(data.status) && (
            <button className="danger" onClick={async () => { await api.post(`/jobs/${id}/cancel`); refetch(); }}>Cancel</button>
          )}
        </div>
      </div>

      <div className="grid cols-2" style={{ marginBottom: 16 }}>
        <div className="card">
          <h3>Overview</h3>
          <table>
            <tbody>
              <tr><td className="muted">Kind</td><td>{data.kind}</td></tr>
              <tr><td className="muted">Attempts</td><td>{data.attempts} / {data.maxAttempts}</td></tr>
              <tr><td className="muted">Queue</td><td><Link to={`/queues/${data.queueId}`} className="mono">{data.queueId.slice(0, 8)}</Link></td></tr>
              <tr><td className="muted">Run at</td><td>{new Date(data.runAt).toLocaleString()}</td></tr>
              <tr><td className="muted">Created</td><td>{timeAgo(data.createdAt)}</td></tr>
              <tr><td className="muted">Last error</td><td className="mono">{data.lastError || "—"}</td></tr>
            </tbody>
          </table>
        </div>
        <div className="card">
          <h3>Payload</h3>
          <pre className="mono" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{JSON.stringify(data.payload, null, 2)}</pre>
          <h3 style={{ marginTop: 16 }}>Result</h3>
          <pre className="mono" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{data.result ? JSON.stringify(data.result, null, 2) : "—"}</pre>
        </div>
      </div>

      <div className="grid cols-2">
        <div className="card">
          <h3>Execution history (retries)</h3>
          <table>
            <thead><tr><th>#</th><th>Status</th><th>Duration</th><th>Started</th><th>Error</th></tr></thead>
            <tbody>
              {data.executions.map((e) => (
                <tr key={e.id}>
                  <td>{e.attempt}</td>
                  <td><Badge value={e.status === "timed_out" ? "dead" : e.status} /></td>
                  <td>{e.durationMs != null ? `${e.durationMs}ms` : "—"}</td>
                  <td className="muted">{timeAgo(e.startedAt)}</td>
                  <td className="mono muted">{e.error || "—"}</td>
                </tr>
              ))}
              {data.executions.length === 0 && <tr><td colSpan={5} className="muted">No executions yet.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h3>Logs</h3>
          <div style={{ maxHeight: 300, overflowY: "auto" }}>
            {data.logs.map((l) => (
              <div className="log-line" key={l.id}>
                <span className={`lvl ${l.level}`}>{l.level}</span> {l.message}
              </div>
            ))}
            {data.logs.length === 0 && <div className="muted">No logs.</div>}
          </div>
        </div>
      </div>
    </>
  );
}
