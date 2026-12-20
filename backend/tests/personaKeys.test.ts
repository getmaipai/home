import { expect, test } from "bun:test";
import { join } from "node:path";

// Imports ONLY the settings keys module in a fresh subprocess, so nothing else (persona.ts above all) can have populated
// LIVE_PERSONA_IDS first. If the options come back empty here, import order decided whether `gen:settings` sees options.
test("persona.active_id options include the shipped companions when only the settings keys module loads", async () => {
  const backendDir = join(import.meta.dir, "..");
  const proc = Bun.spawn(
    ["bun", "-e", 'const m = await import("@/settings/personaKeys"); console.log(JSON.stringify(m.PERSONA_SETTINGS_KEYS[0].range?.options ?? []));'],
    { cwd: backendDir, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const exitCode = await proc.exited;
  expect(exitCode).toBe(0);
  if (exitCode !== 0) throw new Error(`subprocess failed:\n${stderr}`);
  const options: string[] = JSON.parse(stdout.trim());
  expect(options).toContain("tessa");
  expect(options).toContain("buddy");
  expect(options).toContain("default");

  // The seed set is read from the same package manifests persona.ts loads, so the options equal the ids persona.ts loads.
  const proc2 = Bun.spawn(
    ["bun", "-e", 'const keys = await import("@/settings/personaKeys"); const persona = await import("@/lib/persona"); console.log(JSON.stringify([keys.PERSONA_SETTINGS_KEYS[0].range?.options ?? [], persona.PERSONA_IDS]));'],
    // persona.ts reaches the db through lib/householdCompanions.ts, and outside `bun test` the preload never sets
    // MAIPAI_DATA_DIR, so point it at a throwaway directory here instead of the repo root's own data folder.
    { cwd: backendDir, stdout: "pipe", stderr: "pipe", env: { ...process.env, MAIPAI_DATA_DIR: `/tmp/maipai-home-test-persona-keys-${process.pid}` } },
  );
  const [stdout2, stderr2] = await Promise.all([new Response(proc2.stdout).text(), new Response(proc2.stderr).text()]);
  const exitCode2 = await proc2.exited;
  expect(exitCode2).toBe(0);
  if (exitCode2 !== 0) throw new Error(`subprocess failed:\n${stderr2}`);
  const [options2, personaIds] = JSON.parse(stdout2.trim()) as [string[], string[]];
  expect(personaIds.length).toBeGreaterThan(0);
  expect(options2).toEqual(personaIds);
});