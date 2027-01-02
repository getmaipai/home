import { beforeEach, expect, test, spyOn } from "bun:test";
import { eq } from "drizzle-orm";
import { resetDb } from "../../reset-db";
import { setupVideoPeople } from "../../youtube/extraHelpers";
import { TestClient } from "../../client";
import { db } from "@/db";
import { people } from "@/db/schema";
import { factCheck, tellMore } from "@/lib/media/insights/factCheck";
import { cleanItemText, __resetTextCleanupForTests } from "@/lib/media/insights/textCleanup";
import { publicationFor, recordPublication } from "@/lib/media/publications";
import { madeVideoRow } from "@/lib/media/appHost";
import { setHouseholdSettingValue } from "@/lib/settings";
import * as gate from "@/lib/filter/textGate";
import * as llm from "@/lib/llm";
import * as host from "@/lib/packageHost";
import type { PersonRow } from "@/types";

beforeEach(() => { resetDb(); __resetTextCleanupForTests(); setHouseholdSettingValue("youtube.enabled", true); });

const source = { title: "T", duration: 100, cues: [{ start_s: 3, end_s: 9, text: "Honey never spoils." }] };
const secret = "Is Sprout Torres at 12 Oak Street home alone";

async function household() {
  const base = await setupVideoPeople();
  const owner = new TestClient();
  await owner.post("/api/auth/verify-secret", { personId: db.select().from(people).where(eq(people.role, "owner")).get()!.id, secret: "correcthorse" });
  const added = await (await owner.post("/api/people", { displayName: "Nova", role: "teen", secret: "0000" })).json() as { id: string };
  return { ...base, teen: db.select().from(people).where(eq(people.id, added.id)).get() as PersonRow };
}

/** Holds the word HELDWORD for anyone who is not an adult, the way a household's tighter filter would. */
const holding = () => {
  const real = gate.checkText;
  return spyOn(gate, "checkText").mockImplementation(((input: Parameters<typeof real>[0]) => input.band !== "adult" && input.text.includes("HELDWORD") ? { held: true } : { held: false }) as never);
};

for (const who of ["child", "teen"] as const) {
  test(`a ${who} sends nothing through fact check or tell more, by call or by route`, async () => {
    const home = await household();
    const search = spyOn(host, "searchPickedWebSources");
    const model = spyOn(llm, "complete");
    expect(await factCheck({ person: home[who], source })).toEqual([]);
    expect(await tellMore({ person: home[who], subject: secret })).toBeNull();
    const client = new TestClient();
    expect((await client.post("/api/auth/verify-secret", { personId: home[who].id, secret: "0000" })).status).toBe(200);
    for (const body of [{ tell_more: secret }, { fact_check: true }]) {
      const res = await client.post(`/api/youtube/${home.video.videoId}/ask`, body);
      expect([403, 404]).toContain(res.status);
    }
    expect(search).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
    search.mockRestore(); model.mockRestore();
  });

  test(`a ${who} sees no held publish words; an adult does`, async () => {
    const home = await household();
    recordPublication("file-1", { title: "HELDWORD title", description: "HELDWORD about it", by: home.adult.id, at: "2027-01-01T00:00:00.000Z" });
    const spy = holding();
    const file = { id: "file-1", name: "clip.mp4", owner: { display_name: "Pippa" } } as never;
    expect(publicationFor(home[who], "file-1")).toMatchObject({ title: "", description: "" });
    expect(madeVideoRow(home[who], file)).toMatchObject({ title: "clip.mp4", summary: "" });
    expect(madeVideoRow(home.adult, file)).toMatchObject({ title: "HELDWORD title", summary: "HELDWORD about it" });
    spy.mockRestore();
  });

  test(`a ${who}'s saved rewrite is checked again after the filter tightens`, async () => {
    const home = await household();
    const model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify({ title: "HELDWORD calm", description: "d" }), model: "fixture" } }) as never);
    const item = { source: "podcast", id: "ep-1", title: "Plain", description: "d" };
    expect((await cleanItemText(home[who], item)).title).toBe("HELDWORD calm");
    const spy = holding();
    expect((await cleanItemText(home[who], item)).title).not.toContain("HELDWORD");
    __resetTextCleanupForTests();
    expect((await cleanItemText(home[who], item)).title).not.toContain("HELDWORD");
    spy.mockRestore(); model.mockRestore();
  });
}
