import { describe, expect, test, spyOn } from "bun:test";
import { toolNode } from "@/lib/turnMachine/nodes/tool";
import type { TurnState, ActionProposal } from "@/lib/turnMachine/contract";
import * as plugins from "@/lib/plugins";

const state = (outcomes: TurnState["outcomes"] = []) => ({ turnId: "turn", conversationId: "conversation", actor: { role: "adult" }, surface: "chat", outcomes } as unknown as TurnState);
const proposal = (tool: string, args: Record<string, unknown>, callId: string): ActionProposal => ({ kind: "read_only", request: { tool, args, callId } });
const signal = () => new AbortController().signal;
const success = { ok: true, value: { reply: { text: "Done." }, actions: [] } } as never;

describe("repeated writes in a turn", () => {
  test("identical remind writes run once within a round", async () => {
    const manifest = spyOn(plugins, "loadManifestOnly").mockImplementation((id) => ({ ok: true, value: { id } } as never));
    const run = spyOn(plugins, "runPlugin").mockResolvedValue(success);
    try {
      await toolNode(state(), { proposals: [proposal("remind", { action: "add_items", list: "groceries", items: ["rice"] }, "a"), proposal("remind", { action: "add_items", items: ["rice"], list: "groceries" }, "b")] }, signal());
      expect(run).toHaveBeenCalledTimes(1);
    } finally { run.mockRestore(); manifest.mockRestore(); }
  });

  test("identical writes from an earlier round are skipped; different args, failed retries and reads run", async () => {
    const manifest = spyOn(plugins, "loadManifestOnly").mockReturnValue({ ok: true, value: { id: "remind" } } as never);
    let calls = 0;
    const run = spyOn(plugins, "runPlugin").mockImplementation(async () => {
      calls++;
      return calls === 1 ? { ok: false, status: 500, error: "failure", code: "failed" } as never : success;
    });
    try {
      const first = await toolNode(state(), { proposals: [proposal("timer", { action: "set_alarm", expression: "five minutes" }, "failed")] }, signal());
      const earlierSucceeded = await toolNode(state(first.output.outcomes), { proposals: [proposal("timer", { action: "set_alarm", expression: "five minutes" }, "retry")] }, signal());
      expect(earlierSucceeded.output.outcomes[0]?.status).toBe("succeeded");
      const doneState = state(earlierSucceeded.output.outcomes);
      await toolNode(doneState, { proposals: [proposal("timer", { action: "set_alarm", expression: "five minutes" }, "same"), proposal("timer", { action: "set_alarm", expression: "six minutes" }, "different"), proposal("remind", { action: "list_reminders" }, "read")] }, signal());
      expect(run).toHaveBeenCalledTimes(4);
    } finally { run.mockRestore(); manifest.mockRestore(); }
  });

  test("a real toolNode call with reordered args is deduplicated, while identical show_list calls both run", async () => {
    const manifest = spyOn(plugins, "loadManifestOnly").mockImplementation((id) => ({ ok: true, value: { id } } as never));
    const run = spyOn(plugins, "runPlugin").mockResolvedValue(success);
    try {
      await toolNode(state(), { proposals: [proposal("remind", { action: "create_reminder", expression: "at 4pm call home", label: "call home" }, "one"), proposal("remind", { label: "call home", expression: "at 4pm call home", action: "create_reminder" }, "two")] }, signal());
      expect(run).toHaveBeenCalledTimes(1);
      run.mockClear();
      await toolNode(state(), { proposals: [proposal("remind", { action: "show_list", list: "groceries" }, "three"), proposal("remind", { action: "show_list", list: "groceries" }, "four")] }, signal());
      expect(run).toHaveBeenCalledTimes(2);
    } finally { run.mockRestore(); manifest.mockRestore(); }
  });

  test("expression-only timer calls run once when identical and twice when different", async () => {
    const manifest = spyOn(plugins, "loadManifestOnly").mockImplementation((id) => ({ ok: true, value: { id } } as never));
    const run = spyOn(plugins, "runPlugin").mockResolvedValue(success);
    try {
      await toolNode(state(), { proposals: [proposal("timer", { expression: "ten minutes" }, "one"), proposal("timer", { expression: "ten minutes" }, "two")] }, signal());
      expect(run).toHaveBeenCalledTimes(1);
      run.mockClear();
      await toolNode(state(), { proposals: [proposal("timer", { expression: "ten minutes" }, "three"), proposal("timer", { expression: "fifteen minutes" }, "four")] }, signal());
      expect(run).toHaveBeenCalledTimes(2);
    } finally { run.mockRestore(); manifest.mockRestore(); }
  });
});
