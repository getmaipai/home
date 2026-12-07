import { afterEach, describe, expect, test, mock, spyOn } from "bun:test";
import { api, ApiError } from "@/lib/api";
import { VoicePreviewController } from "@/lib/voice/voicePreviewPlayer";

class FakePlayer {
  onEnded?: () => void;
  stopped = false;
  addChunk() {}
  finish() { this.onEnded?.(); }
  stop() { this.stopped = true; }
}

afterEach(() => { mock.restore(); });

describe("VoicePreviewController", () => {
  test("starting a second preview aborts and stops the first", async () => {
    const signals: AbortSignal[] = [];
    spyOn(api, "previewVoice").mockImplementation(async (_id, signal) => {
      signals.push(signal!);
      return new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } }), { headers: { "content-type": "audio/wav" } });
    });
    const controller = new VoicePreviewController(() => new FakePlayer());
    void controller.start("one");
    void controller.start("two");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(true);
    controller.stop();
  });

  test("a packaged FLAC clip goes to the clip player, a WAV to the streaming player (VOICES-10)", async () => {
    const used: string[] = [];
    const clip = () => ({ ...new FakePlayer(), onEnded: undefined, addChunk() {}, finish() { used.push("clip"); }, stop() {} });
    const wav = () => ({ ...new FakePlayer(), onEnded: undefined, addChunk() {}, finish() { used.push("wav"); }, stop() {} });
    const reply = (type: string) => async () => new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1])); c.close(); } }), { headers: { "content-type": type } });
    await new VoicePreviewController(wav, clip, reply("audio/flac")).start("/api/voice/library/sample?path=a");
    await new VoicePreviewController(wav, clip, reply("audio/wav")).start("/api/voice/library/sample?path=b");
    expect(used).toEqual(["clip", "wav"]);
  });

  test("a failed request reports the error and resets to idle", async () => {
    spyOn(api, "previewVoice").mockRejectedValue(new ApiError("Home could not prepare this voice preview.", 400));
    const controller = new VoicePreviewController(() => new FakePlayer());
    await controller.start("voice");
    expect(controller.getState()).toEqual({ voiceId: null, busy: false, error: "Home could not prepare this voice preview." });
  });

  test("a clip reports when it began, so a progress line can follow it; a stopped clip clears it (VOICE-BROWSER-02)", async () => {
    const states: Array<{ voiceId: string | null; startedAt?: number }> = [];
    let end: (() => void) | undefined;
    const clip = () => { const player = { onEnded: undefined as (() => void) | undefined, addChunk() {}, finish() { end = () => player.onEnded?.(); }, stop() {} }; return player; };
    const body = () => new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1])); c.close(); } }), { headers: { "content-type": "audio/flac" } });
    const controller = new VoicePreviewController(() => new FakePlayer(), clip, async () => body());
    controller.subscribe((state) => states.push({ voiceId: state.voiceId, startedAt: state.startedAt }));
    await controller.start("/api/voice/library/sample?path=a");
    const playing = states.filter((s) => s.voiceId !== null && s.startedAt !== undefined);
    expect(playing.length).toBe(1);
    expect(controller.getState().startedAt).toBeGreaterThan(0);
    end?.();
    expect(controller.getState()).toEqual({ voiceId: null, busy: false, error: null });
  });
});
