// CHAT-ASSIST-01 (docs/design/chat-assistant-tool-2026-12-16.md; RULES rule 1, third amendment): the one tool that lets Chat do what
// the Errands, scheduled task, price watch, screen handoff and permission screens do. It calls their own functions; nothing is stored here.
// Offered only to an identified adult on their own chat, outside a temporary conversation. Writes are refused on a tainted turn.
import { REPLY_LANGUAGES, replyLanguageName } from "@/lib/replyLanguages";
import { setTranslationMode } from "@/lib/translationMode";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { answerErrand, answerTaskQuestion, cancelErrand, createErrand, isOpen, listVisibleErrands, readableErrand, canControlErrand } from "@/lib/errands/errand";
import { createRoutine, planRoutine, routineCard } from "@/lib/schedules/routineSteps";
import { cancelTurnSchedule, createTurnSchedule, findOwnTurnSchedule, listTurnSchedules, setTurnSchedulePaused, updateTurnSchedule } from "@/lib/schedules/turnSchedules";
import { confirmWatch, createWatch, listWatches, removeWatch } from "@/lib/priceWatch/watch";
import { freshMediaPresence, ownScreens, playOnScreen } from "@/lib/handoff";
import { isDeviceConnected } from "@/lib/deviceCommands";
import { getHouseholdSettingValue, getPersonSettingValue, setValue } from "@/lib/settings";
import { MAIL_SEND_ALLOWLIST_KEY } from "@/settings/mailSendKeys";
import { UNPROMPTED_DIAL_KEY } from "@/settings/unpromptedKeyNames";
import { isAdultRole } from "@/lib/audience";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import type { ToolSpec } from "@/lib/llm";
import type { PersonRow } from "@/types";
import { chatUsage, chatUsageText } from "@/lib/chatUsage";
import { PLAIN_RULES_KEY } from "@/settings/plainRulesKeys";
import { upsertPlainRule, type WrittenRule } from "@/lib/upsertPlainRule";
import { ruleSentence } from "@/lib/ruleSentence";
import { parsePlainRule } from "@/lib/plainRuleDecision";
import { plainRuleDecision } from "@/lib/plainRuleDecision";
import { addPersonalWatch, listPersonalWatches, removePersonalWatch } from "@/lib/personalWatches";
import { cameraWatchKind, parseWatchSentence } from "@/lib/parseWatchSentence";
import { addWalkInWatch, mayWatchWalkIns, removeWalkInWatch } from "@/lib/perception/walkInRules";
import { watchFields, type WatchFields } from "@/lib/watchDraft";
import { addNote, checkNoteDraft, noteCard, NOTE_KINDS } from "@/lib/noteStore";
import { checkGoalDraft, createGoal, goalDraftSummary } from "@/lib/goalStore";
import { TRACKER_KINDS, tickRowByValues, checkNewRow, checkTrackerDraft, createTracker, addRow, describeCells, draftSummary, findTracker, trackerLines, type ColumnInput, type TrackerCreate } from "@/lib/trackerStore";

export const ASSISTANT_TOOL_ID = "assistant";

const MODE_RULES: Record<string, { key: string; label: string }> = {
  reminders: { key: "tools.remind.mode", label: "Reminder actions" },
  timers: { key: "tools.timer.mode", label: "Timer actions" },
  smart_home: { key: "tools.house.mode", label: "Smart home actions" },
  lists: { key: "tools.lists.mode", label: "List actions" },
};
const MAIL_RULE = "mail_recipients";
const UNPROMPTED_RULE = "unprompted_messages";

const ACTIONS = ["status", "errand_start", "errand_answer", "errand_stop", "task_add", "task_update", "task_pause", "task_stop", "schedule_list", "schedule_update", "watch_add", "watch_confirm", "watch_stop", "watch_words", "personal_watch_confirm", "personal_watch_stop", "watch_create", "tracker_list", "tracker_create", "tracker_add_row", "tracker_tick", "note_add", "goal_add", "routine_create", "media_move", "translate_mode", "rules_list", "rule_set", "rule_remove", "usage"] as const;
/** These ask the person first, on a card that names what will change. */
const CONFIRM: ReadonlySet<string> = new Set(["errand_stop", "task_stop", "task_update", "task_pause", "schedule_update", "watch_confirm", "watch_stop", "watch_words", "personal_watch_confirm", "personal_watch_stop", "watch_create", "tracker_create", "tracker_add_row", "note_add", "goal_add", "routine_create", "rule_set", "rule_remove"]);
const READS: ReadonlySet<string> = new Set(["status", "rules_list", "schedule_list", "tracker_list", "usage"]);

export type AssistantArgs = {
  action?: string; goal?: string; household?: string; id?: string; choice?: number; answer?: string; text?: string; at?: string; time?: string; days?: number[];
  url?: string; below?: number; label?: string; screen?: string; rule?: string; value?: string; paused?: boolean; done?: boolean; match?: string; message?: string;
  /** watch_create: the draft the model has just told the person about. */
  title?: string; what_to_check?: string; source?: string; about?: string; from?: string | null; every_hours?: number; daily_cap?: number;
  /** tracker_create: the columns and who may read it (scope household or person), or a starter by id. tracker_add_row: id or title, and values keyed by column name. */
  columns?: ColumnInput[]; scope?: string; starter?: string; values?: Record<string, unknown>;
  /** goal_add: title, why (one sentence), an optional target_date (YYYY-MM-DD), an optional daily practice (one line) and its time (HH:MM). */
  why?: string; target_date?: string; practice?: string;
  /** note_add: kind note, journal or log, and the text to keep (the sentence the person said). */
  kind?: string;
  /** routine_create: the steps, each with its words, a time (HH:MM) and days (mon to sun) or one date (YYYY-MM-DD). */
  steps?: Array<{ text?: unknown; time?: unknown; days?: unknown; date?: unknown }>;
};

/** The watch a watch_create call names, checked by the same rules as the screen, or null when it is not valid. */
function watchDraftOf(args: AssistantArgs): WatchFields | null {
  const parsed = watchFields.safeParse({ title: args.title, what_to_check: args.what_to_check, source: args.source, about: args.about, from: args.from, every_hours: args.every_hours, daily_cap: args.daily_cap });
  return parsed.success ? parsed.data : null;
}

/** The tracker a tracker_create call describes, as the store takes it (a person's own scope only when the call says so). */
function trackerDraftOf(args: AssistantArgs): TrackerCreate {
  return { title: args.title, columns: args.columns, starter: args.starter, ...(args.scope === "person" || args.scope === "household" ? { scope: args.scope } : {}), source: "chat" };
}

const CAMERA_WATCH_WORDS = { walk_in: "someone walks in, from your cameras and robots", visitor: "a robot keeps seeing someone it does not recognize", doze: "a robot sees someone dozing" };

export function assistantToolSpec(): ToolSpec {
  return {
    id: ASSISTANT_TOOL_ID,
    description:
      "Only for these, not for anything you can answer or do now: an errand to keep looking into over time (errand_start goal; household adults when the person says it is for the family, so every adult can see and answer it, or family when the children may read it too; errand_answer id with choice or free-text answer), a request to run later or repeatedly (task_add text, at or time days 0=Sunday), " +
      "changing or holding one of your scheduled messages (schedule_list shows them; schedule_update with id or match, a part of its words, and message, time, days or paused true or false; or task_update, task_pause by id), " +
      "a price watch (watch_add url below; watch_confirm id), or a personal mail/calendar watch, or being told when someone walks in, a visitor is here or someone dozes off, from the person's exact request (watch_words text; then personal_watch_confirm id), listed by status and stopped with personal_watch_stop id; " +
      "a mail or calendar watch with its own title, sentence and schedule (watch_create title, what_to_check, source mail or calendar, about, from, every_hours 1 to 24, daily_cap; say the draft in your answer first; Home asks the person before it saves); " +
      "a small table the household keeps, like a chore chart or a habit tracker (tracker_list shows them with ids and columns; tracker_create title, columns as name and kind text, number, check, date or person, scope household or person, or starter chore_chart or habit_tracker; tracker_add_row id or title with values keyed by column name; tracker_tick id or title with values naming the row, such as the chore, and done false to untick, no question needed; say the plan in your answer first, Home asks the person before it saves); " +
      "a note, a journal entry or a log line the person says in one sentence, like note that the boiler was serviced, add to my journal, or log: ran 5 km (note_add kind note, journal or log, and text: their words, short and in first person for a journal; say the words in your answer first, Home asks the person before it saves; they go to the person's own Notes, Journal or Log on the Trackers page, with today's date), " +
      "a personal goal the person tells you about (goal_add title, why in one sentence, optional target_date YYYY-MM-DD, optional practice as one line with its time as HH:MM; say the goal in your answer first, Home asks the person before it saves; reviews and Done today are on the Goals page); " +
      "a routine of several timed steps the person describes in words or shows in a photo of a letter or flyer (routine_create with steps, each text for what Home should do, time as HH:MM and days as mon to sun, or date as YYYY-MM-DD for one day only; say the steps in your answer first, Home asks the person before it saves; if you cannot read the picture, say so and ask for a clearer photo, never guess a date), " +
      "moving what is playing to another screen (media_move screen), what is running (status), how many tokens this chat or its project has used (usage), stopping one (errand_stop, task_stop, watch_stop id), " +
      "translation mode (translate_mode value: a language tag like es, fr or de, or off; use it when the person says to translate for them until they say stop, then reply with only the translation), " +
      `or your permission rules (rules_list; rule_set rule value: ${Object.keys(MODE_RULES).join(", ")} take do, ask or never, ${MAIL_RULE} the whole address list, ${UNPROMPTED_RULE} off, quiet, normal or chatty; plain action words may be stored with allow, ask or block as value; rule_remove removes by action).`,
    args: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: [...ACTIONS] },
        goal: { type: "string" }, household: { type: "string", enum: ["adults", "family"] }, id: { type: "string" }, choice: { type: "integer" }, answer: { type: "string" }, text: { type: "string" }, at: { type: "string" },
        time: { type: "string" }, days: { type: "array", items: { type: "integer" } }, url: { type: "string" }, below: { type: "number" },
        label: { type: "string" }, screen: { type: "string" }, rule: { type: "string" }, value: { type: "string" }, paused: { type: "boolean" }, done: { type: "boolean" }, match: { type: "string" }, message: { type: "string" },
        title: { type: "string" }, what_to_check: { type: "string" }, source: { type: "string", enum: ["mail", "calendar"] }, about: { type: "string" }, from: { type: ["string", "null"] }, every_hours: { type: "integer" }, daily_cap: { type: "integer" },
        columns: { type: "array", items: { type: "object", properties: { name: { type: "string" }, kind: { type: "string", enum: [...TRACKER_KINDS] } }, required: ["name", "kind"], additionalProperties: false } },
        scope: { type: "string", enum: ["household", "person"] }, starter: { type: "string", enum: ["chore_chart", "habit_tracker"] }, values: { type: "object" },
        kind: { type: "string", enum: [...NOTE_KINDS] }, why: { type: "string" }, target_date: { type: "string" }, practice: { type: "string" },
        steps: { type: "array", maxItems: 8, items: { type: "object", properties: { text: { type: "string" }, time: { type: "string" }, days: { type: "array", items: { type: "string", enum: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] } }, date: { type: "string" } }, required: ["text", "time"], additionalProperties: false } },
      },
      additionalProperties: false,
    },
  };
}

export type AssistantVerdict = { allow: true } | { allow: false; reason: "not_available" } | { allow: false; reason: "confirm_needed"; prompt: string };

const isAdmin = (role: string): boolean => role === "owner" || role === "admin";

function settingText(actor: PersonRow, rule: string): string {
  if (rule === MAIL_RULE) return String(getPersonSettingValue(actor, MAIL_SEND_ALLOWLIST_KEY) ?? "") || "anyone";
  if (rule === UNPROMPTED_RULE) return String(getPersonSettingValue(actor, UNPROMPTED_DIAL_KEY) ?? "normal");
  if (rule === "plain") return JSON.stringify(plainRules(actor));
  return String(getHouseholdSettingValue(MODE_RULES[rule]!.key) ?? "do");
}

function plainRules(actor: PersonRow): WrittenRule[] {
  try { const value = JSON.parse(String(getPersonSettingValue(actor, PLAIN_RULES_KEY) ?? "[]")); return Array.isArray(value) ? value.filter((row) => row && typeof row.action === "string" && typeof row.words === "string" && ["allow", "ask", "block"].includes(row.decision)) : []; } catch { return []; }
}

/** What the card says for a call that asks first, or null when the thing it names is not this person's. */
function confirmPrompt(actor: PersonRow, args: AssistantArgs): string | null {
  const id = args.id ?? "";
  if (args.action === "errand_stop") {
    const row = readableErrand(actor.id, id);
    return row && isOpen(row.status) && canControlErrand(actor.id, row) ? `Stop the errand "${row.goal}"?` : null;
  }
  if (args.action === "task_stop") {
    const row = listTurnSchedules(actor.id).find((item) => item.id === id);
    return row ? `Stop the scheduled task "${row.text}"?` : null;
  }
  if (args.action === "task_update") {
    const row = listTurnSchedules(actor.id).find((item) => item.id === id);
    if (!row) return null;
    const when = args.at ?? (args.time && args.days ? `${args.time} on ${args.days.join(", ")}` : row.next_run ?? "its next time");
    return `Change the scheduled task "${row.text}" to "${(args.text ?? row.text).trim()}", running ${when}?`;
  }
  if (args.action === "schedule_update") {
    const found = findOwnTurnSchedule(actor.id, { id: args.id, match: args.match });
    if (found.kind !== "one") return null;
    const changes = [
      ...(args.message !== undefined ? [`say "${args.message.trim()}"`] : []),
      ...(args.at !== undefined ? [`run once at ${args.at}`] : args.time !== undefined || args.days !== undefined ? [`run ${args.time ?? found.task.time ?? "at its time"}${args.days ? ` on ${args.days.join(", ")}` : ""}`] : []),
      ...(args.paused === true ? ["be held"] : args.paused === false ? ["run again"] : []),
    ];
    return `Change the scheduled task "${found.task.text}" to ${changes.join(" and ") || "stay as it is"}?`;
  }
  if (args.action === "task_pause") {
    const row = listTurnSchedules(actor.id).find((item) => item.id === id);
    if (!row) return null;
    return args.paused === false ? `Run the scheduled task "${row.text}" again?` : `Hold the scheduled task "${row.text}"?`;
  }
  if (args.action === "watch_stop" || args.action === "watch_confirm") {
    const row = listWatches(actor.id).find((item) => item.id === id);
    if (!row) return null;
    const name = row.label ?? row.url;
    if (args.action === "watch_stop") return `Stop watching the price of ${name}?`;
    const price = row.observations.at(-1)?.price;
    return price === undefined ? null : `Home read ${row.currency ?? ""} ${price} for ${name}. Is that the right price to watch (tell you at ${row.below} or less)?`;
  }
  if (args.action === "watch_words") {
    const camera = cameraWatchKind(args.text ?? "");
    if (camera) return mayWatchWalkIns(actor) ? `Tell you when ${CAMERA_WATCH_WORDS[camera]}? You get at most one notice every 10 minutes, with no names.` : null;
    const parsed = parseWatchSentence(args.text ?? "");
    return parsed ? `Start a personal ${parsed.source} watch for "${parsed.about}"${parsed.from ? ` from ${parsed.from}` : ""}? It will check during the day and notify only you.` : null;
  }
  if (args.action === "watch_create") {
    const draft = watchDraftOf(args);
    return draft ? `Start a ${draft.source} watch "${draft.title}": ${draft.what_to_check} It checks every ${draft.every_hours} hours during the day and sends at most ${draft.daily_cap} notice${draft.daily_cap === 1 ? "" : "s"} a day, only to you.` : null;
  }
  if (args.action === "tracker_create") {
    const draft = draftSummary(actor, trackerDraftOf(args));
    if (!draft || checkTrackerDraft(actor, trackerDraftOf(args))) return null;
    return `Make ${draft.scope === "person" ? "your own" : "a household"} tracker "${draft.title}" with the columns ${draft.columns.map((c) => `${c.name} (${c.kind})`).join(", ")}?`;
  }
  if (args.action === "note_add") {
    const input = { kind: args.kind, text: args.text };
    return checkNoteDraft(actor, input) ? null : noteCard(args.kind as (typeof NOTE_KINDS)[number], String(args.text));
  }
  if (args.action === "goal_add") {
    const input = { title: args.title, why: args.why, target_date: args.target_date, practice: args.practice, practice_time: args.time };
    const draft = goalDraftSummary(actor, input);
    if (!draft || checkGoalDraft(actor, input)) return null;
    return `Save the goal "${draft.title}" (${draft.why})${draft.target_date ? `, aiming for ${draft.target_date}` : ""}${draft.practice ? `, with the daily practice "${draft.practice}"${draft.practice_time ? ` at ${draft.practice_time}` : ""}` : ""}?`;
  }
  if (args.action === "routine_create") {
    const plan = planRoutine(actor, args.steps);
    return plan.ok ? routineCard(plan.steps) : null;
  }
  if (args.action === "tracker_add_row") {
    const found = findTracker(actor, { id: args.id, title: args.title });
    if (!found.ok) return null;
    const row = checkNewRow(actor, found.value.id, args.values);
    return row.ok ? `Add a row to the tracker "${found.value.title}": ${describeCells(row.value.tracker.columns, row.value.cells) || "an empty row"}?` : null;
  }
  if (args.action === "personal_watch_confirm" || args.action === "personal_watch_stop") {
    const row = listPersonalWatches(actor.id).find((item) => item.id === id);
    if (!row) return null;
    return args.action === "personal_watch_stop" ? `Stop watching your ${row.source} for "${row.about}"?` : `Start watching your ${row.source} for "${row.about}" during the day and notify you when there is a match?`;
  }
  if (args.action === "rule_remove") return `Remove your rule for ${args.value ?? "that action"}?`;
  const rule = args.rule ?? "";
  if (rule === "plain") return `Save the rule "${args.text ?? ""}" for ${args.goal ?? "that action"} as ${args.value ?? "ask"}?`;
  const next = args.value ?? "";
  if (rule === MAIL_RULE) return `Change who Home may email for you from "${settingText(actor, rule)}" to "${next || "anyone"}"?`;
  if (rule === UNPROMPTED_RULE) return `Change how often Home sends unprompted messages from "${settingText(actor, rule)}" to "${next}"?`;
  if (!MODE_RULES[rule] || !isAdmin(actor.role) || !["do", "ask", "never"].includes(next)) return null;
  return `Change ${MODE_RULES[rule].label} from "${settingText(actor, rule)}" to "${next}" for everyone in your home?`;
}

/** The policy node's whole decision for one call. `sources` are the person's own words in this conversation. */
export function assistantVerdict(input: { actor: PersonRow; args: AssistantArgs; tainted: boolean; adult: boolean; sources: readonly string[] }): AssistantVerdict {
  const { actor, args } = input;
  const no: AssistantVerdict = { allow: false, reason: "not_available" };
  if (!input.adult || !isAdultRole(actor.role)) return no;
  const action = args.action ?? "";
  if (READS.has(action)) return { allow: true };
  // A change that names no single task of the person's own only returns a list or a not-found line: nothing to confirm.
  if (action === "schedule_update" && findOwnTurnSchedule(actor.id, { id: args.id, match: args.match }).kind !== "one") return { allow: true };
  if (input.tainted) return no;
  const written = plainRuleDecision(plainRules(actor), `assistant.${action}`, { mustAsk: CONFIRM.has(action), role: actor.role });
  if (written === "block") return no;
  // The address is fetched as soon as the watch is made, so it must be one the person wrote themselves.
  if (action === "watch_add" && !(args.url && input.sources.some((text) => text.includes(args.url!)))) return no;
  if (!CONFIRM.has(action) && written !== "ask") return { allow: true };
  const prompt = confirmPrompt(actor, args);
  return prompt === null && written === "ask" && !CONFIRM.has(action) ? { allow: false, reason: "confirm_needed", prompt: `May I ${action.replaceAll("_", " ")}?` }
    : prompt === null ? no : { allow: false, reason: "confirm_needed", prompt };
}

/** One scheduled task as a plain line: its id, its words, whether it is held, and when it runs next. */
function scheduleLine(row: { id: string; text: string; state: string; next_run: string | null; time: string | null }): string {
  return `scheduled task ${row.id}: "${row.text}" (${row.state === "paused" ? "paused" : row.state}${row.next_run ? `, next ${row.next_run}` : row.time ? `, at ${row.time}` : ""})`;
}

function statusText(personId: string): string {
  const lines = [
    ...listVisibleErrands(personId).filter((row) => isOpen(row.status)).map((row) => `errand ${row.id}: "${row.goal}" (${row.visibility === "private" ? "" : "family task, "}${row.status}${row.question ? `; asking: ${row.question} ${row.choices.map((c, i) => `${i}: ${c.title}`).join(", ")}` : ""})`),
    ...listTurnSchedules(personId).filter((row) => row.state === "active").map((row) => `scheduled task ${row.id}: "${row.text}"${row.next_run ? `, next ${row.next_run}` : ""}`),
    ...listWatches(personId).map((row) => `price watch ${row.id}: ${row.label ?? row.url}, at ${row.below} or less (${row.status})`),
    ...listPersonalWatches(personId).filter((row) => row.status === "active").map((row) => `personal ${row.source} watch ${row.id}: ${row.about} (${row.status})`),
  ];
  return lines.length > 0 ? lines.join("\n") : "Nothing is running or waiting.";
}

/** The reply text of one call, or `{ error }` in words the model can pass on. */
async function perform(actor: PersonRow, args: AssistantArgs, companionId: string, conversationId?: string): Promise<string | { error: string }> {
  const fail = (error: string) => ({ error });
  switch (args.action) {
    case "translate_mode": {
      const value = (args.value ?? "").trim();
      const off = value.toLowerCase() === "off";
      if (!conversationId) return fail("there is no conversation to translate in; ask again after the next message");
      const tag = off ? null : REPLY_LANGUAGES.find((t) => t.toLowerCase() === value.toLowerCase()) ?? null;
      if (!off && !tag) return fail("that language is not on my list; try Spanish, French, German, Italian, Portuguese, Japanese or another common one");
      setTranslationMode(actor.id, conversationId, tag);
      return tag ? `Translation mode is on: from now on, translate what the person says into ${replyLanguageName(tag)} and say only the translation. Turn it off when they ask.` : "Translation mode is off. Go back to answering normally.";
    }
    case "status": return statusText(actor.id);
    case "usage": {
      const usage = conversationId ? chatUsage(actor.id, conversationId) : null;
      return usage ? chatUsageText(usage) : fail("there is no saved chat to count here; a temporary chat keeps no figures");
    }
    case "errand_start": {
      const row = await createErrand(actor.id, (args.goal ?? "").trim().slice(0, 500), companionId, args.household === "adults" || args.household === "family" ? args.household : "private");
      if (!args.goal?.trim()) return fail("there is no goal to work on");
      if (row === "refused") return fail("Home can't take that on");
      if (row === "full") return fail("there are already 10 errands open");
      return `Started the errand "${row.goal}". Home works on it in the background. Say it has started and that the result will arrive in Activity; Home sends a notification when it has choices.`;
    }
    case "errand_answer": {
      const row = args.answer !== undefined ? answerTaskQuestion(actor.id, args.id ?? "", args.answer) : answerErrand(actor.id, args.id ?? "", args.choice ?? -1);
      return row ? `Answered. The errand "${row.goal}" goes on.` : fail("that errand has no question waiting");
    }
    case "errand_stop": {
      const row = cancelErrand(actor.id, args.id ?? "");
      return row ? `Stopped the errand "${row.goal}".` : fail("there is no open errand like that");
    }
    case "task_add": {
      const result = createTurnSchedule({ person: actor, text: args.text ?? "", onceAt: args.at, time: args.time, days: args.days, companionId });
      return result.ok ? `Scheduled "${result.task.text}"${result.task.next_run ? `, next run ${result.task.next_run}` : ""}.` : fail(result.text);
    }
    case "task_update": {
      const result = updateTurnSchedule(actor.id, args.id ?? "", { ...(args.text !== undefined ? { text: args.text } : {}), ...(args.at !== undefined ? { onceAt: args.at } : {}), ...(args.time !== undefined ? { time: args.time } : {}), ...(args.days !== undefined ? { days: args.days } : {}) });
      return result.ok ? `Changed it. "${result.task.text}" runs next${result.task.next_run ? ` at ${result.task.next_run}` : ""}.` : fail(result.text);
    }
    case "task_pause": {
      const result = setTurnSchedulePaused(actor.id, args.id ?? "", args.paused !== false);
      if (!result.ok) return fail(result.text);
      return args.paused === false
        ? `It runs again, next${result.task.next_run ? ` at ${result.task.next_run}` : ""}.`
        : `Held. "${result.task.text}" waits until you let it run again.`;
    }
    case "schedule_list": {
      const rows = listTurnSchedules(actor.id);
      return rows.length === 0 ? "You have no scheduled tasks." : rows.map((row) => scheduleLine(row)).join("\n");
    }
    case "schedule_update": {
      const found = findOwnTurnSchedule(actor.id, { id: args.id, match: args.match });
      if (found.kind === "none") return fail("there is no scheduled task like that. Use schedule_list to see them");
      if (found.kind === "many") return `More than one of your scheduled tasks matches. Ask the person which one, then use its id:\n${found.tasks.map((row) => scheduleLine(row)).join("\n")}`;
      const patch = { ...(args.message !== undefined ? { text: args.message } : {}), ...(args.at !== undefined ? { onceAt: args.at } : {}), ...(args.time !== undefined ? { time: args.time } : {}), ...(args.days !== undefined ? { days: args.days } : {}) };
      if (Object.keys(patch).length === 0 && args.paused === undefined) return fail("say what to change: message, time, days or paused");
      if (Object.keys(patch).length > 0) {
        const changed = updateTurnSchedule(actor.id, found.task.id, patch);
        if (!changed.ok) return fail(changed.text);
      }
      if (args.paused !== undefined) {
        const held = setTurnSchedulePaused(actor.id, found.task.id, args.paused);
        if (!held.ok) return fail(held.text);
      }
      const now = findOwnTurnSchedule(actor.id, { id: found.task.id });
      return now.kind === "one" ? `Done. ${scheduleLine(now.task)}` : "Done.";
    }
    case "task_stop": {
      const stopped = cancelTurnSchedule(actor.id, args.id ?? "");
      if (stopped === "not_saved") return fail("I could not confirm that task was stopped. Check Scheduled, then try again.");
      return stopped === "stopped" ? "Stopped that scheduled task." : fail("there is no scheduled task like that");
    }
    case "watch_add": {
      if (!args.url?.startsWith("https://") || !(Number(args.below) > 0)) return fail("a watch needs an https address and a price to wait for");
      const row = await createWatch(actor.id, { url: args.url, below: Number(args.below), ...(args.label ? { label: args.label.slice(0, 120) } : {}) }, undefined, companionId);
      if (row === "full") return fail("there are already 20 price watches");
      if (row === "refused") return fail("price watches are for adults");
      const price = row.observations.at(-1)?.price;
      return price === undefined
        ? `Saved watch ${row.id}, but no price could be read from that page yet.`
        : `Home read ${row.currency ?? ""} ${price} on that page. Watch ${row.id} waits for the person to say that is right (watch_confirm).`;
    }
    case "watch_confirm": return (await confirmWatch(actor.id, args.id ?? "")) ? "Watching that price now." : fail("that watch has nothing to confirm");
    case "watch_stop": return removeWatch(actor.id, args.id ?? "") ? "Stopped watching that price." : fail("there is no price watch like that");
    case "watch_words": {
      const camera = cameraWatchKind(args.text ?? "");
      if (camera) {
        const id = addWalkInWatch(actor, camera);
        return id ? `Saved watch ${id}: I will tell you when ${CAMERA_WATCH_WORDS[camera]}. Ask me to stop that watch any time (personal_watch_stop).` : fail("only an adult owner or admin can ask to be told what a camera sees");
      }
      const parsed = parseWatchSentence(args.text ?? "");
      if (!parsed) return fail("I could not understand that watch request");
      const id = addPersonalWatch(actor.id, { ...parsed, companionId });
      return id ? `Saved personal watch ${id} for ${parsed.source} about ${parsed.about}. Say status to list it, or ask me to stop that personal watch.` : fail("personal watches are for adults");
    }
    case "watch_create": {
      const draft = watchDraftOf(args);
      if (!draft) return fail("that watch is not complete");
      const id = addPersonalWatch(actor.id, { source: draft.source, about: draft.about, from: draft.from, title: draft.title, whatToCheck: draft.what_to_check, everyHours: draft.every_hours, dailyCap: draft.daily_cap, companionId });
      return id ? `Saved watch ${id}: ${draft.title}. It checks every ${draft.every_hours} hours during the day. Say status to list it.` : fail("personal watches are for adults");
    }
    case "tracker_list": {
      const lines = trackerLines(actor);
      return lines.length === 0 ? "There are no trackers yet. tracker_create makes one, or starter chore_chart or habit_tracker." : lines.join("\n");
    }
    case "tracker_create": {
      const made = createTracker(actor, trackerDraftOf(args));
      return made.ok ? `Made the ${made.value.scope === "person" ? "personal" : "household"} tracker "${made.value.title}" (${made.value.id}) with the columns ${made.value.columns.map((c) => c.name).join(", ")}. It is on the Trackers page.` : fail(made.error);
    }
    case "note_add": {
      const written = addNote(actor, { kind: args.kind, text: args.text });
      return written.ok ? `Saved to ${written.value.tracker} (${written.value.date}). It is on the Trackers page, and only you can read it.` : fail(written.error);
    }
    case "goal_add": {
      const made = createGoal(actor, { title: args.title, why: args.why, target_date: args.target_date, practice: args.practice, practice_time: args.time, source: "chat" });
      return made.ok ? `Saved the goal "${made.value.title}" (${made.value.id}). It is on the Goals page${made.value.nudge ? `, with a daily nudge at ${made.value.practice_time}` : ""}.` : fail(made.error);
    }
    case "routine_create": {
      const plan = planRoutine(actor, args.steps);
      if (!plan.ok) return fail(plan.text);
      const made = createRoutine(actor, plan, companionId);
      if (made.ok && made.tasks.length === 0) return "That routine is already set up, so nothing changed. It is in Scheduled tasks.";
      return made.ok ? `Saved the routine as ${made.tasks.length} scheduled task${made.tasks.length === 1 ? "" : "s"}: ${plan.steps.map((step) => `${step.when}, ${step.text}`).join("; ")}. They are in Scheduled tasks.` : fail(made.text);
    }
    case "tracker_add_row": {
      const found = findTracker(actor, { id: args.id, title: args.title });
      if (!found.ok) return fail(found.error);
      const added = addRow(actor, found.value.id, args.values);
      return added.ok ? `Added a row to "${found.value.title}": ${describeCells(found.value.columns, added.value.cells)}.` : fail(added.error);
    }
    case "tracker_tick": {
      if (args.done !== undefined && typeof args.done !== "boolean") return fail("done must be true to tick or false to untick");
      const ticked = tickRowByValues(actor, { id: args.id, title: args.title }, args.values, args.done !== false);
      return ticked.ok ? `${args.done === false ? "Unticked" : "Ticked"} a row in "${ticked.value.tracker.title}": ${describeCells(ticked.value.tracker.columns, ticked.value.row.cells)}.` : fail(ticked.error);
    }
    case "personal_watch_confirm": return `Started your personal watch ${args.id ?? ""}.`;
    case "personal_watch_stop": return removeWalkInWatch(actor, args.id ?? "") || removePersonalWatch(actor.id, args.id ?? "") ? "Stopped that personal watch." : fail("there is no personal watch like that");
    case "media_move": {
      const source = freshMediaPresence(actor)[0];
      if (!source) return fail("nothing is playing on any of your screens");
      const others = ownScreens(actor).filter((row) => row.id !== source.device.id && isDeviceConnected(row.id));
      const wanted = (args.screen ?? "").trim().toLowerCase();
      const target = others.find((row) => row.name.toLowerCase().includes(wanted) && wanted) ?? (others.length === 1 && !wanted ? others[0] : undefined);
      if (!target) return fail(others.length === 0 ? "none of your other screens is on right now" : `which screen? ${others.map((row) => row.name).join(", ")}`);
      const sent = playOnScreen(actor, target.id, { media_id: source.media.media_id, position_s: source.media.position_s });
      return sent === "ok" ? `Playing on ${target.name} now.` : fail("that can't be played on that screen right now");
    }
    case "rules_list":
      return [...Object.keys(MODE_RULES), MAIL_RULE, UNPROMPTED_RULE].map((rule) => `${rule}: ${settingText(actor, rule)}`).concat(plainRules(actor).map((row) => ruleSentence(row.words, row.decision) ?? row.words)).join("\n");
    case "rule_remove": {
      const action = (args.value ?? "").trim();
      const next = plainRules(actor).filter((row) => row.action !== action);
      const result = setValue(actor, `person:${actor.id}`, PLAIN_RULES_KEY, JSON.stringify(next));
      return result.ok ? `Removed the rule for ${action}.` : fail(result.error);
    }
    case "rule_set": {
      const rule = args.rule ?? "";
      if (rule === "plain") {
        const words = (args.text ?? "").trim();
        const parsed = parsePlainRule(words);
        const action = parsed?.action;
        const decision = parsed?.decision;
        if (!words || !action || !decision) return fail("I couldn't understand that rule. Try: ‘Ask me before buying anything.’");
        const next = upsertPlainRule(plainRules(actor), action, decision as WrittenRule["decision"], words);
        const result = setValue(actor, `person:${actor.id}`, PLAIN_RULES_KEY, JSON.stringify(next));
        return result.ok ? `Saved: ${ruleSentence(words, decision as WrittenRule["decision"])}.` : fail(result.error);
      }
      if (rule !== MAIL_RULE && rule !== UNPROMPTED_RULE && !MODE_RULES[rule]) return fail("there is no rule by that name");
      if (rule === UNPROMPTED_RULE && !["off", "quiet", "normal", "chatty"].includes(args.value ?? "")) return fail("choose off, quiet, normal or chatty");
      const result = rule === MAIL_RULE
        ? setValue(actor, `person:${actor.id}`, MAIL_SEND_ALLOWLIST_KEY, args.value ?? "")
        : rule === UNPROMPTED_RULE
          ? setValue(actor, `person:${actor.id}`, UNPROMPTED_DIAL_KEY, args.value)
          : setValue(actor, "household", MODE_RULES[rule]!.key, args.value);
      return result.ok ? `Changed. ${rule} is now ${settingText(actor, rule)}.` : fail(result.error);
    }
    default: return fail("that is not something this tool does");
  }
}

export async function runAssistantTool(input: { actor: PersonRow; args: AssistantArgs; callId: string; companionId?: string | null; conversationId?: string }): Promise<ToolExecutionOutcome> {
  const actor = db.select().from(people).where(eq(people.id, input.actor.id)).get() ?? input.actor;
  const companionId = input.companionId ?? (await import("@/lib/companionsApp")).currentCompanionId(actor);
  const result = await perform(actor, input.args, companionId, input.conversationId);
  const base = { callId: input.callId, packageId: ASSISTANT_TOOL_ID, via: "tool_call" as const, args: input.args as Record<string, unknown> };
  return typeof result === "string"
    ? outcomeOf({ ...base, status: "succeeded", result: { reply: { text: result }, actions: [] } })
    : outcomeOf({ ...base, status: "failed", errorCode: "assistant_refused", userMessage: result.error });
}
