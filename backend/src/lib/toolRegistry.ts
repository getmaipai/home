// The tool registry: a chat tool is declared here once, with what the model sees, who may call it and what running it needs.
// The offer list (lib/projects/tool.ts) and the turn (turnMachine/nodes/model.ts, policy.ts) read these entries. See docs/dev/tool-registry.md.
import type { VirtualToolOffer } from "@/lib/projects/tool";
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

export interface RegisteredTool {
  name: string;
  /** The spec in the offer list and the benches. */
  listSpec: () => ToolSpec;
  /** The spec one turn sends; null when the turn may not have the tool. */
  turnSpec: (state: TurnState | undefined) => ToolSpec | null;
  offer: VirtualToolOffer;
  /** `flag` is the TurnState boolean the offer gate (toolGates.ts) sets. */
  who: { roles: "any" | readonly PersonRow["role"][]; flag: keyof TurnState | null };
  /** "read" runs with no confirmation and no brake. */
  access: "read" | "write";
  undo: "none" | "tool_undo";
  approval: "none" | "confirm" | "spend";
  /** "self": the tool writes its own tool_audit row. */
  audit: "self" | "none";
  /** "refuse": never runs while untrusted text is in view. */
  taint: "allow" | "refuse";
  refusal: "format_not_here" | "video_not_here" | "item_not_here";
  /** A further per-call rule; false refuses. It may tidy `args`. */
  check?: (state: TurnState, args: Record<string, unknown>) => boolean;
}

export const REGISTERED_TOOLS: readonly RegisteredTool[] = [
  // PERCEPT-54: read-only facts about the companion itself from Home's own pages and settings; nothing a search result could steer.
  {
    name: SELF_KNOWLEDGE_TOOL_ID,
    listSpec: selfKnowledgeToolSpec,
    turnSpec: () => selfKnowledgeToolSpec(),
    offer: { mode: "conditional", gate: "selfKnowledgeAllowed", bench_row: "self-knowledge-tool", priority: 7 },
    who: { roles: "any", flag: null },
    access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "format_not_here",
  },
  // AGENT-SVC-01: read-only service status; a tainted run (search results or a page in view) never reaches a service.
  {
    name: UPTIME_TOOL_ID,
    listSpec: () => ({ id: UPTIME_TOOL_ID, description: "Check whether the household's services are up.", args: { type: "object", required: ["action"], properties: { action: { type: "string" } } } }),
    turnSpec: (state) => (state?.uptimeAllowed ? uptimeToolSpec(visibleUptimeInstances()) : null),
    offer: { mode: "conditional", gate: "uptimeAllowed", bench_row: "uptime-tool", priority: 4 },
    who: { roles: ["owner", "admin", "adult"], flag: "uptimeAllowed" },
    access: "read", undo: "none", approval: "none", audit: "self", taint: "refuse", refusal: "format_not_here",
  },
  // Read-only search over household documents; a tainted run never reaches them.
  {
    name: PAPERLESS_TOOL_ID,
    listSpec: () => ({ id: PAPERLESS_TOOL_ID, description: "Search household documents or read one document.", args: { type: "object", required: ["action"], properties: { action: { type: "string" } } } }),
    turnSpec: (state) => (state?.paperlessAllowed ? paperlessToolSpec() : null),
    offer: { mode: "conditional", gate: "paperlessAllowed", bench_row: "paperless-tool", priority: 4 },
    who: { roles: ["owner", "admin", "adult"], flag: "paperlessAllowed" },
    access: "read", undo: "none", approval: "none", audit: "self", taint: "refuse", refusal: "format_not_here",
  },
  {
    name: VOICEOVER_TOOL_ID,
    listSpec: voiceoverToolSpec,
    turnSpec: (state) => (state?.voiceoverAllowed ? voiceoverToolSpec() : null),
    offer: { mode: "conditional", gate: "voiceoverAllowed", bench_row: "voiceover-tool", priority: 3 },
    who: { roles: "any", flag: "voiceoverAllowed" },
    access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "format_not_here",
  },
  {
    name: CHANGE_VOICE_TOOL_ID,
    listSpec: changeVoiceToolSpec,
    turnSpec: (state) => (state?.voiceoverAllowed ? changeVoiceToolSpec() : null),
    offer: { mode: "conditional", gate: "voiceoverAllowed", bench_row: "change-voice-tool", priority: 3 },
    who: { roles: "any", flag: "voiceoverAllowed" },
    access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "format_not_here",
  },
  {
    name: MAKE_INSPIRED_VOICE_TOOL_ID,
    listSpec: makeInspiredVoiceToolSpec,
    turnSpec: (state) => (state?.inspiredVoiceAllowed ? makeInspiredVoiceToolSpec() : null),
    offer: { mode: "conditional", gate: "inspiredVoiceAllowed", bench_row: "make-inspired-voice-tool", priority: 3 },
    who: { roles: "any", flag: "inspiredVoiceAllowed" },
    access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "format_not_here",
  },
  // WRITE-PROMPT-CHAT-01: makes nothing; only on a turn that may make a picture or a clip. The tool runs `promptCheck` itself.
  {
    name: WRITE_PROMPT_TOOL_ID,
    listSpec: writePromptToolSpec,
    turnSpec: (state) => (state?.writePromptAllowed ? writePromptToolSpec() : null),
    offer: { mode: "conditional", gate: "mediaWriterAllowed", bench_row: "write-prompt-tool", priority: 4 },
    who: { roles: "any", flag: "writePromptAllowed" },
    access: "read", undo: "none", approval: "none", audit: "none", taint: "refuse", refusal: "format_not_here",
  },
  {
    name: FRAME_TO_PICTURE_TOOL_ID,
    listSpec: frameToPictureToolSpec,
    turnSpec: () => frameToPictureToolSpec(),
    offer: { mode: "conditional", gate: "videoFrameToPictureAllowed", bench_row: "video-frame-to-picture-tool", priority: 3 },
    who: { roles: "any", flag: "videoFrameToPictureAllowed" },
    access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "video_not_here",
  },
  // NEWS-DISCUSS-TOOL: reads only a reference the person typed in this very message; a guessed one is refused before any reader runs.
  {
    name: READ_ITEM_TOOL_ID,
    listSpec: readItemToolSpec,
    turnSpec: () => readItemToolSpec(),
    offer: { mode: "conditional", gate: "itemReferenceAllowed", bench_row: "read-item", priority: 3 },
    who: { roles: "any", flag: "itemReferenceAllowed" },
    access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "item_not_here",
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
    name: WRITING_FORMAT_TOOL_ID,
    listSpec: writingFormatToolSpec,
    turnSpec: (state) => (state ? writingFormatToolSpec({ actor: state.actor, ...(state.trySkill ? { trySkill: state.trySkill } : {}) }) : writingFormatToolSpec()),
    offer: { mode: "conditional", gate: "writingFormatAllowed", bench_row: "writing-format", priority: 3 },
    who: { roles: "any", flag: "writingFormatAllowed" },
    access: "read", undo: "none", approval: "none", audit: "none", taint: "allow", refusal: "format_not_here",
    // HOME-10: a runtime skill is checked like an installed format (visible to this person; for a child only when an adult allowed it).
    check: (state, args) => {
      const format = writingFormatForArgs(args);
      const runtime = runtimeFormatCheck(args, state.actor, state.trySkill);
      return !(format && !mayUse(state.actor, format.manifest.id)) && !(runtime.named && !runtime.allowed);
    },
  },
];

export function registeredTool(name: string): RegisteredTool | undefined {
  return REGISTERED_TOOLS.find((tool) => tool.name === name);
}

/** Why this call may not run, or null when it may. */
export function registeredRefusal(tool: RegisteredTool, state: TurnState, args: Record<string, unknown>): RegisteredTool["refusal"] | null {
  const { flag, roles } = tool.who;
  if (flag && !state[flag]) return tool.refusal;
  if (roles !== "any" && !roles.includes(state.actor.role as PersonRow["role"])) return tool.refusal;
  if (tool.taint === "refuse" && runTaint(state.context, state.conversationTaint).untrusted) return tool.refusal;
  if (tool.check && !tool.check(state, args)) return tool.refusal;
  return null;
}
