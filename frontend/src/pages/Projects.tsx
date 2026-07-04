import { useState } from "react";
import { api } from "../api";
import { usePolling } from "../components/hooks";

interface Project {
  id: string;
  name: string;
  description?: string;
  queueCount: string;
  createdAt: string;
}

export default function Projects() {
  const { data, error, refetch } = usePolling<{ data: Project[] }>(
    () => api.get("/projects"),
    5000
  );
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post("/projects", { name, description: desc || undefined });
      setName("");
      setDesc("");
      refetch();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="topbar">
        <h2>Projects</h2>
      </div>
      <div className="grid cols-2">
        <div className="card">
          <h3>All projects</h3>
          <table>
            <thead>
              <tr><th>Name</th><th>Queues</th><th>Description</th></tr>
            </thead>
            <tbody>
              {data?.data.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>{p.queueCount}</td>
                  <td className="muted">{p.description || "—"}</td>
                </tr>
              ))}
              {data?.data.length === 0 && (
                <tr><td colSpan={3} className="muted">No projects yet.</td></tr>
              )}
            </tbody>
          </table>
          {error && <div className="error">{error}</div>}
        </div>

        <div className="card">
          <h3>New project</h3>
          <form onSubmit={create}>
            <label>Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} required />
            <label>Description</label>
            <textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={3} />
            {err && <div className="error">{err}</div>}
            <button style={{ marginTop: 14 }} disabled={busy}>Create project</button>
          </form>
        </div>
      </div>
    </>
  );
}
