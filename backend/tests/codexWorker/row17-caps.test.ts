// Matrix row 17, the session caps for Codex: a Codex session past its time limit has its running turn stopped with a plain line and its adapter process
// ended; a Codex session left unused is released and stays idle. The caps are the shared watchdog's (lib/codingWatchdog.ts); this proves a Codex turn obeys them.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { sweepCodingSessionCaps } from "@/lib/codingTurns";
import { __resetWatchdogForTests, __setWatchClockForTests, type WatchClock } from "@/lib/codingWatchdog";
import { alive, codexRoutes } from "./fixture";

const HOUR = 3_600_000;
/** A clock that only moves when the test says so: the watchdog's timers wait on it, the recorded adapter runs in real time. */
function handClock(): WatchClock & { advance(ms: number): void } {
  let t = Date.now(); let seq = 0; const list = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t, setTimer: (fn, ms) => { const id = ++seq; list.set(id, { at: t + ms, fn }); return id; }, clearTimer: (h) => { list.delete(h as number); },
    advance(ms) { t += ms; for (const [id, v] of [...list.entries()].sort((a, b) => a[1].at - b[1].at)) if (v.at <= t && list.delete(id)) v.fn(); },
  };
}
describe("Codex row 17: session caps", () => {
  const hung = codexRoutes(() => ({ name: "stop" })); // the recorded long turn: it ends when Home cancels it, as the real adapter does
  const quick = codexRoutes(() => ({ name: "start" }));
  const asking = codexRoutes(() => ({ name: "permission" }));
  beforeEach(() => { __resetWatchdogForTests(); });
  afterEach(() => { hung.close(); quick.close(); asking.close(); __resetWatchdogForTests(); });

  test("an ask from Codex that nobody answers is not a hung turn, runs out to a no with a plain notice, and the turn carries on to its end", async () => {
    const clock = handClock(); __setWatchClockForTests(clock);
    asking.open();
    const id = await asking.start();
    await asking.send(id, "call home_ping");
    const held = await asking.until(id, (v) => v.requests.length > 0);
    expect(held.session.state).toBe("needs_you");
    clock.advance(10 * 60_000); // far past the quiet limit: waiting for the person is not silence
    await new Promise((r) => setTimeout(r, 300));
    expect((await asking.view(id)).requests.length).toBe(1);
    clock.advance(25 * 60_000); // past the ask limit (30 minutes)
    const end = await asking.until(id, (v) => asking.settled(v) && v.requests.length === 0);
    expect(end.session.state).toBe("idle");
    const said = JSON.stringify((await asking.json(`/api/code/sessions/${id}/messages`)).body);
    expect(said).toContain("No answer came in time");
    // Codex was told no: the answer Home sent to the adapter's ask is not an allow.
    const answer = asking.sent().find((m) => m.id !== undefined && m.result?.outcome);
    expect(JSON.stringify(answer?.result?.outcome ?? {})).not.toMatch(/allow/);
    for (const pid of asking.pids()) { for (let i = 0; i < 60 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50)); expect(alive(pid)).toBe(false); }
  }, 60_000);

  test("past the time limit the running Codex turn is stopped with the plain line and the adapter process is gone", async () => {
    hung.open();
    const id = await hung.start();
    expect((await hung.send(id, "sleep 60")).status).toBeLessThan(300);
    for (let i = 0; i < 100 && !hung.sent().some((m) => m.method === "session/prompt"); i++) await new Promise((r) => setTimeout(r, 100));
    expect(hung.sent().some((m) => m.method === "session/prompt")).toBe(true);
    const pid = hung.pids()[0]!;
    expect(alive(pid)).toBe(true);
    expect(await sweepCodingSessionCaps(Date.now() + HOUR)).toBe(0); // inside the default limit: nothing is stopped
    expect(await sweepCodingSessionCaps(Date.now() + 9 * HOUR)).toBe(1);
    await hung.until(id, hung.settled);
    expect(hung.sent().some((m) => m.method === "session/cancel")).toBe(true);
    expect(JSON.stringify((await hung.json(`/api/code/sessions/${id}/messages`)).body)).toContain("session_max_time");
    for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
    expect(alive(pid)).toBe(false);
    expect(codingFailureLine("session_max_time")).toMatch(/time limit.*Retry/);
    expect(await sweepCodingSessionCaps(Date.now() + 10 * HOUR)).toBe(0); // released: nothing to stop twice
  }, 60_000);

  test("a Codex session left unused is released by the idle limit and stays idle", async () => {
    quick.open();
    const id = await quick.start();
    await quick.send(id, "say ok");
    const done = await quick.until(id, (v) => quick.settled(v) && quick.sent().some((m) => m.method === "session/prompt"));
    expect(done.session.state).toBe("idle");
    expect(await sweepCodingSessionCaps(Date.now() + 5 * 60_000)).toBe(0);
    expect(await sweepCodingSessionCaps(Date.now() + 31 * 60_000)).toBe(1);
    expect((await quick.view(id)).session.state).toBe("idle");
    expect(codingFailureLine("session_idle_stop")).toMatch(/unused.*Retry/);
  }, 60_000);
});
