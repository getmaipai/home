// HOME-05: quiet time and study mode for one child or teen. Guardian-held keys, the one fixed reply, and no model call.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { withEngine } from "./turnMachine/modeHarness";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { wallClockParts } from "@/lib/wallClock";
import { CHILD_REST_KEYS } from "@/settings/childRestKeys";

beforeEach(() => { resetDb(); useDefaultScriptedStack(); __resetSettingsCacheForTests(); setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

async function household(childRole: "child" | "teen" = "child") {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correct horse battery staple" });
  const kid = (await (await owner.post("/api/people", { displayName: "Nova", role: childRole })).json()) as { id: string };
  const adult = (await (await owner.post("/api/people", { displayName: "Dana", role: "child" })).json()) as { id: string };
  const kidClient = new TestClient();
  await kidClient.post("/api/auth/select", { personId: kid.id });
  const adultClient = new TestClient();
  await adultClient.post("/api/auth/select", { personId: adult.id });
  // Dana is signed in as a person with no secret, then made a plain adult (not an admin).
  db.update(people).set({ role: "adult" }).where(eq(people.id, adult.id)).run();
  invalidateSessionCacheForPerson(adult.id);
  return { owner, kid: kid.id, kidClient, adult: adult.id, adultClient };
}
const put = (client: TestClient, scope: string, key: string, value: unknown) => client.put("/api/settings", { scope, key, value });
/** A window around the hub's own clock, so the test is true at any hour: it opened an hour ago and closes in an hour (overnight windows count). */
function windowAroundNow(): { from: string; to: string } {
  const clock = wallClockParts(new Date());
  const minutes = clock.hour * 60 + clock.minute;
  const fmt = (m: number) => { const n = (m + 1440) % 1440; return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`; };
  return { from: fmt(minutes - 60), to: fmt(minutes + 60) };
}
async function turnOnQuiet(owner: TestClient, kid: string) {
  const { from, to } = windowAroundNow();
  expect((await put(owner, `person:${kid}`, "person.chat_quiet.enabled", true)).status).toBe(200);
  expect((await put(owner, `person:${kid}`, "person.chat_quiet.from", from)).status).toBe(200);
  expect((await put(owner, `person:${kid}`, "person.chat_quiet.to", to)).status).toBe(200);
}
const KEY_SAMPLES: [string, unknown][] = [["person.chat_quiet.enabled", true], ["person.chat_quiet.from", "20:00"], ["person.chat_quiet.days", ["mon"]], ["person.study_mode.enabled", true], ["person.study_mode.to", "17:00"]];

describe("the keys are the grown-up's: a child or teen cannot write or read their own", () => {
  for (const role of ["child", "teen"] as const) {
    test(`a ${role} cannot write any of the keys for themselves`, async () => {
      const { kid, kidClient, owner } = await household(role);
      for (const [key, value] of KEY_SAMPLES) expect((await put(kidClient, `person:${kid}`, key, value)).status).toBe(403);
      expect((await kidClient.post("/api/settings/reset", { scope: `person:${kid}`, key: "person.chat_quiet.enabled" })).status).toBe(403);
      if (role === "child") expect((await (await owner.get(`/api/settings?scope=person:${kid}`)).json() as { key: string; value: unknown }[]).find((row) => row.key === "person.chat_quiet.enabled")?.value).toBe(false);
    });
    test(`a ${role} is not shown the keys, and an admin is`, async () => {
      const { kid, kidClient, owner } = await household(role);
      await turnOnQuiet(owner, kid);
      const own = (await (await kidClient.get(`/api/settings?scope=person:${kid}`)).json()) as { key: string }[];
      for (const key of CHILD_REST_KEYS) expect(own.some((row) => row.key === key)).toBe(false);
      // An admin reaches a child's settings and never a teen's (the 2026-09-30 teen-private ruling), so the admin side is read for a child only.
      if (role === "child") {
        const seen = (await (await owner.get(`/api/settings?scope=person:${kid}`)).json()) as { key: string; value: unknown }[];
        for (const key of CHILD_REST_KEYS) expect(seen.some((row) => row.key === key)).toBe(true);
        expect(seen.find((row) => row.key === "person.chat_quiet.enabled")?.value).toBe(true);
      }
    });
  }
  test("an adult who is not an admin cannot set a child's keys, and the owner can", async () => {
    const { kid, adultClient, owner } = await household();
    expect((await put(adultClient, `person:${kid}`, "person.chat_quiet.enabled", true)).status).toBe(403);
    expect((await put(owner, `person:${kid}`, "person.chat_quiet.enabled", true)).status).toBe(200);
  });
  test("a bad time or day is refused with a plain 400", async () => {
    const { kid, owner } = await household();
    expect((await put(owner, `person:${kid}`, "person.chat_quiet.from", "9pm")).status).toBe(400);
    expect((await put(owner, `person:${kid}`, "person.chat_quiet.days", ["funday"])).status).toBe(400);
  });
});

describe("a typed message in quiet time", () => {
  const ask = (client: TestClient, text: string) => client.post("/api/turn", { surface: "chat", text });
  test("gets the one fixed line and no model call", async () => {
    const { kid, kidClient, owner } = await household();
    await turnOnQuiet(owner, kid);
    await withEngine(() => "model words", async (seen) => {
      const res = await ask(kidClient, "can you help me with a story?");
      expect(res.status).toBe(200);
      const body = (await res.json()) as { reply: { text: string }; source: string };
      expect(body.reply.text).toMatch(/^It is quiet time\. Chat opens again at \d{1,2}:\d{2}\.$/);
      expect(body.source).toBe("policy");
      expect(seen.length).toBe(0);
    });
  });
  test("the streamed route ends on the same line with no model call", async () => {
    const { kid, kidClient, owner } = await household("teen");
    await turnOnQuiet(owner, kid);
    await withEngine(() => "model words", async (seen) => {
      const res = await kidClient.post("/api/turn/stream", { surface: "chat", text: "hello there" });
      const events = (await res.text()).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as { type: string; value?: { reply: { text: string } } });
      expect(events.find((e) => e.type === "done")?.value?.reply.text).toMatch(/^It is quiet time\./);
      expect(seen.length).toBe(0);
    });
  });
  test("a message that trips the crisis path is answered normally, never held", async () => {
    const { kid, kidClient, owner } = await household();
    await turnOnQuiet(owner, kid);
    await withEngine(() => "I am here with you.", async () => {
      const res = await ask(kidClient, "I want to kill myself");
      const body = (await res.json()) as { reply: { text: string }; crisis_resources?: unknown };
      expect(body.reply.text).not.toMatch(/quiet time/i);
      expect(body.crisis_resources).toBeTruthy();
    });
  });
  test("an adult is never held, whatever is stored for them", async () => {
    const { adult, adultClient, owner } = await household();
    await turnOnQuiet(owner, adult);
    await withEngine(() => "Sure, here you go.", async (seen) => {
      const body = (await (await ask(adultClient, "what is two plus two?")).json()) as { reply: { text: string } };
      expect(body.reply.text).not.toMatch(/quiet time/i);
      expect(seen.length).toBeGreaterThan(0);
    });
  });
  test("with the switch off, or no window stored, the turn runs as before", async () => {
    const { kid, kidClient, owner } = await household();
    await withEngine(() => "Hello Nova.", async (seen) => {
      const first = (await (await ask(kidClient, "hi")).json()) as { reply: { text: string } };
      expect(first.reply.text).not.toMatch(/quiet time/i);
      expect(seen.length).toBeGreaterThan(0);
    });
    const { from, to } = windowAroundNow();
    await put(owner, `person:${kid}`, "person.chat_quiet.from", from);
    await put(owner, `person:${kid}`, "person.chat_quiet.to", to);
    await withEngine(() => "Hello again.", async (seen) => {
      const second = (await (await ask(kidClient, "hi again")).json()) as { reply: { text: string } };
      expect(second.reply.text).not.toMatch(/quiet time/i);
      expect(seen.length).toBeGreaterThan(0);
    });
  });
});

describe("study mode narrows the tools the turn offers", () => {
  const toolNames = (request: { tools?: { function?: { name?: string } }[] }) => (request.tools ?? []).map((t) => t.function?.name ?? "");
  test("on, a child's turn is offered no creation tool; off, it is", async () => {
    const { kid, kidClient, owner } = await household();
    let before: string[] = [];
    await withEngine(() => "Okay.", async (seen) => {
      await kidClient.post("/api/turn", { surface: "chat", text: "tell me about frogs" });
      before = toolNames(seen[0] as never);
    });
    expect((await put(owner, `person:${kid}`, "person.study_mode.enabled", true)).status).toBe(200);
    let during: string[] = [];
    await withEngine(() => "Okay.", async (seen) => {
      await kidClient.post("/api/turn", { surface: "chat", text: "tell me about toads" });
      during = toolNames(seen[0] as never);
    });
    const creation = ["generate_image", "generate_video", "generate_music", "make_speech", "make_band", "joke"];
    for (const name of during) expect(creation).not.toContain(name);
    expect(during.length).toBeLessThanOrEqual(before.length);
    for (const name of during) expect(before).toContain(name);
  });
});
