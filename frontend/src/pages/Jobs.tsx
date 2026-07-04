import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { usePolling, timeAgo } from "../components/hooks";
import { Badge } from "../components/Layout";

interface Job {
  id: string; type: string; status: string; kind: string; queueId: string;
  attempts: number; maxAttempts: number; createdAt: string; lastError?: string;
}

const STATUSES = ["", "queued", "scheduled", "running", "completed", "failed", "dead", "cancelled"];
const KINDS = ["", "immediate", "delayed", "scheduled", "recurring", "batch"];

export default function Jobs() {
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");

  const qs = new URLSearchParams();
  if (status) qs.set("status", status);
  if (kind) qs.set("kind", kind);
  qs.set("limit", "100");

  const { data, refetch } = usePolling<{ data: Job[] }>(
    () => api.get(`/jobs?${qs.toString()}`), 2500, [status, kind]
  );

  return (
    <>
      <div className="topbar">
        <h2>Jobs Explorer</h2>
        <div className="row">
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 150 }}>
            {STATUSES.map((s) => <option key={s} value={s}>{s || "all statuses"}</option>)}
          </select>
          <select value={kind} onChange={(e) => setKind(e.target.value)} style={{ width: 150 }}>
            {KINDS.map((k) => <option key={k} value={k}>{k || "all kinds"}</option>)}
          </select>
        </div>
      </div>

      <div className="card">
        <table>
          <thead>
            <tr><th>Type</th><th>Status</th><th>Kind</th><th>Attempts</th><th>Created</th><th>Error</th><th></th></tr>
          </thead>
          <tbody>
            {data?.data.map((j) => (
              <tr key={j.id}>
                <td><Link to={`/jobs/${j.id}`} className="mono">{j.type}</Link></td>
                <td><Badge value={j.status} /></td>
                <td className="muted">{j.kind}</td>
                <td>{j.attempts}/{j.maxAttempts}</td>
                <td className="muted">{timeAgo(j.createdAt)}</td>
                <td className="muted mono" style={{ maxWidth: 240, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{j.lastError || "—"}</td>
                <td className="right">
                  {["failed", "dead", "cancelled"].includes(j.status) && (
                    <button className="ghost" onClick={async () => { await api.post(`/jobs/${j.id}/retry`); refetch(); }}>Retry</button>
                  )}
                </td>
              </tr>
            ))}
            {data?.data.length === 0 && <tr><td colSpan={7} className="muted">No matching jobs.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
