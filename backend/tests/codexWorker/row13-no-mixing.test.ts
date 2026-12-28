// Matrix row 13: two people use Codex at once and nothing crosses: one adapter process per person and session with that person's config home, and limits,
// choices and sessions are answered only to their owner.
import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { __resetCodexForTests, __resetCodexOffersForTests, codexChoiceOf, codexHomeFor, codexLimitsFor, setCodexChoice } from "@/lib/codingAcpCodex";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { createCodingSession } from "@/lib/codingSessions";
import { __setCodexOfferSourceForTests, codingCodexRoutes } from "@/routes/codingCodex";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import type { PersonRow } from "@/types";
import { input, owner, person, startRig } from "../codingRig";
import { codexRig, replayLaunch } from "./fixture";

const app = new OpenAPIHono(); app.route("/api/code/workers/codex", codingCodexRoutes); app.route("/api/code/sessions", codingSessionsRoutes);
let n = 0;
function as(who: PersonRow) {
  const token = `mix-token-${++n}`;
  db.insert(sessions).values({ id: `mix-auth-${n}`, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: "2026-12-22T12:00:00.000Z" } as never).run();
  return (path: string, init: RequestInit = {}) => app.request(`http://localhost${path}`, { ...init, headers: { cookie: `session=${token}`, "content-type": "application/json" } });
}

describe("Codex row 13: two people never mix", () => {
  beforeEach(() => { startRig(); __resetCodexForTests(); __resetCodexOffersForTests(); setOutsideCredentialCheck(() => true); __setCodexOfferSourceForTests({ launch: () => replayLaunch("probe"), cwd: mkdtempSync(join(tmpdir(), "codex-offer-")) }); });
  test("two turns at once run in two processes, each with its own person's config home", async () => {
    const a = codexRig("start", { personOf: () => "per-aaaa" }); const b = codexRig("start", { personOf: () => "per-bbbb" });
    await Promise.all([a.turn("make out.txt", undefined, "csess-mixaaa"), b.turn("make out.txt", undefined, "csess-mixbbb")]);
    expect(a.pid()).not.toBe(b.pid());
    expect(a.startedWith()!.codex_home).toBe(codexHomeFor("per-aaaa")); expect(b.startedWith()!.codex_home).toBe(codexHomeFor("per-bbbb"));
    expect(a.sent().filter((m) => m.method === "session/new").length).toBe(1); // one session per process
  }, 30_000);
  test("limits read for one person are not another's", async () => {
    const a = codexRig("start", { personOf: () => "per-aaaa" }); await a.turn("make out.txt");
    expect(codexLimitsFor("per-aaaa")).not.toBeNull(); expect(codexLimitsFor("per-bbbb")).toBeNull();
  }, 30_000);
  test("every Codex and session route answers another person's session id as not found, and a choice never crosses", async () => {
    const one = owner(); const two = person("adult");
    const mine = createCodingSession(one, input({ worker: "codex" }) as never);
    setCodexChoice(one.id, mine.id, { effort: "high" });
    expect(codexChoiceOf(two.id, mine.id)).toEqual({});
    const other = as(two);
    expect((await other(`/api/code/workers/codex/sessions/${mine.id}/choice`)).status).toBe(404);
    expect((await other(`/api/code/workers/codex/sessions/${mine.id}/choice`, { method: "PUT", body: JSON.stringify({ effort: "low" }) })).status).toBe(404);
    for (const path of ["", "/events", "/messages", "/allowances"]) expect([403, 404]).toContain((await other(`/api/code/sessions/${mine.id}${path}`)).status);
    expect([403, 404]).toContain((await other(`/api/code/sessions/${mine.id}/messages`, { method: "POST", body: JSON.stringify({ text: "hi" }) })).status);
    expect([403, 404]).toContain((await other(`/api/code/sessions/${mine.id}/stop`, { method: "POST" })).status);
    expect(codexChoiceOf(one.id, mine.id)).toEqual({ effort: "high" });
    expect((await as(one)(`/api/code/workers/codex/sessions/${mine.id}/choice`)).status).toBe(200);
  }, 30_000);
  test("after a restart each session loads only its owner's adapter session", async () => {
    const store = new Map<string, string>();
    const deps = (personId: string) => ({ personOf: () => personId, store: { get: (p: string, s: string) => store.get(`${p}/${s}`) ?? null, set: (p: string, s: string, id: string) => { store.set(`${p}/${s}`, id); } } });
    await codexRig("start", deps("per-aaaa")).turn("make out.txt", undefined, "csess-mixaaa");
    expect([...store.keys()]).toEqual(["per-aaaa/csess-mixaaa"]);
    const b = codexRig("start", deps("per-bbbb")); await b.turn("make out.txt", undefined, "csess-mixaaa"); // the same session id asked for by someone else finds nothing to load
    expect(b.sent().some((m) => m.method === "session/load")).toBe(false);
  }, 30_000);
});
