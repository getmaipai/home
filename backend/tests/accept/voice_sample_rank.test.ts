// COMP-11: when a person gives up to three recordings for a voice, the hub ranks them and says which is best and why.
// The upload answer lists every recording in ranked order (best first) with its score and a one-sentence reason, so the
// screen can show it and the person can drop a weak one. Drives the real upload route with real WAV bytes.
import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";

beforeEach(() => resetDb());

/** A 16-bit mono WAV of a speech-like tone (louder and quieter bursts every half second) or of a tone driven into clipping. */
function wav(seconds: number, kind: "speech" | "clipped", name: string): File {
  const rate = 16000, n = Math.floor(seconds * rate), data = new Uint8Array(44 + n * 2), view = new DataView(data.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => (data[at + i] = c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); text(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const burst = 0.4 + 0.3 * Math.sin((2 * Math.PI * i) / (rate * 0.5));
    const v = Math.max(-1, Math.min(1, Math.sin((2 * Math.PI * 180 * i) / rate) * (kind === "clipped" ? 6 : burst)));
    view.setInt16(44 + i * 2, Math.round(v * 32767), true);
  }
  return new File([data], name, { type: "audio/wav" });
}

test("three recordings come back ranked, best first, each with a plain reason", async () => {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const form = new FormData();
  form.set("label", "Test voice");
  form.set("file", wav(2, "speech", "short.wav"));
  form.set("file2", wav(9, "speech", "long.wav"));
  form.set("file3", wav(8, "clipped", "loud.wav"));
  const res = await client.postForm("/api/voice/cloned", form);
  expect(res.status, await res.clone().text()).toBe(201);
  const body = (await res.json()) as { samples?: { name: string; score: number; reason: string }[] };
  expect(body.samples?.map((s) => s.name)).toEqual(["long.wav", "short.wav", "loud.wav"]);
  expect(body.samples![0]!.score).toBeGreaterThan(body.samples![1]!.score);
  expect(body.samples![2]!.reason).toBe("Clipped, too loud: record again a little further from the microphone.");
});

test("one recording alone gets no ranking list", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const form = new FormData();
  form.set("label", "Solo");
  form.set("file", wav(9, "speech", "solo.wav"));
  const res = await client.postForm("/api/voice/cloned", form);
  expect(res.status).toBe(201);
  expect(((await res.json()) as { samples?: unknown }).samples).toBeUndefined();
});

// COMP-11 part 2: rank before cloning, a span picker with transcribe-then-fix. Nothing is saved by the first two routes.
import { __setClonedVoiceTranscriberForTests } from "@/lib/clonedVoiceTranscript";
import { readClonedVoiceClip } from "@/lib/clonedVoices";
import { decodeWavClip } from "@/lib/voiceShift";

test("rank lists the recordings best first with duration and a default span, and saves nothing", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const form = new FormData();
  form.set("file", wav(2, "speech", "short.wav"));
  form.set("file2", wav(30, "speech", "talk.wav"));
  const res = await client.postForm("/api/voice/cloned/rank", form);
  expect(res.status, await res.clone().text()).toBe(200);
  const body = (await res.json()) as { samples: { name: string; reason: string; duration: number }[]; best: string; span: { start: number; end: number } | null };
  expect(body.samples.map((s) => s.name)).toEqual(["talk.wav", "short.wav"]);
  expect(body.best).toBe("talk.wav");
  expect(body.samples[1]!.reason).toMatch(/^Too short/);
  expect(body.span!.end - body.span!.start).toBeLessThanOrEqual(20);
  const listed = (await (await client.get("/api/voice/cloned")).json()) as { voices?: unknown[] } | unknown[];
  expect(Array.isArray(listed) ? listed : listed.voices).toHaveLength(0);
});

test("span-text transcribes just the chosen seconds with the existing transcriber", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  let heard = 0;
  __setClonedVoiceTranscriberForTests(async (bytes) => { heard = decodeWavClip(bytes)!.samples.length / decodeWavClip(bytes)!.sampleRate; return "hello there"; });
  try {
    const form = new FormData();
    form.set("file", wav(30, "speech", "talk.wav"));
    form.set("start", "4"); form.set("end", "14");
    const res = await client.postForm("/api/voice/cloned/span-text", form);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(((await res.json()) as { text: string }).text).toBe("hello there");
    expect(Math.round(heard)).toBe(10);
  } finally { __setClonedVoiceTranscriberForTests(null); }
});

test("cloning from one long clip uses the chosen span and the corrected transcript", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  __setClonedVoiceTranscriberForTests(async () => "machine words");
  try {
    const form = new FormData();
    form.set("label", "Spanned");
    form.set("file", wav(40, "speech", "talk.wav"));
    form.set("span_start", "5"); form.set("span_end", "17");
    form.set("transcript", "  Corrected words by hand.  ");
    const res = await client.postForm("/api/voice/cloned", form);
    expect(res.status, await res.clone().text()).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const stored = readClonedVoiceClip(id)!;
    expect(stored.transcript).toBe("Corrected words by hand.");
    const pcm = decodeWavClip(stored.bytes)!;
    // 12 seconds chosen, plus the short pause the join adds at both ends and a trimmed edge or two.
    expect(pcm.samples.length / pcm.sampleRate).toBeGreaterThan(11);
    expect(pcm.samples.length / pcm.sampleRate).toBeLessThan(13.5);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readClonedVoiceClip(id)!.transcript).toBe("Corrected words by hand.");
  } finally { __setClonedVoiceTranscriberForTests(null); }
});
