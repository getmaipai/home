// A turn started by dictation ends with the hub's checked line spoken; a typed turn stays silent. Spoken approval is bound only to the
// one approval card on screen, and words that answered a card never land in the composer.
import { expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { approvalSocketQuery, useSpokenTurn } from "./spokenTurn";
import { createSttDictationAdapter } from "@/lib/voice/sttDictationAdapter";
import type { SttSocketHandlers } from "@/lib/voice/sttSocket";
import type { CodeMessage } from "./codeApi";

const card = (request_id: string) => ({ type: "approval", request_id, effect: "command", status: "pending" });
const messages = (...parts: object[]) => [{ id: "m1", role: "agent", parts }] as unknown as CodeMessage[];

test("only a single approval card is offered to the microphone", () => {
  expect(approvalSocketQuery("s1", messages(card("creq-a")))).toBe("?coding_session=s1&coding_request=creq-a");
  expect(approvalSocketQuery("s1", messages(card("creq-a"), card("creq-b")))).toBe("");
  expect(approvalSocketQuery("s1", messages())).toBe("");
});

test("the line is spoken once when a dictated turn ends, and never for a typed one", async () => {
  const spoken: string[] = [];
  const hook = renderHook(({ running }) => useSpokenTurn({ running, fetchLine: async () => "1 file is changed.", speak: (line) => spoken.push(line) }), { initialProps: { running: false } });
  const run = async () => { hook.rerender({ running: true }); hook.rerender({ running: false }); await Bun.sleep(1); };
  hook.result.current.sent();
  await run();
  expect(spoken).toEqual([]);
  hook.result.current.heard();
  hook.result.current.sent();
  await run();
  await run();
  expect(spoken).toEqual(["1 file is changed."]);
});

test("words that answered a card are not put in the composer or sent", () => {
  let handlers: SttSocketHandlers | undefined;
  let sends = 0;
  const heard: string[] = [];
  const adapter = createSttDictationAdapter({ createSocket: (h) => { handlers = h; return { sendAudio() {}, close() {} }; }, turnSchedulerRef: { current: null }, onFinalReady: () => { sends++; } });
  const session = adapter.listen();
  session.onSpeech((r) => heard.push(r.transcript));
  handlers!.onMessage({ t: "final", v: "Approve it.", approval: "allow" } as never);
  expect(heard).toEqual([""]);
  expect(sends).toBe(0);
});
