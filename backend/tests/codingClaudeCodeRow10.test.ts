// Claude Code row 10: each way it can fail gives a plain line that says what went wrong and what to do. The adapter's own text is never shown.
import { describe, expect, test } from "bun:test";
import { AcpError } from "@/lib/codingAcpClient";
import { createAcpAgent } from "@/lib/codingAcp";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { claudeCodeHooks, claudeFailureOf } from "@/lib/codingWorkers/claudeCode";
import { claudeRig, runTurn, seenHost } from "./codingClaudeCodeHarness";

const GENERIC = codingFailureLine("nonsense");
describe("Claude Code row 10: failures", () => {
  test("not signed in (the real program's answer, recorded): the line says to sign in again and where", async () => {
    await expect(runTurn(claudeRig("signedout"), seenHost().host)).rejects.toMatchObject({ reason: "outside_login" });
    expect(codingFailureLine("outside_login")).toMatch(/signed out.*Settings, Account, Connected accounts.*Retry/);
  });
  test("limit reached (the adapter's quota code -32003, built from its source: the limit was never reached in a live check)", async () => {
    await expect(runTurn(claudeRig("limit"), seenHost().host)).rejects.toMatchObject({ reason: "outside_quota" });
    expect(claudeFailureOf(new AcpError("Quota exceeded", -32003))?.reason).toBe("outside_quota");
    expect(codingFailureLine("outside_quota")).toMatch(/usage limit.*reset.*Retry/);
  });
  test("the program is missing: the turn fails plainly, and before that the session says it is not installed", async () => {
    const hooks = claudeCodeHooks({ remoteControlWaitMs: 5 });
    const missing = createAcpAgent({ worker: "claude-code", launch: () => ({ cmd: "/nonexistent/claude-agent-acp", args: [] }), workspaceOf: () => "/tmp", personOf: () => "p1", mayUseOutside: () => true, store: { get: () => null, set: () => undefined }, hooks });
    await expect(missing.runTurn({ sessionId: "csess-aaaaaa", turnId: "t", tier: "standard", message: "go", signal: new AbortController().signal, host: seenHost().host })).rejects.toMatchObject({ reason: "outside_version" });
    const notInstalled = createAcpAgent({ worker: "claude-code", workspaceOf: () => "/tmp", personOf: () => "p1", mayUseOutside: () => true, env: { MAIPAI_ACP_DIR: "/nonexistent" } });
    expect(notInstalled.ready?.("csess-aaaaaa")).toMatch(/coding component is not installed.*with the Stack/);
    expect(codingFailureLine("outside_version")).toMatch(/does not match.*update the coding component.*Retry/);
  });
  test("a wrong adapter version is refused before any work: the recording's version changed to an older one", async () => {
    const rig = claudeRig("oldversion");
    await expect(runTurn(rig, seenHost().host)).rejects.toMatchObject({ reason: "outside_version" });
    expect(rig.sent().some((m) => m.method === "session/prompt")).toBe(false);
  });
  test("network down: the real program goes silent and retries without an error, so Home ends a silent turn itself and says to check the connection", async () => {
    const started = Date.now();
    await expect(runTurn(claudeRig("quiet", { quietMs: 400 }), seenHost().host)).rejects.toMatchObject({ reason: "outside_network" });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(codingFailureLine("outside_network")).toMatch(/could not reach.*internet connection.*Retry/);
  }, 20_000);
  test("the words a failing program prints map to the right reason, and an unknown failure stays the shared default", () => {
    expect(claudeFailureOf(new AcpError("Authentication required", -32000))?.reason).toBe("outside_login");
    expect(claudeFailureOf(new Error("x"), "Invalid API key · Please run /login")?.reason).toBe("outside_login");
    expect(claudeFailureOf(new Error("The agent program could not start."))?.reason).toBe("outside_version");
    expect(claudeFailureOf(new Error("fetch failed"), "getaddrinfo ENOTFOUND api.example.com")?.reason).toBe("outside_network");
    expect(claudeFailureOf(new Error("something odd"))).toBeNull();
    for (const code of ["outside_login", "outside_quota", "outside_version", "outside_network"]) expect(codingFailureLine(code)).not.toBe(GENERIC);
  });
});
