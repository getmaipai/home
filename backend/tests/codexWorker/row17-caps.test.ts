// Matrix row 17, the session caps for Codex: a Codex session past its time limit has its running turn stopped with a plain line and its adapter process
// ended; a Codex session left unused is released and stays idle. The caps are the shared watchdog's (lib/codingWatchdog.ts); this proves a Codex turn obeys them.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { sweepCodingSessionCaps } from "@/lib/codingTurns";
import { __resetWatchdogForTests } from "@/lib/codingWatchdog";
import { alive, codexRoutes } from "./fixture";

const HOUR = 3_600_000;
describe("Codex row 17: session caps", () => {
  const hung = codexRoutes(() => ({ name: "stop" })); // the recorded long turn: it ends when Home cancels it, as the real adapter does
  const quick = codexRoutes(() => ({ name: "start" }));
  beforeEach(() => { __resetWatchdogForTests(); });
  afterEach(() => { hung.close(); quick.close(); __resetWatchdogForTests(); });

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
