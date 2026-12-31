// U2b (docs/plans/turn-machine-state-record-2026-09-22.md, "The
// machine"): XState v5 runs the sequencing (ARCH-BUILD-01's verdict,
// dev.md); every node's own semantics live in nodes/*.ts, never here.
// This file is the state table translated directly: one XState state
// per row, invoke wraps the node call (runNode() below owns the
// deadline and the trace entry, both section 11's own requirements),
// and every transition matches the table's own "Exits" column.
import { confirmedReceipt } from "./writeConfirm";
import { isResearchStyle, researchNoNewRound, roundAddedNothing, deepEligible, promoteToDeep, claimDeepRun, budgetForStyle } from "./research";
import { interimUncovered } from "./deepCheck";
import { RESEARCH_SEARCHES_MAX } from "@/lib/researchBudget";
import { setup, fromPromise, assign } from "xstate";
import type { TurnState, NodeName, NodeOutcome, ActionProposal } from "./contract";

type NodeFn<In, Out> = (state: TurnState, input: In, signal: AbortSignal) => Promise<{ outcome: NodeOutcome; output: Out }>;
import { TraceRecorder } from "./trace";
import { nodeSignal, modelNodeDeadlineMs, retryDeadlineMs } from "./deadline";
import { safetyNode, applySafety, safetyRoute, inputSafetyAfterFailure, type SafetyOutput } from "./nodes/safety";
import { carriesCrisisSignal } from "@/lib/safety";
import { commandsNode, type CommandsOutput } from "./nodes/commands";
import { contextNode, applyContext, type ContextOutput } from "./nodes/context";
import { modelNode, rawUtteranceWebsearchCall, ownWordsSearchCall, type ModelOutput } from "./nodes/model";
import { policyNode, type PolicyOutput, type PolicyEntry } from "./nodes/policy";
import { toolNode, type ToolOutput } from "./nodes/tool";
import { retryEligible } from "./nodes/lookupFallback";
import { START_PROJECT_TOOL_ID } from "@/lib/projects/tool";
import { SHOW_IMAGES_TOOL_ID } from "@/lib/answerImages/turn";
import { answerNode, type AnswerInput, type AnswerOutput, type PolicyRefusedReason } from "./nodes/answer";
import { outputGateNode, type OutputGateOutput } from "./nodes/outputGate";
import { planFor } from "@/lib/register";
import { outcomeText } from "@/lib/turnContext";
import { webSearchToolDeadlineMs } from "@/lib/webSearchBudget";
import { accountReadFollowupMustEnd, hasSuccessfulAccountRead } from "./accountReadFollowup";

const IMPL_VERSION = "1";

/** Every invoke goes through this: starts the clock, builds this node's
 * own deadline signal chained off the turn's overall abort (deadline.ts),
 * calls the real node function, and always records one NodeExecution -
 * a thrown error becomes an `{ok: false}` outcome, never a silently
 * missing trace row (section 11: "one NodeExecution per node that ran
 * or was skipped"). */
async function runNode<In, Out>(trace: TraceRecorder, node: NodeName, deadlineMs: number, turnState: TurnState, parentSignal: AbortSignal, input: In, fn: NodeFn<In, Out>): Promise<Out> {
  const startMs = Date.now();
  const { signal, clear } = nodeSignal(parentSignal, deadlineMs);
  try {
    const { outcome, output } = await fn(turnState, input, signal);
    trace.record(node, node, IMPL_VERSION, startMs, Date.now(), outcome);
    if (node === "context" && output && typeof output === "object" && "__stages" in output) {
      const stages = (output as { __stages?: import("./contract").NodeExecution["stages"] }).__stages;
      if (stages) {
        trace.setStages(node, stages);
        turnState.contextStageStats = stages;
        turnState.setContextShadowDuration = (duration) => trace.setStageValue("context", "shadows_ms", duration);
      }
      delete (output as { __stages?: unknown }).__stages;
    }
    turnState.nodes = trace.nodes();
    return output;
  } catch (err) {
    trace.record(node, node, IMPL_VERSION, startMs, Date.now(), { ok: false, code: err instanceof Error ? err.name || "error" : "error" });
    turnState.nodes = trace.nodes();
    throw err;
  } finally {
    clear();
  }
}

export interface MachineInput {
  turnState: TurnState;
  abortSignal: AbortSignal;
  /** Set only when turnNext.ts resumed a confirmed pending ask - the
   * continuation still runs `safety` first (the state record's own
   * order) and reaches `commands`/`context`/`model` unless turnNext.ts
   * itself short-circuits to `policy` directly; carried here so
   * `policy`'s own actor can pass it through even on that shorter
   * path without a second machine definition. */
  preConfirmed?: ActionProposal;
}

interface MachineContext {
  turnState: TurnState;
  trace: TraceRecorder;
  abortSignal: AbortSignal;
  preConfirmed?: ActionProposal;
  roundsUsed: number;
  // T5 / THIN-2G: set once, by the `tool` state, when every call of the first
  // tool round failed and the one retry round is about to run; never cleared,
  // so a second failed round can never start another. `roundsUsed` stays 0
  // until the retry round's own tool round ends, which is how the retry round
  // itself is told apart (retryRound() below).
  retryUsed: boolean;
  // QUERY-WRITER-01: set by the `model` state's own onDone action
  // whenever THIS round's tool_calls came from the query-writer
  // generation (nodes/model.ts's `recoveredMissingCall()`), never from
  // the model's own real call or the raw-utterance builder row. Read
  // once by `policy`'s own onDone (the `queryWriterRefused` guard) to
  // tell "policy refused the query-writer's own answer" apart from an
  // ordinary refusal, then cleared by `queryWriterFallback` itself so
  // the one retry it forces can never loop back through the same
  // check a second time.
  queryWriterUsed: boolean;
  // The last node's raw output, read by that state's own guarded
  // transitions - one shared slot rather than one typed field per
  // node, since only ever one is live at a time (the machine is
  // sequential, never parallel across nodes).
  step: unknown;
  // "Reasoning is a second output": the model node's own extracted
  // span, carried past `answer` (which overwrites `step`) so
  // `output_gate` can still gate it - see the `model` state's own
  // onDone actions.
  modelReasoning: string | undefined;
  // SEARCH-ANSWER-06: text the model wrote beside its tool calls this round; read once,
  // by answerInputFrom(), when policy refuses every call.
  modelDraft: string | undefined;
  // GROUND-02: set once when a refused decorative call was dropped and the model is asked again
  // without tools; a second refusal takes the ordinary path, so this can never loop.
  decorativeDropped?: boolean;
  /** PROJECT-TOOL-REFUSAL-01: set once when a start_project call naming an unregistered type was dropped and the model asked again without tools. */
  projectTypeDropped?: boolean;
  /** UNSEEN-01 (C10): set once when every call policy refused was a tool this person may not use; the model is told it is not available here and words the redirect itself, with no tools offered. */
  notAvailableDropped?: boolean;
  /** A research turn's refused later-round call was dropped once and the answer written from the notes already gathered. */
  researchCallDropped?: boolean;
  // CF-SEARCH-02: set once when the model's search query was refused as ungrounded and the person's own
  // words were searched instead; a second refusal takes the ordinary path, so this can never loop.
  rawSearchTried?: boolean;
}

/** GROUND-02: a tool whose call only decorates the answer (a picture). Refusing its call must never replace the answer. */
function isDecorativeTool(tool: string): boolean {
  return tool === SHOW_IMAGES_TOOL_ID;
}

/** T5 / THIN-2G: true while the one retry round (its model call, its policy
 * check, its tool run) is the round in progress. */
function retryRound(context: MachineContext): boolean {
  return context.retryUsed && context.roundsUsed === 0;
}

/** A spoken turn's retry round runs under a shorter deadline (T5). */
function deadlineFor(context: MachineContext, baseMs: number): number {
  return retryRound(context) ? retryDeadlineMs(baseMs, context.turnState.spoken || context.turnState.planBasis.surfaceClass === "spoken") : baseMs;
}

function proposalsFrom(policy: PolicyOutput): { toRun: ActionProposal[]; parkedAsk: { prompt: string; proposal: ActionProposal; capabilities?: string[]; consequential?: boolean; tapOnly?: boolean; codeStart?: import("@/lib/coding/toolSpec").CodeStart } | null; parkedQueue: { prompt: string; proposal: ActionProposal; capabilities?: string[]; consequential?: boolean; tapOnly?: boolean; codeStart?: import("@/lib/coding/toolSpec").CodeStart }[] } {
  const toRun: ActionProposal[] = [];
  const parked: { prompt: string; proposal: ActionProposal; capabilities?: string[]; consequential?: boolean; tapOnly?: boolean; codeStart?: import("@/lib/coding/toolSpec").CodeStart }[] = [];
  for (const { proposal, decision } of policy.entries) {
    if (decision.allow) toRun.push(proposal);
    else if ((decision.reason === "consent_needed" || decision.reason === "confirm_needed") && decision.ask) parked.push({ prompt: decision.ask.prompt, proposal, capabilities: decision.ask.capabilities, consequential: decision.ask.consequential, tapOnly: decision.ask.tapOnly, codeStart: decision.ask.codeStart });
  }
  return { toRun, parkedAsk: parked[0] ?? null, parkedQueue: parked.slice(1) };
}

/** LOOP-LADDER-01: did the repeat ladder end this run? The tool node carries the verdict as the `loop_ended` errorCode on
 * the round's last outcome, so no state field and no contract change are needed. */
function loopEndedTheRun(outcomes: readonly { errorCode?: string }[] | undefined): boolean {
  return (outcomes ?? []).some((o) => o.errorCode === "loop_ended");
}

export const turnMachine = setup({
  types: {} as {
    context: MachineContext;
    input: MachineInput;
  },
  actors: {
    safety: fromPromise<SafetyOutput, MachineContext>(({ input }) => runNode(input.trace, "safety", input.turnState.budget.deadlines_ms.model, input.turnState, input.abortSignal, { utterance: input.turnState.utterance }, safetyNode)),
    commands: fromPromise<CommandsOutput, MachineContext>(({ input }) => runNode(input.trace, "commands", input.turnState.budget.deadlines_ms.model, input.turnState, input.abortSignal, { utterance: input.turnState.utterance }, commandsNode)),
    context: fromPromise<ContextOutput, MachineContext & { temporary?: boolean }>(({ input }) => runNode(input.trace, "context", input.turnState.budget.deadlines_ms.model, input.turnState, input.abortSignal, { utterance: input.turnState.utterance, temporary: input.temporary }, contextNode)),
    model: fromPromise<ModelOutput, MachineContext>(({ input }) =>
      runNode(
        input.trace,
        "model",
        deadlineFor(input, modelNodeDeadlineMs(input.turnState)),
        input.turnState,
        input.abortSignal,
        { utterance: input.turnState.utterance, toolsAllowed: input.turnState.budget.model_transitions && input.roundsUsed < input.turnState.budget.rounds && !researchNoNewRound(input.turnState) && !accountReadFollowupMustEnd(input.turnState.outcomes), roundsUsed: input.roundsUsed, retry: retryRound(input), notAvailable: input.notAvailableDropped === true },
        modelNode,
      ),
    ),
    policy: fromPromise<PolicyOutput, MachineContext>(({ input }) => {
      const calls = (input.step as { kind: "tool_calls"; calls: import("./contract").ToolCall[] }).calls;
      return runNode(input.trace, "policy", input.turnState.budget.deadlines_ms.model, input.turnState, input.abortSignal, { calls, preConfirmed: input.preConfirmed }, policyNode);
    }),
    tool: fromPromise<ToolOutput, MachineContext>(({ input }) => {
      const { toRun } = proposalsFrom(input.step as PolicyOutput);
      const hasWebSearch = toRun.some(({ request }) => request.tool === "websearch");
      const baseDeadline = hasWebSearch
        ? webSearchToolDeadlineMs(input.turnState.planBasis.band, input.turnState.planBasis.surfaceClass, input.turnState.budget.deadlines_ms.tool)
        : input.turnState.budget.deadlines_ms.tool;
      const toolDeadline = deadlineFor(input, baseDeadline);
      return runNode(input.trace, "tool", toolDeadline, input.turnState, input.abortSignal, { proposals: toRun, deadlineAt: Date.now() + toolDeadline }, toolNode);
    }),
    answer: fromPromise<AnswerOutput, MachineContext>(({ input }) => runNode(input.trace, "answer", input.turnState.budget.deadlines_ms.model, input.turnState, input.abortSignal, input.step as AnswerInput, answerNode)),
    output_gate: fromPromise<OutputGateOutput, MachineContext>(({ input }) =>
      runNode(
        input.trace,
        "output_gate",
        input.turnState.budget.deadlines_ms.model,
        input.turnState,
        input.abortSignal,
        { reply: input.step as AnswerOutput, reasoningIn: input.modelReasoning, reasoningEmit: input.turnState.reasoning.emit, reasoningWithheldFor: input.turnState.reasoning.withheld_for },
        outputGateNode,
      ),
    ),
    // RESEARCH-AUTO-01 (escalation): the interim uncovered check on a promoted deep turn's own notes so far
    // (deepCheck.ts). Run outside runNode (no NodeName for it: wire.ts's stored-node union is fixed), but
    // under the same per-node deadline signal; its own markResearch lines carry the trace.
    deepCheck: fromPromise<string[], MachineContext>(async ({ input }) => {
      const { signal, clear } = nodeSignal(input.abortSignal, input.turnState.budget.deadlines_ms.model);
      try {
        return await interimUncovered(input.turnState, signal);
      } finally {
        clear();
      }
    }),
  },
  guards: {
    // A guard on an actor's own `onDone` evaluates BEFORE that
    // transition's actions run (XState's own order: guard picks the
    // transition, actions then fire), so `context.step` is still the
    // PREVIOUS state's value here - these guards read `event.output`
    // (this done event's own payload) directly instead.
    safetyRefused: ({ event }) => safetyRoute((event as unknown as { output: SafetyOutput }).output) === "refused",
    safetyBlocked: ({ event }) => safetyRoute((event as unknown as { output: SafetyOutput }).output) === "blocked",
    commandsMatched: ({ event }) => ((event as unknown as { output: CommandsOutput }).output).matched === true,
    modelIsToolCalls: ({ event }) => ((event as unknown as { output: ModelOutput }).output).kind === "tool_calls",
    policyHasParkedAsk: ({ event }) => proposalsFrom((event as unknown as { output: PolicyOutput }).output).parkedAsk !== null,
    policyAllRefused: ({ event }) => {
      const { toRun, parkedAsk } = proposalsFrom((event as unknown as { output: PolicyOutput }).output);
      return toRun.length === 0 && parkedAsk === null;
    },
    // QUERY-WRITER-01: the query-writer's own round is always exactly
    // one proposal (tool_choice "required" over websearch alone), so
    // "every proposal refused" here can only mean that one - the
    // ruling's own "grounding refuses it" case (a bare pronoun the
    // query-writer couldn't resolve either). Checked as its own,
    // earlier guard so it wins over the generic policyAllRefused
    // (XState's own array-order guard evaluation) and routes to the
    // raw-utterance retry instead of the honesty line every other
    // all-refused turn gets.
    queryWriterRefused: ({ context, event }) => {
      const { toRun, parkedAsk } = proposalsFrom((event as unknown as { output: PolicyOutput }).output);
      return toRun.length === 0 && parkedAsk === null && context.queryWriterUsed;
    },
    // CF-SEARCH-02 (RULES.md rule 6, owner-approved 2026-10-17): the model's search query was refused as
    // ungrounded ("sports results October 16 2026" for "who won last night"). A read-only lookup is not a dead
    // end: the person's own words are searched, through policy again (age and surface gates, household-name gate,
    // child search rules and grounding all run on the new query). Once per turn; not when the model wrote text
    // beside the call; every other ungrounded tool keeps the refusal line.
    searchQueryUngrounded: ({ context, event }) => {
      const { toRun, parkedAsk } = proposalsFrom((event as unknown as { output: PolicyOutput }).output);
      if (toRun.length > 0 || parkedAsk !== null || context.rawSearchTried || retryRound(context)) return false;
      if (context.modelDraft && context.modelDraft.trim().length > 0) return false;
      const entries = (event as unknown as { output: PolicyOutput }).output.entries;
      if (!(entries.length > 0 && entries.every((e) => !e.decision.allow && e.decision.reason === "ungrounded_args" && e.proposal.request.tool === "websearch"))) return false;
      return ownWordsSearchCall(context.turnState.utterance) !== null;
    },
    // GROUND-02 (rule 6, a failed tool never fails the answer): every call policy refused was a
    // decorative picture call whose arguments were ungrounded. The picture is optional, so the call
    // is dropped and the model answers once more without tools; the honesty line stays for a call
    // whose arguments matter (a search, a write, a lookup). Text the model wrote beside the call is
    // already the answer (answerInputFrom), so this only fires with none.
    decorativeCallDropped: ({ context, event }) => {
      const { toRun, parkedAsk } = proposalsFrom((event as unknown as { output: PolicyOutput }).output);
      if (toRun.length > 0 || parkedAsk !== null || context.decorativeDropped || retryRound(context)) return false;
      if (context.modelDraft && context.modelDraft.trim().length > 0) return false;
      const entries = (event as unknown as { output: PolicyOutput }).output.entries;
      return entries.length > 0 && entries.every((e) => !e.decision.allow && ((e.decision.reason === "ungrounded_args" && isDecorativeTool(e.proposal.request.tool)) || e.decision.reason === "format_not_here"));
    },
    // RESEARCH-RETRY-01 (live run 2026-11-02): a Thinking or Max turn that had already gathered pages made a later search call policy found
    // ungrounded (a garbled query), and the person got the refusal line instead of the answer the notes could support. A failed tool never
    // fails the answer: the refused call is dropped once and the answer is written from what was gathered.
    researchCallDropped: ({ context, event }) => {
      const { toRun, parkedAsk } = proposalsFrom((event as unknown as { output: PolicyOutput }).output);
      const style = context.turnState.answerStyle;
      if (toRun.length > 0 || parkedAsk !== null || context.researchCallDropped || retryRound(context)) return false;
      if (style === undefined || style === "instant" || !context.turnState.outcomes.some((o) => o.status === "succeeded" && o.packageId === "websearch")) return false;
      if (context.modelDraft && context.modelDraft.trim().length > 0) return false;
      const entries = (event as unknown as { output: PolicyOutput }).output.entries;
      return entries.length > 0 && entries.every((e) => !e.decision.allow && (e.decision.reason === "ungrounded_args" || e.decision.reason === "unknown_tool"));
    },
    // PROJECT-TOOL-REFUSAL-01 (rule 6, a failed tool never fails the answer): a start_project call naming a type nothing registered
    // (a "story" on a hub with no writing type) can only fail, so it is dropped like an unknown tool and the model writes the answer itself.
    projectTypeCallDropped: ({ context, event }) => {
      const { toRun, parkedAsk } = proposalsFrom((event as unknown as { output: PolicyOutput }).output);
      if (toRun.length > 0 || parkedAsk !== null || context.projectTypeDropped || retryRound(context)) return false;
      if (context.modelDraft && context.modelDraft.trim().length > 0) return false;
      const entries = (event as unknown as { output: PolicyOutput }).output.entries;
      return entries.some((e) => !e.decision.allow && e.decision.reason === "unknown_project_type") && entries.every((e) => !e.decision.allow && (e.decision.reason === "unknown_project_type" || e.decision.reason === "ungrounded_args" || e.decision.reason === "unknown_tool"));
    },
    // UNSEEN-01 (C10, chat rule 6): a tool this person may not use (a role floor, a grant, the surface) reads as absent. No fixed line is sent:
    // the call is dropped once and the model is told the tool is not available here, so it words the redirect in its own voice. Text the model
    // wrote beside the call is already the answer (answerInputFrom). A second refusal takes the ordinary path, so this can never loop.
    notAvailableCallDropped: ({ context, event }) => {
      const { toRun, parkedAsk } = proposalsFrom((event as unknown as { output: PolicyOutput }).output);
      if (toRun.length > 0 || parkedAsk !== null || context.notAvailableDropped || retryRound(context)) return false;
      if (context.modelDraft && context.modelDraft.trim().length > 0) return false;
      const entries = (event as unknown as { output: PolicyOutput }).output.entries;
      return entries.length > 0 && entries.every((e) => !e.decision.allow && (e.decision.reason === "not_available" || e.decision.reason === "min_role"));
    },
    // RESEARCH-AUTO-01: the model asked for depth. An allowed websearch proposal carrying args.depth "deep", on an Instant turn
    // the age and surface gates let through (deepEligible), claims the household's one deep-run slot (claimDeepRun; a busy slot
    // downgrades this search to quick, no error, no queue). The claim renews this turn's own hold, so the guard stays true only
    // until promoteDeep runs; the promoted turn answers false on its second pass because its style is already thinking.
    deepRequested: ({ context, event }) => {
      const { toRun } = proposalsFrom((event as unknown as { output: PolicyOutput }).output);
      if (!toRun.some((p) => p.request.tool === "websearch" && (p.request.args as { depth?: unknown } | undefined)?.depth === "deep")) return false;
      const state = context.turnState;
      if (!deepEligible({ answerStyle: state.answerStyle, band: state.planBasis.band, surfaceClass: state.planBasis.surfaceClass, bare: state.bare, ephemeral: state.ephemeral, temporary: state.temporary })) return false;
      return claimDeepRun(state.turnId, Date.now());
    },
    // LOOP-LADDER-01: a round the ladder ended (three refusals in a row, then a fourth refused call) gets no further model
    // round: the turn falls through to the answering round instead.
    // GROUNDED-ANSWERS-01: the one search the model made when its unbacked answer was re-asked ran in the phrasing round. Its results get one
    // more phrasing round, whatever the round budget; the model node clears the mark when it takes that round.
    groundingSearchRan: ({ context }) => context.turnState.groundingSearchPending === true && context.turnState.budget.model_transitions,
    moreRoundsAvailable: ({ context, event }) => context.turnState.budget.model_transitions && context.roundsUsed < context.turnState.budget.rounds && !loopEndedTheRun((event as unknown as { output?: ToolOutput } | undefined)?.output?.outcomes),
    // RESEARCH-AUTO-01 (escalation): a turn PROMOTED by depth (never a picked Thinking or Max turn) that has just
    // finished its last Thinking round may grow to the Max rounds: this round found a new source, the research clock
    // still allows a new round and the search cap is not reached. The interim analysis of the notes decides (deepCheck).
    deepExtendWanted: ({ context, event }) => {
      const state = context.turnState;
      if (state.deepPromoted !== true || state.answerStyle !== "thinking") return false;
      if (context.roundsUsed + 1 < state.budget.rounds) return false;
      const roundOutcomes = (event as unknown as { output: ToolOutput }).output.outcomes;
      return !roundAddedNothing(state.outcomes, roundOutcomes) && !researchNoNewRound({ answerStyle: "max", deepPromoted: true, startedAt: state.startedAt }) && (state.researchBudget?.searches ?? 0) < RESEARCH_SEARCHES_MAX;
    },
    // RESEARCH-AUTO-01 (escalation): the escalated Max phase of a promoted deep run keeps going while the rounds,
    // the clock and the twelve-search cap allow; anything else falls through to the ordinary round transitions.
    escalatedDeepRun: ({ context }) => {
      const state = context.turnState;
      if (state.deepPromoted !== true || state.answerStyle !== "max") return false;
      if (context.roundsUsed + 1 >= state.budget.rounds) return false;
      return !researchNoNewRound(state) && (state.researchBudget?.searches ?? 0) < RESEARCH_SEARCHES_MAX;
    },
    // THIN-1B (rule 6) removed SEARCH-EMPTY-01's `toolAllFailed` guard
    // here: it sent a round whose every outcome failed straight to
    // `answer` with a deterministic outage line. A failed tool never fails
    // the answer; that round now reaches `model` like any other (see the
    // tool state's transitions below).
    // PROJECT-PHRASE-01 (2026-09-27, dev.md - closes the live incident
    // PROJECT-PKGTYPE-02/03 and PROJECT-REPLY-01 fixed the symptoms
    // of, without reaching this): a succeeded start_project outcome's
    // own `result.reply.text` is already the complete, correct thing
    // to say (projects/tool.ts's runStartProjectTool()'s own header
    // comment names this as the intended design - "the phrasing round
    // every other tool's outcome already goes through ... relays it,
    // never invents its own number"). The phrasing round itself never
    // implements that intent: `composer.ts`'s phrasingInstruction() is
    // written for a lookup's "answer the question from the results"
    // framing, which is the wrong shape entirely for a "yes" that just
    // started a project - confronted with it, the model echoed
    // fragments of its own instructions back instead of relaying the
    // outcome's own text. Checked before `moreRoundsAvailable` in the
    // tool state's transitions, so a
    // successful start_project call never reaches a phrasing round
    // even when the household's own real budget (qwen3-8b:
    // model_transitions true, rounds: 1) would otherwise always offer
    // one. Scoped to this one tool id on purpose - other tools (timer,
    // remind) also succeed with actions, but their own
    // conversationFixture.ts rows pass through the ordinary phrasing
    // round without this failure mode, so whether this generalizes to
    // a "self-describing outcome" mechanism is a real open design
    // question, not decided here.
    //
    // Reads `output.outcomes.at(-1)` specifically, never `.some(...)`
    // over the whole round (a medium code review, 2026-09-27, caught
    // this: `answerInputFrom()`'s own `from_outcomes` branch builds the
    // reply from `context.turnState.outcomes.at(-1)` alone, so a round
    // whose LAST outcome was something else - a second tool call
    // proposed in the same round as a non-consequential project type,
    // never possible for `start_project` today since every registered
    // type is consequential and a resumed call is always the round's
    // only call, but not something this guard should silently assume
    // stays true - would have this guard fire on an EARLIER
    // start_project outcome while the reply actually built from a
    // different, later one). Checking the round's own last outcome
    // directly keeps this guard's condition identical to what
    // `answerInputFrom()` will actually read, by construction, however
    // many calls the round carried.
    // T5 / THIN-2G: every call of the first tool round failed (a malformed call
    // counts), no failed tool writes, and the round was offered by a budget that
    // lets the model call tools. The retry round needs the failed round's own
    // tools block to stay identical to (a resumed confirmation never had one).
    toolRoundFailed: ({ context, event }) => {
      const output = (event as unknown as { output: ToolOutput }).output;
      // roundsUsed === 0: only the FIRST tool round can be retried, because retryRound()
      // tells the retry round apart by that very count (a failure after an earlier
      // successful round would otherwise run a round with none of the retry floors).
      return !context.retryUsed && context.turnState.budget.model_transitions && context.roundsUsed === 0 && context.turnState.budget.rounds > 0 &&context.turnState.lastTools.length > 0 && retryEligible(output.outcomes);
    },
    // A retry round whose every call policy refused (an ungrounded or
    // unknown tool) is a failed lookup like any other: on to the phrasing round.
    retryRefused: ({ context, event }) => {
      const { toRun, parkedAsk } = proposalsFrom((event as unknown as { output: PolicyOutput }).output);
      return retryRound(context) && toRun.length === 0 && parkedAsk === null;
    },
    toolProvidesOwnReply: ({ event }) => {
      const output = (event as unknown as { output: ToolOutput }).output;
      const last = output.outcomes.at(-1);
      if (last?.packageId === START_PROJECT_TOOL_ID && last.status === "succeeded") return true;
      // A write the person confirmed with a card: its receipt is the whole answer. A phrasing round here has only "yes" to
      // answer, and the model fills it with unrelated text.
      return output.outcomes.length === 1 && last !== undefined && confirmedReceipt(last) !== null;
    },
    // FORM-CHAT-HUB-01: the tool node parked a typed form (TurnState.ask carries fields); the turn ends asking for it.
    toolParkedForm: ({ context }) => context.turnState.ask?.fields !== undefined,
    outputRefused: ({ event }) => ((event as unknown as { output: OutputGateOutput }).output).refused === true,
    hasPreConfirmed: ({ context }) => context.preConfirmed !== undefined,
    // RESEARCH-AUTO-01 (escalation): the interim analysis reported parts of the question the notes do not cover.
    hasUncovered: ({ event }) => ((event as unknown as { output: string[] | undefined }).output?.length ?? 0) > 0,
    // THIN-7C: bare mode and a continuation skip the command router; every other node, the
    // safety node and the output gate included, runs as for any turn.
    bareTurn: ({ context }) => context.turnState.bare === true || context.turnState.continuation !== undefined,
  },
  actions: {
    applySafety: ({ context }) => applySafety(context.turnState, context.step as SafetyOutput),
    applyContext: ({ context }) => applyContext(context.turnState, context.step as ContextOutput),
    recordOutcomes: ({ context }) => {
      context.turnState.outcomes.push(...(context.step as ToolOutput).outcomes);
      context.turnState.toolEvents.push(...(context.step as ToolOutput).toolEvents);
      if (hasSuccessfulAccountRead(context.turnState.outcomes)) context.turnState.budget.rounds = Math.max(context.turnState.budget.rounds, 8);
    },
    // U4c (docs/BACKLOG.md): the plan `turnNext.ts` computed up front
    // used a static `evidence: { choices: 0, sources: 0, deliverable:
    // false }` because nothing had run yet - correct at that point, but
    // never revisited once a tool round actually returns something,
    // so a written question with a real source never reached the
    // evidence-sized (360 words / 24 sentences) row. Runs immediately
    // after `recordOutcomes` so `turnState.outcomes` already holds this
    // round's real results; re-derives `sources` (the total Source
    // count across every succeeded outcome so far) and `deliverable`
    // (whether any succeeded outcome's result carried a real `actions`
    // entry - a plugin that did something, not only looked something
    // up) from that real evidence, through the exact same `planFor()`
    // call turnNext.ts made, via `turnState.planBasis` - never a
    // second, divergent plan computation. `choices` stays 0: no
    // `ToolExecutionOutcome`/`PluginResult` field today reports "more
    // than one candidate the household must pick between," so there is
    // no real evidence to derive it from yet (named, not guessed).
    // Runs on every tool-round completion, so a budget allowing more
    // than one round keeps the plan current each time; today's 8B
    // budget (`rounds: 1`) means this runs at most once per turn.
    derivePlanFromEvidence: ({ context }) => {
      const succeeded = context.turnState.outcomes.filter((o) => o.status === "succeeded");
      const sources = succeeded.reduce((n, o) => n + (o.sources?.length ?? 0), 0);
      const deliverable = succeeded.some((o) => (o.result?.actions?.length ?? 0) > 0);
      context.turnState.plan = planFor({ ...context.turnState.planBasis, evidence: { choices: 0, sources, deliverable } });
    },
    recordCommandOutcome: ({ context }) => {
      const step = context.step as CommandsOutput;
      if (step.matched && !step.whoAnswer && !step.offerAnswer) {
        context.turnState.outcomes.push(step.outcome);
        // GENUI-05: the matched package's accepted blocks, in the turn's tool events.
        if (step.blockEvents?.length) context.turnState.toolEvents.push(...step.blockEvents);
      }
    },
    // `policy`'s own actor reads `context.step` for the calls to
    // evaluate (the model node's own shape, "tool_calls"); a resumed
    // continuation never ran the model this turn, so this builds that
    // same shape from the one proposal turnNext.ts already resolved.
    stepFromPreConfirmed: assign(({ context }) => ({
      step: { kind: "tool_calls", calls: [{ tool: context.preConfirmed!.request.tool, args: context.preConfirmed!.request.args, id: context.preConfirmed!.request.callId, ...(context.preConfirmed!.formResume ? { formResume: true } : {}), ...(context.preConfirmed!.redactArgs ? { redactArgs: true } : {}) }] },
    })),
    // The policy state's own "asked" exit: stores the parked proposal
    // on TurnState.ask (the contract's own field) so turnNext.ts can
    // persist it (setPendingAsk) and word it into the turn's reply -
    // the state record's "stores the pending ask on the conversation
    // as today."
    parkAsk: ({ context }) => {
      const { parkedAsk, parkedQueue } = proposalsFrom(context.step as PolicyOutput);
      if (parkedAsk) {
        context.turnState.ask = { kind: "confirm", prompt: parkedAsk.prompt, packageId: parkedAsk.proposal.request.tool, args: parkedAsk.proposal.request.args, capabilities: parkedAsk.capabilities, consequential: parkedAsk.consequential, ...(parkedAsk.tapOnly ? { tapOnly: true } : {}), ...(parkedAsk.codeStart ? { codeStart: parkedAsk.codeStart } : {}), ...(parkedAsk.proposal.redactArgs ? { fromForm: true } : {}), ...(parkedQueue.length ? { writeQueue: parkedQueue.map((item) => ({ kind: "confirm", prompt: item.prompt, packageId: item.proposal.request.tool, args: item.proposal.request.args, capabilities: item.capabilities, consequential: item.consequential, ...(item.tapOnly ? { tapOnly: true } : {}), ...(item.codeStart ? { codeStart: item.codeStart } : {}), ...(item.proposal.redactArgs ? { fromForm: true } : {}) })) } : {}) };
      }
    },
    // "Reasoning is a second output": output_gate is the one node that
    // knows the turn's FINAL reasoning outcome (context's own emit/
    // withheld_for, possibly downgraded to "gate"), but the model
    // node's own NodeExecution is already written by the time
    // output_gate runs - "so the replay bench and the weekly report
    // can prove a minor's row never carried a reasoning event," the
    // design puts this outcome on the model node's own trace entry
    // rather than a ninth node, so it's patched onto that entry here,
    // the one place both the trace and the final outcome are in hand.
    // THIN-0M: keep the whole-reply check that refused the answer, and the
    // input's own crisis signal when the safety node threw, so the refusal
    // still offers the crisis resources.
    applyOutputRefusal: ({ context }) => {
      const output = context.step as OutputGateOutput;
      if (output.refused && output.safety) context.turnState.outputSafety = output.safety;
    },
    applySafetyFailure: ({ context }) => {
      const input = inputSafetyAfterFailure(context.turnState.utterance);
      if (input) {
        context.turnState.safety = input;
        context.turnState.crisis = carriesCrisisSignal(input);
      }
    },
    // RESEARCH-AUTO-01: the instant round's discarded call opened the Thinking rounds: the turnState takes the promoted style and
    // budget (promoteToDeep), so the re-entered first model round runs the research pipeline exactly as a picked Thinking turn.
    promoteDeep: ({ context }) => {
      const promoted = promoteToDeep({ budget: context.turnState.budget });
      context.turnState.answerStyle = promoted.answerStyle;
      context.turnState.budget = promoted.budget;
      context.turnState.deepPromoted = true;
    },
    // RESEARCH-AUTO-01 (escalation): the interim analysis found an uncovered part while the last promoted round was
    // still adding sources: the turn takes the Max style and rounds (budgetForStyle plus the toggled reasoning room,
    // the same line promoteToDeep applies), so the machine goes on with the next research round under the max rules.
    escalateToTwelve: ({ context }) => {
      const budget = budgetForStyle(context.turnState.budget, "max");
      context.turnState.answerStyle = "max";
      context.turnState.budget = { ...budget, thinking_budget_tokens: budget.thinking_budget_tokens_toggled };
    },
    // RESEARCH-AUTO-01 (escalation): an escalated round keeps its findings in the notes and the source ledger and
    // clears the round window, and the search cache starts fresh: the phase re-asks the open question, and neither
    // the turn's repeat screen nor a cached answer for an earlier query may send it away.
    startFreshEscalatedRound: ({ context }) => {
      const { __resetSearchCacheForTests } = require("@/lib/packageHost") as { __resetSearchCacheForTests: () => void };
      __resetSearchCacheForTests();
      context.turnState.outcomes = [];
    },
    applyReasoningTrace: ({ context }) => {
      const output = context.step as OutputGateOutput;
      const modelEntry = [...context.turnState.nodes].reverse().find((n) => n.node === "model");
      if (modelEntry) modelEntry.reasoning = output.reasoning;
    },
  },
}).createMachine({
  id: "turn",
  context: ({ input }) => ({ turnState: input.turnState, trace: new TraceRecorder(), abortSignal: input.abortSignal, preConfirmed: input.preConfirmed, roundsUsed: 0, retryUsed: false, queryWriterUsed: false, step: null, modelReasoning: undefined, modelDraft: undefined }),
  initial: "safety",
  states: {
    safety: {
      invoke: {
        src: "safety",
        input: ({ context }) => context,
        onDone: [
          { guard: "safetyRefused", actions: [assign(({ event }) => ({ step: event.output })), "applySafety"], target: "refused" },
          { guard: "safetyBlocked", actions: [assign(({ event }) => ({ step: event.output })), "applySafety"], target: "blocked" },
          // Continuations (turn-machine-state-record's own "the next
          // turn's safety state runs first, then the pending ask is
          // consumed before commands"): turnNext.ts sets
          // context.preConfirmed only when it already matched this
          // turn's utterance to an affirmative and read the stored
          // proposal, so safety having run is what makes this jump
          // sound, never a shortcut that skips it.
          {
            guard: "hasPreConfirmed",
            actions: [assign(({ event }) => ({ step: event.output })), "applySafety", "stepFromPreConfirmed"],
            target: "policy",
          },
          { guard: "bareTurn", actions: [assign(({ event }) => ({ step: event.output })), "applySafety"], target: "context" },
          { actions: [assign(({ event }) => ({ step: event.output })), "applySafety"], target: "commands" },
        ],
        onError: { target: "refused", actions: [assign({ step: () => ({ safety: { action: "refuse" } }) }), "applySafetyFailure"] },
      },
    },
    commands: {
      invoke: {
        src: "commands",
        input: ({ context }) => context,
        onDone: [
          // recordCommandOutcome (a review): a matched command's own
          // outcome joins state.outcomes the same way a tool call's
          // does, so turnNext.ts can tell "command" from "model" by the
          // last outcome's `via` instead of guessing from outcomes.length
          // alone (which a command match previously left at 0).
          { guard: "commandsMatched", actions: [assign(({ event }) => ({ step: event.output })), "recordCommandOutcome"], target: "answer" },
          { target: "context" },
        ],
      },
    },
    context: {
      invoke: {
        src: "context",
        input: ({ context }) => context,
        onDone: { actions: [assign(({ event }) => ({ step: event.output })), "applyContext"], target: "model" },
      },
    },
    model: {
      invoke: {
        src: "model",
        input: ({ context }) => context,
        // Every branch also stashes the model's own reasoning span
        // (undefined when `context` said not to emit, or none came
        // back) on the context's own modelReasoning slot - `answer`'s
        // own output overwrites `step` before `output_gate` ever runs,
        // so this is the one place that can still see it there.
        onDone: [
          // QUERY-WRITER-01: `queryWriterUsed` reads THIS round's own
          // output directly (never carried over from an earlier round -
          // a real model call or a plain builder row both leave it
          // undefined/false, matching ModelOutput's own optional field).
          { guard: "modelIsToolCalls", actions: [assign(({ event }) => ({ step: event.output, modelReasoning: event.output.reasoning, queryWriterUsed: (event.output as ModelOutput & { kind: "tool_calls" }).queryWriterUsed === true, modelDraft: (event.output as ModelOutput & { kind: "tool_calls" }).draft }))], target: "policy" },
          { actions: assign(({ event }) => ({ step: event.output, modelReasoning: event.output.reasoning })), target: "answer" },
        ],
      },
    },
    policy: {
      invoke: {
        src: "policy",
        input: ({ context }) => context,
        onDone: [
          { guard: "policyHasParkedAsk", actions: [assign(({ event }) => ({ step: event.output })), "parkAsk"], target: "asked" },
          // QUERY-WRITER-01: checked before the generic policyAllRefused
          // (see that guard's own comment) - never assigns `step` from
          // the refused policy output, since queryWriterFallback builds
          // its own fresh one.
          { guard: "queryWriterRefused", target: "queryWriterFallback" },
          { guard: "searchQueryUngrounded", actions: assign(({ context }) => ({ rawSearchTried: true, step: { kind: "tool_calls" as const, calls: [ownWordsSearchCall(context.turnState.utterance)!] } })), target: "policy", reenter: true },
          // T5: nothing the retry round called could run; on to the phrasing round
          // (roundsUsed 1 is what makes the next model call the phrasing one).
          { guard: "retryRefused", actions: assign({ roundsUsed: ({ context }) => context.roundsUsed + 1 }), target: "model" },
          { guard: "decorativeCallDropped", actions: assign(({ context }) => ({ decorativeDropped: true, roundsUsed: Math.max(context.roundsUsed + 1, context.turnState.budget.rounds), modelDraft: undefined })), target: "model" },
          { guard: "projectTypeCallDropped", actions: assign(({ context }) => ({ projectTypeDropped: true, roundsUsed: Math.max(context.roundsUsed + 1, context.turnState.budget.rounds), modelDraft: undefined })), target: "model" },
          { guard: "researchCallDropped", actions: assign(({ context }) => ({ researchCallDropped: true, roundsUsed: Math.max(context.roundsUsed + 1, context.turnState.budget.rounds), modelDraft: undefined })), target: "model" },
          { guard: "notAvailableCallDropped", actions: assign(({ context }) => ({ notAvailableDropped: true, roundsUsed: Math.max(context.roundsUsed + 1, context.turnState.budget.rounds), modelDraft: undefined })), target: "model" },
          { guard: "policyAllRefused", actions: assign(({ event }) => ({ step: event.output })), target: "answer" },
          // RESEARCH-AUTO-01: before the ordinary tool fallback - the discarded instant-round call never runs; the model round is
          // re-entered with the promoted style (roundsUsed stays 0, so the first-round note and all four rounds are ahead).
          { guard: "deepRequested", actions: [assign({ step: null, modelDraft: undefined, roundsUsed: 0 }), "promoteDeep"], target: "model" },
          { actions: assign(({ event }) => ({ step: event.output })), target: "tool" },
        ],
      },
    },
    // QUERY-WRITER-01: the ruling's own "fall back to the raw utterance
    // as today" - a synchronous `always` transition, back
    // through `policy` (never straight to `tool`) so the raw utterance
    // still clears a real grounding check rather than skipping it - it
    // always does (it IS the utterance's own terms), the same reason
    // this retry can never loop: `queryWriterUsed` is cleared here, so
    // a second miss on the SAME turn (today's `budget.rounds: 1` means
    // there is no second round to reach this from, but the guard is
    // false either way once this fires) takes the ordinary
    // policyAllRefused path instead of retrying forever.
    queryWriterFallback: {
      always: {
        actions: assign({
          step: ({ context }) => ({ kind: "tool_calls" as const, calls: [rawUtteranceWebsearchCall(context.turnState.utterance)] }),
          queryWriterUsed: false,
        }),
        target: "policy",
      },
    },
    tool: {
      invoke: {
        src: "tool",
        input: ({ context }) => context,
        onDone: [
          // Deliberately the same three actions as the no-guard
          // fallback below (both land on `answer` with the tool
          // round's own output recorded) - kept as two literal arrays
          // rather than one shared reference (a review, 2026-09-24,
          // flagged the duplication) because XState's own action-array
          // typing is resolved per onDone entry from `createMachine`'s
          // still-open generic at this point in the file; a future edit
          // to what "record a finished tool round" does must be applied
          // to both.
          // THIN-1B (rule 6): there is no `toolAllFailed` exit any more. A
          // round whose every outcome failed (or found nothing) goes on to
          // the answering round like any other, where model.ts answers from
          // what it knows and ends with the fixed band line; the failed
          // result itself is never handed to the model.
          // PROJECT-PHRASE-01: same three actions as the no-guard fallback
          // below (see the comment above on why this stays two literal
          // arrays, not a shared reference) - checked here, before
          // `moreRoundsAvailable` ever runs, so a successful
          // start_project outcome always lands on `answer` directly,
          // never on a phrasing round `model` invocation.
          { guard: "toolParkedForm", actions: [assign(({ event }) => ({ step: event.output })), "recordOutcomes"], target: "asked" },
          {
            guard: "toolProvidesOwnReply",
            actions: [assign(({ event }) => ({ step: event.output })), "recordOutcomes", "derivePlanFromEvidence"],
            target: "answer",
          },
          // T5 / THIN-2G: one more offered round (roundsUsed is not advanced, so
          // the model call is offered, not the phrasing round) when every call of
          // this round failed; then the existing phrasing round.
          {
            guard: "toolRoundFailed",
            actions: [assign(({ event }) => ({ step: event.output, retryUsed: true })), "recordOutcomes", "derivePlanFromEvidence"],
            target: "model",
          },
          // RESEARCH-AUTO-01 (escalation): before `moreRoundsAvailable` - a promoted deep turn on its last Thinking
          // round asks the interim analysis first; the round is recorded exactly as that entry records it.
          {
            guard: "deepExtendWanted",
            actions: [assign(({ event }) => ({ step: event.output })), "recordOutcomes", "derivePlanFromEvidence"],
            target: "deepCheck",
          },
          // RESEARCH-AUTO-01 (escalation): an escalated round hands its findings to the notes and the source ledger,
          // clears the round window and starts the next round against a fresh search cache.
          {
            guard: "escalatedDeepRun",
            actions: [assign(({ event }) => ({ step: event.output })), "recordOutcomes", "derivePlanFromEvidence", "startFreshEscalatedRound", assign({ roundsUsed: ({ context }) => context.roundsUsed + 1 })],
            target: "model",
          },
          // GROUNDED-ANSWERS-01: the phrasing round's own re-search (see the guard); the next model call is a phrasing round again.
          { guard: "groundingSearchRan", actions: [assign(({ event }) => ({ step: event.output })), "recordOutcomes", "derivePlanFromEvidence"], target: "model" },
          {
            guard: "moreRoundsAvailable",
            actions: [
              assign(({ event }) => ({ step: event.output })),
              // RESEARCH-TIER-01: a research round that found nothing new ends the searching; the next model call is the answering round.
              // RESEARCH-CLOCK-01: so does a round that ends after 70% of the style's cap.
              // LOOP-LADDER-01: so does a round the repeat ladder ended, whatever the style.
              assign({ roundsUsed: ({ context, event }) => ((isResearchStyle(context.turnState.answerStyle, context.turnState.budget) && (researchNoNewRound(context.turnState) || (context.turnState.researchBudget?.searches ?? 0) >= RESEARCH_SEARCHES_MAX || roundAddedNothing(context.turnState.outcomes, (event as unknown as { output: ToolOutput }).output.outcomes))) || loopEndedTheRun((event as unknown as { output?: ToolOutput } | undefined)?.output?.outcomes) ? context.turnState.budget.rounds : context.roundsUsed + 1) }),
              "recordOutcomes",
              "derivePlanFromEvidence",
            ],
            target: "model",
          },
          { actions: [assign(({ event }) => ({ step: event.output })), "recordOutcomes", "derivePlanFromEvidence"], target: "answer" },
        ],
      },
    },
    answer: {
      invoke: {
        src: "answer",
        input: ({ context }) => ({ ...context, step: answerInputFrom(context) }),
        onDone: { actions: assign(({ event }) => ({ step: event.output })), target: "output_gate" },
      },
    },
    // RESEARCH-AUTO-01 (escalation): the interim uncovered check for a promoted deep turn. Uncovered parts grow the
    // turn to the Max style and the machine goes on with the next research round (roundsUsed + 1); anything else
    // (covered, no notes, a failed or timed-out check) sends the turn straight to the answering round as today.
    deepCheck: {
      invoke: {
        src: "deepCheck",
        input: ({ context }) => context,
        onDone: [
          { guard: "hasUncovered", actions: ["escalateToTwelve", assign({ roundsUsed: ({ context }) => context.roundsUsed + 1 })], target: "model" },
          { actions: assign({ roundsUsed: ({ context }) => context.turnState.budget.rounds }), target: "model" },
        ],
        onError: { target: "model", actions: assign({ roundsUsed: ({ context }) => context.turnState.budget.rounds }) },
      },
    },
    output_gate: {
      invoke: {
        src: "output_gate",
        input: ({ context }) => context,
        onDone: [
          { guard: "outputRefused", actions: [assign(({ event }) => ({ step: event.output })), "applyReasoningTrace", "applyOutputRefusal"], target: "refused" },
          { actions: [assign(({ event }) => ({ step: event.output })), "applyReasoningTrace"], target: "done" },
        ],
      },
    },
    asked: { type: "final" },
    done: { type: "final" },
    refused: { type: "final" },
    blocked: { type: "final" },
    cancelled: { type: "final" },
  },
});

/** Builds the `answer` node's own input from whichever upstream state
 * reached it - the one place that has to know all five producers
 * (nodes/answer.ts's own doc comment), so no other state does. A code
 * review (2026-09-22) caught the fifth, `policy`'s own all-refused exit
 * (PolicyOutput, "entries"), missing entirely - it has neither
 * CommandsOutput's "matched" nor ModelOutput's "kind", so it fell
 * through to the empty-text fallback at the bottom. Checked first here
 * since `policyAllRefused` is the only state that can ever reach
 * `answer` with a PolicyOutput step. */
function answerInputFrom(context: MachineContext): AnswerInput {
  const step = context.step;
  if (step && typeof step === "object" && "entries" in step) {
    const p = step as PolicyOutput;
    const refused: PolicyEntry | undefined = p.entries.find((e) => !e.decision.allow);
    const reason = refused && !refused.decision.allow ? refused.decision.reason : "min_role";
    // A refusal that knows what was wrong says so: a draft written beside the call may claim the action ran.
    if (refused && !refused.decision.allow && refused.decision.say) return { kind: "model_text", text: refused.decision.say };
    // SEARCH-ANSWER-06: a failed tool never fails the answer. When the model wrote text beside
    // a call policy found ungrounded or unknown, that text is the answer and the call is
    // dropped; the refusal line is for a generation that produced none. Every other reason
    // (age, surface, crisis, temporary, household, consent) keeps its line, and the text
    // still passes output_gate like any reply.
    const onlyCallFaults = p.entries.length > 0 && p.entries.every((e) => e.decision.allow || e.decision.reason === "ungrounded_args" || e.decision.reason === "unknown_tool" || e.decision.reason === "unknown_project_type" || e.decision.reason === "not_available" || e.decision.reason === "format_not_here");
    if (onlyCallFaults && context.modelDraft && context.modelDraft.trim().length > 0) {
      return { kind: "model_text", text: context.modelDraft };
    }
    return { kind: "policy_refused", reason: reason as PolicyRefusedReason };
  }
  if (step && typeof step === "object" && "matched" in step && (step as CommandsOutput).matched) {
    const c = step as Extract<CommandsOutput, { matched: true }>;
    return { kind: "immediate", text: c.text, speech: c.speech, language: c.language, outcome: c.outcome };
  }
  if (step && typeof step === "object" && "kind" in step) {
    const s = step as ModelOutput;
    if (s.kind === "text") return { kind: "model_text", text: s.text };
    // DEADLINE-01: a generation that never finished at all - kept
    // distinct from "text" with an empty string, which used to reach
    // here and deliver a real, silent empty reply.
    if (s.kind === "model_failed") return { kind: "model_failed", failure: s.failure };
  }
  if (context.turnState.outcomes.length > 0) {
    const outcomes = context.turnState.outcomes;
    // PROJECT-REPLY-01 (2026-09-27, dev.md): this is what a resumed/
    // preConfirmed action's reply is built from whenever no further
    // model round follows this tool round (a failed outcome, or a
    // budget whose model_transitions is off / round already spent -
    // most successful turns instead go on to a phrasing round, see
    // dev.md's own account). outcomeText() (turnContext.ts) reads a
    // succeeded outcome's own `result.reply.text` (and other result
    // data) first, falling back to `userMessage` last - that fallback
    // alone used to be all this read, which is empty on every SUCCESS
    // outcome (`userMessage` is only ever set on a failure branch, e.g.
    // runStartProjectTool()'s own unknown_project_type/invalid_params/
    // project_refused cases), throwing away a confirmed start_project's
    // real "Starting <title> now..." reply whenever this branch was
    // the one actually building the final text.
    const lastText = confirmedReceipt(outcomes.at(-1)!) ?? outcomeText(outcomes.at(-1)!);
    return { kind: "from_outcomes", text: lastText, outcomes };
  }
  return { kind: "model_text", text: "" };
}
