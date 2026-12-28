// Claude Code row 9: its own helpers show nested under the session with their own state, and it can call the Home tool that is passed through to it.
import { describe, expect, test } from "bun:test";
import { CodingEventBody } from "@maipai/spec/gen/ts/coding-event-body.js";
import { claudeRig, runTurn, seenHost } from "./codingClaudeCodeHarness";

describe("Claude Code row 9: helpers", () => {
  test("a helper the program starts in the background stays open while it works: its own tool call nests under it, and it ends when the turn ends", async () => {
    const rig = claudeRig("helper"); const seen = seenHost(); await runTurn(rig, seen.host, "Use a sub-agent to read hello.txt.");
    for (const e of seen.streamed) expect(CodingEventBody.safeParse(e).success).toBe(true);
    const kinds = seen.streamed.map((e) => e.kind);
    const start = seen.streamed.find((e) => e.kind === "helper_start")!; const end = seen.streamed.find((e) => e.kind === "helper_end")!;
    expect(start).toBeDefined(); expect(end).toBeDefined();
    const nested = seen.streamed.filter((e) => e.kind === "tool_start" && e.detail.helper_id === start.detail.helper_id);
    expect(nested).toHaveLength(1); expect(String(nested[0]!.detail.title)).toMatch(/hello\.txt/);
    // its own state: started, worked (the nested read), then done, in that order
    expect(kinds.indexOf("helper_start")).toBeLessThan(seen.streamed.indexOf(nested[0]!));
    expect(seen.streamed.indexOf(nested[0]!)).toBeLessThan(kinds.lastIndexOf("helper_end"));
    expect(end.detail.status).toBe("done");
    // the program's launch note is internal: it is never the helper's summary
    expect(JSON.stringify(seen.streamed)).not.toContain("internal metadata");
    expect(seen.text()).toContain("hello from the check");
  });
  test("Home's tool is offered to the program at session start and its answer comes back in the stream", async () => {
    const servers = () => [{ name: "home", command: process.execPath, args: ["home-tool.mjs"], env: [] }];
    const rig = claudeRig("deny", { mcpServers: servers }); const seen = seenHost((r) => (r.effect === "file_write" ? "deny" : "allow"));
    await runTurn(rig, seen.host, "Call home_ping.");
    const load = rig.sent().find((m) => m.method === "session/load")!;
    expect(load.params.mcpServers).toEqual(servers());
    const call = seen.streamed.find((e) => e.kind === "tool_start" && /home: home_ping/.test(String(e.detail.title)))!;
    expect(call).toBeDefined();
    const done = seen.streamed.find((e) => e.kind === "tool_end" && e.detail.tool_call_id === call.detail.tool_call_id)!;
    expect(done.detail.status).toBe("ok"); expect(String(done.detail.output)).toContain("PONG");
  });
});
