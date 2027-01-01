// `waitFor` under Bun's fake timers: Testing Library advances them through the global `jest`, which tests/preload.ts provides.
import { expect, jest, test } from "bun:test";
import { waitFor } from "@testing-library/react";

test("waitFor advances fake timers", async () => {
  jest.useFakeTimers();
  let fired = false;
  setTimeout(() => { fired = true; }, 100);
  try { await waitFor(() => expect(fired).toBe(true)); } finally { jest.useRealTimers(); }
});
