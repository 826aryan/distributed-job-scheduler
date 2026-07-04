export type RetryStrategy = "fixed" | "linear" | "exponential";

export interface BackoffConfig {
  strategy: RetryStrategy;
  baseDelayMs: number;
  maxDelayMs: number;
  backoffFactor: number;
}

/**
 * Compute the delay before the next retry.
 * `attempt` is the number of attempts already made (1 after the first failure).
 *
 *   fixed       : baseDelay
 *   linear      : baseDelay * factor * attempt
 *   exponential : baseDelay * factor^(attempt-1)
 *
 * Capped at maxDelayMs. A small jitter (±10%) avoids thundering-herd retries.
 */
export function computeBackoffMs(attempt: number, cfg: BackoffConfig): number {
  const a = Math.max(1, attempt);
  let delay: number;
  switch (cfg.strategy) {
    case "fixed":
      delay = cfg.baseDelayMs;
      break;
    case "linear":
      delay = cfg.baseDelayMs * cfg.backoffFactor * a;
      break;
    case "exponential":
    default:
      delay = cfg.baseDelayMs * Math.pow(cfg.backoffFactor, a - 1);
      break;
  }
  delay = Math.min(delay, cfg.maxDelayMs);
  const jitter = delay * 0.1 * (Math.random() * 2 - 1);
  return Math.max(0, Math.round(delay + jitter));
}

export const DEFAULT_BACKOFF: BackoffConfig = {
  strategy: "exponential",
  baseDelayMs: 1000,
  maxDelayMs: 3600000,
  backoffFactor: 2,
};
