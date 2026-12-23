// HOME-03: the hand-off routes for a house grant on a free-form task.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createErrand, type ErrandRow } from "@/lib/errands/errand";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

describe("the grant routes", () => {
  test("an adult hands off a grant, sees it on the task page, takes it back; a bad body is refused", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const errand = (await createErrand(sage.id, "Movie night: start the scene")) as ErrandRow;
    expect((await client.post(`/api/errands/${errand.id}/house-grants`, { scenes: [] })).status).toBe(400);
    const made = await client.post(`/api/errands/${errand.id}/house-grants`, { scenes: ["Movie night"] });
    expect(made.status).toBe(201);
    const grant = (await made.json()) as { id: string; scope: string[] };
    expect(grant.scope).toEqual(["Movie night"]);
    const detail = (await (await client.get(`/api/errands/${errand.id}`)).json()) as { house_grants: { id: string; state: string }[] };
    expect(detail.house_grants[0]).toMatchObject({ id: grant.id, state: "live" });
    expect((await client.post(`/api/errands/house-grants/${grant.id}/revoke`, {})).status).toBe(200);
    expect(((await (await client.get(`/api/errands/${errand.id}`)).json()) as { house_grants: { state: string }[] }).house_grants[0]!.state).toBe("revoked");
  });
});
