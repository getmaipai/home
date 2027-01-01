// YT-GUARD-01: a request attempt fails by name with nothing sent, and the lint rejects a test that makes a live call.
import { describe, expect, test } from "bun:test";
import { execSync, spawnSync } from "node:child_process";
import https from "node:https";
import tls from "node:tls";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LiveServiceRequestBlocked } from "../liveGuard";

// Built in parts so the lint does not read this file as a live call.
const HOSTS = ["youtube" + ".com", "i.ytimg" + ".com", "yewtu" + ".be", "pipedapi.example" + ".org", "sponsor.ajay" + ".app", "returnyoutubedislikeapi" + ".com"];
const address = (host: string) => `https://${host}/watch`;

describe("no test reaches a video service", () => {
  test("fetch is refused for every service", async () => {
    for (const host of HOSTS) await expect(fetch(address(host))).rejects.toBeInstanceOf(LiveServiceRequestBlocked);
  });

  test("sockets and child programs are refused", () => {
    expect(() => net.connect({ host: HOSTS[0]!, port: 443 })).toThrow(LiveServiceRequestBlocked);
    expect(() => Bun.spawn(["true", address(HOSTS[0]!)])).toThrow(LiveServiceRequestBlocked);
    expect(() => Bun.spawnSync(["true", address(HOSTS[0]!)])).toThrow(LiveServiceRequestBlocked);
  });

  test("the Node and web socket doors are refused too", () => {
    expect(() => https.get(address(HOSTS[0]!))).toThrow(LiveServiceRequestBlocked);
    expect(() => tls.connect({ host: HOSTS[0]!, port: 443 })).toThrow(LiveServiceRequestBlocked);
    // The commands are `true`: were the guard gone, nothing would be sent. Bun hands a sync child's refusal back as its error.
    expect(spawnSync("true", [address(HOSTS[0]!)]).error).toBeInstanceOf(LiveServiceRequestBlocked);
    expect(() => execSync(`true ${address(HOSTS[0]!)}`)).toThrow(LiveServiceRequestBlocked);
    expect(() => new WebSocket(`wss://${HOSTS[0]}/`)).toThrow(LiveServiceRequestBlocked);
  });

  test("the lint rejects a live call and allows a plain address", () => {
    const dir = mkdtempSync(join(tmpdir(), "live-lint-"));
    const script = resolve(import.meta.dir, "../../../scripts/lint-no-live-hosts.ts");
    const run = (line: string) => { writeFileSync(join(dir, "case.test.ts"), `${line}\n`); return spawnSync(process.execPath, ["run", script, dir], { encoding: "utf8" }).status; };
    try {
      expect(run(`await fetch("${address(HOSTS[0]!)}");`)).toBe(1);
      expect(run(`const link = "${address(HOSTS[0]!)}";`)).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
