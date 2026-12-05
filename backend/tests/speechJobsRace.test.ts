import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setTtsTagsForTests } from "@/lib/ttsCapabilities";
import { __setRecordedSpeechFetchForTests, __setRecordedSpeechReferenceForTests } from "@/lib/recordedSpeech";
import { startSpeechJob } from "@/lib/speechJobs";
import { speakToBytes, voicesFor } from "@/lib/voiceover";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

let speakCalls = 0;
async function owner(): Promise<PersonRow> {
  const { TestClient } = await import("./client");
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
beforeEach(() => {
  resetDb(); setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8771"); speakCalls = 0; __setTtsTagsForTests([]);
  __setRecordedSpeechReferenceForTests(() => null);
  __setRecordedSpeechFetchForTests((async () => new Response("no", { status: 404 })) as unknown as typeof fetch);
  __setStackClientForTests({ voices: async () => [{ id: "preset-a", name: "Alba", description: "A test voice.", language: "en", country: "US", gender: "female", source: "preset" }], speak: async () => { speakCalls++; return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/wav" } }); } } as never);
});
afterEach(() => { __setRecordedSpeechFetchForTests(null); __setRecordedSpeechReferenceForTests(null); __setTtsTagsForTests(null); __resetStackEngineForTests(); });

describe("speech job admission", () => {
  test("two starts at once for one person admit exactly one", async () => {
    const actor = await owner();
    const voice = (await voicesFor(actor))[0]!.id;
    const input = { actor, conversationId: "c", turnId: "t", temporary: true, args: { script: "Hello there.", voice } };
    const [a, b] = await Promise.all([startSpeechJob(input), startSpeechJob(input)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const refused = [a, b].find((r) => !r.ok)!;
    expect(refused.ok === false && refused.status).toBe(409);
  });

  test("a stopped signal is noticed before any audio is made", async () => {
    const actor = await owner();
    const voice = (await voicesFor(actor))[0]!.id;
    const stop = new AbortController(); stop.abort();
    const spoken = await speakToBytes("Hello there.", voice, stop.signal);
    expect(spoken.ok).toBe(false);
    expect(speakCalls).toBe(0);
  });
});
