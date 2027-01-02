import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../reset-db";
import { setupVideoPeople, seedSavedVideo } from "./extraHelpers";
import { __setStackClientForTests } from "@/lib/stackEngine";
import * as llm from "@/lib/llm";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "../client";
import page from "../../packages/video/pages/youtube-watch.json";

beforeEach(() => { resetDb(); __setStackClientForTests(null); setHouseholdSettingValue("youtube.enabled", true); });

const stack = { privacy: async () => ({ rows: [{ id: "youtube-read" }] }), youtubeSession: async () => ({ session: "s", expires_at: "2099-01-01T00:00:00.000Z", duration: 60, live: false, tracks: [] }), youtubeTranscript: async () => ({ language: "en", source: "captions", cues: [{ start_s: 0, end_s: 30, text: "Plant seeds shallow." }] }) };
const read = async (client: TestClient, scope: string) => await (await client.post("/api/plugins/video/data/channels", { scope, id: "aaaaaaaaaaa" })).json() as Array<{ title: string; text?: string; seconds?: number }>;
const signIn = async (id: string) => { const client = new TestClient(); expect((await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" })).status).toBe(200); return client; };

test("the watch page binds the worth-it, study and clips reads to the insight scopes", () => {
  const text = JSON.stringify(page);
  for (const word of ["youtube-worth", "youtube-study", "youtube-clips"]) expect(text).toContain(word);
});

test("each scope returns readable rows for an adult and nothing for an unapproved child", async () => {
  const { adult, child } = await setupVideoPeople();
  seedSavedVideo();
  __setStackClientForTests(stack as never);
  const model = spyOn(llm, "complete").mockImplementation(async (_tier, messages) => {
    const prompt = messages.map((m) => m.content).join("\n");
    const out = prompt.includes("worth watching") ? { verdict: "yes", reason: "It shows planting." } : prompt.includes("study notes") ? { notes: ["Sow shallow."] } : prompt.includes("topics") ? { topics: ["Gardening"] } : prompt.includes("clips") ? { clips: [{ start_s: 5, end_s: 20, title: "Sowing" }] } : { facts: [{ seconds: 3, text: "Seeds go shallow." }] };
    return { ok: true, value: { text: JSON.stringify(out), model: "fixture" } } as never;
  });
  const grown = await signIn(adult.id);
  expect((await read(grown, "youtube-worth"))[0]?.text).toContain("It shows planting.");
  expect((await read(grown, "youtube-study")).map((r) => r.text)).toEqual(["Sow shallow.", "Gardening"]);
  const clips = await read(grown, "youtube-clips");
  expect(clips.map((r) => r.seconds)).toEqual([5, 3]);
  model.mockClear();
  const kid = await signIn(child.id);
  for (const scope of ["youtube-worth", "youtube-study", "youtube-clips"]) expect(await read(kid, scope)).toEqual([]);
  expect(model).not.toHaveBeenCalled();
  model.mockRestore();
});
