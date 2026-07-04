import { useState } from "react";
import { useAuth } from "../auth";

export default function Login() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    organizationName: "",
    name: "",
    email: "",
    password: "",
  });

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "login") await login(form.email, form.password);
      else await register(form.organizationName, form.name, form.email, form.password);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <h2 style={{ marginTop: 0 }}>⚙ Job Scheduler</h2>
        <div className="pill-tabs">
          <button className={mode === "login" ? "active" : ""} onClick={() => setMode("login")}>
            Sign in
          </button>
          <button className={mode === "register" ? "active" : ""} onClick={() => setMode("register")}>
            Create org
          </button>
        </div>
        <form onSubmit={submit}>
          {mode === "register" && (
            <>
              <label>Organization name</label>
              <input value={form.organizationName} onChange={set("organizationName")} required />
              <label>Your name</label>
              <input value={form.name} onChange={set("name")} required />
            </>
          )}
          <label>Email</label>
          <input type="email" value={form.email} onChange={set("email")} required />
          <label>Password</label>
          <input type="password" value={form.password} onChange={set("password")} required minLength={8} />
          {error && <div className="error">{error}</div>}
          <button style={{ width: "100%", marginTop: 16 }} disabled={busy}>
            {busy ? "…" : mode === "login" ? "Sign in" : "Create organization"}
          </button>
        </form>
        {mode === "login" && (
          <p className="muted" style={{ fontSize: 12, marginTop: 14 }}>
            Demo seed login: admin@demo.dev / password123
          </p>
        )}
      </div>
    </div>
  );
}
