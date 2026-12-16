#!/usr/bin/env bun
// The helper's own window: everything that changes what this computer allows is typed here, never sent by the hub.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { allowFolder, forgetFolder } from "./folders";
import { createHelper, stopLocally } from "./helper";
import { fetchHubCertificate, fingerprint, hubOrigin, pair } from "./hub";
import { keychain } from "./keychain";
import { openState, readJson } from "./state";
import { applyUpdate, CATALOG_ROOT_KEYS, installAgent, installedVersion, type ReleaseEnvelope } from "./update";

const USAGE = `maipai-helper pair <hub> <code>        pair this computer with your hub
maipai-helper allow <folder> [name]    let the agent work in this folder
maipai-helper folders                  list the allowed folders
maipai-helper forget <name>            stop allowing a folder
maipai-helper connect                  connect and wait for work
maipai-helper stop                     end every agent session now
maipai-helper status                   show pairing and running sessions
maipai-helper install-agent <release.json> <opencode>
maipai-helper update <release.json> <helper.js>
maipai-helper build-indicator          build the menu bar stop button
Developers add --test-root <public.pem> to trust a test signing key.`;

const args = process.argv.slice(2);
const at = args.indexOf("--test-root");
const rootKeys = at >= 0 ? [readFileSync(args.splice(at, 2)[1]!, "utf8")] : CATALOG_ROOT_KEYS;
const [command, first, second] = args;
const state = openState();
const need = (value: string | undefined): string => { if (!value) { console.error(USAGE); process.exit(2); } return value; };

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
    await pair({ state, keys: keychain(), hub, code, name: hostname().replace(/\.local$/, ""), ca });
    console.log("Paired. Next: allow a folder, then run connect.");
  } else if (command === "allow") {
    const folder = allowFolder(state, need(first), second);
    console.log(`Allowed "${folder.name}": ${folder.path}`);
  } else if (command === "folders") {
    const { folders } = state.read();
    console.log(folders.length ? folders.map((f) => `${f.name}\t${f.path}`).join("\n") : "No folders allowed yet.");
  } else if (command === "forget") {
    console.log(forgetFolder(state, need(first)) ? "Removed." : "No folder has that name.");
  } else if (command === "connect") {
    const helper = createHelper({ state, keys: keychain(), rootKeys, log: (line) => console.log(line) });
    await helper.start();
    const button = join(state.dir, "indicator");
    const indicator = existsSync(button) ? spawn(button, [state.dir, process.execPath, import.meta.path, "stop"], { stdio: "ignore" }) : null;
    if (!indicator) console.log("No menu bar stop button. Run build-indicator, or use the stop command.");
    const quit = () => { indicator?.kill(); void helper.close().then(() => process.exit(0)); };
    process.on("SIGINT", quit);
    process.on("SIGTERM", quit);
    await new Promise(() => {});
  } else if (command === "stop") {
    const stopped = await stopLocally(state);
    console.log(stopped.length ? `Stopped ${stopped.length} session(s).` : "No session is running.");
  } else if (command === "status") {
    const { hub } = state.read();
    console.log(`${hub ? `Paired with ${hub}` : "Unpaired"}\nRunning sessions: ${state.sessions().length}\nVersion: ${installedVersion(state)}`);
  } else if (command === "install-agent" || command === "update") {
    const envelope = readJson<ReleaseEnvelope>(need(first));
    if (!envelope) throw new Error("That release file is not readable. Download it again.");
    const result = command === "update" ? applyUpdate(state, envelope, need(second), { rootKeys }) : installAgent(state, envelope, need(second), rootKeys);
    if (!result.ok) throw new Error(`Refused (${result.why}). Nothing changed.`);
    console.log("Installed.");
  } else if (command === "build-indicator") {
    const built = Bun.spawnSync(["/usr/bin/swiftc", "-O", join(import.meta.dir, "../indicator/Indicator.swift"), "-o", join(state.dir, "indicator")], { stdio: ["ignore", "inherit", "inherit"] });
    if (built.exitCode !== 0) throw new Error("The build failed. Install the Xcode command line tools, then try again.");
    console.log("Built.");
  } else {
    console.log(USAGE);
    process.exit(command ? 2 : 0);
  }
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "Something went wrong. Try again."); process.exit(1); });
