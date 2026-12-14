import { afterEach, expect, test } from "bun:test";
import { complete } from "@/lib/llm";
import { __setRoleHealthForTests } from "@/lib/roleHealth";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import type { StackClient } from "@/lib/stack/client";

const MODEL = "muse-glimmer-30b-mlx-4bit";
afterEach(() => { __setRoleHealthForTests({}); __resetStackEngineForTests(); });

/** A ready engine that answers every generation with one line. */
function engine(contents: string[], model = MODEL) {
  __setRoleHealthForTests({ chat: { availability: "ready", reason: null, modelId: model } });
  let calls = 0;
  __setStackClientForTests({ chat: async () => {
    const content = contents[Math.min(calls++, contents.length - 1)]!;
    return { identity: null, data: { model, choices: [{ finish_reason: content ? "stop" : "length", message: { content, tool_calls: [] } }] } };
  } } as unknown as StackClient);
}

// VISION-02c: the robot's picture description goes through complete("vision"),
// so that role has to be implemented on this host build like chat is.
test("complete(\"vision\") runs and an unimplemented role still reports unsupported_role", async () => {
  engine(["A dog sits on a red mat."]);
  const result = await complete("vision", [{ role: "user", content: "x" }], { max_tokens: 120 });
  expect(result.ok ? "ok" : result.code).not.toBe("unsupported_role");
  expect(result.ok && result.value.text).toBe("A dog sits on a red mat.");

  engine([]);
  const image = await complete("image", [{ role: "user", content: "x" }], { max_tokens: 120 });
  expect(image.ok ? "ok" : image.code).toBe("unsupported_role");
});