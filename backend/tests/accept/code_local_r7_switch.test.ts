// R7: switching the level and the approval mode mid-session, what the Stack offers, and display names only.
import { createHash } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { turnFinished } from "@/lib/codingTurns";
import { __resetCodingWindowCacheForTests } from "@/lib/codingContext";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import type { StackClient } from "@/lib/stack/client";
import { TestClient } from "../client";
import { localRig, said } from "./codeLocalRig";

let rig: Awaited<ReturnType<typeof localRig>> | undefined;
afterEach(() => { __setStackClientForTests(null); __resetCodingWindowCacheForTests(); rig?.restore(); rig = undefined; });
const put = (r: NonNullable<typeof rig>, id: string, what: "tier" | "mode", body: object) => r.client.put(`/api/code/sessions/${id}/${what}`, body);

describe("R7 switching mid-session", () => {
  test("a new approval mode applies from the next message, and the level stays what the Stack offers", async () => {
    rig = await localRig(() => [said("ok")]);
    const id = await rig.create("ask");
    await turnFinished((await rig.say(id, "first")).body.turn_id!);
    expect(rig.rounds[0]!.env.MAIPAI_CODING_TIER).toBe("standard");
    expect(JSON.parse(rig.rounds[0]!.env.MAIPAI_APPROVAL!).mode).toBe("ask");
    expect((await put(rig, id, "tier", { tier: "standard" })).status).toBe(200);
    expect((await put(rig, id, "mode", { mode: "auto_edit", confirm: "allow" })).status).toBe(200);
    expect(rig.rounds).toHaveLength(1);
    await turnFinished((await rig.say(id, "second")).body.turn_id!);
    expect(rig.rounds[1]!.env.MAIPAI_CODING_TIER).toBe("standard");
    expect(JSON.parse(rig.rounds[1]!.env.MAIPAI_APPROVAL!).mode).toBe("auto_edit");
    expect((await put(rig, id, "mode", { mode: "plan" })).status).toBe(200);
    await turnFinished((await rig.say(id, "third")).body.turn_id!);
    expect(JSON.parse(rig.rounds[2]!.env.MAIPAI_APPROVAL!).mode).toBe("plan");
  });

  test("the tier list holds only what the Stack offers, and a tier it does not offer cannot be set", async () => {
    // Coding is one engine at the Standard level for everyone (tiers.ts, 2026-12-08), even with Boost and Max slots stored as recommended.
    rig = await localRig(() => [said("ok")]);
    const listed = await rig.client.get("/api/code/sessions/tiers").then((r) => r.json()) as { tiers: string[] };
    expect(listed.tiers).toEqual(["standard"]);
    const id = await rig.create("ask");
    for (const tier of ["boost", "max"]) {
      const refused = await put(rig, id, "tier", { tier });
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { error: string }).error).toMatch(/cannot use that level/i);
    }
    expect((await rig.view(id)).session.tier).toBe("standard");
    await turnFinished((await rig.say(id, "go")).body.turn_id!);
    expect(rig.rounds[0]!.env.MAIPAI_CODING_TIER).toBe("standard");
  });

  test("the model name is the worker's display name, never a raw model id", async () => {
    rig = await localRig(() => [said("ok")]);
    const id = await rig.create("ask");
    const stackWith = (role: object) => ({ roles: async () => ({ roles: [{ id: "coding", context_length: 32768, ...role }] }) }) as unknown as StackClient;
    const rawId = "part-q4-k-m-9f3a";
    __setStackClientForTests(stackWith({ label: "Coding assistant", model: { id: rawId } }));
    const read = async () => (await rig!.client.get(`/api/code/sessions/${id}/context`).then((r) => r.json())) as { model_name: string | null };
    expect((await read()).model_name).toBe("Coding assistant");
    __resetCodingWindowCacheForTests(); __setStackClientForTests(stackWith({ label: "Coding assistant", model: null, choice: { model: rawId } }));
    expect((await read()).model_name).toBe("Coding assistant");
    __resetCodingWindowCacheForTests(); __setStackClientForTests(stackWith({ label: "Coding assistant", model: { id: rawId }, models: [{ id: rawId, name: "Coder Large" }] }));
    expect((await read()).model_name).toBe("Coder Large");
  });

  test("a child or a teen cannot switch another person's session", async () => {
    rig = await localRig(() => [said("ok")]);
    const id = await rig.create("ask");
    const at = new Date().toISOString();
    for (const role of ["child", "teen"] as const) {
      const pid = newPersonId(); db.insert(people).values({ id: pid, displayName: role === "child" ? "Marlow" : "Nova", role, avatarSeed: pid, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run(); invalidateSessionCacheForPerson(pid);
      const token = `${role}-token`; db.insert(sessions).values({ id: `${role}-session`, personId: pid, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: at }).run();
      const minor = new TestClient(); minor.setCookieForTests(token);
      expect([403, 404]).toContain((await minor.put(`/api/code/sessions/${id}/tier`, { tier: "boost" })).status);
      expect([403, 404]).toContain((await minor.put(`/api/code/sessions/${id}/mode`, { mode: "plan" })).status);
    }
    const after = (await rig.view(id)).session;
    expect(after.tier).toBe("standard"); expect(after.mode).toBe("ask");
  });
});
