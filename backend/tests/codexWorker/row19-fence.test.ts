// Matrix row 19, the Codex part of the fence. Recorded on the real adapter started inside a macOS sandbox (an allow-everything profile, so only the nesting
// is tested): with Codex's own presets a command cannot start, because a sandbox cannot be started inside a sandbox; with the adapter's host sandbox preset
// Codex asks, then runs, and a no holds. So inside Home's fence every mode uses that preset and Home's brake decides.
// What the fence itself keeps out (Home's data, another person's config home and workspace) is proven where the fence is built.
import { describe, expect, test } from "bun:test";
import { CODEX_FENCED_ENV, codexModeFor } from "@/lib/codingAcpCodex";
import { codexFencedEnv, fenceCaBundle } from "@/lib/codingFence";
import { answerTo, codexRig, configSent, recorded, updatesOf } from "./fixture";

const statuses = (name: string): string[] => updatesOf(recorded(name)).filter((u) => u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update").map((u) => u.status);
const asks = (name: string): any[] => recorded(name).filter((e) => e.dir === "in" && e.msg.method === "session/request_permission");

describe("Codex row 19: inside the fence", () => {
  test("recorded: Codex's own sandbox cannot start inside another one, so the command fails without ever asking", () => {
    expect(statuses("fenced")).toEqual(["in_progress", "failed"]);
    expect(asks("fenced").length).toBe(0);
  });
  test("recorded: the host sandbox preset is offered only when the adapter is started for it, asks before the command, runs it on a yes and not on a no", () => {
    const offered = (name: string): string[] => answerTo(recorded(name), "session/new").configOptions.find((o: any) => o.id === "mode").options.map((o: any) => o.value);
    expect(offered("fenced")).not.toContain("external-sandbox");
    expect(offered("fenced-host")).toContain("external-sandbox");
    expect(asks("fenced-host").length).toBe(1); expect(statuses("fenced-host").at(-1)).toBe("completed");
    expect(asks("fenced-host-deny").length).toBe(1); expect(statuses("fenced-host-deny").at(-1)).toBe("failed");
  });
  test("inside the fence every Home mode uses the host sandbox preset; Codex's full access is never sent there", async () => {
    expect(CODEX_FENCED_ENV).toEqual({ CODEX_ACP_EXTERNAL_SANDBOX: "true" });
    // Measured on the real signed-in Codex: inside the fence it cannot read the system's trusted certificates, so it is given the certificate file by name.
    expect(codexFencedEnv("/etc/ssl/cert.pem")).toEqual({ CODEX_ACP_EXTERNAL_SANDBOX: "true", SSL_CERT_FILE: "/etc/ssl/cert.pem" });
    expect(codexFencedEnv(null)).toEqual({ CODEX_ACP_EXTERNAL_SANDBOX: "true" });
    expect(fenceCaBundle((p) => p === "/etc/ssl/certs/ca-certificates.crt")).toBe("/etc/ssl/certs/ca-certificates.crt");
    expect(fenceCaBundle(() => false)).toBeNull();
    for (const mode of ["plan", "ask", "auto_edit", "unattended", "measure_first", "full_access", "nonsense"]) expect(codexModeFor(mode, true).mode).toBe("external-sandbox");
    expect(codexModeFor("plan", true).plan).toBe(true);
    const rig = codexRig("start", { hooks: { modeOf: () => "full_access", fenced: () => true } });
    await rig.turn("say ok", undefined, "csess-row19a");
    expect(configSent(rig.sent()).mode).toEqual(["external-sandbox"]);
  }, 30_000);
  test("a Home ask inside the fence: the recorded host sandbox ask becomes a card that names the command", async () => {
    const rig = codexRig("fenced-host", { answer: "allow", hooks: { fenced: () => true } });
    await rig.turn("run it");
    expect(rig.asked.length).toBe(1);
    expect(JSON.stringify(rig.asked[0])).toContain("echo fence-7731");
  }, 30_000);
});
