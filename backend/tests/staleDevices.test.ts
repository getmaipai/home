import { expect, test } from "bun:test";
import { staleDeviceIds } from "@/lib/staleDeviceIds";

test("devices unused for 90 days are dropped", () => {
  const now = Date.parse("2026-12-21T00:00:00Z");
  expect(staleDeviceIds([{ id: "a", lastSeenAt: "2026-12-20T00:00:00Z" }, { id: "b", lastSeenAt: "2026-09-01T00:00:00Z" }, { id: "c", lastSeenAt: "junk" }], now)).toEqual(["b", "c"]);
  expect(staleDeviceIds([], now)).toEqual([]);
});
