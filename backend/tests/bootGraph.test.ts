import { expect, test } from "bun:test";

// The app imports the pack maker before the rig. openMouth.ts must not read a value from the pack maker while that module is still loading (a circular import crashed the hub at boot).
for (const entry of ["@/lib/companionPackMaker", "@/lib/companionRig/instantPack", "@/lib/companionRig/openMouth"]) {
  test(`importing ${entry} first in a fresh process does not throw`, () => {
    const run = Bun.spawnSync(["bun", "-e", `await import(${JSON.stringify(entry)}); console.log("ok")`], { cwd: new URL("../", import.meta.url).pathname, stderr: "pipe", stdout: "pipe" });
    expect(run.stderr.toString()).not.toContain("ReferenceError");
    expect(run.stdout.toString()).toContain("ok");
  });
}
