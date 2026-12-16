// Desktop control (RULES D1; docs/plans/desktop-control-threat-review-2026-12-16.md). Screen, input and the person at the computer are fakes: no test
// takes a screenshot, sends input or asks macOS for a permission.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowApp, createDesktop, desktopIsOn, turnDesktopOff, turnDesktopOn, type Input, type Screen } from "../src/desktop";
import { stopLocally } from "../src/helper";
import { openState } from "../src/state";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "mph-desk-"))); temps.push(d); return d; };
const NOTES = "com.apple.Notes";
const PIXELS = "PRIVATE-PIXELS";

function rig(over: { allowed?: () => Promise<boolean>; approve?: (q: string, s: AbortSignal) => Promise<boolean>; input?: Input } = {}) {
  const state = openState(temp());
  const captured: string[] = [], acted: unknown[] = [], asked: string[] = [], logs: string[] = [], frames: Uint8Array[] = [];
  const screen: Screen = { capture: async (app) => { captured.push(app); const png = new TextEncoder().encode(PIXELS); frames.push(png); return png; } };
  const input: Input = over.input ?? { act: async (app, action) => { acted.push({ app, ...action }); return "done"; } };
  const approve = over.approve ?? (async (q: string) => { asked.push(q); return true; });
  const desktop = createDesktop({ state, screen, input, approve, allowed: over.allowed ?? (async () => true), log: (l) => logs.push(l) });
  return { state, desktop, captured, acted, asked, logs, frames };
}
const ready = (r: ReturnType<typeof rig>) => { allowApp(r.state, NOTES); turnDesktopOn(r.state); return r; };
const everyFile = (dir: string): string => readdirSync(dir).map((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? everyFile(p) : readFileSync(p, "utf8"); }).join("\n");

describe("desktop control", () => {
  test("is off until turned on at this computer", async () => {
    const r = rig(); allowApp(r.state, NOTES);
    expect(await r.desktop.capture(NOTES)).toEqual({ ok: false, why: "off" });
    expect(await r.desktop.act(NOTES, { kind: "click", x: 1, y: 1 })).toEqual({ ok: false, why: "off" });
    expect([r.captured, r.acted, r.asked]).toEqual([[], [], []]);
  });

  test("never captures or touches an unlisted app", async () => {
    const r = ready(rig());
    expect(await r.desktop.capture("com.apple.mail")).toEqual({ ok: false, why: "app_not_allowed" });
    expect(await r.desktop.act("com.apple.mail", { kind: "type", text: "hi" })).toEqual({ ok: false, why: "app_not_allowed" });
    expect([r.captured, r.acted, r.asked]).toEqual([[], [], []]);
  });

  test("will not list an app that holds keys or changes permissions", () => {
    const r = rig();
    for (const app of ["com.apple.Terminal", "com.apple.systempreferences", "com.apple.keychainaccess", "com.apple.Passwords", "com.mitchellh.ghostty", "com.agilebits.onepassword7", "org.keepassxc.keepassxc", "not an id"]) expect(allowApp(r.state, app)).toBe(false);
  });

  test("the hub saying no (child, teen, guest, unknown or offline) stops everything", async () => {
    for (const allowed of [async () => false, async () => { throw new Error("offline"); }]) {
      const r = ready(rig({ allowed }));
      expect(await r.desktop.capture(NOTES)).toEqual({ ok: false, why: "not_permitted" });
      expect(await r.desktop.act(NOTES, { kind: "click", x: 1, y: 1 })).toEqual({ ok: false, why: "not_permitted" });
      expect([r.captured, r.acted, r.asked]).toEqual([[], [], []]);
    }
  });

  test("does nothing without an allow, and asks every time", async () => {
    const no = ready(rig({ approve: async () => false }));
    expect(await no.desktop.capture(NOTES)).toEqual({ ok: false, why: "not_approved" });
    expect(await no.desktop.act(NOTES, { kind: "click", x: 1, y: 1 })).toEqual({ ok: false, why: "not_approved" });
    expect([no.captured, no.acted]).toEqual([[], []]);
    const r = ready(rig());
    await r.desktop.capture(NOTES);
    await r.desktop.act(NOTES, { kind: "click", x: 1, y: 2 });
    await r.desktop.act(NOTES, { kind: "type", text: "milk" });
    expect(r.asked.length).toBe(3);
    expect(r.asked[2]).toContain('"milk"');
    expect(r.acted).toEqual([{ app: NOTES, kind: "click", x: 1, y: 2 }, { app: NOTES, kind: "type", text: "milk" }]);
  });

  test("refuses text that would press a key the question does not show", async () => {
    const r = ready(rig());
    for (const text of ["a\nb", "a\tb", "‮cba", "", "x".repeat(501)]) expect(await r.desktop.act(NOTES, { kind: "type", text })).toEqual({ ok: false, why: "bad_action" });
    expect(await r.desktop.act(NOTES, { kind: "click", x: -1, y: 2 })).toEqual({ ok: false, why: "bad_action" });
    expect([r.asked, r.acted]).toEqual([[], []]);
  });

  test("stores and logs no frame, and wipes it", async () => {
    const r = ready(rig());
    expect(await r.desktop.capture(NOTES)).toEqual({ ok: true, bytes: PIXELS.length });
    expect(everyFile(r.state.dir)).not.toContain(PIXELS);
    expect(r.logs.join("\n")).not.toContain(PIXELS);
    r.desktop.close();
    expect(r.frames[0]!.every((b) => b === 0)).toBe(true);
  });

  test("the stop command works with no hub: it ends a waiting question and an action in progress", async () => {
    const hang = (signal: AbortSignal) => new Promise<void>((done) => signal.addEventListener("abort", () => done()));
    let started = 0;
    const asking = ready(rig({ approve: async (_q, s) => { started++; await hang(s); return true; } }));
    const acting = ready(rig({ input: { act: async (_a, _b, s) => { started++; await hang(s); return "done"; } } }));
    for (const r of [asking, acting]) {
      const pending = r.desktop.act(NOTES, { kind: "click", x: 1, y: 1 });
      while (started < (r === asking ? 1 : 2)) await Bun.sleep(5);
      await stopLocally(r.state);
      expect(await pending).toEqual({ ok: false, why: "stopped" });
      expect(desktopIsOn(r.state)).toBe(false);
    }
    expect(asking.acted).toEqual([]);
  });

  test("off and on again while a question waits does not revive it", async () => {
    let answer = (_: boolean) => {};
    const r = ready(rig({ approve: () => new Promise<boolean>((done) => { answer = done; }) }));
    const pending = r.desktop.act(NOTES, { kind: "click", x: 1, y: 1 });
    await Bun.sleep(5);
    turnDesktopOff(r.state); turnDesktopOn(r.state); answer(true);
    expect(await pending).toEqual({ ok: false, why: "stopped" });
    expect(r.acted).toEqual([]);
  });

  test("the person's own input wins", async () => {
    const r = ready(rig({ input: { act: async () => "person" } }));
    expect(await r.desktop.act(NOTES, { kind: "type", text: "milk" })).toEqual({ ok: false, why: "person" });
  });
});
