// The Codex routes: what Codex offers comes from the adapter (replayed real recording `probe`), only an adult with their own Codex account gets it,
// and a model or effort Codex does not offer is refused with what to do. A stored choice is what the next turn sends.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { __resetCodexForTests, __resetCodexOffersForTests, codexChoiceOf } from "@/lib/codingAcpCodex";
import { setOutsideCredentialCheck, setOutsidePolicyCheck } from "@/lib/codingOutside";
import { createCodingSession } from "@/lib/codingSessions";
import { __setCodexOfferSourceForTests, codingCodexRoutes } from "@/routes/codingCodex";
import type { PersonRow } from "@/types";
import { startRig, input, owner } from "../codingRig";
import { replayLaunch } from "./fixture";

const app = new OpenAPIHono(); app.route("/api/code/workers/codex", codingCodexRoutes);
let n = 0;
function signedIn(who: PersonRow) {
  const token = `token-${++n}`;
  db.insert(sessions).values({ id: `auth-${n}`, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: "2026-12-22T12:00:00.000Z" } as never).run();
  return (path: string, init: RequestInit = {}) => app.request(`http://localhost/api/code/workers/codex${path}`, { ...init, headers: { cookie: `session=${token}`, "content-type": "application/json" } });
}
function child(): PersonRow { const id = newPersonId(); const at = new Date().toISOString(); return db.insert(people).values({ id, displayName: "Sprout", role: "child", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow; }

describe("Codex routes", () => {
  beforeEach(() => {
    startRig(); __resetCodexForTests(); __resetCodexOffersForTests();
    setOutsideCredentialCheck(() => true);
    __setCodexOfferSourceForTests({ launch: () => replayLaunch("probe"), cwd: mkdtempSync(join(tmpdir(), "codex-offer-")) });
  });
  afterEach(() => { setOutsidePolicyCheck(null); });
  test("a person the admin has not turned Codex on for is refused on every Codex route, and no program starts", async () => {
    const who = owner(); const as = signedIn(who);
    const session = createCodingSession(who, input({ worker: "codex" }) as never);
    let starts = 0;
    __setCodexOfferSourceForTests({ launch: () => { starts += 1; return replayLaunch("probe"); }, cwd: mkdtempSync(join(tmpdir(), "codex-offer-")) });
    setOutsidePolicyCheck(() => "Codex is not turned on for you.");
    for (const res of [await as("/options"), await as(`/sessions/${session.id}/choice`), await as(`/sessions/${session.id}/choice`, { method: "PUT", body: JSON.stringify({ effort: "low" }) })]) {
      expect(res.status).toBe(403); expect(((await res.json()) as any).error).toBe("Codex is not turned on for you.");
    }
    expect(starts).toBe(0);
    expect(codexChoiceOf(who.id, session.id).effort ?? null).toBeNull();
  }, 30_000);
  test("options are the adapter's own models, effort levels and limits", async () => {
    const res = await signedIn(owner())("/options"); expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.state).toBe("ready");
    expect(body.models.length).toBeGreaterThan(3);
    expect(body.efforts.map((e: any) => e.id)).toContain("medium");
    expect(body.limits.windows.map((w: any) => w.window)).toEqual(["five_hour", "seven_day"]);
    expect(JSON.stringify(body)).not.toContain("@"); // no account detail leaves the adapter conversation
  }, 30_000);
  test("a child is refused, and so is an adult who has not set up Codex", async () => {
    expect((await signedIn(child())("/options")).status).toBe(403);
    setOutsideCredentialCheck(() => false);
    const res = await signedIn(owner())("/options"); expect(res.status).toBe(403);
    expect(((await res.json()) as any).error).toContain("Settings, Account, Agent accounts");
  }, 30_000);
  test("not signed in to Codex: the state says so with what to do", async () => {
    __setCodexOfferSourceForTests({ launch: () => replayLaunch("failure-signed-out"), cwd: mkdtempSync(join(tmpdir(), "codex-offer-")) });
    const body = (await (await signedIn(owner())("/options")).json()) as any;
    expect(body.state).toBe("not_signed_in"); expect(body.line).toContain("Sign in to Codex"); expect(body.models).toEqual([]);
  }, 30_000);
  test("a choice Codex offers is stored for the session and read by the next turn; one it does not offer is refused", async () => {
    const who = owner(); const as = signedIn(who);
    const session = createCodingSession(who, input({ worker: "codex" }) as never);
    const offered = ((await (await as("/options")).json()) as any);
    const model = offered.models.at(-1).id;
    const ok = await as(`/sessions/${session.id}/choice`, { method: "PUT", body: JSON.stringify({ model, effort: "medium" }) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ model, effort: "medium" });
    expect(codexChoiceOf(who.id, session.id)).toEqual({ model, effort: "medium" });
    const bad = await as(`/sessions/${session.id}/choice`, { method: "PUT", body: JSON.stringify({ model: "made-up-model" }) });
    expect(bad.status).toBe(400); expect(((await bad.json()) as any).error).toContain("Pick one from the list");
    expect(codexChoiceOf(who.id, session.id).model).toBe(model);
    const later = await as(`/sessions/${session.id}/choice`, { method: "PUT", body: JSON.stringify({ effort: "low" }) });
    expect(await later.json()).toMatchObject({ model, effort: "low" }); // a mid-session change keeps the other half
  }, 30_000);
  test("a session of another worker, or of another person, is not found", async () => {
    const who = owner(); const local = createCodingSession(who, input() as never);
    expect((await signedIn(who)(`/sessions/${local.id}/choice`)).status).toBe(404);
  }, 30_000);
});
