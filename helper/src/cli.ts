#!/usr/bin/env bun
// The helper's own window: everything that changes what this computer allows is typed here, never sent by the hub.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { bridgeCommand } from "./bridge";
import { allowApp, createDesktop, forgetApp, hubAllows, listedApps, macDesktop, turnDesktopOff, turnDesktopOn, type Why } from "./desktop";
import { allowFolder, forgetFolder } from "./folders";
import { createHelper, stopLocally } from "./helper";
import { isLevel, offeredCeiling } from "./levels";
import { WHOLE_MACHINE } from "../../backend/src/lib/wholeMachine";
import { fetchHubCertificate, fingerprint, hubOrigin, pair } from "./hub";
import { keysFor } from "./keychain";
import { openState, readJson } from "./state";
import { applyUpdate, CATALOG_ROOT_KEYS, installAgent, installedVersion, type ReleaseEnvelope } from "./update";

const USAGE = `maipai-helper pair <hub> <code>        pair this computer with your hub
maipai-helper allow <folder> [name]    let the agent work in this folder
maipai-helper folders                  list the allowed folders
maipai-helper forget <name>            stop allowing a folder
maipai-helper ceiling [level]          the most an admin may give here: ${WHOLE_MACHINE ? "look, folders or machine" : "look or folders (whole machine is turned off for now)"}
maipai-helper connect                  connect and wait for work
maipai-helper stop                     end every agent session now
maipai-helper status                   show pairing and running sessions
maipai-helper install-agent <release.json> <pi> <extensions-folder>
maipai-helper update <release.json> <helper.js>
maipai-helper build-indicator          build the menu bar stop button
maipai-helper desktop on|off           let this computer's desktop be used, or stop
maipai-helper desktop allow <app-id>   list an app (also: forget <app-id>, apps)
maipai-helper desktop capture <app-id>
maipai-helper desktop click <app-id> <x> <y>
maipai-helper desktop type <app-id> <text>
maipai-helper desktop build            build the screen and input program
Developers add --test-root <public.pem> to trust a test signing key.`;

const args = process.argv.slice(2);
// Before anything else: these run inside the sandbox, where the helper's own folder does not exist.
await bridgeCommand(args[0], args.slice(1));
const at = args.indexOf("--test-root");
const rootKeys = at >= 0 ? [readFileSync(args.splice(at, 2)[1]!, "utf8")] : CATALOG_ROOT_KEYS;
const [command, first, second, third] = args;
const state = openState();
const need = (value: string | undefined): string => { if (!value) { console.error(USAGE); process.exit(2); } return value; };

function startIndicator() {
  const button = [join(state.dir, "indicator"), join(dirname(process.execPath), "maipai-indicator")].find(existsSync);
  // The compiled helper is its own program; from source it is bun and this file.
  const self = import.meta.dir.startsWith("/$bunfs/") ? [process.execPath] : [process.execPath, import.meta.path];
  return button ? spawn(button, [state.dir, ...self, "stop"], { stdio: "ignore" }) : null;
}

/** The allow for one step, typed at this computer. A script or an agent with no terminal cannot answer it. */
async function approve(question: string, signal: AbortSignal): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await terminal.question(`${question} Type yes: `, { signal })).trim().toLowerCase() === "yes"; }
  finally { terminal.close(); }
}

const PROBLEMS: Record<Why, string> = {
  off: "Desktop control is off. Run: desktop on", app_not_allowed: "That app is not listed. Run: desktop allow <app-id>",
  not_permitted: "Your hub did not allow it. Check the hub is reachable, or ask an admin.", not_approved: "You did not type yes, so nothing was done. Run it again to be asked.",
  bad_action: "That step is not valid. Use whole numbers, or one line of up to 500 characters.", stopped: "It was stopped. Run desktop on to use it again.",
  person: "You used the keyboard or pointer, so it stopped. Try again without touching them.", not_front: "Another window was in the way. Bring the app to the front, then try again.",
  outside: "That point is outside the window. Use a smaller number.", no_window: "That app has no open window. Open one, then try again.",
  no_permission: "macOS has not allowed it. Turn on Screen Recording and Accessibility in System Settings.", failed: "The step failed. Build the screen program again, then retry.",
};

async function desktopCommand([action, app, ...rest]: string[]): Promise<void> {
  if (process.platform !== "darwin") throw new Error("Desktop control works on macOS only.");
  const shipped = join(dirname(process.execPath), "maipai-desktop-tool");
  const tool = existsSync(join(state.dir, "desktop-tool")) || !existsSync(shipped) ? join(state.dir, "desktop-tool") : shipped;
  if (action === "on") { turnDesktopOn(state); console.log("Desktop control is on. Every step still asks you. Turn it off with: desktop off"); }
  else if (action === "off") { turnDesktopOff(state); console.log("Desktop control is off."); }
  else if (action === "apps") console.log(listedApps(state).join("\n") || "No apps listed yet.");
  else if (action === "allow") {
    if (!allowApp(state, need(app))) throw new Error("That app cannot be listed. Use its bundle id, such as com.apple.Notes. Known terminals, System Settings and password apps are never listed.");
    console.log("Listed.");
  } else if (action === "forget") { forgetApp(state, need(app)); console.log("Removed."); }
  else if (action === "build") {
    const built = Bun.spawnSync(["/usr/bin/swiftc", "-O", join(import.meta.dir, "../desktop/Desktop.swift"), "-o", tool], { stdio: ["ignore", "inherit", "inherit"] });
    if (built.exitCode !== 0) throw new Error("The build failed. Install the Xcode command line tools, then try again.");
    console.log("Built. macOS needs you to allow it under Screen Recording and Accessibility in System Settings.");
  } else if (action === "capture" || action === "click" || action === "type") {
    if (!existsSync(tool)) throw new Error("The screen program is not built. Run: desktop build");
    const desktop = createDesktop({ state, ...macDesktop(tool), approve, allowed: hubAllows(state, keysFor(state.dir)) });
    // No step without the stop key and the sign that shows it is acting.
    const indicator = startIndicator();
    if (!indicator) throw new Error("The stop button is not built, so nothing was done. Run: build-indicator");
    const result = action === "capture" ? await desktop.capture(need(app))
      : action === "click" ? await desktop.act(need(app), { kind: "click", x: Number(need(rest[0])), y: Number(need(rest[1])) })
      : await desktop.act(need(app), { kind: "type", text: need(rest.join(" ")) });
    desktop.close();
    indicator?.kill();
    if (!result.ok) throw new Error(`${PROBLEMS[result.why]}${action === "type" && ["person", "not_front", "stopped", "failed"].includes(result.why) ? " Part of the text may already be typed: look before you try again." : ""}`);
    console.log("bytes" in result ? `Captured ${result.bytes} bytes, kept in memory only and now discarded.` : "Done.");
  } else need(undefined);
}

async function main(): Promise<void> {
  if (command === "self-check") return void state.read();
  if (command === "pair") {
    const hub = hubOrigin(need(first));
    const code = need(second);
    let ca: string | undefined;
    if (hub.startsWith("https:")) {
      ca = await fetchHubCertificate(hub);
      console.log(`Hub certificate fingerprint (SHA-256):\n${fingerprint(ca)}`);
      if (prompt("Does it match the one your hub shows? Type yes:")?.trim().toLowerCase() !== "yes") throw new Error("Not paired. Check the hub address, then run pair again.");
    }
    await pair({ state, keys: keysFor(state.dir), hub, code, name: hostname().replace(/\.local$/, ""), ca });
    console.log("Paired. Next: allow a folder, then run connect.");
  } else if (command === "allow") {
    const folder = allowFolder(state, need(first), second);
    console.log(`Allowed "${folder.name}": ${folder.path}`);
  } else if (command === "folders") {
    const { folders } = state.read();
    console.log(folders.length ? folders.map((f) => `${f.name}\t${f.path}`).join("\n") : "No folders allowed yet.");
  } else if (command === "forget") {
    console.log(forgetFolder(state, need(first)) ? "Removed." : "No folder has that name.");
  } else if (command === "ceiling") {
    if (first !== undefined) {
      if (first === "machine" && !WHOLE_MACHINE) throw new Error("Whole machine is turned off for now. Use look or folders.");
      if (!isLevel(first)) throw new Error(WHOLE_MACHINE ? "Use look, folders or machine." : "Use look or folders.");
      state.write({ ...state.read(), ceiling: first });
    }
    console.log(`Ceiling: ${offeredCeiling(state.read().ceiling ?? "folders")}`);
  } else if (command === "connect") {
    // Started at login by the installed service: a computer that was never paired is left alone, not restarted over and over.
    if (args.includes("--service") && (!state.read().hub || !(await keysFor(state.dir).get()))) return void console.log("Not paired yet. Run: maipai-helper pair <hub> <code>");
    const helper = createHelper({ state, keys: keysFor(state.dir), rootKeys, log: (line) => console.log(line) });
    await helper.start();
    const indicator = startIndicator();
    if (!indicator) console.log(process.platform === "darwin" ? "No menu bar stop button. Run build-indicator, or use the stop command." : "To stop an agent here, run: maipai-helper stop");
    const quit = () => { indicator?.kill(); void helper.close().then(() => process.exit(0)); };
    process.on("SIGINT", quit);
    process.on("SIGTERM", quit);
    await new Promise(() => {});
  } else if (command === "desktop") {
    await desktopCommand(args.slice(1));
  } else if (command === "stop") {
    const stopped = await stopLocally(state);
    console.log(stopped.length ? `Stopped ${stopped.length} session(s).` : "No session is running.");
  } else if (command === "status") {
    const { hub } = state.read();
    console.log(`${hub ? `Paired with ${hub}` : "Unpaired"}\nRunning sessions: ${state.sessions().length}\nVersion: ${installedVersion(state)}`);
  } else if (command === "install-agent" || command === "update") {
    const envelope = readJson<ReleaseEnvelope>(need(first));
    if (!envelope) throw new Error("That release file is not readable. Download it again.");
    const result = command === "update" ? applyUpdate(state, envelope, need(second), { rootKeys }) : installAgent(state, envelope, need(second), rootKeys, need(third));
    if (!result.ok) throw new Error(`Refused (${result.why}). Nothing changed.`);
    console.log("Installed.");
  } else if (command === "build-indicator") {
    if (process.platform !== "darwin") throw new Error("The menu bar stop button is for macOS. Use: maipai-helper stop");
    const built = Bun.spawnSync(["/usr/bin/swiftc", "-O", join(import.meta.dir, "../indicator/Indicator.swift"), "-o", join(state.dir, "indicator")], { stdio: ["ignore", "inherit", "inherit"] });
    if (built.exitCode !== 0) throw new Error("The build failed. Install the Xcode command line tools, then try again.");
    console.log("Built.");
  } else {
    console.log(USAGE);
    process.exit(command ? 2 : 0);
  }
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "Something went wrong. Try again."); process.exit(1); });
