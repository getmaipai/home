import { afterEach, describe, expect, test } from "bun:test";
import { BufferedClipPlayer } from "@/lib/voice/bufferedClipPlayer";

const original = globalThis.AudioContext;
afterEach(() => { globalThis.AudioContext = original; });

function fakeContext(decode: () => Promise<unknown>) {
  const started: string[] = [];
  class Fake {
    destination = {};
    decodeAudioData() { return decode(); }
    createBufferSource() { return { buffer: null as unknown, connect() {}, start() { started.push("start"); }, stop() { started.push("stop"); }, onended: null as (() => void) | null }; }
    close() { started.push("close"); return Promise.resolve(); }
  }
  globalThis.AudioContext = Fake as unknown as typeof AudioContext;
  return started;
}

describe("BufferedClipPlayer", () => {
  test("joins the chunks, decodes the clip once and plays it", async () => {
    const started = fakeContext(async () => ({ duration: 1 }));
    const player = new BufferedClipPlayer();
    player.addChunk(new Uint8Array([1, 2])); player.addChunk(new Uint8Array([3]));
    await player.finish();
    expect(started).toEqual(["start"]);
    player.stop();
    expect(started).toEqual(["start", "stop", "close"]);
  });
  test("a clip the browser cannot decode fails with a plain sentence", async () => {
    fakeContext(async () => { throw new Error("EncodingError"); });
    const player = new BufferedClipPlayer();
    player.addChunk(new Uint8Array([1]));
    await expect(player.finish()).rejects.toThrow("This browser could not play that clip");
  });
  test("stopping before the bytes arrive plays nothing", async () => {
    const started = fakeContext(async () => ({ duration: 1 }));
    const player = new BufferedClipPlayer();
    player.addChunk(new Uint8Array([1]));
    player.stop();
    await player.finish();
    expect(started).toEqual([]);
  });
});
