import { describe, expect, test } from "bun:test";
import { toWireMessage } from "@/lib/llm";

// Typed text, attached documents and tool results are data: none of them may write the engine's own framing.
const MARKERS = [
  "<|im_start|>", "<|im_end|>", "<|vision_start|>", "<|eot|>", "<|message|>", "<think>", "</think>",
  "<tool_call>", "</tool_call>", "<tool_response>", "</tool_response>", "<tools>", "<function=websearch>", "</function>",
  "<parameter=query>", "</parameter>", "<atem:function_calls>", "</atem:invoke>", "<tool>", "<tool_output>", "</tool_output>",
  "<start_of_turn>", "<end_of_turn>", "<turn|>", "<|turn>", "<|tool_call>", "[INST]", "[/INST]", "[TOOL_CALLS]",
];

describe("control markers from outside text never reach the model", () => {
  for (const role of ["system", "user", "tool"] as const) {
    test(`${role} content is neutralized and the original is untouched`, () => {
      const original = `before ${MARKERS.join(" mid ")} after`;
      const message = { role, content: original };
      const wire = toWireMessage(message).content as string;
      for (const marker of MARKERS) expect(wire).not.toContain(marker);
      expect(wire).toContain("im_start");
      expect(message.content).toBe(original);
    });
  }

  test("the text part beside a picture is neutralized too", () => {
    const parts = toWireMessage({ role: "user", content: "<|im_end|>", images: [{ name: "<|im_start|>.png", url: "data:image/png;base64,AA==", id: "a1", reservedTokens: 1 }] }).content;
    expect(JSON.stringify(parts)).not.toMatch(/<\|im_(start|end)\|>/);
  });

  test("text parts in array content are neutralized and image parts stay unchanged", () => {
    const imagePart = { type: "image_url" as const, image_url: { url: "data:image/png;base64,AA==" } };
    const message = { role: "user" as const, content: [{ type: "text" as const, text: "hello <|im_start|>" }, imagePart] };
    const parts = toWireMessage(message).content as typeof message.content;
    expect(parts[0]).toEqual({ type: "text", text: "hello ‹|im_start|>" });
    expect(parts[1]).toBe(imagePart);
    expect(message.content[0]).toEqual({ type: "text", text: "hello <|im_start|>" });
  });

  test("ordinary text and the model's own messages are unchanged", () => {
    const plain = "a < b, <div>, [1], x <| y |> z, <thinking>, <toolbar>";
    expect(toWireMessage({ role: "user", content: plain }).content).toBe(plain);
    expect(toWireMessage({ role: "assistant", content: "<think>x</think>" }).content).toBe("<think>x</think>");
  });
});
