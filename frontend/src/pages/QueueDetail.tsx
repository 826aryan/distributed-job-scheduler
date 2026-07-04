import { useEffect, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { api } from "../api";
import { usePolling, timeAgo } from "../components/hooks";
import { Badge } from "../components/Layout";

interface Queue {
  id: string; name: string; priority: number; concurrencyLimit: number;
  isPaused: boolean; defaultMaxAttempts: number; visibilityTimeoutSec: number;
}
interface Job {
  id: string; type: string; status: string; kind: string; attempts: number;
  maxAttempts: number; runAt: string; createdAt: string; lastError?: string;
}
interface DlqEntry {
  id: string; jobId: string; type: string; attempts: number; lastError: string;
  failedAt: string; requeuedAt?: string;
}

export default function QueueDetail() {
  const { id } = useParams<{ id: string }>();
  const [queue, setQueue] = useState<Queue | null>(null);
  const [tab, setTab] = useState<"jobs" | "enqueue" | "dlq" | "config">("jobs");

  const loadQueue = () => api.get<Queue>(`/queues/${id}`).then(setQueue);
  useEffect(() => { loadQueue(); }, [id]);

  const { data: jobs, refetch: refetchJobs } = usePolling<{ data: Job[] }>(
    () => api.get(`/jobs?queueId=${id}&limit=50`), 2500, [id]
  );
  const { data: dlq, refetch: refetchDlq } = usePolling<{ data: DlqEntry[] }>(
    () => api.get(`/queues/${id}/dlq`), 4000, [id]
  );

  if (!queue) return <div className="muted">Loading…</div>;

  return (
    <>
      <div className="topbar">
        <h2>
          <Link to="/queues" className="muted">Queues</Link> / {queue.name}{" "}
          <span className={`badge ${queue.isPaused ? "offline" : "online"}`}>{queue.isPaused ? "paused" : "active"}</span>
        </h2>
        <button className="ghost" onClick={async () => { await api.post(`/queues/${id}/${queue.isPaused ? "resume" : "pause"}`); loadQueue(); }}>
          {queue.isPaused ? "Resume queue" : "Pause queue"}
        </button>
      </div>

      <div className="pill-tabs">
        {(["jobs", "enqueue", "dlq", "config"] as const).map((t) => (
          <button key={t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>
            {t === "dlq" ? `Dead Letter (${dlq?.data.length ?? 0})` : t[0].toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {tab === "jobs" && (
        <div className="card">
          <table>
            <thead><tr><th>Type</th><th>Status</th><th>Kind</th><th>Attempts</th><th>Run at</th><th>Error</th><th></th></tr></thead>
            <tbody>
              {jobs?.data.map((j) => (
                <tr key={j.id}>
                  <td><Link to={`/jobs/${j.id}`} className="mono">{j.type}</Link></td>
                  <td><Badge value={j.status} /></td>
                  <td className="muted">{j.kind}</td>
                  <td>{j.attempts}/{j.maxAttempts}</td>
                  <td className="muted">{timeAgo(j.runAt)}</td>
                  <td className="muted mono" style={{ maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{j.lastError || "—"}</td>
                  <td className="right">
                    {["failed", "dead", "cancelled"].includes(j.status) && (
                      <button className="ghost" onClick={async () => { await api.post(`/jobs/${j.id}/retry`); refetchJobs(); }}>Retry</button>
                    )}
                  </td>
                </tr>
              ))}
              {jobs?.data.length === 0 && <tr><td colSpan={7} className="muted">No jobs.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === "enqueue" && <EnqueueForm queueId={id!} onDone={() => { setTab("jobs"); refetchJobs(); }} />}

      {tab === "dlq" && (
        <div className="card">
          <table>
            <thead><tr><th>Job type</th><th>Attempts</th><th>Last error</th><th>Failed</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {dlq?.data.map((d) => (
                <tr key={d.id}>
                  <td><Link to={`/jobs/${d.jobId}`} className="mono">{d.type}</Link></td>
                  <td>{d.attempts}</td>
                  <td className="mono muted">{d.lastError}</td>
                  <td className="muted">{timeAgo(d.failedAt)}</td>
                  <td>{d.requeuedAt ? <span className="badge queued">requeued</span> : <span className="badge dead">dead</span>}</td>
                  <td className="right">
                    {!d.requeuedAt && (
                      <button className="ghost" onClick={async () => { await api.post(`/dlq/${d.jobId}/requeue`); refetchDlq(); refetchJobs(); }}>Requeue</button>
                    )}
                  </td>
                </tr>
              ))}
              {dlq?.data.length === 0 && <tr><td colSpan={6} className="muted">Dead letter queue is empty. 🎉</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === "config" && <ConfigForm queue={queue} onSaved={loadQueue} />}
    </>
  );
}

function EnqueueForm({ queueId, onDone }: { queueId: string; onDone: () => void }) {
  const [kind, setKind] = useState("immediate");
  const [type, setType] = useState("echo");
  const [payload, setPayload] = useState('{"hello":"world"}');
  const [delayMs, setDelayMs] = useState(5000);
  const [runAt, setRunAt] = useState("");
  const [cron, setCron] = useState("*/5 * * * *");
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    let parsed: unknown;
    try { parsed = JSON.parse(payload || "{}"); } catch { setErr("Payload must be valid JSON"); return; }
    const body: Record<string, unknown> = { kind, type, payload: parsed };
    if (kind === "delayed") body.delayMs = delayMs;
    if (kind === "scheduled") body.runAt = new Date(runAt).toISOString();
    if (kind === "recurring") body.cron = cron;
    try {
      await api.post(`/queues/${queueId}/jobs`, body);
      onDone();
    } catch (e2) { setErr((e2 as Error).message); }
  };

  return (
    <div className="card" style={{ maxWidth: 520 }}>
      <h3>Enqueue a job</h3>
      <form onSubmit={submit}>
        <label>Kind</label>
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="immediate">immediate</option>
          <option value="delayed">delayed</option>
          <option value="scheduled">scheduled</option>
          <option value="recurring">recurring (cron)</option>
        </select>
        <label>Type (handler)</label>
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="echo">echo</option>
          <option value="sleep">sleep</option>
          <option value="flaky">flaky</option>
          <option value="always_fail">always_fail</option>
        </select>
        <label>Payload (JSON)</label>
        <textarea className="mono" rows={4} value={payload} onChange={(e) => setPayload(e.target.value)} />
        {kind === "delayed" && (<><label>Delay (ms)</label><input type="number" value={delayMs} onChange={(e) => setDelayMs(+e.target.value)} /></>)}
        {kind === "scheduled" && (<><label>Run at</label><input type="datetime-local" value={runAt} onChange={(e) => setRunAt(e.target.value)} required /></>)}
        {kind === "recurring" && (<><label>Cron expression</label><input value={cron} onChange={(e) => setCron(e.target.value)} className="mono" /></>)}
        {err && <div className="error">{err}</div>}
        <button style={{ marginTop: 16 }}>Enqueue</button>
      </form>
    </div>
  );
}

function ConfigForm({ queue, onSaved }: { queue: Queue; onSaved: () => void }) {
  const [form, setForm] = useState({
    priority: queue.priority,
    concurrencyLimit: queue.concurrencyLimit,
    defaultMaxAttempts: queue.defaultMaxAttempts,
    visibilityTimeoutSec: queue.visibilityTimeoutSec,
  });
  const [saved, setSaved] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.patch(`/queues/${queue.id}`, form);
    setSaved(true);
    onSaved();
    setTimeout(() => setSaved(false), 2000);
  };
  return (
    <div className="card" style={{ maxWidth: 480 }}>
      <h3>Queue configuration</h3>
      <form onSubmit={submit}>
        <label>Priority</label>
        <input type="number" value={form.priority} onChange={(e) => setForm({ ...form, priority: +e.target.value })} />
        <label>Concurrency limit (0 = unlimited)</label>
        <input type="number" value={form.concurrencyLimit} onChange={(e) => setForm({ ...form, concurrencyLimit: +e.target.value })} />
        <label>Default max attempts</label>
        <input type="number" value={form.defaultMaxAttempts} onChange={(e) => setForm({ ...form, defaultMaxAttempts: +e.target.value })} />
        <label>Visibility timeout (seconds)</label>
        <input type="number" value={form.visibilityTimeoutSec} onChange={(e) => setForm({ ...form, visibilityTimeoutSec: +e.target.value })} />
        <button style={{ marginTop: 16 }}>Save</button>
        {saved && <span className="muted" style={{ marginLeft: 12 }}>Saved ✓</span>}
      </form>
    </div>
  );
}
