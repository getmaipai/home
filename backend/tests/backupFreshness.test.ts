import { describe, expect, test } from "bun:test";
import { backupFreshness } from "@/lib/backupFreshness";

const now = new Date("2026-12-20T12:00:00.000Z");

describe("backupFreshness", () => {
  test("returns none when there are no targets", () => {
    expect(backupFreshness({ targets: [], now })).toEqual({ state: "none", newestAt: null, hoursSince: null });
  });

  test("ignores a recent local success", () => {
    expect(backupFreshness({ targets: [{ id: "local", lastSuccessAt: now.toISOString() }], now }))
      .toEqual({ state: "none", newestAt: null, hoursSince: null });
  });

  test("returns none when an off-machine target has never run", () => {
    expect(backupFreshness({ targets: [{ id: "smb", lastSuccessAt: null }], now }))
      .toEqual({ state: "none", newestAt: null, hoursSince: null });
  });

  test("is ok at 35 hours", () => {
    const at = new Date(now.getTime() - 35 * 60 * 60 * 1000).toISOString();
    expect(backupFreshness({ targets: [{ id: "smb", lastSuccessAt: at }], now }))
      .toEqual({ state: "ok", newestAt: at, hoursSince: 35 });
  });

  test("is stale at 37 hours", () => {
    const at = new Date(now.getTime() - 37 * 60 * 60 * 1000).toISOString();
    expect(backupFreshness({ targets: [{ id: "smb", lastSuccessAt: at }], now }))
      .toEqual({ state: "stale", newestAt: at, hoursSince: 37 });
  });

  test("uses the newest success across targets", () => {
    const older = new Date(now.getTime() - 40 * 60 * 60 * 1000).toISOString();
    const newer = new Date(now.getTime() - 8 * 60 * 60 * 1000).toISOString();
    expect(backupFreshness({ targets: [{ id: "smb", lastSuccessAt: older }, { id: "other", lastSuccessAt: newer }], now }))
      .toEqual({ state: "ok", newestAt: newer, hoursSince: 8 });
  });

  test("treats an unparsable date as no success", () => {
    expect(backupFreshness({ targets: [{ id: "smb", lastSuccessAt: "not a date" }], now }))
      .toEqual({ state: "none", newestAt: null, hoursSince: null });
  });

  test("is ok at exactly 36 hours", () => {
    const at = new Date(now.getTime() - 36 * 60 * 60 * 1000).toISOString();
    expect(backupFreshness({ targets: [{ id: "smb", lastSuccessAt: at }], now }))
      .toEqual({ state: "ok", newestAt: at, hoursSince: 36 });
  });
});
