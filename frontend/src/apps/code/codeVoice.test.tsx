// AV5: a Code reply is read aloud in the voice of the session's companion (the session view's speaker), not whatever voice the latest chat used.
import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { api } from "@/lib/api";
import { createChatSpeechAdapter } from "@/apps/chat/chatSpeechAdapter";
import { readAloudQueue } from "@/lib/readAloudPlayer";

const spy = spyOn(api, "streamSpeech").mockImplementation(() => new Promise<Response>(() => {}));
afterEach(() => { readAloudQueue.stop(); spy.mockClear(); });
afterAll(() => { spy.mockRestore(); });

test("the session companion's voice is sent with each sentence", () => {
  createChatSpeechAdapter("voice-tessa").speak("Done. The tests pass.");
  expect(spy.mock.calls[0]![3]).toBe("voice-tessa");
});

test("without a companion voice the call is as before", () => {
  createChatSpeechAdapter(null).speak("Done.");
  expect(spy.mock.calls[0]![3]).toBeUndefined();
});
