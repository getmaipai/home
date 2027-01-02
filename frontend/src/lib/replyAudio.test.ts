import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { api } from "@/lib/api";
import { joinWav, makeReplyAudio } from "@/lib/replyAudio";

/** A 16-bit mono WAV holding `samples`; `declared` fakes the size a streamed header gets wrong. */
function wav(samples: number[], rate = 24000, declared?: number): Blob {
  const data = new Int16Array(samples);
  const header = new DataView(new ArrayBuffer(44));
  const word = (at: number, text: string) => [...text].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
  word(0, "RIFF"); header.setUint32(4, 36 + data.byteLength, true); word(8, "WAVE"); word(12, "fmt ");
  header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
  header.setUint32(24, rate, true); header.setUint32(28, rate * 2, true); header.setUint16(32, 2, true); header.setUint16(34, 16, true);
  word(36, "data"); header.setUint32(40, declared ?? data.byteLength, true);
  return new Blob([header.buffer, data.buffer], { type: "audio/wav" });
}
const samplesOf = async (blob: Blob) => [...new Int16Array((await blob.arrayBuffer()).slice(44))];

afterEach(() => { (api.streamSpeech as unknown as { mockRestore?: () => void }).mockRestore?.(); });

describe("reply audio", () => {
  test("sentence clips join into one WAV with a true size, even when a streamed header overstates it", async () => {
    const joined = await joinWav([wav([1, 2]), wav([3], 24000, 0xffffffff)]);
    expect(joined.type).toBe("audio/wav");
    expect(new DataView(await joined.arrayBuffer()).getUint32(40, true)).toBe(6);
    expect(await samplesOf(joined)).toEqual([1, 2, 3]);
  });

  test("clips in different formats are refused, not glued into noise", async () => {
    await expect(joinWav([wav([1]), wav([2], 16000)])).rejects.toThrow();
  });

  test("a reply is spoken sentence by sentence, code left out, in order", async () => {
    const said: string[] = [];
    spyOn(api, "streamSpeech").mockImplementation((async (text: string) => { said.push(text); return new Response(wav([said.length])); }) as never);
    const audio = await makeReplyAudio("One thing.\n\n```js\nlet x;\n```\n\nTwo things.", new AbortController().signal);
    expect(said).toHaveLength(2);
    expect(await samplesOf(audio)).toEqual([1, 2]);
  });

  test("a reply with nothing to say is refused", async () => {
    await expect(makeReplyAudio("```js\nlet x;\n```", new AbortController().signal)).rejects.toThrow();
  });
});
