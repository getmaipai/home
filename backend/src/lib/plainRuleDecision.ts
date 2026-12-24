export type PlainRule = { action: string; decision: "allow" | "ask" | "block" };

/** The canonical effect vocabulary used by written rules. Callers identify the actual
 * package/tool and action; this table is the only place that translates those names. */
const CATEGORY: Record<string, string> = {
  purchase: "purchase", buy: "purchase", shop: "purchase",
  send_message: "send_message", send: "send_message", email: "send_message", mail_send: "send_message",
  delete: "delete", delete_item: "delete", delete_list: "delete", delete_reminder: "delete", remove: "delete", remove_event: "delete",
  change: "change", edit: "change", update: "change", add: "change", create: "change", write: "change",
  run: "run", run_command: "run", command: "run", execute: "run", start: "run",
  pair: "pair_device", pairing: "pair_device", pair_device: "pair_device",
  companion_publish: "companion_publish", publish_companion: "companion_publish",
  computer_grant: "computer_grant", computer_grants: "computer_grant",
};
const TOOL_CATEGORY: Record<string, string> = { add: "purchase", create: "purchase", submit: "purchase", create_event: "change", create_reminder: "change", create_item: "purchase", add_items: "purchase", create_list: "purchase", create_timer: "run", create_alarm: "run", create_task: "run", create_errand: "purchase", watch_add: "purchase", create_watch: "purchase", change: "change", edit: "change", update: "change", send: "send_message", email: "send_message", reply: "send_message", delete: "delete", delete_item: "delete", delete_list: "delete", remove: "delete", run: "run", command: "run", execute: "run" };
const TOOL_CATEGORY_BY_TOOL: Record<string, string> = { lists: "purchase", remind: "purchase", timer: "run", house: "change", code: "run", mail: "send_message", calendar: "change" };

export function actionCategories(tool: string, action: string): readonly string[] {
  const t = tool.toLowerCase(), a = action.toLowerCase();
  const category = CATEGORY[a] ?? TOOL_CATEGORY[a];
  const toolCategory = t === "mail" ? (a === "send" || a === "reply" ? "send_message" : "change")
    : t === "calendar" ? (a === "rsvp" ? "send_message" : a === "remove" || a === "delete" ? "delete" : "change")
    : t === "assistant" ? (a.startsWith("task_") || a.startsWith("errand_") || a.startsWith("watch_") ? (a.endsWith("stop") || a.endsWith("remove") ? "delete" : "change") : undefined)
    : TOOL_CATEGORY_BY_TOOL[t];
  return [...new Set([category, toolCategory].filter((v): v is string => !!v))];
}

const rank: Record<PlainRule["decision"], number> = { allow: 0, ask: 1, block: 2 };

export function strictestRule(
  rules: readonly PlainRule[],
  action: string,
  opts: { mustAsk?: boolean } = {},
): "allow" | "ask" | "block" | null {
  const matching = rules.filter((rule) => rule.action === action);
  if (opts.mustAsk) {
    return matching.some((rule) => rule.decision === "block") ? "block" : "ask";
  }
  if (matching.length === 0) return null;
  return matching.reduce<PlainRule["decision"]>((best, rule) => (rank[rule.decision] > rank[best] ? rule.decision : best), "allow");
}

export function plainRuleDecision(rules: readonly PlainRule[], action: string, opts: { mustAsk?: boolean; role?: string } = {}): "allow" | "ask" | "block" | null {
  const dot = action.lastIndexOf(".");
  if (dot >= 0 && /^(list|get|read|show|search|find|query)(_|$)/.test(action.slice(dot + 1))) return opts.mustAsk ? "ask" : null;
  const names = dot < 0 ? [CATEGORY[action] ?? action] : [...actionCategories(action.slice(0, dot), action.slice(dot + 1)), action];
  if (dot >= 0 && action.slice(dot + 1) === "send") names.push("send_message");
  if (dot >= 0) names.push(TOOL_CATEGORY_BY_TOOL[action.slice(0, dot)] ?? "");
  for (const value of names.slice()) if (CATEGORY[value]) names.push(CATEGORY[value]!);
  if (dot >= 0) names.push(TOOL_CATEGORY[action.slice(dot + 1)] ?? "");
  const matching = rules.filter((rule) => names.includes(CATEGORY[rule.action] ?? rule.action));
  if (matching.some((rule) => rule.decision === "block")) return "block";
  if (opts.mustAsk) return "ask";
  if (!matching.length) return null;
  return matching.some((rule) => rule.decision === "ask") ? "ask" : "allow";
}

/** Small, conservative parser for the settings-by-chat sentence. Unreadable wording never implies allow. */
export function parsePlainRule(sentence: string): { action: string; decision: PlainRule["decision"] } | null {
  const text = sentence.trim().toLowerCase();
  if (!text) return null;
  const decision: PlainRule["decision"] = /\bnever|don't|do not|block|stop me\b/.test(text) ? "block" : /\bask|check with me|before (?:you )?(?:buy|purchase|send|delete|change)|approval\b/.test(text) ? "ask" : /\bjust do it|go ahead without asking|allow\b/.test(text) ? "allow" : "ask";
  const action = /\b(?:approve|approving|approval)\b.{0,24}\bcomputer grants?\b|\bcomputer grants?\b/.test(text) ? "computer_grant" : /\b(?:publish|share|publishing|sharing)\b.{0,24}\bcompanions?\b|\bcompanions?\b.{0,24}\b(?:publish|share|publishing|sharing)\b/.test(text) ? "companion_publish" : /\bpair(?:ing)?\b|\bconnect(?:ing)? (?:a |any |new )*(?:device|tv|phone|robot)s?\b|\b(?:grant|allow|approve|approving) (?:a |the |any )?robots?\b/.test(text) ? "pair_device" : /\b(?:buy|purchase|shopping|buying)\b/.test(text) ? "purchase" : /\b(?:email|e-mail|send(?:ing)?)\b/.test(text) ? "send_message" : /\b(?:delete|remove)\b/.test(text) ? "delete" : /\b(?:change|edit|update)\b/.test(text) ? "change" : /\b(?:run|execute)\b/.test(text) ? "run_command" : null;
  return action ? { action, decision } : null;
}

/** The stored plain rules (the `approvals.plain_rules` setting value) as rows with a known decision; anything unusable gives none. */
export function parsePlainRules(raw: unknown): PlainRule[] {
  try {
    const parsed: unknown = JSON.parse(String(raw ?? "[]"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((row): row is PlainRule => !!row && typeof row === "object" && typeof row.action === "string" && (row.decision === "allow" || row.decision === "ask" || row.decision === "block"));
  } catch { return []; }
}
