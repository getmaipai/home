// Suite slots: a counting limit for full test runs (bun test over a whole root, shardTests, full gates). At most N runs of one class hold a
// slot; the rest wait. Separate from the one dev checkout (lease.ts): a slot only caps load, it does not exclude other dev work.
//   lease.sh run --slots suite:2 [--what "text"] [--wait 30m] -- <command...>
// A slot is a file under <state>/slots/<class>/. A holder whose process is gone is reclaimed on the next attempt.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { alive, ensureDirs, parseDuration, stateDir } from "./lib";

type Slot = { id: string; pid: number; what: string; session: string; since: number };
const classDir = (c: string) => join(stateDir(), "slots", c);

export function parseSlots(spec: string): { cls: string; n: number } | null {
  const m = /^([a-z][a-z0-9_-]*):(\d+)$/i.exec(spec);
  return m && Number(m[2]) >= 1 ? { cls: m[1]!, n: Number(m[2]) } : null;
}
function locked<T>(cls: string, fn: () => T): T {
  const lock = join(classDir(cls), ".lock"); ensureDirs(classDir(cls));
  for (let i = 0; ; i++) {
    try { mkdirSync(lock); break; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) rmSync(lock, { recursive: true }); } catch { /* raced */ }
      if (i > 400) throw new Error("slot lock stuck");
      Bun.sleepSync(25);
    }
  }
  try { return fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}
const read = (cls: string): Slot[] => { try { return readdirSync(classDir(cls)).filter((f) => f.endsWith(".json")).flatMap((f) => { try { return [JSON.parse(readFileSync(join(classDir(cls), f), "utf-8")) as Slot]; } catch { return []; } }); } catch { return []; } };

/** One attempt: reclaims dead holders, then takes a slot if fewer than n are held. Returns null on success, else the holders. */
export function tryTake(cls: string, n: number, me: Slot): Slot[] | null {
  return locked(cls, () => {
    for (const s of read(cls)) if (!alive(s.pid)) rmSync(join(classDir(cls), `${s.id}.json`), { force: true });
    const held = read(cls);
    if (held.length >= n) return held;
    const f = join(classDir(cls), `${me.id}.json`); writeFileSync(`${f}.tmp`, JSON.stringify(me)); renameSync(`${f}.tmp`, f);
    return null;
  });
}
export const giveBack = (cls: string, id: string): void => { rmSync(join(classDir(cls), `${id}.json`), { force: true }); };

/** Waits for a slot (bounded), runs the command, returns the slot. Returns the command's exit code, or 75 when the wait ran out. */
export async function runInSlot(opts: string[], cmd: string[]): Promise<number> {
  const get = (k: string) => { const i = opts.indexOf(k); return i >= 0 ? opts[i + 1] : undefined; };
  const spec = parseSlots(get("--slots") ?? "");
  if (!spec) { console.error("lease.sh run --slots: use CLASS:COUNT, for example suite:2."); return 2; }
  const me: Slot = { id: `${Date.now().toString(36)}-${process.pid}-${Math.floor(Math.random() * 1e4)}`, pid: process.pid, what: (get("--what") ?? cmd.join(" ")).slice(0, 120), session: process.env.MAIPAI_SESSION ?? process.env.CLAUDE_SESSION_ID ?? "unknown", since: Date.now() / 1000 };
  const deadline = Date.now() + parseDuration(get("--wait") ?? "30m") * 1000;
  let last = "";
  for (;;) {
    const held = tryTake(spec.cls, spec.n, me);
    if (!held) break;
    const msg = `Waiting for a test slot (${held.length} of ${spec.n} in use by ${held.map((h) => `${h.session}: ${h.what}`).join("; ")})`;
    if (msg !== last) { console.error(msg); last = msg; }
    if (Date.now() > deadline) { console.error("Gave up waiting for a test slot. Nothing was started. Try again later, or check `ls ~/.local/state/maipai/jobs/slots/" + spec.cls + "`."); return 75; }
    await Bun.sleep(Number(process.env.MAIPAI_LEASE_POLL_MS) || 2000);
  }
  const onSig = () => { giveBack(spec.cls, me.id); process.exit(130); };
  process.on("SIGINT", onSig); process.on("SIGTERM", onSig);
  try {
    const child = Bun.spawn(cmd, { stdio: ["inherit", "inherit", "inherit"], env: { ...process.env, MAIPAI_SUITE_SLOT: me.id } });
    return await child.exited;
  } finally { giveBack(spec.cls, me.id); }
}
