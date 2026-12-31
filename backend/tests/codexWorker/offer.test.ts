// The Codex offer (models, effort levels, limits read from the adapter with no prompt): one read at a time per person, a failure remembered briefly,
// nothing remembered across a disconnect, and a slow or broken adapter never reported as "not installed".
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __resetCodexOffersForTests, codexHomeFor, codexLimitsFor, readCodexOffer } from "@/lib/codingAcpCodex";
import { __setPersonHomeRootForTests, personAgentEnv } from "@/lib/codingPersonHome";
import { replayLaunch } from "./fixture";

const cwd = mkdtempSync(join(tmpdir(), "codex-offer-test-"));
/** Counts adapter starts through the stand-in's own log (one pid line per start). */
function counted(name: string) {
  const log = join(mkdtempSync(join(tmpdir(), "codex-offer-log-")), "sent.ndjson");
  const starts = (): number => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.pid !== undefined).length : 0);
  return { input: { cwd, launch: () => ({ ...replayLaunch(name), env: { REPLAY_LOG: log } }) }, starts };
}

describe("Codex offer", () => {
  beforeEach(() => { __setPersonHomeRootForTests(mkdtempSync(join(tmpdir(), "codex-offer-homes-"))); __resetCodexOffersForTests(); });
  afterEach(() => { __setPersonHomeRootForTests(null); });

  test("two asks at once start one adapter, and a good answer is remembered", async () => {
    const a = counted("probe");
    const [one, two] = await Promise.all([readCodexOffer("p-willow", a.input), readCodexOffer("p-willow", a.input)]);
    expect(one.state).toBe("ready"); expect(two).toBe(one);
    await readCodexOffer("p-willow", a.input);
    expect(a.starts()).toBe(1);
    expect((await readCodexOffer("p-willow", { ...a.input, fresh: true })).state).toBe("ready");
    expect(a.starts()).toBe(2);
  }, 30_000);

  test("a failure is remembered briefly, so asking again and again does not start an adapter each time", async () => {
    const a = counted("failure-signed-out");
    expect((await readCodexOffer("p-juniper", a.input)).state).toBe("not_signed_in");
    expect((await readCodexOffer("p-juniper", a.input)).state).toBe("not_signed_in");
    expect((await readCodexOffer("p-juniper", a.input)).state).toBe("not_signed_in");
    expect(a.starts()).toBe(1);
    // PREP-47: Retry asks the program again, past what was remembered.
    expect((await readCodexOffer("p-juniper", { ...a.input, fresh: true })).state).toBe("not_signed_in");
    expect(a.starts()).toBe(2);
  }, 30_000);

  test("after a disconnect and a new connect nothing remembered from the earlier account is shown", async () => {
    const a = counted("probe");
    personAgentEnv("p-marlow"); // makes the person's config home, as connect does
    expect(existsSync(codexHomeFor("p-marlow"))).toBe(true);
    expect((await readCodexOffer("p-marlow", a.input)).state).toBe("ready");
    expect(codexLimitsFor("p-marlow")).not.toBeNull();
    rmSync(codexHomeFor("p-marlow"), { recursive: true }); // disconnect removes the person's home
    expect(codexLimitsFor("p-marlow")).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    personAgentEnv("p-marlow");
    await readCodexOffer("p-marlow", a.input);
    expect(a.starts()).toBe(2);
  }, 30_000);

  test("a program that starts but does not speak the protocol is 'did not answer', not 'not installed'; a missing program is 'not installed'", async () => {
    const broken = join(mkdtempSync(join(tmpdir(), "codex-offer-broken-")), "broken.mjs");
    writeFileSync(broken, "process.exit(3);\n");
    const dead = await readCodexOffer("p-sprout", { cwd, launch: () => ({ cmd: process.execPath, args: [broken] }) });
    expect(dead.state).toBe("not_responding");
    expect(dead.line).toContain("Try again");
    __resetCodexOffersForTests();
    const missing = await readCodexOffer("p-sprout", { cwd, launch: () => ({ cmd: join(cwd, "no-such-program"), args: [] }) });
    expect(missing.state).toBe("not_installed");
  }, 30_000);
});
