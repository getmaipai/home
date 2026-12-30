// PREP-24: the reply language is a person's own setting for one companion ("Language", Auto by default). Chat and voice turns
// with that companion are written in it; Auto adds nothing; a child or teen is neither offered nor affected.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { setHouseholdSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { people } from "@/db/schema";
import { currentCompanionId } from "@/lib/companionsApp";
import { companionLanguage } from "@/lib/companionLanguage";
import { useDefaultScriptedStack } from "./stackFixture";
import { withEngine } from "./turnMachine/modeHarness";

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
});
afterEach(() => {
  __resetLlmSupervisorForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

const LINE = "Reply in French. Write the whole reply in French, whatever language the message is in.";
const count = (seen: { messages: { content?: unknown }[] }[]) => seen.flatMap((r) => r.messages).map((m) => JSON.stringify(m.content)).join("\n").split(LINE).length - 1;

type Detail = { language: { scope: string; key: string; value: string; options: { value: string; label: string; voiced: boolean }[] } | null };

async function household() {
  const sage = new TestClient();
  await sage.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const nova = (await (await sage.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
  const child = new TestClient();
  await child.post("/api/auth/select", { personId: nova.id });
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const companion = currentCompanionId(row);
  const detail = async (client: TestClient) => (await (await client.get(`/api/companions/${companion}`)).json()) as Detail;
  return { sage, child, sageId: row.id, novaId: nova.id, companion, detail };
}
const choose = (client: TestClient, personId: string, key: string, value: string) => client.put("/api/settings", { scope: `person:${personId}`, key, value });

describe("translateInCompanionSettings", () => {
  test("the companion offers an adult Language, Auto by default, and saves it for that person only", async () => {
    const { sage, sageId, companion, detail } = await household();
    const offered = (await detail(sage)).language!;
    expect(offered.value).toBe("auto");
    expect(offered.scope).toBe(`person:${sageId}`);
    expect(offered.options.slice(0, 2).map((o) => o.label)).toEqual(["Auto", "American English"]);
    expect((await choose(sage, sageId, offered.key, "fr")).status).toBe(200);
    expect((await detail(sage)).language!.value).toBe("fr");

    const made = (await (await sage.post("/api/people", { displayName: "Iris", role: "adult" })).json()) as { id: string };
    const iris = db.select().from(people).where(eq(people.id, made.id)).get()!;
    expect(companionLanguage(iris, companion)).toBeUndefined();
    expect(companionLanguage(db.select().from(people).where(eq(people.id, sageId)).get()!, companion)).toBe("fr");
  });

  test("a language outside the closed list is refused", async () => {
    const { sage, sageId, detail } = await household();
    expect((await choose(sage, sageId, (await detail(sage)).language!.key, "klingon")).status).toBe(400);
  });

  for (const spoken of [false, true]) {
    test(`spoken=${spoken}: a turn with that companion asks for the chosen language, and Auto asks for nothing`, async () => {
      const { sage, sageId, detail } = await household();
      const key = (await detail(sage)).language!.key;
      await withEngine(() => "Bonjour!", async (seen) => {
        await (await sage.post("/api/turn", { surface: "chat", text: "hello", spoken })).text();
        expect(count(seen)).toBe(0);
        await choose(sage, sageId, key, "fr");
        const res = await sage.post("/api/turn", { surface: "chat", text: "hello again", spoken });
        expect(res.status).toBe(200);
        await res.text();
        expect(count(seen)).toBeGreaterThan(0);
      });
    });
  }

  test("a child is not offered it, and a value saved for one changes nothing", async () => {
    const { sage, child, novaId, detail } = await household();
    expect((await detail(child)).language).toBeNull();
    const key = (await detail(sage)).language!.key;
    await choose(sage, novaId, key, "fr");
    await withEngine(() => "Hello!", async (seen) => {
      const res = await child.post("/api/turn", { surface: "chat", text: "hello" });
      expect(res.status).toBe(200);
      await res.text();
      expect(count(seen)).toBe(0);
    });
  });
});
