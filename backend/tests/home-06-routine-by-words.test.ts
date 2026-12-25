// HOME-06: a person describes a routine (typed or said, or shown as a photo of a letter) and Home proposes it as steps with times.
// Nothing is created until the person confirms in plain words; the card names every step. Adults only: a teen or child never gets it.
// Entry points driven here: the chat assistant tool (verdict card, then the confirmed run), the draft routes and the schedule route.
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { people, scheduledJobs, scheduledTasks } from "@/db/schema";
import * as settingsLib from "@/lib/settings";
import { createTurnSchedule } from "@/lib/schedules/turnSchedules";
import { HUB_FIRE_JOB } from "@/lib/schedules/executor";
import { createRoutine, planRoutine, zonedInstant } from "@/lib/schedules/routineSteps";
import { assistantToolSpec, assistantVerdict, runAssistantTool } from "@/lib/assistant/tool";
import { __setRoutineCompleterForTests } from "@/lib/schedules/routineDraft";
import { __setRoutinePhotoReaderForTests } from "@/lib/schedules/routinePhoto";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

type Person = typeof people.$inferSelect;
let owner: TestClient;
let sage: Person;

async function member(role: string, name: string): Promise<{ client: TestClient; person: Person }> {
  const made = await owner.post("/api/people", { displayName: name, role, secret: "correcthorse" });
  expect(made.status).toBe(201);
  const id = ((await made.json()) as { id: string }).id;
  const client = new TestClient();
  await client.post("/api/auth/verify-secret", { personId: id, secret: "correcthorse" });
  return { client, person: db.select().from(people).where(eq(people.id, id)).get()! };
}
const live = () => db.select().from(scheduledTasks).all().filter((row) => row.deletedAt === null);
const run = (args: Record<string, unknown>, actor: Person = sage) => runAssistantTool({ actor, args, callId: "c1" });
const verdict = (args: Record<string, unknown>, actor: Person = sage, tainted = false) => assistantVerdict({ actor, args, tainted, adult: true, sources: [] });
const card = (args: Record<string, unknown>, actor: Person = sage): string => {
  const v = verdict(args, actor);
  if (v.allow || v.reason !== "confirm_needed") throw new Error(`expected a card, got ${JSON.stringify(v)}`);
  return v.prompt;
};

const BINS = { action: "routine_create", steps: [
  { text: "Remind me to take the bins out", time: "07:00", days: ["mon", "tue", "wed", "thu", "fri"] },
  { text: "Start the morning brief", time: "08:00", days: ["mon", "tue", "wed", "thu", "fri"] },
] };

beforeEach(async () => {
  resetDb();
  __setRoutineCompleterForTests(null);
  __setRoutinePhotoReaderForTests(null);
  owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});

describe("said or typed in chat: the card names every step, and nothing exists until the yes", () => {
  test("the tool offers routine_create", () => {
    expect(JSON.stringify(assistantToolSpec())).toContain("routine_create");
  });

  test("the card lists each step with its time and days, and nothing is saved before it is answered", async () => {
    const text = card(BINS);
    expect(text).toContain("07:00");
    expect(text).toContain("08:00");
    expect(text).toContain("take the bins out");
    expect(text).toContain("morning brief");
    expect(text.toLowerCase()).toContain("weekday");
    expect(live()).toHaveLength(0);
  });

  test("after the yes both steps exist, belong to the person, and show in their own task list", async () => {
    const out = await run(BINS);
    expect(out.status).toBe("succeeded");
    const rows = live();
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.person === sage.id && row.kind === "turn")).toBe(true);
    const listed = (await (await owner.get("/api/turn-schedules")).json()) as { tasks: Array<{ text: string; time: string | null; days: number[] | null; state: string }> };
    expect(listed.tasks.map((t) => [t.text, t.time, t.days, t.state]).sort()).toEqual([
      ["Remind me to take the bins out", "07:00", [1, 2, 3, 4, 5], "active"],
      ["Start the morning brief", "08:00", [1, 2, 3, 4, 5], "active"],
    ]);
  });

  test("a step for one date is saved for that date in the PERSON's zone, whatever zone the hub runs in", async () => {
    const year = new Date().getFullYear() + 1;
    const date = `${year}-01-14`;
    // The person's zone is New York; the hub process zone is whatever TZ this run uses (run under TZ=UTC and TZ=America/New_York).
    const real = settingsLib.getSettingValueForPerson;
    const spy = spyOn(settingsLib, "getSettingValueForPerson").mockImplementation(((id: string, key: string) => key === "time.time_zone" ? "America/New_York" : real(id, key)) as typeof real);
    try {
      const out = await run({ action: "routine_create", steps: [{ text: "Remind me: spring concert, bring a white shirt", time: "18:30", date }] });
      expect(out.status).toBe("succeeded");
      const [row] = live();
      expect(row!.onceAt).toBe(`${year}-01-14T23:30:00.000Z`);
      expect(row!.time).toBeNull();
    } finally { spy.mockRestore(); }
  });

  test("zonedInstant: ordinary, a time that does not exist, and a time that happens twice", () => {
    expect(zonedInstant("2027-01-14", "18:30", "America/New_York").toISOString()).toBe("2027-01-14T23:30:00.000Z");
    expect(zonedInstant("2027-07-14", "18:30", "America/New_York").toISOString()).toBe("2027-07-14T22:30:00.000Z");
    expect(zonedInstant("2027-01-14", "18:30", "UTC").toISOString()).toBe("2027-01-14T18:30:00.000Z");
    expect(zonedInstant("2027-01-14", "18:30", "Australia/Sydney").toISOString()).toBe("2027-01-14T07:30:00.000Z");
    expect(zonedInstant("2027-03-14", "02:30", "America/New_York").toISOString()).toBe("2027-03-14T07:30:00.000Z");
    expect(zonedInstant("2027-11-07", "01:30", "America/New_York").toISOString()).toBe("2027-11-07T05:30:00.000Z");
  });

  test("confirming the same card twice makes no second copy", async () => {
    expect((await run(BINS)).status).toBe("succeeded");
    const again = await run(BINS);
    expect(again.status).toBe("succeeded");
    expect(JSON.stringify(again)).toContain("already set up");
    expect(live()).toHaveLength(2);
  });

  describe("a failure part way leaves nothing behind", () => {
    const plan3 = () => { const p = planRoutine(sage, [...BINS.steps, { text: "Lock up", time: "21:00", days: ["sun"] }]); if (!p.ok) throw new Error(p.text); return p; };
    const pendingFires = () => db.select().from(scheduledJobs).all().filter((j) => j.job === HUB_FIRE_JOB && j.status === "pending");
    for (const [name, failAt, how] of [["first", 0, "refuse"], ["middle", 1, "refuse"], ["last", 2, "refuse"], ["middle by throwing", 1, "throw"]] as const) {
      test(`step ${name}`, () => {
        let n = 0;
        const create: typeof createTurnSchedule = (input) => {
          if (n++ === failAt) { if (how === "throw") throw new Error("disk"); return { ok: false, reason: "invalid", text: "I could not save that task." }; }
          return createTurnSchedule(input);
        };
        const made = createRoutine(sage, plan3(), null, create);
        expect(made.ok).toBe(false);
        if (!made.ok) expect(made.text).toContain("Nothing was saved");
        expect(live()).toHaveLength(0);
        expect(pendingFires()).toHaveLength(0);
      });
    }
  });

  test("a bad step refuses the whole routine in plain words and saves nothing", async () => {
    const past = await run({ action: "routine_create", steps: [BINS.steps[0], { text: "Concert", time: "18:30", date: "2020-01-14" }] });
    expect(past.status).toBe("failed");
    expect(past.userMessage).toMatch(/passed|past/i);
    const badTime = await run({ action: "routine_create", steps: [BINS.steps[0], { text: "Brief", time: "8am", days: ["mon"] }] });
    expect(badTime.status).toBe("failed");
    expect(badTime.userMessage).toContain("18:30");
    expect((await run({ action: "routine_create", steps: [] })).status).toBe("failed");
    expect((await run({ action: "routine_create", steps: Array.from({ length: 9 }, () => BINS.steps[0]) })).status).toBe("failed");
    expect(live()).toHaveLength(0);
  });

  test("a tainted turn and a model with no steps never reach a card", () => {
    expect(verdict(BINS, sage, true)).toMatchObject({ allow: false, reason: "not_available" });
    expect(verdict({ action: "routine_create" })).toMatchObject({ allow: false, reason: "not_available" });
  });
});

describe("a teen or child can never make a routine", () => {
  for (const role of ["teen", "child"]) {
    test(`${role}: no card, no run, no draft, no schedule`, async () => {
      const kid = await member(role, role === "teen" ? "Iris" : "Sprout");
      expect(verdict(BINS, kid.person)).toMatchObject({ allow: false, reason: "not_available" });
      expect(live()).toHaveLength(0);
      expect((await run(BINS, kid.person)).status).toBe("failed");
      expect((await kid.client.post("/api/routines/draft", { text: "every weekday at 7 remind me to take the bins out" })).status).toBe(403);
      expect((await kid.client.post("/api/turn-schedules", { text: "Message my friend", time: "07:00", days: [1] })).status).toBe(403);
      expect(live()).toHaveLength(0);
    });
  }
});

describe("the routes: the proposal is a draft, the schedule route is the confirmation", () => {
  test("typed words become a proposal of steps with times, and only the confirm creates them", async () => {
    __setRoutineCompleterForTests(async () => ({ ok: true, text: JSON.stringify({ entries: [
      { title: "Bins", message: "Take the bins out.", days: ["mon", "tue", "wed", "thu", "fri"], time: "07:00", person: null, kind: "reminder" },
      { title: "Morning brief", message: "Start the morning brief.", days: ["mon", "tue", "wed", "thu", "fri"], time: "08:00", person: null, kind: "turn" },
    ] }) }));
    const draft = await owner.post("/api/routines/draft", { text: "every weekday at 7 remind me to take the bins out, then at 8 start the morning brief" });
    expect(draft.status).toBe(200);
    const body = (await draft.json()) as { entries: Array<{ title: string; time: string }> };
    expect(body.entries.map((e) => [e.title, e.time])).toEqual([["Bins", "07:00"], ["Morning brief", "08:00"]]);
    expect(live()).toHaveLength(0);
    for (const entry of body.entries) expect((await owner.post("/api/turn-schedules", { text: entry.title, time: entry.time, days: [1, 2, 3, 4, 5] })).status).toBe(200);
    expect(live()).toHaveLength(2);
  });

  test("a photo of a letter becomes dated proposals, and an unreadable photo says so and saves nothing", async () => {
    const png = new Uint8Array(await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 250, g: 250, b: 250 } } }).png().toBuffer());
    const send = async () => { const form = new FormData(); form.append("file", new File([png], "letter", { type: "image/png" })); return owner.postForm("/api/routines/draft-photo", form); };
    const year = new Date().getFullYear() + 1;
    __setRoutinePhotoReaderForTests(async () => JSON.stringify({ lines: ["Spring concert", "Bring a white shirt"], dates: [{ text: `14 Jan ${year}`, iso: `${year}-01-14`, ambiguous: false }], times: ["18:30"] }));
    __setRoutineCompleterForTests(async () => ({ ok: true, text: JSON.stringify({ entries: [{ title: "Spring concert", message: "Bring a white shirt.", days: ["thu"], time: "18:30", person: null, kind: "reminder", date: `${year}-01-14` }] }) }));
    const ok = await send();
    expect(ok.status).toBe(200);
    const entries = ((await ok.json()) as { entries: Array<{ title: string; date?: string; time: string }> }).entries;
    expect(entries[0]).toMatchObject({ title: "Spring concert", date: `${year}-01-14`, time: "18:30" });
    expect(live()).toHaveLength(0);
    const confirm = await owner.post("/api/turn-schedules", { text: "Remind me: Spring concert", once_at: new Date(`${entries[0]!.date}T${entries[0]!.time}`).toISOString() });
    expect(confirm.status).toBe(200);
    expect(live()).toHaveLength(1);

    __setRoutinePhotoReaderForTests(async () => "this is not readable");
    const bad = await send();
    expect(bad.status).toBe(502);
    expect(((await bad.json()) as { error: string }).error).toMatch(/nothing was saved/i);
    expect(live()).toHaveLength(1);
  });
});
