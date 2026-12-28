import { afterEach, expect } from "bun:test";
import { appendFileSync, readdirSync } from "node:fs";
let poisoned = false; let n=0;
let lastOkFile = "";
afterEach(() => {
  if (poisoned) return;
  const file = (expect as any)?.getState?.()?.testPath ?? "?";
  try {
    const r = Bun.spawnSync(["/bin/bash","-c","true"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error("exit " + r.exitCode);
    lastOkFile = file;
  } catch (e) {
    poisoned = true;
    let fds = "";
    try { fds = readdirSync("/dev/fd").join(","); } catch {}
    appendFileSync("/private/tmp/claude-501/s/874380424747/scratchpad/poison.log", `pid ${process.pid} FIRST SPAWN FAIL after file ${file} (last ok ${lastOkFile}) err=${String(e)} fds=${fds}\n`);
  }
});
