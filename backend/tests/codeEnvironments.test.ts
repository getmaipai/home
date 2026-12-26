// CODE-UX-02 (N1): GET /api/code/sessions/environments, the coding environments a person may start a session in. The default is always present and each names the computer it runs on.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createCodingSession, DEFAULT_CODING_ENVIRONMENT_ID, listCodingEnvironments } from "@/lib/codingSessions";
import { getHubComputerLabel, setHubName } from "@/lib/hubIdentity";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "./client";
import { startRig, input } from "./codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: PersonRow;
beforeEach(async () => {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
});
afterEach(() => rig.restore());

const base = "/api/code/sessions";
type Environments = { environments: { id: string; name: string; computer: string }[]; default_id: string };
const get = async (): Promise<Environments> => (await (await client.get(`${base}/environments`)).json()) as Environments;

describe("GET /api/code/sessions/environments", () => {
  test("the default environment is always there, with the computer it runs on", async () => {
    const reply = await get();
    expect(reply.default_id).toBe(DEFAULT_CODING_ENVIRONMENT_ID);
    expect(reply.environments.map((e) => e.id)).toContain(DEFAULT_CODING_ENVIRONMENT_ID);
    expect(reply.environments[0]!.computer).toBe(getHubComputerLabel());
  });
  test("it is a list, so a paired computer's environments can join later", () => {
    expect(Array.isArray(listCodingEnvironments())).toBe(true);
    expect(listCodingEnvironments().every((e) => typeof e.computer === "string" && e.computer.length > 0)).toBe(true);
  });
  test("the hub's own name is what the environment says it runs on", () => {
    setHubName("Studio");
    expect(listCodingEnvironments()[0]!.computer).toBe("Studio");
  });
  test("a chosen environment id goes into the new session", async () => {
    const made = createCodingSession(actor, input({ environment_id: DEFAULT_CODING_ENVIRONMENT_ID }));
    expect(made.environment_id).toBe(DEFAULT_CODING_ENVIRONMENT_ID);
  });
  test("Coding off gives the household's copy", async () => {
    setHouseholdSettingValue("coding.enabled", false);
    expect((await client.get(`${base}/environments`)).status).toBe(403);
  });
  test("signed out is refused", async () => {
    expect((await new TestClient().get(`${base}/environments`)).status).toBe(401);
  });
});