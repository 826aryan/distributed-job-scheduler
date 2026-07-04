import { api } from "../api";
import { usePolling, timeAgo } from "../components/hooks";
import { Badge } from "../components/Layout";

interface Worker {
  id: string; name: string; hostname?: string; status: string; liveness: string;
  concurrency: number; activeJobs: number; inFlight: string;
  lastHeartbeatAt: string; startedAt: string;
}

export default function Workers() {
  const { data, error } = usePolling<{ data: Worker[] }>(() => api.get("/workers"), 2000);

  return (
    <>
      <div className="topbar">
        <h2>Workers</h2>
        <span className="muted">live · refreshes every 2s</span>
      </div>
      <div className="card">
        <table>
          <thead>
            <tr><th>Name</th><th>Host</th><th>Liveness</th><th>In-flight</th><th>Concurrency</th><th>Last heartbeat</th><th>Uptime since</th></tr>
          </thead>
          <tbody>
            {data?.data.map((w) => (
              <tr key={w.id}>
                <td className="mono">{w.name}</td>
                <td className="muted">{w.hostname || "—"}</td>
                <td><Badge value={w.liveness} /></td>
                <td>{w.inFlight}</td>
                <td>{w.concurrency}</td>
                <td className="muted">{timeAgo(w.lastHeartbeatAt)}</td>
                <td className="muted">{timeAgo(w.startedAt)}</td>
              </tr>
            ))}
            {data?.data.length === 0 && <tr><td colSpan={7} className="muted">No workers registered. Start one with <span className="mono">npm run worker</span>.</td></tr>}
          </tbody>
        </table>
        {error && <div className="error">{error}</div>}
      </div>
    </>
  );
}
