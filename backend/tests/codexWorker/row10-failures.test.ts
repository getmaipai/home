// Matrix row 10: each Codex failure gives a plain line that says what went wrong and what to do. Fixtures: `failure-signed-out` (real: an empty Codex home),
// `failure-network-down` (real: a dead proxy), `failure-quota-exhausted` (hand-built from the real quota/status shape: the limit cannot be hit on demand).
import { describe, expect, test } from "bun:test";
import { createAcpAgent } from "@/lib/codingAcp";
import { ACP_ADAPTERS } from "@/lib/codingAcp";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { codexRig } from "./fixture";

const reasonOf = async (run: Promise<unknown>): Promise<string> => { try { await run; return "no failure"; } catch (e) { return String((e as { reason?: string }).reason ?? e); } };
const plain = (reason: string): string => codingFailureLine(reason);

describe("Codex row 10: failures", () => {
  test("not signed in", async () => {
    const rig = codexRig("failure-signed-out");
    expect(await reasonOf(rig.turn("hi"))).toBe("outside_login");
    expect(rig.sent().some((m) => m.method === "session/prompt")).toBe(false);
    expect(plain("outside_login")).toMatch(/signed out.*Settings, Account, Connected accounts/);
  }, 30_000);
  test("network down is told at once, before a prompt that would hang", async () => {
    const rig = codexRig("failure-network-down"); const at = Date.now();
    expect(await reasonOf(rig.turn("hi"))).toBe("outside_network");
    expect(Date.now() - at).toBeLessThan(10_000);
    expect(rig.sent().some((m) => m.method === "session/prompt")).toBe(false);
    expect(plain("outside_network")).toMatch(/could not reach.*internet connection/);
  }, 30_000);
  test("limit reached: nothing is sent, the line says to wait for the reset", async () => {
    const rig = codexRig("failure-quota-exhausted");
    expect(await reasonOf(rig.turn("hi"))).toBe("outside_quota");
    expect(rig.sent().some((m) => m.method === "session/prompt")).toBe(false);
    expect(plain("outside_quota")).toMatch(/usage limit.*reset/);
  }, 30_000);
  test("wrong adapter version stops before anything is sent", async () => {
    const rig = codexRig("start", { hooks: { installedVersion: () => "0.0.1" } });
    expect(await reasonOf(rig.turn("hi"))).toBe("outside_version");
    expect(rig.sent().some((m) => m.method === "session/prompt")).toBe(false);
    expect(plain("outside_version")).toMatch(/does not match.*update the coding component/);
    const ok = codexRig("start", { hooks: { installedVersion: () => ACP_ADAPTERS.codex.version } });
    expect(await reasonOf(ok.turn("hi"))).toBe("no failure");
  }, 30_000);
  test("adapter program missing: the session says so before any send", () => {
    const agent = createAcpAgent({ worker: "codex", workspaceOf: () => "/tmp", personOf: () => "p1", mayUseOutside: () => true, env: { MAIPAI_ACP_DIR: "/nonexistent" } });
    const line = agent.ready?.("csess-missing");
    expect(line).toMatch(/coding component is not installed.*with the Stack/);
  });
});
