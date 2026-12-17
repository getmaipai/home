// PERCEPT-WIRED: `look_camera` rides on gate `lookCameraAllowed`, which reads the household's camera list and the speaker's band. These tests
// cover both sides of that seam: the gate itself, and the offer set a turn gets once the gate is true.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { addCamera, listCameras, lookCameraAllowed } from "@/lib/perception/cameraSource";
import { resolveTurnBudgetBase } from "@/lib/turnMachine/budget";
import { budgetWithTurnToolGates } from "@/lib/turnMachine/toolGates";
import type { PersonRow } from "@/types";

const MODEL_ID = "qwen3-8b-instruct-q4-k-m";

beforeEach(() => { resetDb(); });

async function household() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const person = async (name: string, role: string) => {
    const id = ((await (await client.post("/api/people", { displayName: name, role, secret: "adultpin1" })).json()) as { id: string }).id;
    return db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
  };
  return { owner: db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow, adult: await person("Marlow", "adult"), child: await person("Nova", "child") };
}

test("the gate is false for a child and with no camera added", async () => {
  const { owner, adult, child } = await household();
  expect(listCameras()).toEqual([]);
  expect(lookCameraAllowed(adult, "adult")).toBe(false);
  expect(addCamera(owner, "camera.hallway").ok).toBe(true);
  expect(lookCameraAllowed(child, "adult")).toBe(false);
});

test("the gate is true for an adult once a camera was added", async () => {
  const { owner } = await household();
  expect(addCamera(owner, "camera.hallway").ok).toBe(true);
  expect(lookCameraAllowed(owner, "adult")).toBe(true);
});

test("with the gate true a turn offers look_camera", async () => {
  const { owner, adult } = await household();
  expect(addCamera(owner, "camera.hallway").ok).toBe(true);
  const offered = (await budgetWithTurnToolGates({ actor: adult, band: "adult", surface: "chat", surfaceClass: "written", spoken: false, bare: false, temporary: false, ephemeral: false, budget: resolveTurnBudgetBase(MODEL_ID, "adult") } as never)).budget.tools_offered;
  expect(offered).toContain("look_camera");
});