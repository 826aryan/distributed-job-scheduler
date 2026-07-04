import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { usePolling } from "../components/hooks";

interface Project { id: string; name: string; }
interface Queue {
  id: string; name: string; projectId: string; priority: number;
  concurrencyLimit: number; isPaused: boolean; queuedCount: string;
  runningCount: string; completedCount: string; failedCount: string; deadCount: string;
}

export default function Queues() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string>("");
  const [showNew, setShowNew] = useState(false);

  useEffect(() => {
    api.get<{ data: Project[] }>("/projects").then((r) => {
      setProjects(r.data);
      if (r.data[0]) setProjectId(r.data[0].id);
    });
  }, []);

  const { data, refetch } = usePolling<{ data: Queue[] }>(
    () => api.get(projectId ? `/queues?projectId=${projectId}` : "/queues"),
    3000,
    [projectId]
  );

  const toggle = async (q: Queue) => {
    await api.post(`/queues/${q.id}/${q.isPaused ? "resume" : "pause"}`);
    refetch();
  };

  return (
    <>
      <div className="topbar">
        <h2>Queues</h2>
        <div className="row">
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} style={{ width: 200 }}>
            <option value="">All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button onClick={() => setShowNew(true)} disabled={!projectId}>+ New queue</button>
        </div>
      </div>

      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Name</th><th>Priority</th><th>Concurrency</th>
              <th>Queued</th><th>Running</th><th>Completed</th><th>Failed</th><th>Dead</th>
              <th>State</th><th></th>
            </tr>
          </thead>
          <tbody>
            {data?.data.map((q) => (
              <tr key={q.id}>
                <td><Link to={`/queues/${q.id}`}>{q.name}</Link></td>
                <td>{q.priority}</td>
                <td>{q.concurrencyLimit === 0 ? "∞" : q.concurrencyLimit}</td>
                <td>{q.queuedCount}</td>
                <td>{q.runningCount}</td>
                <td>{q.completedCount}</td>
                <td>{q.failedCount}</td>
                <td>{q.deadCount}</td>
                <td><span className={`badge ${q.isPaused ? "offline" : "online"}`}>{q.isPaused ? "paused" : "active"}</span></td>
                <td className="right">
                  <button className="ghost" onClick={() => toggle(q)}>{q.isPaused ? "Resume" : "Pause"}</button>
                </td>
              </tr>
            ))}
            {data?.data.length === 0 && <tr><td colSpan={10} className="muted">No queues.</td></tr>}
          </tbody>
        </table>
      </div>

      {showNew && projectId && (
        <NewQueueModal projectId={projectId} onClose={() => setShowNew(false)} onCreated={() => { setShowNew(false); refetch(); }} />
      )}
    </>
  );
}

function NewQueueModal({ projectId, onClose, onCreated }: { projectId: string; onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState({ name: "", priority: 0, concurrencyLimit: 5, defaultMaxAttempts: 3 });
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post("/queues", { projectId, ...form });
      onCreated();
    } catch (e2) { setErr((e2 as Error).message); }
  };
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" onClick={(e) => e.stopPropagation()}>
        <h3>New queue</h3>
        <form onSubmit={submit}>
          <label>Name</label>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          <label>Priority (higher runs first)</label>
          <input type="number" value={form.priority} onChange={(e) => setForm({ ...form, priority: +e.target.value })} />
          <label>Concurrency limit (0 = unlimited)</label>
          <input type="number" value={form.concurrencyLimit} onChange={(e) => setForm({ ...form, concurrencyLimit: +e.target.value })} />
          <label>Default max attempts</label>
          <input type="number" value={form.defaultMaxAttempts} onChange={(e) => setForm({ ...form, defaultMaxAttempts: +e.target.value })} />
          {err && <div className="error">{err}</div>}
          <div className="row" style={{ marginTop: 16 }}>
            <button type="submit">Create</button>
            <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  );
}
