// MEM-DIGEST T5 ("the assistant knows your recent chats"): a new durable
// chat carries the person's own recent chat titles as one dated, labelled
// block, so the assistant knows what they talked about yesterday without a
// tool call (rule 1) and in the volatile block, as an `episode` item
// (rule 4). Never for a child, a teen or an unknown speaker, never on a
// spoken turn (rule 0). Fakes only: the scripted engine, the bench's own
// disposable database, persona names throughout.
import { describe, expect, test, beforeEach } from "bun:test";
import { resetDb } from "../reset-db";
import { sqlite } from "@/db";
import { createConversation } from "@/lib/conversationHistory";
import { createDevice } from "@/lib/devices";
import type { PersonRow } from "@/types";
import { addBenchTeen, createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { embedMemoryRecordSafely, remember } from "@/lib/memory";
import { recentChatsBlock } from "@/lib/recentChats";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import type { TurnState } from "@/lib/turnMachine/contract";
import { withTurnDefaults } from "./turnStateDefaults";
import { useDefaultScriptedStack } from "../stackFixture";

let people: BenchPeople;

beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  useDefaultScriptedStack();
});

const SIGNAL = new AbortController().signal;
const DAY_MS = 86_400_000;
const HEADER = "Recent chats with Sage (titles only; bring one up only if asked):";

/** An ISO stamp exactly `daysAgo` days back; the block prints its date part. */
const dayIso = (daysAgo: number): string => new Date(Date.now() - daysAgo * DAY_MS).toISOString();

interface ChatSpec {
  title?: string | null;
  updatedAt?: string;
  status?: "open" | "closed" | "deleted";
  mode?: "chat" | "research" | "temporary";
  companionId?: string | null;
  deviceId?: string | null;
  surface?: "chat" | "robot";
}

/** One call per person per test, the last entry being the chat answered in
 * that test. createConversation() closes that person's other open chat on
 * every call, so all the rows are created first and their shape (title,
 * status, mode, companion, device, date) is written afterwards. */
function chats(person: PersonRow, specs: ChatSpec[]): string[] {
  const ids = specs.map(() => {
    const made = createConversation(person, { surface: "chat" });
    if (!made.ok) throw new Error(`chat setup failed: ${made.error}`);
    return made.value.id;
  });
  specs.forEach((spec, index) => {
    sqlite.query("UPDATE conversations SET title = ?, title_source = 'model', status = ?, mode = ?, companion_id = ?, device_id = ?, updated_at = ?, surface = ? WHERE id = ?").run(
      spec.title ?? null,
      spec.status ?? "open",
      spec.mode ?? "chat",
      spec.companionId ?? null,
      spec.deviceId ?? null,
      spec.updatedAt ?? dayIso(1),
      spec.surface ?? "chat",
      ids[index]!,
    );
  });
  return ids;
}

const last = (ids: string[]): string => ids[ids.length - 1]!;

function stateFor(actor: PersonRow, conversationId: string, over: Partial<TurnState> = {}): TurnState {
  return withTurnDefaults({ actor, surface: "chat", conversationId, ...over } as TurnState);
}

const blockOf = (person: PersonRow, excludeConversationId: string, companionId: string | null = null): string | null =>
  recentChatsBlock(person, { now: new Date(), excludeConversationId, companionId });

describe("recentChatsBlock: the person's own recent chat titles", () => {
  test("one open titled chat of their own is the whole block, dated and labelled", () => {
    const yesterday = dayIso(1);
    const [earlier, current] = chats(people.owner, [{ title: "Kitchen renovation budget", updatedAt: yesterday }, {}]);
    expect(blockOf(people.owner, current!)).toBe(`${HEADER}\n(${yesterday.slice(0, 10)}) Kitchen renovation budget`);
    expect(earlier).toBeDefined();
  });

  test("nothing of their own shows: another person's chat, a deleted, temporary, companion or robot chat and the chat being answered are all left out", () => {
    const robot = createDevice("robot", "Nova", people.owner.id);
    const ids = chats(people.owner, [
      { title: "Deleted shopping list", status: "deleted" },
      { title: "Temporary side note", mode: "temporary" },
      { title: "With the companion", companionId: "companion-marlow" },
      { title: "Robot corner report", deviceId: robot.id },
      { title: "The chat being answered now" },
    ]);
    chats(people.child, [{ title: "Bramble's guitar practice" }]);
    expect(blockOf(people.owner, last(ids))).toBeNull();
  });

  test("a chat with no title says nothing, and the block holds at most six lines, newest first", () => {
    expect(blockOf(people.owner, last(chats(people.owner, [{}])))).toBeNull();
    const many = Array.from({ length: 8 }, (_, i) => ({ title: `Garden note ${i + 1}`, updatedAt: dayIso(i + 1) }));
    const ids = chats(people.owner, [...many, {}]);
    const block = blockOf(people.owner, last(ids)) ?? "";
    const lines = block.split("\n");
    expect(lines.length).toBe(7);
    expect(lines[1]).toBe(`(${dayIso(1).slice(0, 10)}) Garden note 1`);
    expect(block).toContain("Garden note 6");
    expect(block).not.toContain("Garden note 7");
  });

  test("a title carrying a credential is left out, and prompt markup in a title is sanitized", () => {
    const ids = chats(people.owner, [
      { title: "sk-abcdefghijklmnopqrstuvwxyz key", updatedAt: dayIso(1) },
      { title: "Trip plans {Italy}", updatedAt: dayIso(2) },
      { title: "A very long greenhouse plan that keeps going well past the sixty character cut", updatedAt: dayIso(3) },
      {},
    ]);
    const block = blockOf(people.owner, last(ids)) ?? "";
    expect(block).not.toContain("sk-");
    expect(block).toContain("Trip plans");
    expect(block).not.toContain("{");
    const longLine = block.split("\n").find((line) => line.includes("greenhouse")) ?? "";
    // The date stamp is 12 characters plus a space; the title itself stops at 60.
    expect(longLine.length).toBeLessThanOrEqual(73);
    expect(longLine).toContain("(20");
  });
});

describe("recentChatsBlock: real chats (memory-r2 D3)", () => {
  test("a closed chat that carries the person's persona is listed, dated by its newest turn", () => {
    const first = createDirect("Garden plans");
    const second = createConversation(people.owner, { surface: "chat" });
    if (!second.ok) throw new Error("setup failed");
    const row = sqlite.query("SELECT status, companion_id FROM conversations WHERE id = ?").get(first) as { status: string; companion_id: string | null };
    expect(row.status).toBe("closed");
    expect(row.companion_id).toBeTruthy();
    sqlite.query("UPDATE conversations SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), first);
    sqlite.query("INSERT INTO conversation_turns (id, person_id, conversation_id, surface, user_text, reply_text, source, safety_action, created_at, hlc) VALUES ('turn-d3', ?, ?, 'chat', 'hi', 'hello', 'model', 'allow', ?, 'h')").run(people.owner.id, first, dayIso(5));
    expect(blockOf(people.owner, second.value.id, row.companion_id)).toBe(`${HEADER}\n(${dayIso(5).slice(0, 10)}) Garden plans`);
  });

  test("an archived chat and a chat marked private or untrusted are left out", () => {
    const a = createDirect("Archived plan");
    const b = createDirect("Private plan");
    const c = createDirect("Untrusted plan");
    const current = createConversation(people.owner, { surface: "chat" });
    if (!current.ok) throw new Error("setup failed");
    sqlite.query("UPDATE conversations SET archived = 1 WHERE id = ?").run(a);
    sqlite.query("UPDATE conversations SET private = 1 WHERE id = ?").run(b);
    sqlite.query("UPDATE conversations SET untrusted = 1 WHERE id = ?").run(c);
    expect(blockOf(people.owner, current.value.id)).toBeNull();
  });
});

function createDirect(title: string): string {
  const made = createConversation(people.owner, { surface: "chat" });
  if (!made.ok) throw new Error(`chat setup failed: ${made.error}`);
  sqlite.query("UPDATE conversations SET title = ?, title_source = 'model' WHERE id = ?").run(title, made.value.id);
  return made.value.id;
}

describe("recentChatsBlock: titles not decided yet (memory-r4 C1)", () => {
  test("a chat whose title is still the cut-off first question is left out", () => {
    const ids = chats(people.owner, [{ title: "Garden plans", updatedAt: dayIso(2) }, { title: "Which steakhouse should I take my", updatedAt: dayIso(1) }, {}]);
    sqlite.query("UPDATE conversations SET title_source = NULL WHERE id = ?").run(ids[1]!);
    expect(blockOf(people.owner, last(ids))).toBe(`${HEADER}\n(${dayIso(2).slice(0, 10)}) Garden plans`);
    sqlite.query("UPDATE conversations SET title_source = ? WHERE id = ?").run("provisional", ids[1]!);
    expect(blockOf(people.owner, last(ids))).toBe(`${HEADER}\n(${dayIso(2).slice(0, 10)}) Garden plans`);
  });
});

describe("contextNode: T5, recent chats ride the volatile block", () => {
  test("an adult's new durable written chat carries yesterday's title with its date", async () => {
    const yesterday = dayIso(1);
    const [, current] = chats(people.owner, [{ title: "Kitchen renovation budget", updatedAt: yesterday }, {}]);
    const { output } = await contextNode(stateFor(people.owner, current!), { utterance: "hello again" }, SIGNAL);
    const item = output.items.find((i) => i.id === "recent-chats");
    expect(item?.source).toBe("episode");
    expect(item?.disclosure).toBe("adult_only");
    expect(item?.text).toContain(HEADER);
    expect(item?.text).toContain(`(${yesterday.slice(0, 10)}) Kitchen renovation budget`);
  });

  test("a child, a teen, an unknown speaker, a spoken turn and a robot turn get none of it", async () => {
    const teen = addBenchTeen(people);
    const [ownerEarlier, ownerChat, robotChat] = chats(people.owner, [
      { title: "Kitchen renovation budget" },
      {},
      { title: "Robot corner report", surface: "robot" },
    ]);
    const [, childChat] = chats(people.child, [{ title: "Bramble's guitar practice" }, {}]);
    const [, teenChat] = chats(teen, [{ title: "Clover's exam revision" }, {}]);
    expect(ownerEarlier).toBeDefined();

    const adult = await contextNode(stateFor(people.owner, ownerChat!), { utterance: "hello again" }, SIGNAL);
    expect(adult.output.items.some((i) => i.id === "recent-chats")).toBe(true);

    const child = await contextNode(stateFor(people.child, childChat!), { utterance: "hello" }, SIGNAL);
    expect(child.output.items.some((i) => i.id === "recent-chats")).toBe(false);
    expect(child.output.items.some((i) => i.text.includes("guitar practice"))).toBe(false);

    const teenTurn = await contextNode(stateFor(teen, teenChat!), { utterance: "hello" }, SIGNAL);
    expect(teenTurn.output.items.some((i) => i.id === "recent-chats")).toBe(false);

    const spoken = await contextNode(stateFor(people.owner, ownerChat!, { spoken: true }), { utterance: "hello again" }, SIGNAL);
    expect(spoken.output.items.some((i) => i.id === "recent-chats")).toBe(false);

    // A robot turn with no speaker evidence: an unknown speaker, and spoken.
    const unknownSpeaker = await contextNode(
      withTurnDefaults({ actor: people.owner, surface: "robot", conversationId: robotChat!, speakerEvidence: null } as TurnState),
      { utterance: "hello" },
      SIGNAL,
    );
    expect(unknownSpeaker.output.items.some((i) => i.id === "recent-chats")).toBe(false);

    // The same adult, identified, on the robot: still none, the surface is spoken.
    const robotTurn = await contextNode(
      withTurnDefaults({
        actor: people.owner,
        surface: "robot",
        conversationId: robotChat!,
        speakerEvidence: { person: people.owner.id, basis: "voice", level: "confirmed" },
      } as TurnState),
      { utterance: "hello" },
      SIGNAL,
    );
    expect(robotTurn.output.items.some((i) => i.id === "recent-chats")).toBe(false);
  });

  test("a fact already on the profile card is never injected again as a recalled memory", async () => {
    const text = "Sage keeps the spare house key in the lockbox by the garage";
    const seeded = remember(people.owner, { text, category: "identity", tier: "durable", scope: "person", person: people.owner.id, source: "test", importance: 0.9 });
    if (!seeded.ok) throw new Error("setup failed");
    await embedMemoryRecordSafely(seeded.value.id, text);
    const ids = chats(people.owner, [{}]);
    const { output } = await contextNode(stateFor(people.owner, last(ids)), { utterance: "where is the spare house key in the lockbox" }, SIGNAL);
    expect(output.items.some((i) => i.id === `profile-${seeded.value.id}`)).toBe(true);
    expect(output.items.some((i) => i.id === `memory-${seeded.value.id}`)).toBe(false);
    expect(output.items.filter((i) => i.text === text).length).toBe(1);
  });
});
