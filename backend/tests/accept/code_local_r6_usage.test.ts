// R6: usage for the local coder shows what is true (turns, working time, tokens, context) and never a cost, price, quota or percent of a plan.
import { createHash } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { codingSessions, people, sessions } from "@/db/schema";
import { recordUsage } from "@/lib/codingAccounts";
import { __resetCodingWindowCacheForTests } from "@/lib/codingContext";
import { __resetLocalContextForTests } from "@/lib/codingLocalContext";
import { turnFinished } from "@/lib/codingTurns";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import type { StackClient } from "@/lib/stack/client";
import { TestClient } from "../client";
import { isPiRound, localRig, said, scriptedSandbox, usageLine, type Round } from "./codeLocalRig";

let rig: Awaited<ReturnType<typeof localRig>> | undefined;
afterEach(() => { __setStackClientForTests(null); __resetCodingWindowCacheForTests(); __resetLocalContextForTests(); rig?.restore(); rig = undefined; });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MONEY = /cost|price|usd|dollar|quota|limit|percent|plan|credit|balance|bill/i;
type LocalUsage = { turns: number; working_seconds: number; input_tokens: number; output_tokens: number; context_used_tokens: number | null; context_window_tokens: number | null };
const viewOf = async (r: NonNullable<typeof rig>, id: string) => (await r.client.get(`/api/code/sessions/${id}`).then((x) => x.json())) as { local_usage: LocalUsage | null };
const summary = async (r: NonNullable<typeof rig>) => (await (await r.client.get("/api/code/accounts/usage")).json()) as { totals: { cost_usd: number | null }; local: { turns: number; working_seconds: number; input_tokens: number; output_tokens: number; sessions: { session_id: string; turns: number }[] } };
const stackWindow = (n: number) => { __resetCodingWindowCacheForTests(); __setStackClientForTests({ roles: async () => ({ roles: [{ id: "coding", label: "Coding assistant", context_length: n, model: null, state: { state: "ready" } }] }) } as unknown as StackClient); };
/** Each Pi round takes about 80 ms, so the working time is real and the pause between turns is not part of it. */
const slowRig = async (play: (round: Round, n: number) => string[]) => {
  const inner = scriptedSandbox(play);
  const sandbox = { ...inner.sandbox, exec: (i: Parameters<typeof inner.sandbox.exec>[0]) => (async function* () { if (isPiRound(i)) await sleep(80); yield* inner.sandbox.exec(i); })() };
  return localRig(play, { sandbox });
};
const keysOf = (v: unknown): string[] => (v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...keysOf(x)]) : []);

describe("R6 local usage", () => {
  test("two turns count as two, tokens add up, and working time leaves out the pause between turns", async () => {
    stackWindow(32768);
    rig = await slowRig((_r, n) => [usageLine(1000 * n, 50), said("ok")]);
    const id = await rig.create("ask");
    await turnFinished((await rig.say(id, "one")).body.turn_id!);
    await sleep(400);
    await turnFinished((await rig.say(id, "two")).body.turn_id!);
    const u = (await viewOf(rig, id)).local_usage!;
    expect(u.turns).toBe(2);
    expect(u.input_tokens).toBe(3000); expect(u.output_tokens).toBe(100);
    expect(u.working_seconds).toBeGreaterThan(0.12); expect(u.working_seconds).toBeLessThan(0.4);
    expect(u.context_used_tokens).toBe(2050); expect(u.context_window_tokens).toBe(32768);
    const s = await summary(rig);
    expect(s.local).toMatchObject({ turns: 2, input_tokens: 3000, output_tokens: 100 });
    expect(s.local.sessions.map((x) => x.session_id)).toEqual([id]);
    expect(s.local.working_seconds).toBeCloseTo(u.working_seconds, 3);
  });

  test("a turn with no token report still counts, with its time", async () => {
    rig = await slowRig(() => [said("ok")]);
    const id = await rig.create("ask");
    await turnFinished((await rig.say(id, "go")).body.turn_id!);
    const u = (await viewOf(rig, id)).local_usage!;
    expect(u.turns).toBe(1); expect(u.working_seconds).toBeGreaterThan(0.05); expect(u.input_tokens).toBe(0);
  });

  test("no cost, price, quota or percent field for the local coder, in the session view or in the usage summary", async () => {
    rig = await slowRig(() => [usageLine(500, 20), said("ok")]);
    const id = await rig.create("ask");
    await turnFinished((await rig.say(id, "go")).body.turn_id!);
    // Even a cost that something reported for the local coder is never shown.
    expect(recordUsage(rig.owner, { sessionId: id, worker: "local", agent: "local", model: "coder", inputTokens: 10, outputTokens: 1, costUsd: 1.5 })).toMatchObject({ ok: true });
    const u = (await viewOf(rig, id)).local_usage!;
    expect(keysOf(u).filter((k) => MONEY.test(k))).toEqual([]);
    const s = await summary(rig);
    expect(keysOf(s.local).filter((k) => MONEY.test(k))).toEqual([]);
    expect(s.totals.cost_usd).toBeNull();
  });

  test("a session another worker runs has no local usage", async () => {
    rig = await slowRig(() => [said("ok")]);
    const id = await rig.create("ask");
    expect((await viewOf(rig, id)).local_usage).not.toBeNull();
    db.update(codingSessions).set({ worker: "codex" }).where(eq(codingSessions.id, id)).run();
    expect((await viewOf(rig, id)).local_usage).toBeNull();
  });

  test("another adult cannot read it, and a child or a teen is refused", async () => {
    rig = await slowRig(() => [usageLine(10, 1), said("ok")]);
    const id = await rig.create("ask");
    await turnFinished((await rig.say(id, "go")).body.turn_id!);
    const at = new Date().toISOString();
    for (const role of ["adult", "child", "teen"] as const) {
      const pid = newPersonId(); db.insert(people).values({ id: pid, displayName: `Other ${role}`, role, avatarSeed: pid, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run(); invalidateSessionCacheForPerson(pid);
      const token = `${role}-token`; db.insert(sessions).values({ id: `${role}-session`, personId: pid, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: at }).run();
      const other = new TestClient(); other.setCookieForTests(token);
      const view = await other.get(`/api/code/sessions/${id}`);
      expect(role === "adult" ? [404] : [403, 404]).toContain(view.status);
      expect(JSON.stringify(await view.json())).not.toContain("local_usage\":{");
      const sum = await other.get("/api/code/accounts/usage");
      if (role === "adult") { expect(sum.status).toBe(200); expect(((await sum.json()) as { local: { turns: number } }).local.turns).toBe(0); }
      else expect(sum.status).toBe(403);
    }
  });
});
