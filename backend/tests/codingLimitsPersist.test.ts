// The sidebar's usage bars survive a restart: the last limit reading per person is stored with its time, expired numbers are never shown, and one person's
// reading and usage never reach another. The store has no memory copy, so what is read back is what a restarted Home reads.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { db, sqlite } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { limitsFor, recordLimits, recordUsage } from "@/lib/codingAccounts";
import { disconnect } from "@/lib/codingOutsideLogin";
import { createHash } from "node:crypto";
import { sessions } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { TestClient } from "./client";
import { person, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

const NOW = new Date("2026-12-20T12:00:00Z");
const in_ = (hours: number) => Math.floor(NOW.getTime() / 1000) + hours * 3600;
const claude = (five?: number, week?: number, resetHours = 48) => ({ rate_limits: {
  ...(five === undefined ? {} : { five_hour: { used_percentage: five, resets_at: in_(resetHours) } }),
  ...(week === undefined ? {} : { seven_day: { used_percentage: week, resets_at: in_(resetHours) } }),
} });
const stored = () => sqlite.query("SELECT person_id, agent, reading, read_at FROM coding_limit_readings ORDER BY agent").all() as Array<{ person_id: string; agent: string; reading: string; read_at: string }>;

let rig: ReturnType<typeof startRig>;
beforeEach(() => { setSystemTime(NOW); rig = startRig(); });
afterEach(() => { rig.restore(); setSystemTime(); });

describe("limit readings are stored", () => {
  test("the last reading per person and program is kept with its time and read back from storage", () => {
    const a = person("adult");
    recordLimits(a, "claude_code", claude(41, 12));
    recordLimits(a, "codex", { primary: { used_percent: 40, window_minutes: 300, resets_in_seconds: 100_000 } });
    expect(stored().map((r) => [r.person_id, r.agent, r.read_at])).toEqual([[a.id, "claude_code", NOW.toISOString()], [a.id, "codex", NOW.toISOString()]]);
    expect(limitsFor(a).claude_code?.five_hour?.used_percent).toBe(41);
    expect(limitsFor(a).codex?.windows[0]?.used_percent).toBe(40);
    sqlite.query("DELETE FROM coding_limit_readings").run();
    expect(limitsFor(a)).toEqual({ claude_code: null, codex: null });
  });
  test("a reading older than 24 hours is not shown, and a later reading of the other window or program does not renew it", () => {
    const a = person("adult");
    recordLimits(a, "claude_code", claude(41, undefined));
    recordLimits(a, "codex", { primary: { used_percent: 40, window_minutes: 300 } });
    setSystemTime(new Date(NOW.getTime() + 20 * 3_600_000));
    recordLimits(a, "claude_code", claude(undefined, 12));
    setSystemTime(new Date(NOW.getTime() + 25 * 3_600_000));
    expect(limitsFor(a)).toEqual({ claude_code: { five_hour: null, seven_day: { used_percent: 12, resets_at: new Date(in_(48) * 1000).toISOString() } }, codex: null });
  });
  test("a window whose reset time has passed is not shown, for either program", () => {
    const a = person("adult");
    recordLimits(a, "claude_code", claude(100, 100, 1));
    recordLimits(a, "codex", { primary: { used_percent: 100, window_minutes: 300, resets_in_seconds: 3600 }, secondary: { used_percent: 7, window_minutes: 10080, resets_in_seconds: 200_000 } });
    setSystemTime(new Date(NOW.getTime() + 2 * 3_600_000));
    expect(limitsFor(a).claude_code).toBeNull();
    expect(limitsFor(a).codex?.windows.map((w) => w.used_percent)).toEqual([7]);
  });
  test("a damaged stored reading is ignored, not guessed at", () => {
    const a = person("adult");
    recordLimits(a, "claude_code", claude(41, 12));
    sqlite.query("UPDATE coding_limit_readings SET reading = 'not json'").run();
    expect(limitsFor(a)).toEqual({ claude_code: null, codex: null });
  });
  test("disconnecting an account forgets only that person's reading for that program", () => {
    const a = person("adult"); const b = person("adult");
    for (const p of [a, b]) recordLimits(p, "claude_code", claude(41, 12));
    recordLimits(a, "codex", { primary: { used_percent: 40, window_minutes: 300 } });
    disconnect(a.id, "claude_code");
    expect(limitsFor(a).claude_code).toBeNull();
    expect(limitsFor(a).codex).not.toBeNull();
    expect(limitsFor(b).claude_code?.five_hour?.used_percent).toBe(41);
  });
});

describe("another person over HTTP", () => {
  const clientFor = (who: PersonRow) => {
    const client = new TestClient(); const token = `token-${who.id}`;
    db.insert(sessions).values({ id: `auth-${who.id}`, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() }).run();
    invalidateSessionCacheForPerson(who.id); client.setCookieForTests(token);
    return client;
  };
  test("sees neither the stored limits nor the recorded usage; a child gets 403", async () => {
    const a = person("adult"); const b = person("adult");
    recordLimits(a, "claude_code", claude(41, 12));
    expect(recordUsage(a, { agent: "claude_api", worker: "claude-api", model: "m", inputTokens: 987_654, outputTokens: 1, sessionId: "csess-aaaaaa" }).ok).toBe(true);
    const mine = clientFor(a); const theirs = clientFor(b);
    expect(await (await mine.get("/api/code/accounts/limits")).text()).toContain("41");
    expect(await (await mine.get("/api/code/accounts/usage")).text()).toContain("987654");
    expect(await (await theirs.get("/api/code/accounts/limits")).json()).toEqual({ claude_code: null, codex: null });
    expect(await (await theirs.get("/api/code/accounts/usage")).text()).not.toContain("987654");
    db.update(people).set({ role: "child" }).where(eq(people.id, b.id)).run();
    invalidateSessionCacheForPerson(b.id);
    expect((await theirs.get("/api/code/accounts/limits")).status).toBe(403);
    expect((await theirs.get("/api/code/accounts/usage")).status).toBe(403);
  });
});
