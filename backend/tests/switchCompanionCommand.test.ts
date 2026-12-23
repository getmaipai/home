import { beforeEach, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";
import { PERSONAS, type Persona } from "@/lib/persona";
import { parseCompanionSwitch } from "@/lib/companionSwitchCommand";
import { matchCompanionName, setPersonDefaultCompanion, switchableCompanions, switchCompanionByName } from "@/lib/companionDefault";
import { getPersonSettingValue } from "@/lib/settings";
import { currentCompanionId } from "@/lib/companionsApp";

beforeEach(() => resetDb());

async function household(): Promise<{ owner: PersonRow; make: (name: string, role: string) => Promise<PersonRow> }> {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const make = async (displayName: string, role: string) => {
    const made = await client.post("/api/people", { displayName, role, ...(role === "adult" ? { secret: "0000" } : {}) });
    const { id } = (await made.json()) as { id: string };
    return db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
  };
  return { owner, make };
}

const active = (person: PersonRow) => getPersonSettingValue(person, "persona.active_id");

test("switch phrasings match", () => {
  for (const [text, name] of [["switch to Rivet", "Rivet"], ["talk to Tessa", "Tessa"], ["let me talk to Pal", "Pal"], ["change companion to Buddy", "Buddy"], ["Change the companion to nova.", "nova"], ["use Rivet instead", "Rivet"], ["Switch to Rivet, please", "Rivet"]] as const) {
    expect(parseCompanionSwitch(text)).toEqual({ name });
  }
});

test("sentences, questions and quoted text do not match", () => {
  for (const text of ["Rivet said hi", "I switched to Rivet yesterday", "can I switch to Rivet?", "can I talk to Iris?", "she said \"switch to Rivet\"", "notes:\nswitch to Rivet", "switch to Rivet and then tell me a joke", "use Rivet", "talk to"]) {
    expect(parseCompanionSwitch(text)).toBeNull();
  }
});

test("exact or unambiguous prefix, any case; ambiguous or empty is no match", () => {
  const list = [{ display_name: "Rivet" }, { display_name: "Riff" }, { display_name: "Tessa" }, { display_name: "Tess" }] as Persona[];
  expect(matchCompanionName(list, "rivet")?.display_name).toBe("Rivet");
  expect(matchCompanionName(list, "te")?.display_name).toBeUndefined();
  expect(matchCompanionName(list, "tess")?.display_name).toBe("Tess");
  expect(matchCompanionName(list, "riv")?.display_name).toBe("Rivet");
  expect(matchCompanionName(list, "ri")).toBeNull();
  expect(matchCompanionName(list, "")).toBeNull();
});

test("a match sets the person's default through the shared setter and names the new companion", async () => {
  const { owner } = await household();
  const out = switchCompanionByName(owner, "rivet");
  expect(out).toMatchObject({ handled: true, text: "Okay, you're talking with Rivet now." });
  const direct = setPersonDefaultCompanion(owner, PERSONAS.find((p) => p.id === "rivet")!);
  expect(direct.ok).toBe(true);
  expect(active(owner)).toBe(direct.ok ? direct.id : "");
  expect(currentCompanionId(owner)).not.toBe("default");
});

test("no match lists only this person's companions, at most five", async () => {
  const { owner } = await household();
  const out = switchCompanionByName(owner, "Zorp");
  expect(out.handled && out.text).toMatch(/^I don't have a companion called Zorp\. You can pick from: [^,]+(?:, [^,]+){0,4}\.$/);
  expect(out.handled && out.persona).toBeNull();
});

test("one person's switch never changes another person's default", async () => {
  const { owner, make } = await household();
  const other = await make("Pat", "adult");
  const before = active(other);
  switchCompanionByName(owner, "Tessa");
  expect(active(other)).toEqual(before);
});

test("a child never reaches a companion above their band; a guest never switches", async () => {
  const { owner, make } = await household();
  const child = await make("Kid", "child");
  const guest = await make("Visitor", "guest");
  const adultOnly = { ...PERSONAS.find((p) => p.id === "rivet")!, id: "zz-adult-only", display_name: "Zed", audience: "adult", floor: "adult" } as Persona;
  (PERSONAS as Persona[]).push(adultOnly);
  try {
    expect(switchableCompanions(owner).some((p) => p.id === "zz-adult-only")).toBe(true);
    expect(switchableCompanions(child).some((p) => p.id === "zz-adult-only")).toBe(false);
    const refused = switchCompanionByName(child, "Zed");
    expect(refused.handled && refused.text).toContain("I don't have a companion called Zed.");
    expect(refused.handled && refused.text).not.toContain("Zed, ");
    expect(active(child)).not.toBe("zz-adult-only");
    expect(switchableCompanions(guest)).toEqual([]);
    expect(switchCompanionByName(guest, "Rivet")).toEqual({ handled: false });
  } finally {
    (PERSONAS as Persona[]).splice(PERSONAS.indexOf(adultOnly), 1);
  }
});
