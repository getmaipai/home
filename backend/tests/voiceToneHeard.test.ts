import { describe, expect, test } from "bun:test";
import { createStackClient } from "../src/lib/stack/client.js";
import { noteVoiceTone, voiceToneFor, voiceToneLine, __resetVoiceToneForTests } from "../src/lib/voiceToneHeard.js";

type Cue = { cue: "whisper" | "laugh" | "raised_voice" | "crying" | "sigh"; score: number };

describe("voiceToneHeard (HUM-42)", () => {
  test("holds the latest cues for a conversation for 60 seconds, then forgets them", () => {
    __resetVoiceToneForTests();
    const cues: Cue[] = [{ cue: "laugh", score: 0.8 }];
    noteVoiceTone("c1", cues, 1_000);
    expect(voiceToneFor("c1", 1_000 + 59_000)).toEqual(cues);
    expect(voiceToneFor("c1", 1_000 + 61_000)).toBeNull();
    expect(voiceToneFor("other", 1_000)).toBeNull();
  });

  test("a newer note replaces the older one, and an empty note clears it", () => {
    __resetVoiceToneForTests();
    noteVoiceTone("c1", [{ cue: "sigh", score: 0.7 }], 0);
    noteVoiceTone("c1", [{ cue: "crying", score: 0.6 }], 10);
    expect(voiceToneFor("c1", 20)).toEqual([{ cue: "crying", score: 0.6 }]);
    noteVoiceTone("c1", [], 30);
    expect(voiceToneFor("c1", 40)).toBeNull();
  });

  test("keeps at most 200 conversations, dropping the oldest", () => {
    __resetVoiceToneForTests();
    for (let i = 0; i < 205; i += 1) noteVoiceTone(`c${i}`, [{ cue: "sigh", score: 0.9 }], i);
    expect(voiceToneFor("c0", 300)).toBeNull();
    expect(voiceToneFor("c204", 300)).not.toBeNull();
  });

  test("one line, at most two cues, highest score first", () => {
    const line = voiceToneLine([
      { cue: "sigh", score: 0.4 },
      { cue: "whisper", score: 0.9 },
      { cue: "laugh", score: 0.6 },
    ]);
    expect(line).not.toBeNull();
    expect(line!.includes("\n")).toBe(false);
    expect(line!.indexOf("whispered")).toBeGreaterThanOrEqual(0);
    expect(line!.indexOf("laughed")).toBeGreaterThan(line!.indexOf("whispered"));
    expect(line!.includes("sighed")).toBe(false);
    expect(line!.toLowerCase()).toContain("do not mention that you noticed");
  });

  test("each cue has its own words, and no cues gives no line", () => {
    expect(voiceToneLine([])).toBeNull();
    expect(voiceToneLine([{ cue: "raised_voice", score: 0.8 }])).toContain("raised; stay calm and brief");
    expect(voiceToneLine([{ cue: "crying", score: 0.8 }])).toContain("may be crying; be gentle");
  });
});

describe("StackClient.voiceTone (HUM-42)", () => {
  test("posts raw PCM to /v1/audio/voice-tone with the sample rate", async () => {
    let seen: { url: string; type: string | null; size: number } | null = null;
    const client = createStackClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: (async (input: unknown, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        seen = { url: String(input), type: headers.get("content-type"), size: (init?.body as Uint8Array).byteLength };
        return new Response(JSON.stringify({ cues: [{ cue: "whisper", score: 0.9 }], effort: "whisper" }), { status: 200, headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch,
    });
    const out = await client.voiceTone!(new Int16Array([1, 2, 3, 4]), 16_000);
    expect(seen!.url).toContain("/v1/audio/voice-tone?sampleRate=16000");
    expect(seen!.type).toBe("audio/pcm;format=s16le;channels=1");
    expect(seen!.size).toBe(8);
    expect(out.data.effort).toBe("whisper");
  });
});
