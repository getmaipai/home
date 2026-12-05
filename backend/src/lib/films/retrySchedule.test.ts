import { describe, expect, test } from "bun:test";
import { FILM_RETRY_DELAYS_MS } from "./run";

describe("film Stack retry schedule", () => {
  test("waits at least ten minutes across transient Stack restarts", () => {
    expect(FILM_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)).toBeGreaterThanOrEqual(10 * 60_000);
  });
});
