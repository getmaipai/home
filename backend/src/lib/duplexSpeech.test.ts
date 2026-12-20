import { describe, expect, test } from "bun:test";
import { makeSynthesizer, makeTranscriber } from "@/lib/duplexSpeech";

/** Builds a small mono PCM16 WAV at the given sample rate. */
function buildWav(sampleRate: number, samples: Int16Array): Uint8Array {
  const dataBytes = samples.length * 2;
  const header = new Uint8Array(44 + dataBytes);
  const view = new DataView(header.buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) header[offset + i] = str.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(44 + i * 2, samples[i] ?? 0, true);
  }
  return header;
}

describe("makeTranscriber", () => {
  test("push converts Int16 to Float32 and buffers events between pushes", () => {
    let captured: Float32Array | null = null;
    let send: ((msg: any) => void) | null = null;
    let closed = false;

    const t = makeTranscriber((s) => {
      send = s;
      return {
        pushPcm(samples: Float32Array) {
          captured = samples;
        },
        close() {
          closed = true;
        },
      };
    });

    // First push with no prior events returns nothing.
    const pcm = new Int16Array([0, 16384, -16384, -32768]);
    expect(t.push(pcm)).toEqual([]);
    expect(captured).not.toBeNull();
    expect(Array.from(captured!)).toEqual([0, 0.5, -0.5, -1]);

    // VAD transitions produce speechStart and speechEnd exactly once each.
    send!({ t: "vad", speaking: true, rms: 0.4 });
    send!({ t: "vad", speaking: true, rms: 0.6 });
    expect(t.push(new Int16Array([100]))).toEqual([{ type: "speechStart" }]);

    send!({ t: "vad", speaking: false, rms: 0.1 });
    send!({ t: "vad", speaking: false, rms: 0.05 });
    expect(t.push(new Int16Array([200]))).toEqual([{ type: "speechEnd" }]);

    // Partial and final events map through, other events are ignored.
    send!({ t: "partial", v: "hello" });
    send!({ t: "unknown", whatever: 1 });
    send!({ t: "final", v: "hello world" });
    expect(t.push(new Int16Array([300]))).toEqual([
      { type: "partial", text: "hello" },
      { type: "final", text: "hello world" },
    ]);

    // Buffer is cleared after each push.
    expect(t.push(new Int16Array([400]))).toEqual([]);

    t.close();
    expect(closed).toBe(true);
  });
});

describe("makeSynthesizer", () => {
  test("decodes a 24 kHz WAV, resamples to 16 kHz, and returns clamped Int16", async () => {
    // Four samples at 24 kHz spanning the full range plus out-of-range values.
    const src = new Int16Array([32767, 16384, 0, -32768]);
    const wav = buildWav(24000, src);

    const synth = async (_text: string) => ({
      ok: true as const,
      value: {
        stream: new Response(wav).body!,
        contentType: "audio/wav",
      },
    });

    const synthesize = makeSynthesizer(synth as any);
    const frames: Int16Array[] = [];
    for await (const frame of synthesize("hello there")) frames.push(frame);
    const out = new Int16Array(frames.reduce((sum, part) => sum + part.length, 0));
    let cursor = 0;
    for (const part of frames) {
      out.set(part, cursor);
      cursor += part.length;
    }

    // 4 samples at 24 kHz resampled to 16 kHz gives floor(4 * 16/24) = 2 samples,
    // plus one interpolated sample for the last source sample left over.
    expect(out).toBeInstanceOf(Int16Array);
    expect(out.length).toBe(3);
    // Linear interpolation: the first sample carries the loudest source peak, the
    // second blends toward zero. Leveling scales the chunk down to keep headroom,
    // so the peak lands below the Int16 maximum rather than exactly on it.
    expect(out[0]).toBeGreaterThan(0);
    expect(out[0]).toBeLessThanOrEqual(32767);
    expect(out[1]).toBeGreaterThan(0);
    expect(out[1]).toBeLessThan(out[0] ?? 0);
  });

  test("throws when the speech engine fails", async () => {
    const synth = async (_text: string) => ({ ok: false as const, error: "engine down" });
    const synthesize = makeSynthesizer(synth as any);
    const failing = expectCollect(synthesize("hi"));
    await expect(failing).rejects.toThrow(
      "Speech output is unavailable. Check the speech engine and try again.",
    );
  });
});

/** Drains an async iterable into an array so failures surface as a rejection. */
async function expectCollect(frames: AsyncIterable<Int16Array>): Promise<Int16Array[]> {
  const out: Int16Array[] = [];
  for await (const frame of frames) out.push(frame);
  return out;
}

describe("makeTranscriber edge partials", () => {
  test("an edge partial keeps its mark and a plain partial does not gain one", () => {
    let send: ((msg: unknown) => void) | undefined;
    const t = makeTranscriber((s) => { send = s; return { pushPcm() {}, close() {} }; });
    send!({ t: "partial", v: "what time is it", edge: true });
    send!({ t: "partial", v: "what" });
    expect(t.push(new Int16Array([1]))).toEqual([
      { type: "partial", text: "what time is it", edge: true },
      { type: "partial", text: "what" },
    ]);
  });
});
