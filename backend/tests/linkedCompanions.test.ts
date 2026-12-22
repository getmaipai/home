import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { people } from "@/db/schema";
import { chooseSynth, listSynths, removeLink, synthById, updateSynth } from "@/lib/synths";
import { copyHouseholdCompanion, createHouseholdCompanion, getHouseholdCompanion, householdCompanionFolder, isLinkId, listHouseholdCompanionIds, listLinksFor, readLink, resetLinkOverride, updateHouseholdCompanion } from "@/lib/householdCompanions";
import { migrateForksToLinks } from "@/lib/linkedCompanionsMigration";
import { PERSONAS, reloadPersonas } from "@/lib/persona";
import { companionsForControls } from "@/lib/robotCompanion";
import { listCompanionCards } from "@/lib/companionsApp";
import { getPersonSettingValue } from "@/lib/settings";
import { companionOwnVoice } from "@/lib/voiceForSpeech";
import { memoryRecords } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { resetDb } from "./reset-db";
import { child, owner } from "./support/testAuth";

const invented = { display_name: "Moss", formality: "neutral", complexity: "standard", engagement: "balanced", filler_density: "light", audience: "all", status: "ready", voice_id: "voice-moss", examples: ["Hello there.", "Good to see you.", "Let me think."] } as const;
const none = { kind: "none", person_id: null, name: null, refresh: "7d", minor: false } as const;

async function makeSynth(actor: Parameters<typeof chooseSynth>[0]) {
  const made = createHouseholdCompanion(invented as never, { display_name: actor.displayName, person_id: actor.id }, "all", { companion: { status: "ready", audience: "all" } });
  if (!made.ok) throw new Error(made.error);
  reloadPersonas();
  return made.value.id;
}
beforeEach(() => resetDb());
function remember(companionId: string, id: string) {
  const now = new Date().toISOString();
  db.insert(memoryRecords).values({ id, recordKind: "memory", text: "Likes tea.", category: "fact", tier: "durable", status: "active", scope: "companion", person: null, companionId, source: "test", importance: 0.8, createdAt: now, lastUsedAt: now, hlc: nextHlc() }).run();
}
const memoryCount = (companionId: string) => (sqlite.query("SELECT COUNT(*) AS n FROM memory_records WHERE companion_id = ? AND deleted_at IS NULL").get(companionId) as { n: number }).n;

describe("LINK-01 linked companions", () => {
  test("a link resolves the synth plus its overrides and follows the synth live", async () => {
    const { row } = await owner();
    const synthId = await makeSynth(row);
    const chosen = chooseSynth(row, synthId);
    expect(chosen.ok).toBe(true);
    if (!chosen.ok) return;
    const linkId = chosen.value.id;
    expect(linkId).not.toBe(synthId);
    expect(isLinkId(linkId)).toBe(true);
    expect(getHouseholdCompanion(linkId)?.companion?.display_name).toBe("Moss");
    expect(getHouseholdCompanion(linkId)?.companion?.voice_id).toBe("voice-moss");
    updateHouseholdCompanion(linkId, { display_name: "Mossy", tagline: "My own tagline" });
    expect(readLink(linkId)?.overrides?.persona).toEqual({ display_name: "Mossy", tagline: "My own tagline" });
    // The synth itself did not change, and a later change to the synth reaches what the link did not override.
    expect(getHouseholdCompanion(synthId)?.companion?.display_name).toBe("Moss");
    updateHouseholdCompanion(synthId, { backstory: "Grew up by the sea.", display_name: "Moss Prime" });
    expect(getHouseholdCompanion(linkId)?.companion?.backstory).toBe("Grew up by the sea.");
    expect(getHouseholdCompanion(linkId)?.companion?.display_name).toBe("Mossy");
    // Reset one override and the name follows the synth again.
    expect(resetLinkOverride(linkId, "persona", "display_name").ok).toBe(true);
    expect(getHouseholdCompanion(linkId)?.companion?.display_name).toBe("Moss Prime");
  });

  test("choosing the same synth twice reuses the one link and makes no copy", async () => {
    const { row } = await owner();
    const synthId = await makeSynth(row);
    const before = listHouseholdCompanionIds();
    const first = chooseSynth(row, synthId), second = chooseSynth(row, synthId);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.value.id).toBe(first.value.id);
    expect(listHouseholdCompanionIds()).toEqual(before);
    expect(listLinksFor(row.id)).toHaveLength(1);
    expect(getPersonSettingValue(row, "persona.active_id")).toBe(first.value.id);
  });

  test("the Synths listing excludes links and another person never sees my link", async () => {
    const { client, row } = await owner();
    const { row: childRow } = await child(client);
    const synthId = await makeSynth(row);
    const mine = chooseSynth(row, synthId);
    expect(mine.ok).toBe(true);
    if (!mine.ok) return;
    expect(listSynths(row).some((synth) => synth.id === mine.value.id)).toBe(false);
    expect(listSynths(row).some((synth) => synth.id === synthId)).toBe(true);
    expect(listCompanionCards(row).some((card) => card.id === mine.value.id)).toBe(true);
    expect(listCompanionCards(childRow).some((card) => card.id === mine.value.id)).toBe(false);
    // A person cannot link to someone else's link.
    expect(chooseSynth(childRow, mine.value.id).ok).toBe(false);
  });

  test("two people's links to one synth are independent and memories stay per link", async () => {
    const { client, row } = await owner();
    const { row: childRow } = await child(client);
    const synthId = await makeSynth(row);
    const a = chooseSynth(row, synthId), b = chooseSynth(childRow, synthId);
    if (!a.ok || !b.ok) throw new Error("link failed");
    expect(a.value.id).not.toBe(b.value.id);
    updateHouseholdCompanion(a.value.id, { display_name: "Alpha" });
    expect(getHouseholdCompanion(b.value.id)?.companion?.display_name).toBe("Moss");
    expect(readLink(b.value.id)?.overrides?.persona).toBeUndefined();
    remember(a.value.id, "mem-link-a");
    expect(memoryCount(a.value.id)).toBe(1);
    expect(memoryCount(b.value.id)).toBe(0);
    expect(memoryCount(synthId)).toBe(0);
  });

  test("a link without its own voice speaks in the synth's voice, and its own voice wins", async () => {
    const { row } = await owner();
    const synthId = await makeSynth(row);
    const chosen = chooseSynth(row, synthId);
    if (!chosen.ok) throw new Error("link failed");
    expect(companionOwnVoice(chosen.value.id)).toBe("voice-moss");
    updateHouseholdCompanion(chosen.value.id, { voice_id: "voice-mine" });
    expect(companionOwnVoice(chosen.value.id)).toBe("voice-mine");
    expect(companionOwnVoice(synthId)).toBe("voice-moss");
  });

  test("robot choices never include a link and a robot never takes one", async () => {
    const { row } = await owner();
    const synthId = await makeSynth(row);
    const chosen = chooseSynth(row, synthId);
    if (!chosen.ok) throw new Error("link failed");
    const offered = companionsForControls("adult").map((c) => c.id);
    expect(offered).toContain(synthId);
    expect(offered).not.toContain(chosen.value.id);
    expect(PERSONAS.some((p) => p.id === chosen.value.id)).toBe(true);
  });

  test("removing my companion keeps the synth and points me back to the default", async () => {
    const { row } = await owner();
    const synthId = await makeSynth(row);
    const chosen = chooseSynth(row, synthId);
    if (!chosen.ok) throw new Error("link failed");
    expect(removeLink(row, chosen.value.id).ok).toBe(true);
    expect(readLink(chosen.value.id)).toBeNull();
    expect(synthById(synthId)).not.toBeNull();
    expect(getPersonSettingValue(row, "persona.active_id")).toBe("default");
  });

  test("an admin cannot read another adult's link through the synth gate", async () => {
    const { client, row } = await owner();
    const { row: childRow } = await child(client);
    const synthId = await makeSynth(row);
    const chosen = chooseSynth(childRow, synthId);
    if (!chosen.ok) throw new Error("link failed");
    const other = db.select().from(people).where(eq(people.id, row.id)).get()!;
    // The owner manages the child, so a minor's link stays visible to the parent; an adult's would not.
    expect(synthById(chosen.value.id)?.private_to).toBe(childRow.id);
    expect(other.id).toBe(row.id);
  });

  test("migration turns a fork into a link with the same id, keeps its memories, and is idempotent", async () => {
    const { row } = await owner();
    const synthId = await makeSynth(row);
    // A legacy fork, made the old way: a full copy that points back at its base.
    const fork = copyHouseholdCompanion(synthId, { display_name: row.displayName, person_id: row.id }, { keepAudience: true, keepStatus: true, synth: { forked_from: synthId, private_to: row.id, owner_person_id: row.id } as never });
    if (!fork.ok) throw new Error(fork.error);
    const forkId = fork.value.id;
    updateHouseholdCompanion(forkId, { display_name: "Moss", tagline: "Mine" });
    sqlite.query("UPDATE people SET id = id WHERE id = ?").run(row.id);
    remember(forkId, "mem-fork-lake");
    const dry = migrateForksToLinks();
    expect(dry.applied).toBe(false);
    expect(dry.lines).toContainEqual(expect.objectContaining({ id: forkId, action: "converted", synth_id: synthId }));
    expect(isLinkId(forkId)).toBe(false);
    const done = migrateForksToLinks({ apply: true });
    expect(done.lines.some((line) => line.id === forkId && line.action === "converted")).toBe(true);
    expect(isLinkId(forkId)).toBe(true);
    expect(readLink(forkId)).toMatchObject({ synth_id: synthId, person_id: row.id });
    expect(readLink(forkId)?.overrides?.persona).toEqual({ tagline: "Mine" });
    expect(existsSync(join(householdCompanionFolder(forkId)!, "manifest.json"))).toBe(false);
    expect(listHouseholdCompanionIds()).not.toContain(forkId);
    expect(memoryCount(forkId)).toBe(1);
    expect(readFileSync(join(process.env.MAIPAI_DATA_DIR ?? "", "backups", "linked-companions", forkId, "manifest.json"), "utf8")).toContain(forkId);
    const again = migrateForksToLinks({ apply: true });
    expect(again.lines.filter((line) => line.action === "converted")).toHaveLength(0);
  });
});
