// BRIEF 10a: a multi-take request that stops early records why on the job request and the card says it; follow-ups log, never fail the song.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { db } from "@/db";
import { musicJobs } from "@/db/schema";
import { resetDb } from "../../../tests/reset-db";
import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import { installFakeMusicStack, LRC, LYRICS, musicState, waitForMusic } from "../../../tests/musicFixture";
import { runGenerateMusic } from "./tool";
import { getMusicJobFor } from "./jobs";
import { musicForOutcomes } from "../composer";
import { musicCardView } from "@/routes/music";
import * as cover from "./cover";

let people: ReturnType<typeof createBenchPeople>;
let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); people = createBenchPeople(); fake = installFakeMusicStack(); });
afterEach(() => { fake.restore(); });
const ARGS = { description: "a gentle folk song with an original voice", lyrics: LYRICS, title: "Pancakes", seconds: 60 };
const make = (args: Record<string, unknown>) => runGenerateMusic({ state: musicState(people.owner), args: { ...ARGS, ...args }, callId: "g", spoken: false });

/** Take 1 finishes while the person already has another job running, so take 2 is refused with already_making. */
async function twoTakesBlocked(): Promise<string> {
  let inserted = false;
  fake.lrc = () => {
    if (!inserted) {
      inserted = true;
      const at = new Date().toISOString();
      db.insert(musicJobs).values({ id: "other-job", personId: people.owner.id, task: "text2music", request: JSON.stringify({ description: "d", title: "Other", instrumental: false, seconds: 60 }), state: "running", progress: 0.5, createdAt: at, updatedAt: at, hlc: "h" }).run();
    }
    return LRC;
  };
  const out = await make({ takes: 2 });
  const first = getMusicJobFor(people.owner, musicForOutcomes([out])!.id)!;
  await waitForMusic(() => getMusicJobFor(people.owner, first.id)!.request.takesStopped !== undefined);
  return first.id;
}

describe("a multi-take request that stops early", () => {
  test("records already_making when the next take cannot start", async () => {
    const id = await twoTakesBlocked();
    expect(getMusicJobFor(people.owner, id)!.request.takesStopped).toEqual({ code: "already_making", took: 1, wanted: 2 });
    expect(fake.submitted).toHaveLength(1);
  });
  test("card view says why take 2 was not made", async () => {
    const id = await twoTakesBlocked();
    const card = await musicCardView(people.owner, getMusicJobFor(people.owner, id)!);
    expect(card.takes_stopped).toEqual({ code: "already_making", took: 1, wanted: 2 });
    expect(card.takes_stopped_line).toContain("Take 2 was not made");
  });
  test("logs the job id and code", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const id = await twoTakesBlocked();
      const lines = warn.mock.calls.map((call) => String(call[0]));
      expect(lines.some((line) => line.includes(id) && line.includes("already_making"))).toBe(true);
      expect(lines.join("\n")).not.toContain("Pancakes");
    } finally { warn.mockRestore(); }
  });
  test("a request that completes every take records nothing", async () => {
    const out = await make({ takes: 2 });
    const first = getMusicJobFor(people.owner, musicForOutcomes([out])!.id)!;
    await waitForMusic(() => fake.submitted.length === 2);
    await waitForMusic(() => getMusicJobFor(people.owner, first.id)!.state === "done");
    expect(getMusicJobFor(people.owner, first.id)!.request.takesStopped).toBeUndefined();
    const card = await musicCardView(people.owner, getMusicJobFor(people.owner, first.id)!);
    expect(card.takes_stopped).toBeNull();
    expect(card.takes_stopped_line).toBeNull();
  });
});

describe("best-effort follow-ups", () => {
  test("a cover or word-timing failure does not fail the song", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const covered = spyOn(cover, "startSongCover").mockRejectedValue(new Error("cover broke"));
    try {
      const out = await make({});
      const job = getMusicJobFor(people.owner, musicForOutcomes([out])!.id)!;
      await waitForMusic(() => getMusicJobFor(people.owner, job.id)!.state === "done");
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(getMusicJobFor(people.owner, job.id)!.state).toBe("done");
      expect(warn.mock.calls.some((call) => String(call[0]).includes(`cover failed for job ${job.id}`))).toBe(true);
    } finally { covered.mockRestore(); warn.mockRestore(); }
  });
});
