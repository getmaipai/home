// Matrix row 16: plan, ask first, edits by itself and full access, switched mid-session and mapped to Codex's own presets. Full access is never where a session
// starts and never what an unknown mode falls back to. Recordings: `probe` (the adapter's own list of presets), `start`.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { codexModeFor } from "@/lib/codingAcpCodex";
import { setHubFence } from "@/lib/codingFence";
import { answerTo, codexRig, codexRoutes, configSent, recorded } from "./fixture";

const presets: string[] = answerTo(recorded("probe"), "session/new").configOptions.find((o: any) => o.id === "mode").options.map((o: any) => o.value);

describe("Codex row 16: modes", () => {
  test("every Home mode maps to a preset the adapter itself lists", () => {
    for (const mode of ["plan", "ask", "auto_edit", "unattended", "measure_first", "full_access"]) expect(presets).toContain(codexModeFor(mode).mode);
    expect(codexModeFor("plan")).toEqual({ mode: "read-only", plan: true });
    expect(codexModeFor("ask")).toEqual({ mode: "read-only", plan: false });
    expect(codexModeFor("auto_edit")).toEqual({ mode: "workspace-write", plan: false });
    expect(codexModeFor("full_access")).toEqual({ mode: "read-only", plan: false }); // Codex's own full access is never sent: Full access is Home's brake, inside the fence
  });
  test("only the full access mode gives full access: no other mode, no unknown or missing mode", () => {
    for (const mode of ["plan", "ask", "auto_edit", "unattended", "measure_first", "", "nonsense", "FULL_ACCESS", "agent-full-access"]) expect(codexModeFor(mode).mode).not.toBe("agent-full-access");
    expect(codexModeFor(undefined as never).mode).toBe("read-only");
  });
  test("a switch between messages reaches Codex at the next turn, plan and back", async () => {
    let mode = "ask"; const seen: Record<string, string[]>[] = [];
    for (const next of ["ask", "plan", "auto_edit", "full_access", "ask"]) {
      mode = next; const rig = codexRig("start", { hooks: { modeOf: () => mode } });
      await rig.turn("say ok", undefined, "csess-row16a"); seen.push(configSent(rig.sent()));
    }
    expect(seen.map((s) => s.mode![0])).toEqual(["read-only", "read-only", "workspace-write", "read-only", "read-only"]);
    expect(seen.map((s) => s.collaboration_mode![0])).toEqual(["default", "plan", "default", "default", "default"]);
  }, 60_000);

  describe("through the routes", () => {
    const home = codexRoutes(() => ({ name: "start" }));
    beforeAll(() => { home.open(); setHubFence({ unavailable: () => null, wrap: (l: any) => ({ launch: l, dispose() {} }) }); }); afterAll(() => { setHubFence(null); home.close(); });
    const modeSent = (): string[] => configSent(home.sent()).mode ?? [];
    test("a new session starts asking first; full access needs the person's own Allow and applies from the next message", async () => {
      const id = await home.start();
      expect((await home.view(id)).session.mode).toBe("ask");
      await home.send(id, "say ok"); await home.until(id, (v) => home.settled(v) && modeSent().length === 1);
      expect(modeSent()).toEqual(["read-only"]);
      const put = (body: unknown) => home.json(`/api/code/sessions/${id}/mode`, { method: "PUT", body: JSON.stringify(body) });
      expect((await put({ mode: "full_access" })).status).toBe(403); // not without the Allow
      expect((await put({ mode: "full_access", confirm: "allow" })).status).toBe(200);
      await home.send(id, "say ok again"); await home.until(id, (v) => home.settled(v) && modeSent().length === 2);
      expect(modeSent()[1]).toBe("read-only"); // Home's brake answers inside the folder; Codex stays in its asking preset
      expect((await put({ mode: "plan" })).status).toBe(200);
      await home.send(id, "plan it"); await home.until(id, (v) => home.settled(v) && modeSent().length === 3);
      expect(modeSent()[2]).toBe("read-only");
    }, 60_000);
  });
});
