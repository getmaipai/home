// TRUTH-07: personal text a person types stays in the conversation and memory stores and nowhere else. Three chat turns carry made-up markers
// (a made-up persona-style name that no shipped file contains, a phone number, a street, an account number, an address on the documentation network). Then every file the
// hub wrote under its own data folder is read and scanned for those markers. The scanner is proved first with a canary line written into the
// logs folder, so a clean result means the scan really ran. Stand-ins: the Stack answers the model calls; everything else is the real hub on
// its own throwaway data directory.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { FakeStack } from "./accept/fakeStack";
import { HomeProcess, type Session } from "./accept/homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let personaName = "";
let markerPhone = "";
let markerStreet = "";
let markerAccount = "";
let markerAddress = "";
let markers: string[] = [];

/** Every file below a folder, as a path relative to that folder. */
function filesUnder(folder: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else out.push(relative(folder, path));
    }
  };
  if (existsSync(folder)) walk(folder);
  return out;
}

/** Where each marker was found: one entry per file and line that holds it. */
function scanFor(folder: string, needles: string[]): Array<{ file: string; line: number; marker: string; text: string }> {
  const hits: Array<{ file: string; line: number; marker: string; text: string }> = [];
  for (const file of filesUnder(folder)) {
    let text = "";
    try { text = readFileSync(join(folder, file), "utf8"); } catch { continue; }        // a file being rotated away mid-read
    text.split("\n").forEach((line, index) => {
      for (const needle of needles) {
        if (line.includes(needle)) hits.push({ file, line: index + 1, marker: needle, text: line.trim().slice(0, 200) });
      }
    });
  }
  return hits;
}

/** Where the scanner's own proof line sits, relative to the data folder. */
const CANARY = join("logs", "canary-probe.log");

/** The two stores allowed to hold personal text: the household database (conversations and memories live there) and any memory folder.
 * The canary line is the test's own proof that the scan works, not something the hub wrote. */
function isAllowedStore(file: string): boolean {
  return file === CANARY || /^hub\.db(-wal|-shm)?$/.test(file) || /(^|\/)memor(y|ies)(\/|$)/.test(file);
}

beforeAll(async () => {
  // A name no shipped persona, companion or package carries: a roster name (for example a package's own display name) is also written by the
  // hub into its data folder from the packaged files, which looked like a leak (a false positive). The check below keeps it that way.
  personaName = "Quillfeather Zxv7";
  markerPhone = "555 0142 8891";
  markerStreet = "17 Marlow Lane";
  markerAccount = "account 4417 9082 33";
  markerAddress = "192.0.2.44";
  markers = [personaName, markerPhone, markerStreet, markerAccount, markerAddress];

  stack = new FakeStack(() => "Noted.");
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  expect((await owner.put("/api/settings", { scope: "household", key: "engines.stack.url", value: stack.url })).status).toBe(200);

  const lines = [
    `My name is Sage and I live at ${markerStreet}.`,
    `Call me on ${markerPhone} if you need me.`,
    `My ${markerAccount} is the one to use, and my box answers at ${markerAddress}. Are you ${personaName}?`,
  ];
  for (const text of lines) {
    const res = await owner.post("/api/turn", { surface: "chat", text });
    expect(res.status, await res.clone().text()).toBe(200);
    await res.text();
  }
}, 600_000);

afterAll(async () => { await stack?.stop(); await home?.destroy(); });

test("TRUTH-07: no planted marker occurs in any file the hub ships or copies into its data folder", () => {
  const shipped = scanFor(join(import.meta.dir, "..", "packages"), markers);
  expect(shipped.map((hit) => `${hit.file}:${hit.line} holds "${hit.marker}"`).join("\n"), "a marker must not occur in packaged files, or the leak scan reports the package").toBe("");
});

test("TRUTH-07: the scanner finds a marker it was handed", async () => {
  const logs = join(home.dataDir, "logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(home.dataDir, CANARY), `first line\nplanted ${markerPhone} here\n`);
  const hits = scanFor(home.dataDir, [markerPhone]);
  expect(hits.some((hit) => hit.file.endsWith("canary-probe.log") && hit.line === 2)).toBe(true);
});

test("TRUTH-07: personal text lands in the conversation and memory stores only", async () => {
  const files = filesUnder(home.dataDir);
  expect(files.length, "the hub wrote almost nothing to scan").toBeGreaterThan(5);
  const hits = scanFor(home.dataDir, markers);
  const storeHits = hits.filter((hit) => isAllowedStore(hit.file));
  const leaks = hits.filter((hit) => !isAllowedStore(hit.file));
  for (const marker of markers) {
    expect(storeHits.some((hit) => hit.marker === marker), `"${marker}" never reached a store`).toBe(true);
  }
  expect(storeHits.length, "no marker reached the conversation or memory store, so the turns stored nothing").toBeGreaterThan(0);
  expect(
    leaks.map((hit) => `${hit.file}:${hit.line} holds "${hit.marker}" (${hit.text})`).join("\n"),
    "personal text leaked outside the stores",
  ).toBe("");
});

test("TRUTH-07: the logs folder itself carries no planted personal text", async () => {
  const logs = join(home.dataDir, "logs");
  expect(existsSync(logs), "the hub wrote no logs folder to scan").toBe(true);
  const planted = scanFor(logs, markers).filter((hit) => hit.file !== "canary-probe.log");
  expect(planted.map((hit) => `${hit.file}:${hit.line} (${hit.text})`).join("\n")).toBe("");
  rmSync(join(home.dataDir, CANARY), { force: true });
});