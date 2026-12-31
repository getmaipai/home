import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { listPackageIds } from "@/lib/plugins";
import { createSynth, chooseSynth, getSynth, isCompanionFork, listSynths, maySeeSynth, shareFork } from "@/lib/synths";
import { list } from "@/lib/memory";
import { __setTalentLifeCompleterForTests } from "@/lib/talent/life";
import { setValue } from "@/lib/settings";
import { createHouseholdCompanion, householdCompanionFolder, migrateOwnerJsonAll } from "@/lib/householdCompanions";
import { resetDb } from "./reset-db";
import { child, owner, teen } from "./support/testAuth";

const invented = {
  display_name: "Moss",
  formality: "neutral",
  complexity: "standard",
  engagement: "balanced",
  filler_density: "light",
  audience: "all",
} as const;
const none = { kind: "none", person_id: null, name: null, refresh: "7d", minor: false } as const;
const basedOnMember = (personId: string) => ({ kind: "household_member", person_id: personId, name: null, refresh: "7d", minor: false } as const);

beforeEach(() => {
  resetDb();
  __setTalentLifeCompleterForTests(async () => ({ ok: true, text: JSON.stringify({ born_year: 1985, hometown: "Cedar Bay", occupation: "a baker", events: [{ date: "2018", text: "Moved to a bright apartment." }, { date: "2020", text: "Joined a weekend walking group." }, { date: "2022", text: "Learned to bake sourdough." }], memories: [{ date: "2021", text: "I remember the first loaf cooling on the windowsill." }, { date: "2022", text: "I still smile when I think about that rainy picnic." }] }) }));
});

describe("TALENT-01 synth store", () => {
  test("creates an invented synth for the owner and lists a bundled companion as a synth", async () => {
    const { row } = await owner();
    const result = await createSynth(row, { persona: invented, based_on: none, life: { enabled: true, seed: "" } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.synth).toMatchObject({ based_on: { kind: "none" }, life: { enabled: true, seed: "" }, owner_person_id: row.id, private_to: null, forked_from: null });
    const bundledId = listPackageIds().find((id) => listSynths(row).some((synth) => synth.id === id));
    expect(bundledId).toBeDefined();
    expect(listSynths(row).some((synth) => synth.id === result.value.id)).toBe(true);
    const beats = list(row, { scope: "companion", companionId: result.value.id });
    expect(beats.filter((beat) => beat.category === "identity")).toHaveLength(3);
    expect(beats.filter((beat) => beat.category === "event")).toHaveLength(5);
    expect(beats.every((beat) => beat.scope === "companion" && beat.companion_id === result.value.id && beat.child_disclosure === "child_ok")).toBe(true);
  });

  test("a child or teen cannot create a synth based on a person", async () => {
    const { client: ownerClient } = await owner();
    const teenClient = await teen(ownerClient);
    const childResult = await child(ownerClient);
    const teenRow = db.select().from(people).where(eq(people.role, "teen")).get()!;
    expect(teenClient).toBeDefined();
    const { row: childRow } = childResult;
    expect(await createSynth(teenRow, { persona: invented, based_on: basedOnMember(teenRow.id), life: { enabled: true, seed: "" } })).toMatchObject({ ok: false, error: "Only an adult can base a synth on a real person. Make an invented one instead." });
    expect(await createSynth(childRow, { persona: invented, based_on: basedOnMember(childRow.id), life: { enabled: true, seed: "" } })).toMatchObject({ ok: false, error: "Only an adult can base a synth on a real person. Make an invented one instead." });
  });

  test("a household member can refuse synths based on them", async () => {
    const { client: ownerClient } = await owner();
    const { row: childRow } = await child(ownerClient);
    const ownerRow = db.select().from(people).where(eq(people.role, "owner")).get()!;
    setValue(ownerRow, `person:${childRow.id}`, "synths.of_me", false);
    const result = await createSynth(ownerRow, { persona: invented, based_on: basedOnMember(childRow.id), life: { enabled: true, seed: "" } });
    expect(result).toMatchObject({ ok: false, error: `${childRow.displayName} has turned off synths of them.` });
  });

  test("a real-person synth defaults to adult audience", async () => {
    const { row } = await owner();
    const result = await createSynth(row, { persona: { ...invented, audience: undefined }, based_on: { kind: "real_person", person_id: null, name: "A public figure", refresh: "7d", minor: false }, life: { enabled: true, seed: "" } });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.companion?.audience).toBe("adult");
  });

  test("only adults can create real-person synths and household bases must exist", async () => {
    const { client: ownerClient, row: ownerRow } = await owner();
    const teenClient = await teen(ownerClient);
    const teenRow = db.select().from(people).where(eq(people.role, "teen")).get()!;
    const realPerson = { kind: "real_person", person_id: null, name: "A public figure", refresh: "7d", minor: false } as const;
    const denied = await createSynth(teenRow, { persona: invented, based_on: realPerson, life: { enabled: true, seed: "" } });
    expect(denied).toMatchObject({ ok: false, status: 403, error: "Only an adult can base a synth on a real person." });
    const beforeAdultCreate = listSynths(ownerRow).filter((synth) => synth.based_on.kind === "real_person" && synth.based_on.name === "A public figure").length;
    const allowed = await createSynth(ownerRow, { persona: invented, based_on: realPerson, life: { enabled: false, seed: "" } });
    expect(allowed.ok).toBe(true);
    const unknown = await createSynth(ownerRow, { persona: invented, based_on: basedOnMember("person-missing"), life: { enabled: false, seed: "" } });
    expect(unknown).toMatchObject({ ok: false, status: 400, error: "Pick a person from the household." });
    expect(listSynths(ownerRow).filter((synth) => synth.based_on.kind === "real_person" && synth.based_on.name === "A public figure")).toHaveLength(beforeAdultCreate + 1);
    expect(teenClient).toBeDefined();
  });

  test("a companion link is private to its maker and can be seen by a parent managing a child", async () => {
    const { client: ownerClient, row: ownerRow } = await owner();
    const { row: childRow } = await child(ownerClient);
    const base = await createSynth(ownerRow, { persona: invented, based_on: none, life: { enabled: true, seed: "" } });
    expect(base.ok).toBe(true);
    if (!base.ok) return;
    const fork = chooseSynth(childRow, base.value.id);
    expect(fork.ok).toBe(true);
    if (!fork.ok) return;
    expect(fork.value.synth).toMatchObject({ forked_from: base.value.id, private_to: childRow.id, owner_person_id: childRow.id });
    expect(isCompanionFork(fork.value.id)).toBe(true);
    expect(isCompanionFork(base.value.id)).toBe(false);
    expect(maySeeSynth(ownerRow, fork.value.synth!)).toBe(true);
    expect(getSynth(ownerRow, fork.value.id)).toBe(fork.value.synth);
    await teen(ownerClient);
    const teenRow = db.select().from(people).where(eq(people.role, "teen")).get()!;
    expect(listSynths(teenRow).some((synth) => synth.id === fork.value.id)).toBe(false);
    expect(getSynth(teenRow, fork.value.id)).toBeNull();
    const shared = shareFork(ownerRow, fork.value.id);
    // LINK-01: a companion is a link to the synth, so it cannot be shared; the synth is already shared.
    expect(shared).toMatchObject({ ok: false, status: 400 });
  });

  test("migrates owner.json into the manifest and removes the old file", async () => {
    // The migration sweeps every companion folder, and the data folder is shared by the files of one test process: start from none.
    rmSync(join(process.env.MAIPAI_DATA_DIR!, "companions"), { recursive: true, force: true });
    const { row } = await owner();
    const made = createHouseholdCompanion(invented, { display_name: row.displayName, person_id: row.id });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const dir = householdCompanionFolder(made.value.id)!;
    const manifestPath = join(dir, "manifest.json"), ownerPath = join(dir, "owner.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    delete manifest.synth;
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    writeFileSync(ownerPath, `${JSON.stringify({ person_id: row.id })}\n`);
    expect(migrateOwnerJsonAll()).toBe(1);
    expect(existsSync(ownerPath)).toBe(false);
    expect(JSON.parse(readFileSync(manifestPath, "utf8")).synth.owner_person_id).toBe(row.id);
  });
});
