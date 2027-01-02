import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../reset-db";
import { setupVideoPeople } from "./extraHelpers";
import { videoInsight, INSIGHT_KINDS } from "@/lib/media/insights/mediaInsights";
import * as llm from "@/lib/llm";
import { TestClient } from "../client";

beforeEach(() => resetDb());

const cues = [{ start_s: 0, end_s: 5, text: "Welcome, please subscribe." }, { start_s: 5, end_s: 40, text: "Now we plant the seeds." }];
const source = { title: "Fixture video", description: "", duration: 40, cues };
const replies: Record<string, unknown> = {
  worth_it: { verdict: "yes", reason: "It shows the planting." },
  study_notes: { notes: ["Plant seeds shallow."] },
  clips: { clips: [{ start_s: 5, end_s: 20, title: "Planting" }, { start_s: 30, end_s: 900, title: "Out of range" }] },
  facts: { facts: [{ seconds: 5, text: "Seeds are planted here." }, { seconds: 999, text: "Out" }] },
  related_topics: { topics: ["Gardening"] },
  filler: { ranges: [{ start_s: 0, end_s: 5 }, { start_s: 10, end_s: 2 }] },
};
const reply = (text: string) => spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text, model: "fixture" } }) as never);

test("each kind returns only validated, in-range data", async () => {
  const { adult } = await setupVideoPeople();
  const expected: Record<string, unknown> = {
    worth_it: replies.worth_it, study_notes: replies.study_notes, related_topics: replies.related_topics,
    clips: { clips: [{ start_s: 5, end_s: 20, title: "Planting" }] },
    facts: { facts: [{ seconds: 5, text: "Seeds are planted here." }] },
    filler: { ranges: [{ start_s: 0, end_s: 5 }] },
  };
  expect<string[]>([...INSIGHT_KINDS].sort()).toEqual(Object.keys(replies).sort());
  for (const kind of INSIGHT_KINDS) {
    const model = reply(JSON.stringify(replies[kind]));
    expect(await videoInsight({ person: adult, source, kind })).toEqual(expected[kind] as never);
    model.mockRestore();
  }
});

test("bad model output and an empty transcript give null", async () => {
  const { adult } = await setupVideoPeople();
  const model = reply("not json");
  for (const kind of INSIGHT_KINDS) expect(await videoInsight({ person: adult, source, kind })).toBeNull();
  model.mockClear();
  expect(await videoInsight({ person: adult, source: { ...source, cues: [] }, kind: "worth_it" })).toBeNull();
  expect(model).not.toHaveBeenCalled();
  model.mockRestore();
});

test("a child is refused the route and no model call is made", async () => {
  const { child, video } = await setupVideoPeople();
  const model = reply("{}");
  const client = new TestClient();
  expect((await client.post("/api/auth/verify-secret", { personId: child.id, secret: "0000" })).status).toBe(200);
  expect((await client.post(`/api/youtube/${video.videoId}/ask`, { insight: "worth_it" })).status).toBe(404);
  expect(model).not.toHaveBeenCalled();
  model.mockRestore();
});
