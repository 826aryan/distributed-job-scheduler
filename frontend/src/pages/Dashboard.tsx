import { api } from "../api";
import { usePolling } from "../components/hooks";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";

interface Metrics {
  jobs: { pending: string; active: string; completed: string; failed: string; dead: string; total: string };
  workers: { total: string; online: string; stale: string; activeJobs: string };
  queues: { total: string; paused: string };
  performance: { avgDurationMs: number; maxDurationMs: number };
  throughput: { hour: string; completed: string }[];
}

function Stat({ label, value, color }: { label: string; value: string | number; color?: string }) {
  return (
    <div className="card">
      <div className="stat" style={{ color }}>{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

export default function Dashboard() {
  const { data, error } = usePolling<Metrics>(() => api.get("/metrics"), 3000);

  if (error) return <div className="error">{error}</div>;
  if (!data) return <div className="muted">Loading metrics…</div>;

  const chart = data.throughput.map((t) => ({
    hour: new Date(t.hour).toLocaleTimeString([], { hour: "2-digit" }),
    completed: Number(t.completed),
  }));

  return (
    <>
      <div className="topbar">
        <h2>System Health</h2>
        <span className="muted">live · refreshes every 3s</span>
      </div>

      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <Stat label="Pending jobs" value={data.jobs.pending} color="var(--accent)" />
        <Stat label="Active (running)" value={data.jobs.active} color="var(--green)" />
        <Stat label="Failed (retrying)" value={data.jobs.failed} color="var(--amber)" />
        <Stat label="Dead-lettered" value={data.jobs.dead} color="var(--red)" />
      </div>

      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <Stat label="Completed" value={data.jobs.completed} color="var(--green)" />
        <Stat label="Workers online" value={`${data.workers.online}/${data.workers.total}`} />
        <Stat label="Queues (paused)" value={`${data.queues.total} (${data.queues.paused})`} />
        <Stat label="Avg exec time" value={`${data.performance.avgDurationMs}ms`} />
      </div>

      <div className="card">
        <h3>Throughput — completed jobs / hour (last 24h)</h3>
        <div style={{ width: "100%", height: 260 }}>
          <ResponsiveContainer>
            <AreaChart data={chart}>
              <defs>
                <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#5b8cff" stopOpacity={0.6} />
                  <stop offset="100%" stopColor="#5b8cff" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#2a3552" />
              <XAxis dataKey="hour" stroke="#8b95b3" fontSize={12} />
              <YAxis stroke="#8b95b3" fontSize={12} allowDecimals={false} />
              <Tooltip contentStyle={{ background: "#171d2e", border: "1px solid #2a3552", borderRadius: 8 }} />
              <Area type="monotone" dataKey="completed" stroke="#5b8cff" fill="url(#g)" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </>
  );
}
