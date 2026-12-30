// The tool registry: a chat tool is declared here once, with what the model sees, who may call it and what running it needs.
// The offer list (lib/projects/tool.ts) and the turn (turnMachine/nodes/model.ts, policy.ts) read these entries. See docs/dev/tool-registry.md.
import type { ToolSpec } from "@/lib/llm";
import type { TurnState } from "@/lib/turnMachine/contract";
import type { PersonRow } from "@/types";
import { runTaint } from "@/lib/accounts/taint";
import { SELF_KNOWLEDGE_TOOL_ID, selfKnowledgeToolSpec } from "@/lib/selfKnowledgeTool";
import { UPTIME_TOOL_ID, uptimeToolSpec, visibleUptimeInstances } from "@/lib/uptime/tool";
import { PAPERLESS_TOOL_ID, paperlessToolSpec } from "@/lib/paperless/tool";
import { CHANGE_VOICE_TOOL_ID, VOICEOVER_TOOL_ID, changeVoiceToolSpec, voiceoverToolSpec, MAKE_INSPIRED_VOICE_TOOL_ID, makeInspiredVoiceToolSpec } from "@/lib/voiceTools";
import { WRITE_PROMPT_TOOL_ID, writePromptToolSpec } from "@/lib/media/writePromptTool";
import { FRAME_TO_PICTURE_TOOL_ID, frameToPictureToolSpec } from "@/lib/videos/frameToPicture";
import { READ_ITEM_TOOL_ID, itemRefsIn, readItemToolSpec, trimItemQuoting } from "@/lib/items/tool";
import { WRITING_FORMAT_TOOL_ID, runtimeFormatCheck, writingFormatForArgs, writingFormatToolSpec } from "@/lib/writingFormats";
import { mayUse } from "@/lib/filter/pass";
import { houseToolSpec } from "@/lib/house/tool";
import { audienceBand } from "@/lib/audience";
import { mealieToolSpec } from "@/lib/mealie/tool";
import { mailToolSpec } from "@/lib/accounts/mailTool";
import { listAccounts } from "@/lib/accounts/store";
import { mailListsToolSpec } from "@/lib/accounts/mailListsTool";
import { calendarToolSpec } from "@/lib/accounts/calendarTool";
import { browserToolSpec } from "@/lib/stack/browserTool";
import { codeToolSpec } from "@/lib/coding/chatTool";
import { householdToolFor } from "@/lib/household";
import { assistantToolSpec } from "@/lib/assistant/tool";
import { guidedStepToolSpec } from "@/lib/guidedSessionTool";
import { hasRunningGuided } from "@/lib/guidedSessionStore";
import { notesToolsFor } from "@/lib/notes/tools";
import { startProjectToolSpec } from "@/lib/projects/tool";

export interface VirtualToolOffer {
  mode: "base" | "conditional" | "off";
  gate?: string;
  bench_row?: string;
  priority?: number;
  reason?: string;
}

interface ToolRecord {
  /** The id the model calls. */
  id: string;
  /** The spec in the offer list and the benches. */
  spec: () => ToolSpec;
  /** The spec one turn sends; null when the turn may not have the tool. */
  turnSpec: (state: TurnState | undefined) => ToolSpec | null;
  offer: VirtualToolOffer;
  /** `roles` "gate": the gate in the tool's own file decides, household overrides included. `flag` is the TurnState boolean the offer gate (toolGates.ts) sets. */
  who: { roles: "any" | "gate" | readonly PersonRow["role"][]; flag: keyof TurnState | null };
  /** "read" changes nothing; "by_action" depends on the call's action. */
  access: "read" | "write" | "by_action";
  undo: "none" | "tool_undo";
  approval: "none" | "confirm" | "spend";
  /** "self": the tool writes its own tool_audit row. */
  audit: "self" | "none";
  /** Account tools only: the actions that read the person's account, and the writes a follow-up round may still ask about. */
  accountReads?: readonly string[];
  accountAsks?: readonly string[];
}

/** A tool the policy node decides from this record alone: no confirmation, no brake. */
export interface PolicyByRecord extends ToolRecord {
  decides: "registry";
  /** "refuse": never runs while untrusted text is in view. */
  taint: "allow" | "refuse";
  refusal: "format_not_here" | "video_not_here" | "item_not_here";
  /** A further per-call rule; false refuses. It may tidy `args`. */
  check?: (state: TurnState, args: Record<string, unknown>) => boolean;
}

/** A tool with its own branch in turnMachine/nodes/policy.ts (cards, confirmations, per-action rules). */
export interface PolicyByBranch extends ToolRecord {
  decides: "own";
}

export type RegisteredTool = PolicyByRecord | PolicyByBranch;

/** A household service tool (lib/household). Its real spec is read from the tool on an offered turn, never when this file loads (import cycle). */
export function householdEntry(id: string, benchRow: string, undoable: { approval?: "confirm" } = {}): RegisteredTool {
  return {
    id,
    spec: () => ({ id, description: id, args: { type: "object", required: ["action"], properties: { action: { type: "string" } } } }),
    turnSpec: (state) => (state?.householdAllowed?.includes(id) ? (householdToolFor(id)?.spec({ actor: state.actor, band: audienceBand(state.actor) }) ?? null) : null),
    offer: { mode: "conditional", gate: `household:${id}`, bench_row: benchRow, priority: 5 },
    who: { roles: "gate", flag: null },
    decides: "own", access: "by_action", undo: "none", approval: undoable.approval ?? "none", audit: "self",
  };
}

/** A notes tool (lib/notes/tools.ts). The turn adds these when the notes gate passes, so they are not in the offer list. */
function notesEntry(id: string, access: "read" | "write"): RegisteredTool {
  const forActor = (actor: { id: string; role: string }) => notesToolsFor(actor as Parameters<typeof notesToolsFor>[0]).find((tool) => tool.id === id) ?? null;
  return {
    id,
    spec: () => forActor({ id: "", role: "adult" })!,
    turnSpec: (state) => (state ? forActor({ id: state.actor.id, role: state.actor.role }) : null),
    offer: { mode: "off", reason: "turnMachine/budget.ts adds it when the notes gate passes" },
    who: { roles: "gate", flag: null },
    decides: "own", access, undo: access === "write" ? "tool_undo" : "none", approval: "none", audit: "self",
  };
}

export const REGISTERED_TOOLS: RegisteredTool[] = [
  // PROJECT-START-01: starts a background project (lib/projects/tool.ts). Its spec is built from the project types registered at boot.
  {
    id: "start_project",
    spec: () => startProjectToolSpec(),
    turnSpec: () => startProjectToolSpec(),
    offer: { mode: "base", priority: 6 },
    who: { roles: "any", flag: null },
    decides: "own", access: "write", undo: "none", approval: "confirm", audit: "self",
  },
  // PERCEPT-54: read-only facts about the companion itself from Home's own pages and settings; nothing a search result could steer.
  {
    id: SELF_KNOWLEDGE_TOOL_ID,
    spec: selfKnowledgeToolSpec,
    turnSpec: () => selfKnowledgeToolSpec(),
    offer: { mode: "conditional", gate: "selfKnowledgeAllowed", bench_row: "self-knowledge-tool", priority: 7 },
    who: { roles: "any", flag: null },
    decides: "registry", access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "format_not_here",
  },
  // AGENT-SVC-01: read-only service status; a tainted run (search results or a page in view) never reaches a service.
  {
    id: UPTIME_TOOL_ID,
    spec: () => ({ id: UPTIME_TOOL_ID, description: "Check whether the household's services are up.", args: { type: "object", required: ["action"], properties: { action: { type: "string" } } } }),
    turnSpec: (state) => (state?.uptimeAllowed ? uptimeToolSpec(visibleUptimeInstances()) : null),
    offer: { mode: "conditional", gate: "uptimeAllowed", bench_row: "uptime-tool", priority: 4 },
    who: { roles: ["owner", "admin", "adult"], flag: "uptimeAllowed" },
    decides: "registry", access: "read", undo: "none", approval: "none", audit: "self", taint: "refuse", refusal: "format_not_here",
  },
  // Read-only search over household documents; a tainted run never reaches them.
  {
    id: PAPERLESS_TOOL_ID,
    spec: () => ({ id: PAPERLESS_TOOL_ID, description: "Search household documents or read one document.", args: { type: "object", required: ["action"], properties: { action: { type: "string" } } } }),
    turnSpec: (state) => (state?.paperlessAllowed ? paperlessToolSpec() : null),
    offer: { mode: "conditional", gate: "paperlessAllowed", bench_row: "paperless-tool", priority: 4 },
    who: { roles: ["owner", "admin", "adult"], flag: "paperlessAllowed" },
    decides: "registry", access: "read", undo: "none", approval: "none", audit: "self", taint: "refuse", refusal: "format_not_here",
  },
  {
    id: VOICEOVER_TOOL_ID,
    spec: voiceoverToolSpec,
    turnSpec: (state) => (state?.voiceoverAllowed ? voiceoverToolSpec() : null),
    offer: { mode: "conditional", gate: "voiceoverAllowed", bench_row: "voiceover-tool", priority: 3 },
    who: { roles: "any", flag: "voiceoverAllowed" },
    decides: "registry", access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "format_not_here",
  },
  {
    id: CHANGE_VOICE_TOOL_ID,
    spec: changeVoiceToolSpec,
    turnSpec: (state) => (state?.voiceoverAllowed ? changeVoiceToolSpec() : null),
    offer: { mode: "conditional", gate: "voiceoverAllowed", bench_row: "change-voice-tool", priority: 3 },
    who: { roles: "any", flag: "voiceoverAllowed" },
    decides: "registry", access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "format_not_here",
  },
  {
    id: MAKE_INSPIRED_VOICE_TOOL_ID,
    spec: makeInspiredVoiceToolSpec,
    turnSpec: (state) => (state?.inspiredVoiceAllowed ? makeInspiredVoiceToolSpec() : null),
    offer: { mode: "conditional", gate: "inspiredVoiceAllowed", bench_row: "make-inspired-voice-tool", priority: 3 },
    who: { roles: "any", flag: "inspiredVoiceAllowed" },
    decides: "registry", access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "format_not_here",
  },
  // WRITE-PROMPT-CHAT-01: makes nothing; only on a turn that may make a picture or a clip. The tool runs `promptCheck` itself.
  {
    id: WRITE_PROMPT_TOOL_ID,
    spec: writePromptToolSpec,
    turnSpec: (state) => (state?.writePromptAllowed ? writePromptToolSpec() : null),
    offer: { mode: "conditional", gate: "mediaWriterAllowed", bench_row: "write-prompt-tool", priority: 4 },
    who: { roles: "any", flag: "writePromptAllowed" },
    decides: "registry", access: "read", undo: "none", approval: "none", audit: "none", taint: "refuse", refusal: "format_not_here",
  },
  {
    id: FRAME_TO_PICTURE_TOOL_ID,
    spec: frameToPictureToolSpec,
    turnSpec: () => frameToPictureToolSpec(),
    offer: { mode: "conditional", gate: "videoFrameToPictureAllowed", bench_row: "video-frame-to-picture-tool", priority: 3 },
    who: { roles: "any", flag: "videoFrameToPictureAllowed" },
    decides: "registry", access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "video_not_here",
  },
  // NEWS-DISCUSS-TOOL: reads only a reference the person typed in this very message; a guessed one is refused before any reader runs.
  {
    id: READ_ITEM_TOOL_ID,
    spec: readItemToolSpec,
    turnSpec: () => readItemToolSpec(),
    offer: { mode: "conditional", gate: "itemReferenceAllowed", bench_row: "read-item", priority: 3 },
    who: { roles: "any", flag: "itemReferenceAllowed" },
    decides: "registry", access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "item_not_here",
    // The model may quote the reference with punctuation around it or pass only the id; both name what the person typed.
    check: (state, args) => {
      const given = typeof args.ref === "string" ? args.ref.trim() : "";
      const typed = itemRefsIn(state.utterance);
      const asked = given ? (typed.find((item) => item.ref === (itemRefsIn(given)[0]?.ref ?? given)) ?? typed.find((item) => item.id === trimItemQuoting(given))) : undefined;
      if (asked) args.ref = asked.ref;
      return !!asked;
    },
  },
  // WRITING-FORMATS-03: refused below a format's min_role; a name that is no installed format is let through and the tool says so.
  {
    id: WRITING_FORMAT_TOOL_ID,
    spec: writingFormatToolSpec,
    turnSpec: (state) => (state ? writingFormatToolSpec({ actor: state.actor, ...(state.trySkill ? { trySkill: state.trySkill } : {}) }) : writingFormatToolSpec()),
    offer: { mode: "conditional", gate: "writingFormatAllowed", bench_row: "writing-format", priority: 3 },
    who: { roles: "any", flag: "writingFormatAllowed" },
    decides: "registry", access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "format_not_here",
    // HOME-10: a runtime skill is checked like an installed format (visible to this person; for a child only when an adult allowed it).
    check: (state, args) => {
      const format = writingFormatForArgs(args);
      const runtime = runtimeFormatCheck(args, state.actor, state.trySkill);
      return !(format && !mayUse(state.actor, format.manifest.id)) && !(runtime.named && !runtime.allowed);
    },
  },
  // Smart home control; sensitive items are adult only and ask first.
  {
    id: "house",
    spec: () => ({ id: "house", description: "Find or control permitted home devices.", args: { type: "object", required: ["action"], properties: { action: { type: "string" } } } }),
    turnSpec: (state) => (state?.houseAllowed && state.houseContext ? houseToolSpec({ ...state.houseContext, actor: { id: state.actor.id, role: state.actor.role as import("@/lib/house/access").HouseActor["role"], band: audienceBand(state.actor) } }) : null),
    offer: { mode: "conditional", gate: "houseAllowed", bench_row: "house-tool", priority: 4 },
    who: { roles: "gate", flag: "houseAllowed" },
    decides: "own", access: "by_action", undo: "tool_undo", approval: "confirm", audit: "self",
  },
  {
    id: "mealie",
    spec: () => ({ id: "mealie", description: "Read the meal plan or search household recipes.", args: { type: "object", required: ["action"], properties: { action: { type: "string" } } } }),
    turnSpec: (state) => (state?.mealieAllowed ? mealieToolSpec() : null),
    offer: { mode: "conditional", gate: "mealieAllowed", bench_row: "mealie-tool", priority: 4 },
    who: { roles: "gate", flag: "mealieAllowed" },
    decides: "own", access: "by_action", undo: "tool_undo", approval: "confirm", audit: "none",
  },
  // MAIL-READ-01: the speaker's own linked mail accounts.
  {
    id: "mail",
    spec: () => ({ id: "mail", description: "Search and read the person's own mail.", args: { type: "object", required: ["action"], properties: { action: { type: "string" } } } }),
    turnSpec: (state) => {
      // MAIL-SEND-01b: draft and send join the schema only when this person has an active mail_send account; reads stay offered on mail_read alone.
      if (!state?.mailAllowed) return null;
      const owned = listAccounts(state.actor.id);
      return mailToolSpec(owned.filter((account) => account.verbs.includes("mail_read") && account.status === "active").map((account) => ({ id: account.id, label: account.label ?? account.account })), { canWrite: owned.some((account) => account.status === "active" && account.verbs.includes("mail_send")), canWho: owned.some((account) => account.status === "active" && account.verbs.includes("contacts_read")) });
    },
    offer: { mode: "conditional", gate: "mailAllowed", bench_row: "mail-tool", priority: 4 },
    who: { roles: "gate", flag: "mailAllowed" },
    decides: "own", access: "by_action", undo: "tool_undo", approval: "confirm", audit: "self",
    accountReads: ["search", "read", "who"], accountAsks: ["archive", "needs_action"],
  },
  {
    id: "mail_lists",
    spec: mailListsToolSpec,
    turnSpec: (state) => (state?.mailListsAllowed ? mailListsToolSpec() : null),
    offer: { mode: "conditional", gate: "mailListsAllowed", bench_row: "mail-lists-tool", priority: 4 },
    who: { roles: "gate", flag: "mailListsAllowed" },
    decides: "own", access: "by_action", undo: "none", approval: "confirm", audit: "self",
    accountReads: ["senders", "vips", "rules_list"], accountAsks: ["unsubscribe"],
  },
  // CAL-TOOL-01: the speaker's own linked calendar account.
  {
    id: "calendar",
    spec: () => ({ id: "calendar", description: "Read and edit the person's own calendar.", args: { type: "object", required: ["action"], properties: { action: { type: "string" } } } }),
    turnSpec: (state) => (state?.calendarAllowed ? calendarToolSpec({ canWrite: listAccounts(state.actor.id).some((account) => account.verbs.includes("calendar_write") && account.status === "active"), calendars: [], familyFree: !state.pairedDevice && !state.deviceId }) : null),
    offer: { mode: "conditional", gate: "calendarAllowed", bench_row: "calendar-tool", priority: 4 },
    who: { roles: "gate", flag: "calendarAllowed" },
    decides: "own", access: "by_action", undo: "tool_undo", approval: "confirm", audit: "self",
    accountReads: ["list", "free"],
  },
  // BROWSER-TOOL-01b: one browser session per conversation and person.
  {
    id: "browser",
    spec: browserToolSpec,
    turnSpec: (state) => (state?.browserAllowed ? browserToolSpec() : null),
    offer: { mode: "conditional", gate: "browserAllowed", bench_row: "browser-tool", priority: 4 },
    who: { roles: "gate", flag: "browserAllowed" },
    decides: "own", access: "by_action", undo: "none", approval: "confirm", audit: "self",
  },
  // PC-CHATCODE-01: coding agents from chat; the real spec comes from the tool on an offered turn.
  {
    id: "code",
    spec: () => ({ id: "code", description: "Coding agents: start, watch and stop coding sessions.", args: { type: "object", required: ["action"], properties: { action: { type: "string" } } } }),
    turnSpec: (state) => (state?.codeAllowed ? codeToolSpec(!!state.codeAttachedSessionId) : null),
    offer: { mode: "conditional", gate: "codeAllowed", bench_row: "code-tool", priority: 4 },
    who: { roles: "gate", flag: "codeAllowed" },
    decides: "own", access: "by_action", undo: "none", approval: "confirm", audit: "none",
  },
  householdEntry("photos", "photos-tool"),
  householdEntry("media", "media-tool", { approval: "confirm" }),
  householdEntry("camera_events", "camera-events-tool"),
  householdEntry("family_files", "family-files-tool"),
  householdEntry("places", "places-tool"),
  householdEntry("printer", "printer-tool", { approval: "confirm" }),
  householdEntry("storage", "storage-tool"),
  householdEntry("money", "money-tool", { approval: "confirm" }),
  // CHAT-ASSIST-01: errands, scheduled tasks, price watches, screen handoff and permission rules; identified adults only.
  {
    id: "assistant",
    spec: assistantToolSpec,
    turnSpec: (state) => (state?.assistantAllowed ? assistantToolSpec() : null),
    offer: { mode: "conditional", gate: "assistantAllowed", bench_row: "ASSIST-BENCH-01", priority: 40 },
    who: { roles: "gate", flag: "assistantAllowed" },
    decides: "own", access: "by_action", undo: "none", approval: "confirm", audit: "none",
  },
  {
    id: "guided_step",
    spec: guidedStepToolSpec,
    turnSpec: (state) => (state?.conversationId && hasRunningGuided(state.actor.id, state.conversationId) ? guidedStepToolSpec() : null),
    offer: { mode: "off", reason: "turnMachine/budget.ts adds it while a guided session runs in the chat" },
    who: { roles: "any", flag: null },
    decides: "own", access: "by_action", undo: "none", approval: "none", audit: "none",
  },
  notesEntry("notes_search", "read"),
  notesEntry("notes_read", "read"),
  notesEntry("notes_list", "read"),
  notesEntry("notes_create", "write"),
  notesEntry("notes_append", "write"),
  notesEntry("notes_capture", "write"),
  notesEntry("notes_propose_edit", "write"),
];

export function registeredTool(name: string): RegisteredTool | undefined {
  return REGISTERED_TOOLS.find((tool) => tool.id === name);
}

/** Why this call may not run, or null when it may. */
export function registeredRefusal(tool: PolicyByRecord, state: TurnState, args: Record<string, unknown>): PolicyByRecord["refusal"] | null {
  const { flag, roles } = tool.who;
  if (flag && !state[flag]) return tool.refusal;
  if (typeof roles !== "string" && !roles.includes(state.actor.role as PersonRow["role"])) return tool.refusal;
  if (tool.taint === "refuse" && runTaint(state.context, state.conversationTaint).untrusted) return tool.refusal;
  if (tool.check && !tool.check(state, args)) return tool.refusal;
  return null;
}
