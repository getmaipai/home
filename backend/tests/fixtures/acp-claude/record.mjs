// Records one real adapter run for the fixtures: `node record.mjs <out.ndjson> <adapter program> [args]`. It sits between Home's ACP client and the
// adapter, copies every line both ways, and writes each to the file as {d: "c" (client) | "a" (adapter), m: message}. The working folder is written as {{CWD}}
// and the home folder as {{HOME}}, so a recording names no person and no real path. Used only by the bench check, never by the gate.
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
const [, , out, cmd, ...args] = process.argv;
const cwd = process.cwd(); const real = (() => { try { return realpathSync(cwd); } catch { return cwd; } })(); const home = homedir();
const scrub = (line) => line.split(real).join("{{CWD}}").split(cwd).join("{{CWD}}").split(home).join("{{HOME}}");
writeFileSync(`${out}.pid`, `${process.pid}\n`);
const child = spawn(cmd, args, { cwd, env: process.env, stdio: ["pipe", "pipe", "inherit"] });
appendFileSync(`${out}.pid`, `${child.pid}\n`);
const log = (d, line) => { try { appendFileSync(out, `${JSON.stringify({ d, m: JSON.parse(scrub(line)) })}\n`); } catch { /* not JSON: not part of the protocol */ } };
createInterface({ input: process.stdin }).on("line", (line) => { log("c", line); child.stdin.write(`${line}\n`); }).on("close", () => child.stdin.end());
createInterface({ input: child.stdout }).on("line", (line) => { log("a", line); process.stdout.write(`${line}\n`); });
child.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGTERM", () => child.kill("SIGTERM"));
