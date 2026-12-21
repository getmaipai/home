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
  expect(body.samples![2]!.reason).toBe("Recorded too loud and distorted.");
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
