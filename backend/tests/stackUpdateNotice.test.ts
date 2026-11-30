// STACK-SELFUPDATE-HOME-02: Home tells the household once per Stack release, from the Stack's self-update read, and never applies it. The Stack is a scripted fetch.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { notificationDeliveries } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { noticeStackUpdate } from "@/lib/stackSelfUpdate";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

let available: string | null = "v0.2.6";
let calls: string[] = [];
beforeEach(async () => {
  resetDb(); calls = []; available = "v0.2.6";
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
    return Response.json({ managed: true, managed_reason: null, checks_enabled: true, installed: "v0.2.5", available, available_since: "2026-11-29T10:00:00Z", last_checked: null, previous: null, run: { state: "idle", action: null, from: null, to: null, started_at: null, message: null } });
  }) as never);
});
afterEach(() => { __setChoicesFetchForTests(null); });

const rows = () => db.select().from(notificationDeliveries).all().filter((row) => row.typeId === "engines.update_available");

describe("Stack release notice", () => {
  test("a newer release is announced once, however often it is read, and nothing is applied", async () => {
    expect(await noticeStackUpdate()).toBe("notified");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.text).toContain("MaiPai Stack");
    expect(rows()[0]!.text).toContain("v0.2.6");
    await noticeStackUpdate(); await noticeStackUpdate();
    expect(rows()).toHaveLength(1);
    expect(calls.every((call) => call === "GET /stack/v1/self-update")).toBe(true);
  });

  test("a later release is announced again; no newer release says nothing", async () => {
    await noticeStackUpdate();
    available = "v0.2.7";
    await noticeStackUpdate();
    expect(rows()).toHaveLength(2);
    available = "v0.2.5";
    expect(await noticeStackUpdate()).toBe("none");
    available = null;
    expect(await noticeStackUpdate()).toBe("none");
    expect(rows()).toHaveLength(2);
  });
});
