import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROTATE_COMMAND } from "@/lib/robotSsh";

/** Run the robot-side command against a stand-in sudo, and return what reached chpasswd. */
function run(sudoNeedsPassword: boolean): { code: number; chpasswd: string } {
  const dir = mkdtempSync(join(tmpdir(), "rotate-"));
  const sink = join(dir, "chpasswd.in");
  const sudo = join(dir, "sudo");
  writeFileSync(sudo, `#!/bin/sh
NEED=${sudoNeedsPassword ? 1 : 0}
ask=0
while [ $# -gt 0 ]; do
  case "$1" in -n) [ $NEED = 1 ] && exit 1 ;; -S) ask=1 ;; -p) shift ;; -k) ;; *) break ;; esac
  shift
done
if [ $ask = 1 ]; then IFS= read -r pw; [ "$pw" = old-secret ] || exit 1; fi
cat >> ${sink}
`);
  chmodSync(sudo, 0o755);
  try {
    const out = Bun.spawnSync(["sh", "-c", ROTATE_COMMAND], { env: { PATH: `${dir}:/usr/bin:/bin` }, stdin: Buffer.from("old-secret\npollen:new-secret\n") });
    let chpasswd = "";
    try { chpasswd = readFileSync(sink, "utf8"); } catch { /* nothing reached chpasswd */ }
    return { code: out.exitCode, chpasswd };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the robot-side rotation command", () => {
  test("gives sudo the current password on a unit whose sudo asks for one", () => {
    expect(run(true)).toEqual({ code: 0, chpasswd: "pollen:new-secret\n" });
  });

  test("never feeds the current password to chpasswd on a unit whose sudo does not ask", () => {
    expect(run(false)).toEqual({ code: 0, chpasswd: "pollen:new-secret\n" });
  });
});
