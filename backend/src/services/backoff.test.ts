import { computeBackoffMs, BackoffConfig } from "./backoff";

// Disable jitter's randomness by pinning Math.random to its midpoint so the
// jitter term (delay * 0.1 * (2r-1)) becomes 0 and delays are deterministic.
beforeAll(() => jest.spyOn(Math, "random").mockReturnValue(0.5));
afterAll(() => jest.restoreAllMocks());

describe("computeBackoffMs", () => {
  const base: BackoffConfig = { strategy: "fixed", baseDelayMs: 1000, maxDelayMs: 60000, backoffFactor: 2 };

  it("fixed strategy returns a constant delay", () => {
    expect(computeBackoffMs(1, base)).toBe(1000);
    expect(computeBackoffMs(5, base)).toBe(1000);
  });

  it("linear strategy scales with attempt number", () => {
    const cfg = { ...base, strategy: "linear" as const };
    expect(computeBackoffMs(1, cfg)).toBe(2000); // 1000 * 2 * 1
    expect(computeBackoffMs(3, cfg)).toBe(6000); // 1000 * 2 * 3
  });

  it("exponential strategy grows geometrically", () => {
    const cfg = { ...base, strategy: "exponential" as const };
    expect(computeBackoffMs(1, cfg)).toBe(1000); // 1000 * 2^0
    expect(computeBackoffMs(2, cfg)).toBe(2000); // 1000 * 2^1
    expect(computeBackoffMs(4, cfg)).toBe(8000); // 1000 * 2^3
  });

  it("caps at maxDelayMs", () => {
    const cfg = { ...base, strategy: "exponential" as const, maxDelayMs: 5000 };
    expect(computeBackoffMs(10, cfg)).toBe(5000);
  });

  it("never returns a negative delay", () => {
    jest.spyOn(Math, "random").mockReturnValueOnce(0); // pushes jitter negative
    expect(computeBackoffMs(1, base)).toBeGreaterThanOrEqual(0);
  });
});
