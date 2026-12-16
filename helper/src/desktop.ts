// Seeing and acting on this computer's desktop (RULES D1; docs/plans/desktop-control-threat-review-2026-12-16.md). Off until turned on here, listed
// apps only, one allow per step, and a captured window stays in this process's memory: nothing here sends it, writes it or logs it.
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tlsFor } from "./hub";
import type { Keys } from "./keychain";
import { readJson, writeJson, type State } from "./state";

export type Action = { kind: "click"; x: number; y: number } | { kind: "type"; text: string };
export type Why = "off" | "app_not_allowed" | "not_permitted" | "not_approved" | "bad_action" | "stopped" | "person" | "not_front" | "outside" | "no_window" | "no_permission" | "failed";
export interface Screen { capture(app: string, signal: AbortSignal): Promise<Uint8Array | Why> }
export interface Input { act(app: string, action: Action, signal: AbortSignal): Promise<"done" | Why> }
export type Approve = (question: string, signal: AbortSignal) => Promise<boolean>;

/** Known terminals, editors with a terminal, password apps and permission screens can never be listed. It names only these. */
const NEVER = ["com.apple.terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "dev.warp.", "net.kovidgoyal.kitty", "com.github.wez.wezterm", "org.alacritty", "co.zeit.hyper",
  "com.microsoft.vscode", "com.todesktop.", "dev.zed.", "com.apple.dt.xcode", "com.apple.scripteditor2", "com.apple.automator", "com.apple.shortcuts", "com.apple.systempreferences",
  "com.apple.keychainaccess", "com.apple.passwords", "com.apple.securityagent", "com.1password.", "com.agilebits.", "com.bitwarden.", "org.keepassxc.", "com.lastpass.", "com.dashlane."];
const APP_ID = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const onPath = (state: State): string => join(state.dir, "desktop-on");
const appsPath = (state: State): string => join(state.dir, "desktop-apps.json");

export const listedApps = (state: State): string[] => readJson<string[]>(appsPath(state)) ?? [];
export function allowApp(state: State, app: string): boolean {
  if (!APP_ID.test(app) || NEVER.some((never) => (never.endsWith(".") ? app.toLowerCase().startsWith(never) : app.toLowerCase() === never))) return false;
  writeJson(appsPath(state), [...new Set([...listedApps(state), app])]);
  return true;
}
export const forgetApp = (state: State, app: string): void => writeJson(appsPath(state), listedApps(state).filter((a) => a !== app));
/** A new mark each time, so a question asked before a stop is not answered by turning it on again. */
const mark = (state: State): string | null => readJson<string>(onPath(state));
export const desktopIsOn = (state: State): boolean => mark(state) !== null;
export const turnDesktopOn = (state: State): void => writeJson(onPath(state), randomUUID());
export const turnDesktopOff = (state: State): void => rmSync(onPath(state), { force: true });

/** Asks the hub whether this computer's person may use desktop control now. An unreachable hub or any other answer is no. */
export function hubAllows(state: State, keys: Keys): () => Promise<boolean> {
  return async () => {
    const { hub, ca } = state.read();
    const key = await keys.get();
    if (!hub || !key) return false;
    return fetch(`${hub}/api/code/computers/desktop`, { headers: { "x-api-key": key }, redirect: "error", signal: AbortSignal.timeout(2000), ...tlsFor(ca) }).then((r) => r.status === 200, () => false);
  };
}

export interface DesktopOptions { state: State; screen: Screen; input: Input; approve: Approve; allowed: () => Promise<boolean>; log?: (line: string) => void }
type Refused = { ok: false; why: Why };

export function createDesktop({ state, screen, input, approve, allowed, log = () => {} }: DesktopOptions) {
  let held: Uint8Array | null = null;
  const wipe = (): void => { held?.fill(0); held = null; };
  const permitted = (): Promise<boolean> => allowed().catch(() => false);

  /** Every step: on, listed, permitted by the hub, allowed by the person, then all of it still true. A stop aborts the question and the step. */
  async function step<T>(app: string, question: string, run: (signal: AbortSignal) => Promise<T>): Promise<T | Refused> {
    const began = mark(state);
    const refuse = (why: Why): Refused => { log(`desktop refused=${why}`); return { ok: false, why }; };
    if (began === null) return refuse("off");
    if (!listedApps(state).includes(app)) return refuse("app_not_allowed");
    if (!(await permitted())) return refuse("not_permitted");
    const abort = new AbortController();
    const stale = (): boolean => { if (mark(state) !== began || !listedApps(state).includes(app)) abort.abort(); return abort.signal.aborted; };
    const watch = setInterval(stale, 50);
    const stopped = new Promise<null>((done) => abort.signal.addEventListener("abort", () => done(null), { once: true }));
    try {
      const yes = await Promise.race([approve(question, abort.signal), stopped]);
      if (stale()) return refuse("stopped");
      if (yes !== true) return refuse("not_approved");
      if (!(await permitted())) return refuse("not_permitted");
      if (stale()) return refuse("stopped");
      const done = await Promise.race([run(abort.signal), stopped]);
      return done === null || stale() ? refuse("stopped") : done;
    } catch {
      return refuse(abort.signal.aborted ? "stopped" : "failed");
    } finally {
      clearInterval(watch);
    }
  }

  return {
    async capture(app: string): Promise<{ ok: true; bytes: number } | Refused> {
      wipe();
      return step(app, `Look at one window of ${app}?`, async (signal) => {
        const frame = await screen.capture(app, signal);
        if (typeof frame === "string") return { ok: false as const, why: frame };
        if (signal.aborted) { frame.fill(0); return { ok: false as const, why: "stopped" as const }; }
        held = frame;
        log(`desktop captured bytes=${frame.length}`);
        return { ok: true as const, bytes: frame.length };
      });
    },
    async act(app: string, action: Action): Promise<{ ok: true } | Refused> {
      // A control or invisible character would press a key, or show other text, than the question says.
      const valid = action.kind === "click"
        ? Number.isInteger(action.x) && Number.isInteger(action.y) && action.x >= 0 && action.y >= 0
        : action.text.length > 0 && action.text.length <= 500 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(action.text);
      if (!valid) return { ok: false, why: "bad_action" };
      const question = action.kind === "click" ? `Click at ${action.x}, ${action.y} in ${app}?` : `Type ${JSON.stringify(action.text)} into ${app}?`;
      return step(app, question, async (signal) => {
        const result = await input.act(app, action, signal);
        log(`desktop ${action.kind} result=${result}`);
        return result === "done" ? { ok: true as const } : { ok: false as const, why: result };
      });
    },
    close: wipe,
  };
}

const EXITS: Record<number, Why> = { 2: "no_permission", 3: "no_window", 4: "person", 5: "not_front", 6: "outside" };

/** The real screen and input: the program built from desktop/Desktop.swift. It checks macOS permissions and never asks for them. */
export function macDesktop(tool: string): { screen: Screen; input: Input } {
  async function call(args: string[], signal: AbortSignal, stdin?: string) {
    const child = Bun.spawn([tool, ...args], { stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin), stdout: "pipe", stderr: "ignore", signal, killSignal: "SIGKILL" });
    const out = new Uint8Array(await new Response(child.stdout).arrayBuffer());
    return { code: await child.exited, out };
  }
  return {
    screen: { capture: async (app, signal) => { const r = await call(["capture", app], signal); return r.code === 0 && r.out.length ? r.out : EXITS[r.code] ?? "failed"; } },
    input: {
      act: async (app, action, signal) => {
        const r = action.kind === "click" ? await call(["click", app, String(action.x), String(action.y)], signal) : await call(["type", app], signal, action.text);
        return r.code === 0 ? "done" : EXITS[r.code] ?? "failed";
      },
    },
  };
}
