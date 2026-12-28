// MAIL-ANALYZE-03: organizing rules as a plan. Gmail filters and Graph messageRules are created server
// side through their APIs; iCloud has no third-party rules API, so Home keeps a local standing rule set
// and the plan shows a plain-text "set this in iCloud" card. Home never automates icloud.com.
import { approvedItems, planHash, type PlanApproval } from "./mailPlan";
import { withJournal, type JournalRestore } from "./changeJournal";
import type { RunTaint } from "./taint";

/** One organizing rule: a "when" match plus a "then" effect. Forwarding is never supported. */
export interface MailRule {
  id: string;
  name: string;
  when: { from?: string; to?: string; subject?: string; listId?: string };
  then: { moveTo?: string; markRead?: boolean; trash?: boolean; archive?: boolean; label?: string; forwardTo?: never };
  status?: "proposed" | "approved";
  approvedAt?: string;
  approvedBy?: string;
}

/** Gmail filter payload: criteria plus label ids. Empty keys are left out entirely. */
export function toGmailFilter(rule: MailRule): {
  criteria: { from?: string; to?: string; subject?: string; query?: string };
  action: { addLabelIds?: string[]; removeLabelIds?: string[] };
} {
  const criteria: { from?: string; to?: string; subject?: string; query?: string } = {};
  if (rule.when.from !== undefined) criteria.from = rule.when.from;
  if (rule.when.to !== undefined) criteria.to = rule.when.to;
  if (rule.when.subject !== undefined) criteria.subject = rule.when.subject;
  if (rule.when.listId !== undefined) criteria.query = `list:${rule.when.listId}`;
  const addLabelIds: string[] = [];
  if (rule.then.moveTo !== undefined) addLabelIds.push(rule.then.moveTo);
  if (rule.then.label !== undefined) addLabelIds.push(rule.then.label);
  if (rule.then.trash) addLabelIds.push("TRASH");
  const action: { addLabelIds?: string[]; removeLabelIds?: string[] } = {};
  if (addLabelIds.length > 0) action.addLabelIds = addLabelIds;
  if (rule.then.markRead) action.removeLabelIds = ["UNREAD"];
  return { criteria, action };
}

/** Microsoft Graph messageRule payload. moveToFolder only when the folder name resolves in folderIds. */
export function toGraphRule(
  rule: MailRule,
  folderIds: Record<string, string>,
): {
  displayName: string;
  sequence: number;
  isEnabled: boolean;
  conditions: { senderContains?: string[]; recipientContains?: string[]; subjectContains?: string[]; headerContains?: string[] };
  actions: { moveToFolder?: string; markAsRead?: true; delete?: true };
} {
  const conditions: { senderContains?: string[]; recipientContains?: string[]; subjectContains?: string[]; headerContains?: string[] } = {};
  if (rule.when.from !== undefined) conditions.senderContains = [rule.when.from];
  if (rule.when.to !== undefined) conditions.recipientContains = [rule.when.to];
  if (rule.when.subject !== undefined) conditions.subjectContains = [rule.when.subject];
  if (rule.when.listId !== undefined) conditions.headerContains = [`List-Id: ${rule.when.listId}`];
  const actions: { moveToFolder?: string; markAsRead?: true; delete?: true } = {};
  const folder = rule.then.moveTo !== undefined ? folderIds[rule.then.moveTo] : undefined;
  if (folder !== undefined) actions.moveToFolder = folder;
  if (rule.then.markRead) actions.markAsRead = true;
  if (rule.then.trash) actions.delete = true;
  return { displayName: rule.name, sequence: 1, isEnabled: true, conditions, actions };
}

/** The plain-text card shown for iCloud rules: condition, action, the icloud.com steps and the warning. */
export function icloudRuleCard(rule: MailRule): { condition: string; action: string; steps: string[]; warning: string } {
  const parts: string[] = [];
  if (rule.when.from !== undefined) parts.push(`is from "${rule.when.from}"`);
  if (rule.when.to !== undefined) parts.push(`is to "${rule.when.to}"`);
  if (rule.when.subject !== undefined) parts.push(`has the subject "${rule.when.subject}"`);
  if (rule.when.listId !== undefined) parts.push(`is from the mailing list "${rule.when.listId}"`);
  const condition = parts.length > 0 ? `If a message ${parts.join(" and ")}` : "If a message arrives";
  const acts: string[] = [];
  if (rule.then.moveTo !== undefined) acts.push(`move to the folder "${rule.then.moveTo}"`);
  else if (rule.then.trash) acts.push("move to the trash");
  if (rule.then.markRead) acts.push("mark as read");
  if (rule.then.label !== undefined) acts.push(`add the label "${rule.then.label}"`);
  const action = acts.length > 0 ? [acts[0]!.replace(/^./, (c) => c.toUpperCase()), ...acts.slice(1)].join(" and ") : "No action";
  const steps = [
    "Sign in at icloud.com",
    "Open Mail",
    "Click the gear icon at the bottom of the sidebar",
    "Choose Rules",
    "Click Add a Rule",
    "Enter the condition and action above",
    "Click Done",
  ];
  const warning =
    "A rule in Home only runs while Home is up and the account is connected. Setting the same rule in iCloud keeps it running when Home is off.";
  return { condition, action, steps, warning };
}

/** One planned rule write: which provider seam creates it, plus the iCloud card when that is the target. */
export interface RulePlanItem {
  id: string;
  name: string;
  rule: MailRule;
  target: "gmail_filter" | "graph_rule" | "local";
  icloudCard?: ReturnType<typeof icloudRuleCard>;
  cannotUndo?: never;
}

export interface RulePlan {
  items: RulePlanItem[];
  hash: string;
}

/** Builds the plan for one provider. google/gmail create filters, microsoft creates messageRules, everything else stays local; only icloud gets the card. */
export function planRules(rules: readonly MailRule[], provider: "gmail" | "microsoft" | "icloud" | string): RulePlan {
  for (const rule of rules) {
    if ((rule.then as { forwardTo?: unknown }).forwardTo !== undefined) {
      throw new Error("forwarding is not something Home sets up in a rule");
    }
  }
  const items: RulePlanItem[] = rules.map((rule) => {
    const base = { id: rule.id, name: rule.name, rule };
    if (provider === "gmail" || provider === "google") return { ...base, target: "gmail_filter" as const };
    if (provider === "microsoft") return { ...base, target: "graph_rule" as const };
    if (provider === "icloud") return { ...base, target: "local" as const, icloudCard: icloudRuleCard(rule) };
    return { ...base, target: "local" as const };
  });
  return { items, hash: planHash("rules", items) };
}

/** The rules seam: read the current set, create one rule, or replace the whole set (the restore path). */
export interface RuleAdapter {
  listRules(): Promise<unknown>;
  createRule(rule: MailRule): Promise<void>;
  setRules(account: string, rules: unknown): Promise<void>;
}

/** Runs the approved rule writes inside the journal. A stale plan throws before anything is written;
 * the snapshot (listRules) runs first, so a failing snapshot blocks every create. */
export async function applyRulePlan(i: {
  personId: string;
  actionId: string;
  batchId?: string;
  taint: RunTaint;
  account: string;
  plan: RulePlan;
  approval: PlanApproval;
  adapter: RuleAdapter;
  now?: Date;
}): Promise<{ entryId: string; created: string[] }> {
  const approved = approvedItems("rules", i.plan.items, i.approval);
  let before: unknown;
  const created: string[] = [];
  const { entryId } = await withJournal(
    { personId: i.personId, actionId: i.actionId, batchId: i.batchId, tool: "mail", taint: i.taint, now: i.now },
    async () => {
      before = await i.adapter.listRules();
      return { snapshot: before, what: `set ${approved.length} mail rules` };
    },
    async () => {
      for (const item of approved) {
        await i.adapter.createRule(item.rule);
        created.push(item.id);
      }
      const restore: JournalRestore = { kind: "rules_restore", account: i.account, rules: before };
      return { result: { created }, restore };
    },
  );
  return { entryId, created };
}

/** The message fields a local standing rule matches against. */
export interface MessageFacts {
  id: string;
  from: string;
  to: string;
  subject: string;
  listId?: string;
  receivedAt?: string;
  /** The Message-ID header: it stays the same when a message is moved and gets a new row id. */
  rfcMessageId?: string;
}

/** One recorded firing of a local rule. */
export interface RuleLogEntry {
  id?: string;
  ruleId: string;
  messageId: string;
  at: string;
  actions?: MailRule["then"];
  previousFolder?: string;
  /** Where a move or archive put the message, so Undo can find it again. */
  movedTo?: MovedTo;
  undone?: boolean;
}

export interface MovedTo { folder: string; messageId?: string; uid?: number }

/** Home's local standing rule set: the rules, the on/off switch and the firing log. */
export interface RuleStore {
  rules(): MailRule[];
  enabled(): boolean;
  setEnabled(on: boolean): void;
  log(): RuleLogEntry[];
  record(entry: RuleLogEntry): void;
  replace?(rule: MailRule): void;
  add?(rule: MailRule): void;
  remove?(ruleId: string): void;
  updateLog?(entry: RuleLogEntry): void;
}

const copyRule = (rule: MailRule): MailRule => ({ ...rule, when: { ...rule.when }, then: { ...rule.then } });

/** An in-memory RuleStore that doubles as a RuleAdapter: listRules copies, createRule appends, setRules replaces. */
export function memoryRuleStore(initial: MailRule[] = []): RuleStore & RuleAdapter {
  let rules: MailRule[] = initial.map(copyRule);
  let enabled = true;
  let logEntries: RuleLogEntry[] = [];
  return {
    rules: () => rules.map(copyRule),
    enabled: () => enabled,
    setEnabled: (on: boolean) => {
      enabled = on;
    },
    log: () => logEntries.map((e) => ({ ...e })),
    record: (entry: RuleLogEntry) => {
      logEntries.push({ ...entry });
    },
    replace: (rule: MailRule) => { rules = rules.map((r) => r.id === rule.id ? copyRule(rule) : r); },
    add: (rule: MailRule) => { rules.push(copyRule(rule)); },
    remove: (ruleId: string) => { rules = rules.filter((r) => r.id !== ruleId); },
    updateLog: (entry: RuleLogEntry) => { logEntries = logEntries.map((e) => e.id === entry.id ? { ...entry } : e); },
    async listRules() {
      return rules.map(copyRule);
    },
    async createRule(rule: MailRule) {
      rules.push(copyRule(rule));
    },
    async setRules(_account: string, next: unknown) {
      rules = (next as MailRule[]).map(copyRule);
    },
  };
}

export function createLocalRule(store: RuleStore, rule: MailRule): MailRule {
  const proposed: MailRule = { ...copyRule(rule), status: "proposed", approvedAt: undefined, approvedBy: undefined };
  if (store.rules().some((r) => r.id === rule.id)) throw new Error("rule already exists");
  if (store.add) store.add(proposed);
  else if (store.replace) store.replace(proposed);
  else throw new Error("rule store cannot create proposed rules");
  // replace is an upsert for the memory and persistent implementations; create from absence is represented there.
  return copyRule(proposed);
}

export function approveLocalRule(
  store: RuleStore,
  ruleId: string,
  by: string,
  ownerPersonId: string,
  recentMessages: readonly MessageFacts[],
  now: Date = new Date(),
): { rule: MailRule; samples: MessageFacts[] } {
  if (by !== ownerPersonId) throw new Error("only the owner can approve a mail rule");
  const rule = store.rules().find((r) => r.id === ruleId);
  if (!rule) throw new Error("rule not found");
  const approved = { ...rule, status: "approved" as const, approvedAt: now.toISOString(), approvedBy: by };
  if (!store.replace) throw new Error("rule store cannot update rules");
  store.replace(approved);
  return { rule: copyRule(approved), samples: recentMessages.filter((m) => ruleMatches(rule, m)).slice(0, 5).map((m) => ({ ...m })) };
}

export interface MailRuleActions {
  label(messageId: string, label: string): Promise<void>;
  move(messageId: string, folder: string): Promise<void>;
  archive(messageId: string): Promise<void>;
  markRead?(messageId: string): Promise<void>;
  unmarkRead?(messageId: string): Promise<void>;
  unlabel(messageId: string, label: string, movedTo?: MovedTo): Promise<void>;
  restoreMove(messageId: string, folder: string | undefined, movedTo?: MovedTo): Promise<void>;
  unarchive(messageId: string, movedTo?: MovedTo): Promise<void>;
}

export async function undoLocalRuleFiring(store: RuleStore, firingId: string, mail: MailRuleActions): Promise<boolean> {
  const firing = store.log().find((e) => e.id === firingId);
  if (!firing || firing.undone || !firing.actions) return false;
  if (firing.actions.label) await mail.unlabel(firing.messageId, firing.actions.label, firing.movedTo);
  // A rule with both moved the message once, to moveTo.
  if (firing.actions.moveTo) await mail.restoreMove(firing.messageId, firing.previousFolder, firing.movedTo);
  else if (firing.actions.archive) await mail.unarchive(firing.messageId, firing.movedTo);
  if (firing.actions.markRead) await mail.unmarkRead?.(firing.messageId);
  store.updateLog?.({ ...firing, undone: true });
  return true;
}

/** True when every present "when" field matches the message: case-insensitive substring, except listId which is exact. */
function ruleMatches(rule: MailRule, message: MessageFacts): boolean {
  const has = (v: string | undefined): boolean => v !== undefined && v !== "";
  const text = (needle: string, hay: string): boolean => hay.toLowerCase().includes(needle.toLowerCase());
  if (has(rule.when.from) && !text(rule.when.from!, message.from)) return false;
  if (has(rule.when.to) && !text(rule.when.to!, message.to)) return false;
  if (has(rule.when.subject) && !text(rule.when.subject!, message.subject)) return false;
  if (rule.when.listId !== undefined && message.listId !== rule.when.listId) return false;
  return true;
}

/** Runs the local standing rules over one message. Returns [] when the store is off. Reading the message
 * fields is all this does: it never creates or changes a rule. Each firing is recorded in the log. */
export function applyLocalRules(
  store: RuleStore,
  message: MessageFacts,
  now: Date = new Date(),
  recordSuccess = true,
): { ruleId: string; messageId: string; actions: MailRule["then"] }[] {
  if (!store.enabled()) return [];
  const fired: { ruleId: string; messageId: string; actions: MailRule["then"] }[] = [];
  for (const rule of store.rules()) {
    if (!ruleMatches(rule, message)) continue;
    // Legacy stored rules predate lifecycle metadata and remain active for compatibility.
    if (rule.status === "proposed" || (rule.status === "approved" && (!rule.approvedAt || new Date(message.receivedAt ?? now.toISOString()) <= new Date(rule.approvedAt)))) continue;
    if (store.log().some((e) => e.ruleId === rule.id && (e.messageId === message.id || (!!message.rfcMessageId && e.movedTo?.messageId === message.rfcMessageId)))) continue;
    const entry: RuleLogEntry = { id: `firing-${crypto.randomUUID()}`, ruleId: rule.id, messageId: message.id, at: now.toISOString(), actions: { ...rule.then }, ...(rule.then.moveTo || rule.then.archive ? { previousFolder: "inbox" } : {}) };
    if (recordSuccess) store.record(entry);
    fired.push({ ruleId: rule.id, messageId: message.id, actions: rule.then });
  }
  return fired;
}

/** Builds an unapproved, Home-owned rule from chat fields. Actions intentionally exclude deletion and forwarding. */
export function proposedRule(input: { id: string; name: string; when: MailRule["when"]; then: MailRule["then"] }): MailRule {
  if (!input.name.trim() || !Object.values(input.when).some((value) => typeof value === "string" && value.trim()) ||
      !Object.values(input.then).some((value) => value === true || (typeof value === "string" && value.trim()))) {
    throw new Error("a rule needs a name, a match, and a label, move, or archive action");
  }
  return { id: input.id, name: input.name.trim().slice(0, 80), when: { ...input.when }, then: { ...input.then }, status: "proposed" };
}
