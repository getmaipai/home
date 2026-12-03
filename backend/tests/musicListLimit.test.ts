// The songs and speech lists filter by kind in SQL, so the limit counts only rows of the requested kind.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { musicJobs, people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { jobsForPerson } from "@/lib/music/jobs";

let owner: ReturnType<typeof createBenchPeople>["owner"];
let child: ReturnType<typeof createBenchPeople>["child"];
beforeEach(() => { resetDb(); const made = createBenchPeople(); owner = made.owner; child = made.child; });

const SOUND = { loop: false, surprise: false };
const SPEECH = { script: "hi", voice: "v", voiceName: "V", delivery: "calm", tags: [], kind: "preset" };
const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
function row(id: string, personId: string, n: number, extra: Record<string, unknown> = {}) {
  db.insert(musicJobs).values({ id, personId, task: "text2music", request: JSON.stringify({ description: "d", title: id, instrumental: false, seconds: 60, ...extra }), state: "done", progress: 1, createdAt: at(n), updatedAt: at(n), hlc: "h" }).run();
}

describe("jobsForPerson by kind", () => {
  test("the songs list survives 45 newer sounds", () => {
    row("s1", owner.id, 1); row("s2", owner.id, 2); row("s3", owner.id, 3);
    for (let i = 0; i < 45; i++) row(`snd${i}`, owner.id, 100 + i, { sound: SOUND });
    expect(jobsForPerson(owner, 40, "song").map((j) => j.id)).toEqual(["s3", "s2", "s1"]);
    const old = jobsForPerson(owner, 40);
    expect(old).toHaveLength(40);
    expect(old.some((j) => !j.request.sound)).toBe(false);
  });

  test("the songs list survives 45 newer later takes, and lists a first take", () => {
    row("first", owner.id, 1, { takes: { group: "g", index: 0, total: 3 } });
    row("plain", owner.id, 2);
    for (let i = 0; i < 45; i++) row(`take${i}`, owner.id, 100 + i, { takes: { group: "g", index: 1, total: 3 } });
    for (let i = 0; i < 5; i++) row(`snd${i}`, owner.id, 200 + i, { sound: SOUND });
    expect(jobsForPerson(owner, 40, "song").map((j) => j.id)).toEqual(["plain", "first"]);
  });

  test("the speech list survives 105 newer non-speech rows", () => {
    row("sp1", owner.id, 1, { speech: SPEECH }); row("sp2", owner.id, 2, { speech: SPEECH });
    for (let i = 0; i < 105; i++) row(`n${i}`, owner.id, 100 + i, i % 2 ? { sound: SOUND } : {});
    expect(jobsForPerson(owner, 100, "speech").map((j) => j.id)).toEqual(["sp2", "sp1"]);
  });

  test("another person's rows are never returned", () => {
    row("mine", owner.id, 1); row("mineSpeech", owner.id, 2, { speech: SPEECH });
    row("theirs", child.id, 3); row("theirsSpeech", child.id, 4, { speech: SPEECH });
    expect(jobsForPerson(owner, 40, "song").map((j) => j.id)).toEqual(["mine"]);
    expect(jobsForPerson(owner, 100, "speech").map((j) => j.id)).toEqual(["mineSpeech"]);
    expect(jobsForPerson(owner, 40).map((j) => j.id).sort()).toEqual(["mine", "mineSpeech"]);
  });
});

describe("GET /api/music/jobs", () => {
  test("lists the song even with 45 newer sounds", async () => {
    resetDb();
    const client = new TestClient();
    expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    row("the-song", actor.id, 1);
    for (let i = 0; i < 45; i++) row(`snd${i}`, actor.id, 100 + i, { sound: SOUND });
    const response = await client.get("/api/music/jobs");
    expect(response.status).toBe(200);
    const body = await response.json() as Array<{ id: string }>;
    expect(body.map((card) => card.id)).toContain("the-song");
  });
});
