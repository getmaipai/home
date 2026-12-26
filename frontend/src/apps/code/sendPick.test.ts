// S1: the embedded coding thread's send carries the composer pick (model and effort of the session's own worker), like the New screen's create does.
import { expect, test } from "bun:test";
import { pickChangeForSend } from "@/shell/composer/composerPick";

const codex = { kind: "code", agent: "codex", model: "gpt-6-luna", effort: "high" } as const;

test("a changed model or effort on the session's own worker goes out before the message", () => {
  expect(pickChangeForSend({ choice: codex, permission: "ask" }, { agent_kind: "codex", model: "gpt-6-luna", effort: "medium" })).toEqual({ route: "codex", change: { effort: "high" } });
  expect(pickChangeForSend({ choice: { ...codex, model: "gpt-6" }, permission: "ask" }, { agent_kind: "codex", model: "gpt-6-luna", effort: "high" })).toEqual({ route: "codex", change: { model: "gpt-6" } });
});
test("Claude Code's session kind maps to its route", () => {
  expect(pickChangeForSend({ choice: { kind: "code", agent: "claude-code", model: "opus-5.5", effort: "low" }, permission: "ask" }, { agent_kind: "claude_code", model: "sonnet-5.5", effort: "low" })).toEqual({ route: "claude-code", change: { model: "opus-5.5" } });
});
test("nothing goes out when the pick matches, is another worker, or is not a code pick", () => {
  expect(pickChangeForSend({ choice: codex, permission: "ask" }, { agent_kind: "codex", model: "gpt-6-luna", effort: "high" })).toBeNull();
  expect(pickChangeForSend({ choice: codex, permission: "ask" }, { agent_kind: "claude_code", model: "x", effort: "low" })).toBeNull();
  expect(pickChangeForSend({ choice: { kind: "auto" }, permission: "ask" }, { agent_kind: "codex", model: "x", effort: "low" })).toBeNull();
  expect(pickChangeForSend({ choice: { kind: "code", agent: "local", model: "standard", effort: "medium" }, permission: "ask" }, { agent_kind: "local", model: null, effort: null })).toBeNull();
});
