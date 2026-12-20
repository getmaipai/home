// TRUTH-05 acceptance: real Home and model turn, with the account verifier and CalDAV session replaced at their provider seams.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { setAccountVerifierForTests } from "@/lib/accounts/routes";
import { __setSessionDepsForBench } from "@/lib/accounts/sessions";
import type { CalendarEvent, CalendarSession } from "@/lib/accounts/calendarSession";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let events: CalendarEvent[] = [];

beforeAll(async () => {
  setAccountVerifierForTests({ async verify() { return { ok: true }; } });
  __setSessionDepsForBench({ openCaldav: async () => ({
    async calendars() { return [{ id: "cal", name: "Main", readOnly: false }]; },
    async list() { return events; }, async add() { throw new Error("not used"); },
    async change() { throw new Error("not used"); }, async remove() { throw new Error("not used"); },
    async applyUndo() {}, async close() {},
  } as CalendarSession) });
  stack = new FakeStack(() => "Done.", () => undefined, (request) => {
    const user = String([...(request?.messages ?? [])].reverse().find((m: any) => m.role === "user")?.content ?? "");
    const alreadyCalled = (request?.messages ?? []).some((m: any) => m.role === "tool");
    return !alreadyCalled && /change/i.test(user) ? [{ id: "cal-change", type: "function", function: { name: "calendar", arguments: JSON.stringify({ action: "change", id: "e1", start: "2026-12-21T15:00:00" }) } }] : undefined;
  });
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  await owner.put("/api/settings", { scope: "household", key: "engines.stack.url", value: stack.url });
  await owner.post("/api/accounts", { provider: "other", account: "sage@example.com", secret: "test-secret", verbs: ["calendar_read", "calendar_write"] });
  events = [{ id: "occ-1", calendar: "cal", uid: "series-1", title: "Repeating", start: "2026-12-21T15:00:00", end: "2026-12-21T16:00:00", allDay: false, readOnly: false },
    { id: "occ-2", calendar: "cal", uid: "series-1", title: "Repeating", start: "2026-12-22T15:00:00", end: "2026-12-22T16:00:00", allDay: false, readOnly: false }];
}, 180_000);

afterAll(async () => { __setSessionDepsForBench(null); setAccountVerifierForTests(null); await stack?.stop(); await home?.destroy(); });

test("changing one repeating instance does not report an event count mismatch", async () => {
  const res = await owner.post("/api/turn", { surface: "chat", text: "Change the repeating event to 3pm" });
  expect(res.status, await res.clone().text()).toBe(200);
  expect(await res.text()).not.toContain("event count");
}, 180_000);
