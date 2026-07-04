/**
 * Job handler registry. A handler receives the job's payload and a logging
 * helper, and returns a JSON-serializable result. Throwing marks the attempt
 * as failed (which triggers retry / DLQ logic in the worker).
 *
 * Handlers should be idempotent where possible: a job may be retried after a
 * worker crash even if the side effect partially completed.
 */
export interface JobContext {
  jobId: string;
  attempt: number;
  log: (level: "debug" | "info" | "warn" | "error", message: string, meta?: unknown) => Promise<void>;
}

export type JobHandler = (payload: Record<string, unknown>, ctx: JobContext) => Promise<unknown>;

const registry = new Map<string, JobHandler>();

export function registerHandler(type: string, handler: JobHandler): void {
  registry.set(type, handler);
}

export function getHandler(type: string): JobHandler | undefined {
  return registry.get(type);
}

// ---------------------------------------------------------------------------
// Built-in demo handlers so the system is runnable out of the box.
// Replace / extend these with real business logic.
// ---------------------------------------------------------------------------

// Sleeps for payload.ms milliseconds, then succeeds.
registerHandler("sleep", async (payload, ctx) => {
  const ms = Number(payload.ms ?? 500);
  await ctx.log("info", `sleeping for ${ms}ms`);
  await new Promise((r) => setTimeout(r, ms));
  return { sleptMs: ms };
});

// Echoes the payload back as the result.
registerHandler("echo", async (payload) => {
  return { echoed: payload };
});

// Fails with configurable probability (payload.failRate 0..1) — useful for
// exercising retry & DLQ paths.
registerHandler("flaky", async (payload, ctx) => {
  const failRate = Number(payload.failRate ?? 0.5);
  if (Math.random() < failRate) {
    await ctx.log("warn", `flaky failure on attempt ${ctx.attempt}`);
    throw new Error(`Simulated failure (rate=${failRate})`);
  }
  return { ok: true, attempt: ctx.attempt };
});

// Always fails — deterministically drives a job to the dead letter queue.
registerHandler("always_fail", async (_payload, ctx) => {
  throw new Error(`Deterministic failure on attempt ${ctx.attempt}`);
});
