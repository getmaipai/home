// A day with notable events yields one plain diary entry, for admins only, deleted after seven days.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { diaryEntries, statusEvents, urgentEvents } from "@/db/schema";
import { listDiary, writeDiary } from "@/lib/diary";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); db.delete(statusEvents).run(); });

const now = new Date("2026-06-10T12:00:00");
const yesterday = (hour: number) => new Date(2026, 5, 9, hour, 30);

function urgent(id: string, kind: string, at: Date, falseAlarm = false) {
  const stamp = at.toISOString();
  db.insert(urgentEvents).values({ id, kind, state: "active", subjectPersonId: null, deviceId: null, area: "kitchen", contextKey: "k", evidence: "{}", notifyCount: 0, lastNotifyAtMs: null, firstCueAtMs: at.getTime(), lastCueAtMs: at.getTime(), falseAlarmAt: falseAlarm ? stamp : null, createdAt: stamp, updatedAt: stamp }).run();
}

describe("the diary", () => {
  test("a day with events yields one entry of plain lines, leaving out false alarms and self-harm (plan P58)", () => {
    urgent("urgent-a", "smoke", yesterday(8));
    urgent("urgent-b", "fall", yesterday(9), true);
    urgent("urgent-c", "self_harm", yesterday(10));
    db.insert(statusEvents).values({ id: "status-a", component: "internet", state: "outage", at: yesterday(14).toISOString(), source: "sample", detail: null, hlc: "1:0:test" }).run();
    writeDiary(now);
    writeDiary(now);
    expect(listDiary(now)).toEqual([{ day: "2026-06-09", lines: ["08:30 Smoke alert in the kitchen.", "14:30 Internet was down."] }]);
  });

  test("a quiet day yields nothing, and entries older than seven days are deleted (plan P58)", () => {
    db.insert(diaryEntries).values({ day: "2026-06-02", lines: "[\"old\"]", createdAt: now.toISOString(), hlc: "1:0:test" }).run();
    writeDiary(now);
    expect(db.select().from(diaryEntries).all()).toEqual([]);
  });

  test("only an owner or admin can read it (plan P58)", async () => {
    const admin = new TestClient();
    expect((await admin.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
    expect((await admin.get("/api/diary")).status).toBe(200);
    const made = await admin.post("/api/people", { displayName: "Nova", role: "adult", secret: "0000" });
    const { id } = (await made.json()) as { id: string };
    const other = new TestClient();
    await other.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    expect((await other.get("/api/diary")).status).toBe(403);
  });
});
