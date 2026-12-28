// MAIL-ANALYZE-06: the persistent store behind Home's local standing mail rules (mailRules.ts's RuleStore,
// plus the RuleAdapter seam the rule plan and its undo run through). One row per (person, linked account) in
// db/schema.ts's mailLocalRules; the row is created lazily on the first write. Everything here is synchronous
// drizzle over bun:sqlite - no network, and no rule text ever reaches a log.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { mailLocalRules } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { randomSuffix } from "@/lib/id";
import type { MailRule, RuleAdapter, RuleLogEntry, RuleStore } from "./mailRules";

/** The firing log holds at most this many entries, oldest dropped first. */
const RULE_LOG_LIMIT = 200;

const PROVENANCE = "Local mail rules";

// Hub-internal row id (not a spec 3.1 record), the same randomSuffix pattern lib/id.ts's other
// hub-internal helpers use; the table keeps no spec-shaped id of its own.
const newRowId = (): string => `mailrule-${randomSuffix(10)}`;

const nowIso = (): string => new Date().toISOString();

const copyRule = (rule: MailRule): MailRule => ({ ...rule, when: { ...rule.when }, then: { ...rule.then } });

/** Rule-shaped enough to trust back out of storage: the fields mailRules.ts's MailRule names. */
function isRuleShape(value: unknown): value is MailRule {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const rule = value as Record<string, unknown>;
  const isObject = (v: unknown): boolean => typeof v === "object" && v !== null && !Array.isArray(v);
  return typeof rule.id === "string" && typeof rule.name === "string" && isObject(rule.when) && isObject(rule.then);
}

function isLogEntryShape(value: unknown): value is RuleLogEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.ruleId === "string" && typeof entry.messageId === "string" && typeof entry.at === "string";
}

/** Stored rulesJson parses back to a MailRule array; anything unreadable reads as an empty set, never a throw. */
function parseRules(rulesJson: string): MailRule[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rulesJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed) || !parsed.every(isRuleShape)) return [];
  return (parsed as MailRule[]).map(copyRule);
}

/** Same poison guard for the firing log. */
function parseLog(logJson: string): RuleLogEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(logJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed) || !parsed.every(isLogEntryShape)) return [];
  return (parsed as RuleLogEntry[]).map((entry) => ({ ...entry }));
}

type LocalRulesRow = typeof mailLocalRules.$inferSelect;

/** The rule store for one person's one linked account, backed by the mailLocalRules row for that pair. */
export function openLocalRuleStore(personId: string, accountId: string): RuleStore & RuleAdapter {
  const scope = () => [eq(mailLocalRules.personId, personId), eq(mailLocalRules.accountId, accountId)];

  const readRow = (): LocalRulesRow | undefined =>
    db.select().from(mailLocalRules).where(and(...scope())).get();

  /** The row on disk, created empty on the first write (provenance, clock stamp and all). */
  const ensureRow = (): LocalRulesRow => {
    const existing = readRow();
    if (existing) return existing;
    const at = nowIso();
    db.insert(mailLocalRules)
      .values({
        id: newRowId(),
        personId,
        accountId,
        rulesJson: "[]",
        enabled: true,
        logJson: "[]",
        provenance: PROVENANCE,
        createdAt: at,
        updatedAt: at,
        hlc: nextHlc(),
      })
      .run();
    const created = readRow();
    if (!created) throw new Error(`the local rule row for account ${accountId} did not appear after its insert`);
    return created;
  };

  /** One write: patch the row and bump updatedAt and hlc with it. */
  const writeRow = (patch: Partial<typeof mailLocalRules.$inferInsert>): void => {
    db.update(mailLocalRules)
      .set({ ...patch, updatedAt: nowIso(), hlc: nextHlc() })
      .where(and(...scope()))
      .run();
  };

  const currentRules = (): MailRule[] => {
    const row = readRow();
    return row ? parseRules(row.rulesJson) : [];
  };

  return {
    rules: currentRules,

    enabled(): boolean {
      const row = readRow();
      return row ? row.enabled : true;
    },

    setEnabled(on: boolean): void {
      ensureRow();
      writeRow({ enabled: on });
    },

    log(): RuleLogEntry[] {
      const row = readRow();
      return row ? parseLog(row.logJson) : [];
    },

    record(entry: RuleLogEntry): void {
      const row = ensureRow();
      const entries = parseLog(row.logJson);
      entries.push({ ...entry });
      // Newest last; anything past the limit drops off the front.
      writeRow({ logJson: JSON.stringify(entries.slice(-RULE_LOG_LIMIT)) });
    },

    replace(rule: MailRule): void {
      const row = ensureRow();
      const rules = parseRules(row.rulesJson);
      const index = rules.findIndex((r) => r.id === rule.id);
      if (index < 0) rules.push(copyRule(rule));
      else rules[index] = copyRule(rule);
      writeRow({ rulesJson: JSON.stringify(rules) });
    },

    add(rule: MailRule): void {
      const row = ensureRow();
      const rules = parseRules(row.rulesJson);
      if (rules.some((r) => r.id === rule.id)) throw new Error("rule already exists");
      rules.push(copyRule(rule));
      writeRow({ rulesJson: JSON.stringify(rules) });
    },

    remove(ruleId: string): void {
      const row = ensureRow();
      const rules = parseRules(row.rulesJson);
      writeRow({ rulesJson: JSON.stringify(rules.filter((r) => r.id !== ruleId)) });
    },

    updateLog(entry: RuleLogEntry): void {
      const row = ensureRow();
      const entries = parseLog(row.logJson).map((e) => e.id === entry.id ? { ...entry } : e);
      writeRow({ logJson: JSON.stringify(entries.slice(-RULE_LOG_LIMIT)) });
    },

    listRules(): Promise<unknown> {
      return Promise.resolve(currentRules());
    },

    createRule(rule: MailRule): Promise<void> {
      const row = ensureRow();
      const rules = parseRules(row.rulesJson);
      rules.push(copyRule(rule));
      writeRow({ rulesJson: JSON.stringify(rules) });
      return Promise.resolve();
    },

    /** The restore path: replace the whole stored set. A set that is not an array is an error, not a wipe. */
    setRules(_account: string, next: unknown): Promise<void> {
      if (!Array.isArray(next)) throw new Error("the restored rule set must be an array of rules");
      ensureRow();
      const rules = (next as MailRule[]).map(copyRule);
      writeRow({ rulesJson: JSON.stringify(rules) });
      return Promise.resolve();
    },
  };
}

/** Remove one account's stored rules for good (revoking the linked account deletes them outright). */
export function deleteLocalRules(personId: string, accountId: string): void {
  db.delete(mailLocalRules).where(and(eq(mailLocalRules.personId, personId), eq(mailLocalRules.accountId, accountId))).run();
}

/** Remove every local mail rule and firing for an erased person. */
export function deleteLocalRulesForPerson(personId: string): void {
  db.delete(mailLocalRules).where(eq(mailLocalRules.personId, personId)).run();
}
