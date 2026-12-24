import { beforeEach, describe, expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { companionsRoutes } from "@/routes/companions";
import { createHouseholdCompanion, createLink } from "@/lib/householdCompanions";
import { loadManifestOnly } from "@/lib/plugins";
import { __reloadPersonasForTests } from "@/lib/persona";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono();
app.route("/api/companions", companionsRoutes);
const now = new Date().toISOString();
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).run();
  const token = `session-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
const call = (method: string, path: string, token: string) => app.request(`http://localhost/api/companions/${path}`, { method, headers: { cookie: `session=${token}`, "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }) });

describe("editing a companion that is a link to a synth", () => {
  let owner: string, member: string, synthId: string, linkId: string, memberLinkId: string;
  beforeEach(() => {
    resetDb();
    owner = addPerson("person-owner1", "owner");
    member = addPerson("person-member1", "member");
    const loaded = loadManifestOnly("rivet"); if (!loaded.ok || !loaded.value.companion) throw new Error("rivet fixture is unavailable");
    const made = createHouseholdCompanion({ ...loaded.value.companion, display_name: "Root fox" }, { display_name: "Author", person_id: "person-owner1" });
    if (!made.ok) throw new Error(made.error);
    synthId = made.value.id;
    const a = createLink("person-owner1", synthId), b = createLink("person-member1", synthId);
    if (!a.ok) throw new Error(a.error); if (!b.ok) throw new Error(b.error);
    linkId = a.value.id; memberLinkId = b.value.id;
    __reloadPersonasForTests();
  });

  test("the edit read names the synth a link is based on and whether this person may change it", async () => {
    const mine = await (await call("GET", `${linkId}/edit`, owner)).json() as { link?: { synth_id: string; can_edit_synth: boolean } };
    expect(mine.link).toEqual({ synth_id: synthId, can_edit_synth: true });
    const theirs = await (await call("GET", `${memberLinkId}/edit`, member)).json() as { link?: { synth_id: string; can_edit_synth: boolean } };
    expect(theirs.link).toEqual({ synth_id: synthId, can_edit_synth: false });
    const direct = await (await call("GET", `${synthId}/edit`, owner)).json() as { link?: unknown };
    expect(direct.link).toBeUndefined();
  });

  test("a synth-only change through the link id is still refused with 403, for everyone", async () => {
    for (const path of ["pack-job", "appearance", "audience", "status"]) {
      expect((await call("POST", `${linkId}/${path}`, owner)).status).toBe(403);
      expect((await call("PUT", `${memberLinkId}/${path}`, member)).status).toBe(403);
    }
  });
});
