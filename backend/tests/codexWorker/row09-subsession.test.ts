// Matrix row 9: Codex has no helpers of its own, so it reaches Home through a tool passed over MCP. Recorded real adapter (fixture `permission`: the stand-in
// Home tool `home_ping` was offered in session/new, called, and answered).
import { describe, expect, test } from "bun:test";
import { codexRig } from "./fixture";

describe("Codex row 9: Home tool passthrough", () => {
  const server = { name: "home", command: "/bin/echo", args: ["home"], env: [] };
  test("Home's MCP server is offered in session/new and the tool call streams as a tool card named for it", async () => {
    const rig = codexRig("permission", { mcpServers: () => [server] });
    await rig.turn("call home_ping");
    expect(rig.sent().find((m) => m.method === "session/new").params.mcpServers).toEqual([server]);
    const start = rig.streamed.find((e) => e.kind === "tool_start" && String(e.detail.title).startsWith("home:"));
    expect(start?.detail.title).toBe("home: home_ping");
  }, 30_000);
  test("with no Home server wired, nothing is offered", async () => {
    const rig = codexRig("permission"); await rig.turn("call home_ping");
    expect(rig.sent().find((m) => m.method === "session/new").params.mcpServers).toEqual([]);
  }, 30_000);
});
