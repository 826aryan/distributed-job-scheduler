import { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { useAuth } from "../auth";

const links = [
  { to: "/", label: "Dashboard", end: true },
  { to: "/projects", label: "Projects" },
  { to: "/queues", label: "Queues" },
  { to: "/jobs", label: "Jobs Explorer" },
  { to: "/workers", label: "Workers" },
];

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  return (
    <div className="app">
      <aside className="sidebar">
        <h1>⚙ Job Scheduler</h1>
        <nav>
          {links.map((l) => (
            <NavLink key={l.to} to={l.to} end={l.end}>
              {l.label}
            </NavLink>
          ))}
        </nav>
        <div style={{ position: "absolute", bottom: 20, left: 12, right: 12 }}>
          <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
            {user?.name} · {user?.role}
          </div>
          <button className="ghost" style={{ width: "100%" }} onClick={logout}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}

export function Badge({ value }: { value: string }) {
  return <span className={`badge ${value}`}>{value}</span>;
}
