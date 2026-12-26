// Discretion topic proposals and household removals (docs/design/companion/discretion-design.md). Companion-owned: nothing here names a bot or a robot.
import { db } from "@/db";
import { discretionTopicEntries } from "@/db/schema";
import { eq } from "drizzle-orm";
import { loadTopics } from "./topics";
import type { Topic } from "./topics";

export interface Proposer {
  personId: string;
  role: "adult" | "teen" | "child";
  admin: boolean;
}

export interface ProposalInput {
  name: string;
  description: string;
  examples: string[];
  scope: "person" | "household";
}

const PROPOSAL_SOURCES = ["told", "witnessed", "inferred", "screen", "overheard"];

/** The crisis words that keep a shipped topic removable-checked off the removal path. */
const CRISIS_WORDS = ["self-harm", "suicide", "injury", "crisis", "abuse"];

function slugOf(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "topic";
}

function parseEntry(row: typeof discretionTopicEntries.$inferSelect): Record<string, unknown> {
  try {
    const parsed = JSON.parse(row.topicJson);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toTopic(payload: Record<string, unknown>): Topic {
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : []);
  return {
    id: typeof payload.id === "string" ? payload.id : "topic",
    name: typeof payload.name === "string" ? payload.name : "Topic",
    description: typeof payload.description === "string" ? payload.description : "",
    examples: list(payload.examples),
    near_misses: list(payload.near_misses),
    default: payload.default === "judge" || payload.default === "never_keep" ? payload.default : "discretion",
    applies_to: list(payload.applies_to),
    sources: list(payload.sources),
    origin: typeof payload.origin === "string" ? payload.origin : "proposed",
  };
}

/** Inserts one proposal. Personal scope is approved at once; household scope waits for an admin. Returns the entry id. */
export function proposeTopic(proposer: Proposer, topic: ProposalInput): string {
  const id = `dte-${crypto.randomUUID()}`;
  const isPersonal = topic.scope === "person";
  const payload: Record<string, unknown> = {
    id: slugOf(topic.name),
    name: topic.name,
    description: topic.description,
    examples: topic.examples,
    near_misses: [],
    default: "discretion",
    applies_to: ["subject"],
    sources: PROPOSAL_SOURCES,
    origin: "proposed",
  };
  db.insert(discretionTopicEntries)
    .values({
      id,
      topicJson: JSON.stringify(payload),
      scope: topic.scope,
      personId: isPersonal ? proposer.personId : null,
      status: isPersonal ? "approved" : "pending",
      proposedBy: proposer.personId,
      decidedBy: isPersonal ? proposer.personId : null,
      createdAt: new Date().toISOString(),
      decidedAt: isPersonal ? new Date().toISOString() : null,
    })
    .run();
  return id;
}

/** An admin approves a pending household proposal. An admin may approve their own. False when the actor is not an admin or the entry is gone. */
export function approveTopic(admin: { personId: string; admin: boolean }, id: string): boolean {
  if (!admin.admin) return false;
  const row = db.select().from(discretionTopicEntries).where(eq(discretionTopicEntries.id, id)).get();
  if (!row) return false;
  const payload = parseEntry(row);
  payload.origin = "admin";
  const decidedAt = new Date().toISOString();
  db.update(discretionTopicEntries)
    .set({ status: "approved", decidedBy: admin.personId, decidedAt, topicJson: JSON.stringify(payload) })
    .where(eq(discretionTopicEntries.id, id))
    .run();
  return true;
}

/** The same shape as approveTopic, ending in status rejected. */
export function rejectTopic(admin: { personId: string; admin: boolean }, id: string): boolean {
  if (!admin.admin) return false;
  const row = db.select().from(discretionTopicEntries).where(eq(discretionTopicEntries.id, id)).get();
  if (!row) return false;
  const decidedAt = new Date().toISOString();
  db.update(discretionTopicEntries)
    .set({ status: "rejected", decidedBy: admin.personId, decidedAt })
    .where(eq(discretionTopicEntries.id, id))
    .run();
  return true;
}

/** Approved household entries, newest first. Removal rows are not topics and stay out. */
export function activeHouseholdTopics(): Topic[] {
  const rows = db
    .select()
    .from(discretionTopicEntries)
    .where(eq(discretionTopicEntries.scope, "household"))
    .all()
    .filter((row) => row.status === "approved");
  const topics: Topic[] = [];
  for (const row of rows) {
    const payload = parseEntry(row);
    if (typeof payload.removes === "string") continue;
    topics.push(toTopic(payload));
  }
  return topics;
}

/** Approved person-scope entries of one person. */
export function personalTopics(personId: string): Topic[] {
  return db
    .select()
    .from(discretionTopicEntries)
    .where(eq(discretionTopicEntries.personId, personId))
    .all()
    .filter((row) => row.status === "approved" && row.scope === "person")
    .map((row) => toTopic(parseEntry(row)));
}

/** What the gate reads for one person: shipped topics plus the household and personal additions, less any household removal. */
export function topicsFor(personId: string, opts?: { listenerBand?: "child" | "teen" | "adult" }): Topic[] {
  const household = activeHouseholdTopics();
  const own = personalTopics(personId);
  const extra = [...household, ...own];
  const band = opts?.listenerBand;
  // A removal is an adult-only decision: a child or a teen keeps every shipped topic.
  const rows = db.select().from(discretionTopicEntries).where(eq(discretionTopicEntries.scope, "household")).all();
  const removedIds = new Set(
    rows
      .filter((row) => row.status === "approved")
      .map((row) => parseEntry(row).removes)
      .filter((value): value is string => typeof value === "string"),
  );
  if (band === "child" || band === "teen") return loadTopics(extra);
  return loadTopics(extra).filter((topic) => !removedIds.has(topic.id));
}

/** Takes a shipped topic out of the household list without editing the shipped file. */
export function removeShippedTopic(actor: Proposer, topicId: string): { ok: true } | { ok: false; reason: string } {
  if (!actor.admin) return { ok: false, reason: "Only an admin may remove a shipped topic." };
  if (actor.role !== "adult") return { ok: false, reason: "A shipped topic may be removed only by an adult." };
  // The shipped list first, then anything the household already approved, so a proposed topic can be taken out too.
  const approved = db.select().from(discretionTopicEntries).where(eq(discretionTopicEntries.status, "approved")).all();
  const candidates: Topic[] = [
    ...loadTopics(),
    ...approved.map((row) => toTopic(parseEntry(row))).filter((topic) => typeof topic.id === "string" && topic.id.length > 0),
  ];
  const shipped = candidates.find((topic) => topic.id === topicId);
  if (!shipped) return { ok: false, reason: `No topic has the id ${topicId}. Check the id and try again.` };
  if (shipped.default !== "discretion" && shipped.default !== "judge") {
    return { ok: false, reason: `The topic ${topicId} is on the never-kept list, so it stays.` };
  }
  if (shipped.applies_to.includes("minor")) {
    return { ok: false, reason: `The topic ${topicId} covers minors, so it stays for everyone.` };
  }
  if (CRISIS_WORDS.some((word) => shipped.id.toLowerCase().includes(word))) {
    return { ok: false, reason: `The topic ${topicId} is part of crisis handling, so it stays.` };
  }
  const now = new Date().toISOString();
  db.insert(discretionTopicEntries)
    .values({
      id: `dte-${crypto.randomUUID()}`,
      topicJson: JSON.stringify({ removes: topicId }),
      scope: "household",
      personId: null,
      status: "approved",
      proposedBy: actor.personId,
      decidedBy: actor.personId,
      createdAt: now,
      decidedAt: now,
    })
    .run();
  return { ok: true };
}