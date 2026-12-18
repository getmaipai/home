import { describe, expect, test, beforeEach } from "bun:test";
import { resetDb } from "./reset-db";
import { createConversation, logTurn } from "@/lib/conversationHistory";
import { recallEpisodes } from "@/lib/episodes";
import { recall, remember } from "@/lib/memory";
import { buildProfileCard } from "@/lib/memoryProfile";
import { newPersonId } from "@/lib/id";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());

const SAFE = { flagged: false, categories: [], action: "allow" as const, notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() };

function person(name: string): PersonRow {
  const id = newPersonId();
  const now = new Date().toISOString();
  return db.insert(people).values({ id, displayName: name, role: "adult", avatarSeed: id, source: "hub", createdAt: now, updatedAt: now, hlc: `${Date.now()}:0:iso` }).returning().get()!;
}

function chat(actor: PersonRow, companionId: string | null, user: string, reply: string): string {
  const conv = createConversation(actor, { companionId });
  if (!conv.ok) throw new Error("setup failed");
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  logTurn(actor, "chat", user, { reply: { text: reply }, source: "model", safety: SAFE, conversation_id: conv.value.id, turn_id: turnId });
  return turnId;
}

function saveFrom(actor: PersonRow, turnId: string, text: string) {
  const r = remember(actor, { text, category: "preference", tier: "durable", scope: "person", person: actor.id, source: turnId, importance: 0.8, skip_dedupe: true });
  if (!r.ok) throw new Error(r.error);
}

describe("each companion keeps its own chat history and memories", () => {
  test("history: John with Kermit never recalls John with Piggy, nor Linda with Kermit", () => {
    const john = person("John");
    const linda = person("Linda");
    chat(john, "kermit", "my rainbow connection kazoo is blue", "Nice kazoo.");
    chat(john, "piggy", "my secret kazoo recipe uses mango", "Sounds tasty.");
    chat(linda, "kermit", "linda kazoo lesson on tuesday", "Fun.");
    const texts = (who: PersonRow, comp: string | null | undefined) =>
      recallEpisodes(who, "kazoo", undefined, { viewerCompanionId: comp, limit: 10 }).map((m) => m.episode.text);
    expect(texts(john, "kermit")).toEqual(["my rainbow connection kazoo is blue"]);
    expect(texts(john, "piggy")).toEqual(["my secret kazoo recipe uses mango"]);
    expect(texts(linda, "kermit")).toEqual(["linda kazoo lesson on tuesday"]);
    expect(texts(john, null)).toEqual([]);
    // The history search passes no companion and still sees all of the person's chats.
    expect(texts(john, undefined).length).toBe(2);
  });

  test("memories: a fact told to one companion is invisible to another companion, and to another person's same companion", () => {
    const john = person("John");
    const linda = person("Linda");
    saveFrom(john, chat(john, "kermit", "I keep a pet axolotl", "ok"), "John keeps a pet axolotl named Gil");
    saveFrom(linda, chat(linda, "kermit", "I keep a pet newt", "ok"), "Linda keeps a pet newt");
    const texts = (who: PersonRow, comp: string | null | undefined) =>
      recall(who, "pet", { selfOnly: true, viewerCompanionId: comp }).map((m) => m.record.text);
    expect(texts(john, "kermit")).toEqual(["John keeps a pet axolotl named Gil"]);
    expect(texts(john, "piggy")).toEqual([]);
    expect(texts(linda, "kermit")).toEqual(["Linda keeps a pet newt"]);
  });

  test("profile card: a pinned instruction given to one companion is not on another's card", () => {
    const john = person("John");
    const turn = chat(john, "kermit", "always answer in one line", "ok");
    const r = remember(john, { text: "Answer in one line.", category: "instruction", tier: "durable", scope: "person", person: john.id, source: turn, importance: 0.9, pinned: true, skip_dedupe: true });
    if (!r.ok) throw new Error(r.error);
    const lines = (c: string | null) => buildProfileCard(john, new Date(), { viewerCompanionId: c }).lines.map((l) => l.text);
    expect(lines("kermit").length).toBe(1);
    expect(lines("piggy")).toEqual([]);
  });
});

describe("the duplicate check is per companion too", () => {
  test("the same fact told to a second companion is saved for it, not folded into the first's", () => {
    const john = person("John");
    const t1 = chat(john, "kermit", "I keep a pet axolotl", "ok");
    const t2 = chat(john, "piggy", "I keep a pet axolotl", "ok");
    const t3 = chat(john, "kermit", "I keep a pet axolotl", "ok");
    const text = "John keeps a pet axolotl";
    const mk = (source: string) => remember(john, { text, category: "preference", tier: "durable", scope: "person", person: john.id, source, importance: 0.8 });
    const a = mk(t1);
    const b = mk(t2);
    const c = mk(t3);
    if (!a.ok || !b.ok || !c.ok) throw new Error("setup failed");
    expect(b.value.id).not.toBe(a.value.id);
    expect(c.value.id).toBe(a.value.id);
  });
});
