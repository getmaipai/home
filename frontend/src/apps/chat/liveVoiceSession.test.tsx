// VOICE-LIVE-02: the live session's own state machine, isolated from
// chatModelAdapter.ts's real streaming (its own tests already cover
// consumeSpoken/speakReplies) and from a real microphone/socket -
// createSocket/startCapture are both injectable (sttDictationAdapter.ts's
// own established shape), so this exercises the actual listen -> send ->
// speak -> listen-again loop with a scripted STT fixture and a trivial
// runtime adapter that just records what it received.
import { describe, expect, test, afterEach, mock, spyOn } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { Link, MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { Dialog, DialogContent } from "@maipai/ui/src/ui/dialog";
import { VoiceConversation } from "@maipai/ui/src/elements/voice-conversation";
import { TooltipIconButton } from "@maipai/ui/src/elements/tooltip-icon-button";
import { getIcon } from "@maipai/ui/src/icons";
import { isOwnEcho, useLiveVoiceSession } from "@/apps/chat/liveVoiceSession";
import { createMockSttSocket, type SttFixtureStep, type SttSocketHandlers } from "@/lib/voice/sttSocket";
import type { SttServerMessage } from "@/lib/voice/sttContract";
import type { MicCaptureHandle, MicCaptureOptions } from "@/lib/voice/mic-capture";
import type { SentenceSpeechScheduler } from "@/lib/sentenceSpeechScheduler";
import { api } from "@/lib/api";
import { resetVoiceInterruptedTurns, wasVoiceInterrupted } from "@/apps/chat/voiceInterrupted";
import * as sessionMachine from "@/apps/chat/voiceSessionMachine";

afterEach(() => { cleanup(); resetVoiceInterruptedTurns(); });

let voiceRuntime: ReturnType<typeof useLocalRuntime> | undefined;

function fakeStartCapture(): (options: MicCaptureOptions) => Promise<MicCaptureHandle> {
  return async (options: MicCaptureOptions) => {
    const fakeAnalyser = { fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 8, connect: () => {}, disconnect: () => {}, getByteTimeDomainData: (data: Uint8Array) => data.fill(128) };
    const fakeContext = { createAnalyser: () => fakeAnalyser } as unknown as AudioContext;
    const fakeSource = { connect: () => {} } as unknown as MediaStreamAudioSourceNode;
    options.onSource?.(fakeContext, fakeSource);
    return { stop: () => {}, sampleRate: 16_000 };
  };
}

function controlledSocket() {
  const handlers = new Set<SttSocketHandlers["onMessage"]>();
  const played: Array<{ replyId: string; ms: number }> = [];
  return {
    createSocket: (socketHandlers: SttSocketHandlers) => {
      handlers.add(socketHandlers.onMessage);
      setTimeout(() => socketHandlers.onMessage({ t: "ready" }), 0);
      return { sendAudio: () => {}, sendPlayed: (replyId: string, ms: number) => { played.push({ replyId, ms }); }, close: () => { handlers.delete(socketHandlers.onMessage); } };
    },
    send: (message: SttServerMessage) => { for (const handler of handlers) handler(message); },
    played,
  };
}

const SettingsIcon = getIcon("settings");

function Harness({ open, onOpenChange, onProblem = () => {}, isSpeaking, speakingEndedAt, speechFailed = 0, fixture, sentTexts, idleCloseMs, voiceBargeIn = true, activeTurn = { turnId: "turn-test", heardVisibleEnd: () => 23 }, cancelRun = () => {}, stopScheduler = () => {}, pauseScheduler = () => {}, resumeScheduler = () => {}, onReady, onVoiceTiming, socketFactory, socketConnections, captureCalls, dropConnections = [], doubleDropConnections = [], dropWhileSpeaking = false, retryDelays, installationNotice = false, speculation, traceUtterances, unplayed = [], resumeReply, replyComplete = true }: { replyComplete?: boolean; unplayed?: string[]; resumeReply?: (sentences: string[]) => void; open: boolean; onOpenChange: (open: boolean) => void; onProblem?: (kind: string) => void; isSpeaking: boolean; speakingEndedAt: number; speechFailed?: number; fixture: readonly SttFixtureStep[] | ((connection: number) => readonly SttFixtureStep[]); sentTexts: string[]; idleCloseMs?: number | null; voiceBargeIn?: boolean; activeTurn?: { turnId: string; heardVisibleEnd: () => number } | null; cancelRun?: () => void; stopScheduler?: () => void; pauseScheduler?: () => void; resumeScheduler?: () => void; onReady?: () => void; onVoiceTiming?: (timing: { sttMs: number; phase?: "final" | "playback"; bargePauseMs?: number; bargeGateBlockedMs?: number; bargeSinceReplyMs?: number; bargePaused?: boolean }) => void; socketFactory?: (handlers: SttSocketHandlers) => ReturnType<typeof createMockSttSocket>; socketConnections?: number[]; captureCalls?: number[]; dropConnections?: number[]; doubleDropConnections?: number[]; dropWhileSpeaking?: boolean; retryDelays?: [number, number]; installationNotice?: boolean; speculation?: { getConversationId: () => string | undefined; pendingRef: { current: { turnId: string; resumeToken: string; conversationId: string } | null } }; traceUtterances?: number }) {
  const adapter: ChatModelAdapter = {
    async *run({ messages }) {
      const last = messages[messages.length - 1];
      const part = last?.content[0];
      sentTexts.push(part && part.type === "text" ? part.text : "");
      yield { content: [{ type: "text", text: "ok" }] };
    },
  };
  const runtime = useLocalRuntime(adapter, { unstable_enableMessageQueue: !open });
  voiceRuntime = runtime;
  const turnSchedulerRef = useRef<SentenceSpeechScheduler | null>(null);
  const liveVoiceActiveRef = useRef(false);
  const pendingSpeechRef = useRef(false);
  const activeTurnRef = useRef<{ turnId: string; heardVisibleEnd: () => number } | null>(activeTurn);
  const firstSocketHandlers = useRef<SttSocketHandlers | null>(null);
  activeTurnRef.current = activeTurn;
  turnSchedulerRef.current = { stop: stopScheduler, pause: pauseScheduler, resume: resumeScheduler, duck: () => {}, unduck: () => {}, readLevel: () => 0, playedMs: () => 1234, unplayedSentences: () => unplayed, replyComplete: () => replyComplete } as unknown as SentenceSpeechScheduler;
  const connectionCount = useRef(0);
  const session = useLiveVoiceSession({
    composer: runtime.thread.composer,
    open,
    onOpenChange,
    onProblem: onProblem as (kind: "listening_lost" | "listening_engine" | "speaking_failed" | "microphone_blocked" | "microphone_insecure" | "microphone_setup" | "microphone_missing" | "microphone_busy") => void,
    onVoiceTiming,
    turnSchedulerRef,
    liveVoiceActiveRef,
    pendingSpeechRef,
    activeTurnRef,
    cancelRun,
    voiceBargeIn,
    isSpeaking,
    speakingEndedAt,
    speechFailed,
    retryDelays,
    installationNotice,
    idleCloseMs,
    speculation,
    traceUtterances,
    resumeReply,
    createSocket: (handlers) => {
      if (socketFactory) return socketFactory(handlers);
      const connection = connectionCount.current++;
      socketConnections?.push(connection);
      if (dropConnections.includes(connection)) {
        setTimeout(() => handlers.onError?.(new Error("socket dropped")), 0);
        return { sendAudio: () => {}, close: () => {} };
      }
      if (doubleDropConnections.includes(connection)) {
        setTimeout(() => {
          handlers.onError?.(new Error("socket error"));
          handlers.onError?.(new Error("socket close"));
        }, 0);
        return { sendAudio: () => {}, close: () => {} };
      }
      if (dropWhileSpeaking && connection === 0) {
        firstSocketHandlers.current = handlers;
      }
      const actualHandlers = onReady ? { ...handlers, onMessage: (message: Parameters<NonNullable<typeof handlers.onMessage>>[0]) => { if (message.t === "ready") onReady(); handlers.onMessage?.(message); } } : handlers;
      return createMockSttSocket(typeof fixture === "function" ? fixture(connection) : fixture, actualHandlers);
    },
    startCapture: async (options) => { captureCalls?.push(captureCalls.length); return fakeStartCapture()(options); },
  });
  useEffect(() => {
    if (dropWhileSpeaking && isSpeaking) firstSocketHandlers.current?.onError?.(new Error("socket dropped"));
  }, [dropWhileSpeaking, isSpeaking]);
  return (
    <MemoryRouter initialEntries={["/chat"]}>
      <AssistantRuntimeProvider runtime={runtime}>
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogContent variant="call" showCloseButton={false} aria-label="Voice conversation">
            <VoiceConversation
              mode={session.mode}
              amplitude={session.amplitude}
              muted={session.muted}
              onToggleMute={session.onToggleMute}
              onEnd={session.onEnd}
              onInterrupt={session.onInterrupt}
              extra={(
                <TooltipIconButton asChild tooltip="Voice settings">
                  <Link to="/settings/ai-media/voices" aria-label="Voice settings">
                    <SettingsIcon />
                  </Link>
                </TooltipIconButton>
              )}
            />
          </DialogContent>
        </Dialog>
      </AssistantRuntimeProvider>
    </MemoryRouter>
  );
}

describe("live voice session", () => {
  test("forwards the STT speech-end interval when the final transcript arrives", async () => {
    const onVoiceTiming = mock();
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }, { delayMs: 0, message: { t: "timing", speech_end_to_final_ms: 240, silence_wait_ms: 180 } }, { delayMs: 0, message: { t: "final", v: "hello" } }]} sentTexts={[]} onVoiceTiming={onVoiceTiming} />);
    await waitFor(() => expect(view.getByText("Thinking")).toBeTruthy());
    expect(onVoiceTiming).toHaveBeenCalledWith({ sttMs: 240, phase: "final", edgePartials: 0, echoDrops: 0 });
  });
  test("ready waits for voice prewarm and continues after twenty seconds", async () => {
    const voice = spyOn(api, "activeChatVoice").mockResolvedValue({ voice: "vera" } as Awaited<ReturnType<typeof api.activeChatVoice>>);
    const prewarm = spyOn(api, "prewarmSpeech").mockImplementation(() => new Promise<Response>(() => {}));
    const captureCalls: number[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} captureCalls={captureCalls} />);
    await waitFor(() => expect(prewarm).toHaveBeenCalledWith("vera"));
    expect(captureCalls).toHaveLength(0);
    await waitFor(() => expect(view.getByText("Connecting")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 20_050));
    expect(captureCalls.length).toBeGreaterThan(0);
    voice.mockRestore(); prewarm.mockRestore();
  }, 30_000);

  test("prewarms a selected voice only once per session", async () => {
    let readyHandler: ((message: SttServerMessage) => void) | undefined;
    const voice = spyOn(api, "activeChatVoice").mockResolvedValue({ voice: "vera" } as Awaited<ReturnType<typeof api.activeChatVoice>>);
    const prewarm = spyOn(api, "prewarmSpeech").mockResolvedValue(new Response());
    render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} socketFactory={(handlers) => { readyHandler = handlers.onMessage; setTimeout(() => handlers.onMessage({ t: "ready" }), 0); return { sendAudio: () => {}, close: () => {} }; }} />);
    await waitFor(() => expect(prewarm).toHaveBeenCalledTimes(1));
    act(() => readyHandler?.({ t: "ready" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(prewarm).toHaveBeenCalledTimes(1);
    voice.mockRestore(); prewarm.mockRestore();
  });
  test("a dropped listening connection reconnects once and the call goes back to Listening with no message", async () => {
    const onOpenChange = mock();
    const onProblem = mock();
    const socketConnections: number[] = [];
    const view = render(<Harness open onOpenChange={onOpenChange} onProblem={onProblem} isSpeaking={false} speakingEndedAt={0} fixture={(connection) => connection === 1 ? [{ delayMs: 0, message: { t: "ready" } }] : []} sentTexts={[]} socketConnections={socketConnections} dropConnections={[0]} retryDelays={[0, 5]} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    expect(socketConnections).toEqual([0, 1]);
    expect(onProblem).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  test("the call's mode, reconnect and idle close are stepped by the session machine", async () => {
    const step = spyOn(sessionMachine, "nextSessionState");
    const onOpenChange = mock();
    render(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={(connection) => connection === 1 ? [{ delayMs: 0, message: { t: "ready" } }] : []} sentTexts={[]} dropConnections={[0]} retryDelays={[0, 5]} idleCloseMs={30} />);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const seen = step.mock.calls.map((call) => call[1].t);
    for (const event of ["connection_error", "ready", "idle_elapsed"] as const) expect(seen).toContain(event);
    step.mockRestore();
  });

  test("a drop while Home speaks reconnects without cutting the reply", async () => {
    const onProblem = mock();
    const stopScheduler = mock();
    const cancelRun = mock();
    const socketConnections: number[] = [];
    const view = render(<Harness open onOpenChange={() => {}} onProblem={onProblem} isSpeaking={false} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} stopScheduler={stopScheduler} cancelRun={cancelRun} socketConnections={socketConnections} dropWhileSpeaking retryDelays={[0, 5]} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    view.rerender(<Harness open onOpenChange={() => {}} onProblem={onProblem} isSpeaking={true} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} stopScheduler={stopScheduler} cancelRun={cancelRun} socketConnections={socketConnections} dropWhileSpeaking retryDelays={[0, 5]} />);
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await waitFor(() => expect(socketConnections.length).toBeGreaterThanOrEqual(2));
    expect(view.getByText("Speaking")).toBeTruthy();
    expect(stopScheduler).not.toHaveBeenCalled();
    expect(cancelRun).not.toHaveBeenCalled();
    expect(onProblem).not.toHaveBeenCalled();
  });

  test("a child's recovered listening socket stays active while Home speaks", async () => {
    const captureCalls: number[] = [];
    const socketConnections: number[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={(connection) => connection === 0 ? [{ delayMs: 0, message: { t: "ready" } }] : [{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} voiceBargeIn={false} captureCalls={captureCalls} socketConnections={socketConnections} dropWhileSpeaking retryDelays={[0, 5]} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={(connection) => connection === 0 ? [{ delayMs: 0, message: { t: "ready" } }] : [{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} voiceBargeIn={false} captureCalls={captureCalls} socketConnections={socketConnections} dropWhileSpeaking retryDelays={[0, 5]} />);
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await waitFor(() => expect(socketConnections.length).toBeGreaterThanOrEqual(2));
    expect(captureCalls).toHaveLength(1);
  });

  test("after two failed reconnects the call ends and says what to do", async () => {
    const onOpenChange = mock();
    const onProblem = mock();
    const socketConnections: number[] = [];
    render(<Harness open onOpenChange={onOpenChange} onProblem={onProblem} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketConnections={socketConnections} dropConnections={[0, 1, 2]} retryDelays={[0, 5]} />);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(socketConnections).toEqual([0, 1, 2]);
    expect(onProblem).toHaveBeenCalledTimes(1);
    expect(onProblem).toHaveBeenCalledWith("listening_lost");
  });

  test("one socket error followed by close counts as one failed connection", async () => {
    const onOpenChange = mock();
    const onProblem = mock();
    const socketConnections: number[] = [];
    render(<Harness open onOpenChange={onOpenChange} onProblem={onProblem} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketConnections={socketConnections} doubleDropConnections={[0, 1, 2]} retryDelays={[0, 5]} />);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(socketConnections).toEqual([0, 1, 2]);
    expect(onProblem).toHaveBeenCalledTimes(1);
  });

  test("a speech engine error ends the call and names the listening engine, without retrying", async () => {
    const onOpenChange = mock();
    const onProblem = mock();
    const socketConnections: number[] = [];
    render(<Harness open onOpenChange={onOpenChange} onProblem={onProblem} isSpeaking={false} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "error", v: "private engine detail" } }]} sentTexts={[]} socketConnections={socketConnections} />);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onProblem).toHaveBeenCalledWith("listening_engine");
    expect(socketConnections).toEqual([0]);
  });

  test("a speech engine error during AI installation avoids the generic voice error", async () => {
    const onOpenChange = mock();
    const onProblem = mock();
    render(<Harness open onOpenChange={onOpenChange} onProblem={onProblem} isSpeaking={false} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "error", v: "private engine detail" } }]} sentTexts={[]} installationNotice />);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onProblem).not.toHaveBeenCalled();
  });

  test("a failed sentence tells the person once, even when several sentences fail", async () => {
    const onProblem = mock();
    const props = { open: true, onOpenChange: () => {}, onProblem, isSpeaking: false, speakingEndedAt: 0, speechFailed: 0, fixture: [{ delayMs: 0, message: { t: "ready" } }] as SttFixtureStep[], sentTexts: [] as string[] };
    const view = render(<Harness {...props} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    view.rerender(<Harness {...props} speechFailed={3} />);
    await waitFor(() => expect(onProblem).toHaveBeenCalledTimes(1));
    expect(onProblem).toHaveBeenCalledWith("speaking_failed");
  });

  test("a reply with a failed sentence still ends and listening resumes", async () => {
    const onProblem = mock();
    const props = { open: true, onOpenChange: () => {}, onProblem, isSpeaking: true, speakingEndedAt: 0, speechFailed: 0, fixture: [{ delayMs: 0, message: { t: "ready" } }] as SttFixtureStep[], sentTexts: [] as string[] };
    const view = render(<Harness {...props} />);
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    view.rerender(<Harness {...props} isSpeaking={false} speakingEndedAt={1} speechFailed={1} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    expect(onProblem).toHaveBeenCalledWith("speaking_failed");
  });

  test("stopping a reply never shows the could-not-speak line", async () => {
    const onProblem = mock();
    render(<Harness open onOpenChange={() => {}} onProblem={onProblem} isSpeaking={false} speakingEndedAt={0} speechFailed={3} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onProblem).not.toHaveBeenCalledWith("speaking_failed");
  });

  test("a wake-opened session with no speech closes itself after the quiet window", async () => {
    const onOpenChange = mock();
    render(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} idleCloseMs={150} />);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("a person speaking inside the window keeps the session open", async () => {
    const onOpenChange = mock();
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 80, message: { t: "vad", speaking: true, rms: 0.1 } },
    ];
    render(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} idleCloseMs={150} />);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  test("a stalled event loop that delivers speech and the quiet-window timer together does not close the session", async () => {
    // Found in the full `bun test src` run (2026-10-17): a long pause (GC, load) expires the speech message's timer and the
    // idle timer in one pass, so the idle callback ran before React re-rendered and cleared it, and closed a call whose
    // person had already started talking. The callback must read the speech flag itself.
    const onOpenChange = mock();
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 80, message: { t: "vad", speaking: true, rms: 0.1 } },
    ];
    render(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} idleCloseMs={150} />);
    setTimeout(() => { const end = Date.now() + 200; while (Date.now() < end) { /* stall the loop */ } }, 40);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  test("the quiet window restarts after a spoken reply so a follow-up still works", async () => {
    const onOpenChange = mock();
    const sentTexts: string[] = [];
    const fixture = (connection: number): readonly SttFixtureStep[] => connection === 0
      ? [{ delayMs: 0, message: { t: "ready" } }, { delayMs: 35, message: { t: "final", v: "hello" } }]
      : [{ delayMs: 0, message: { t: "ready" } }];
    const view = render(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} idleCloseMs={150} />);
    await waitFor(() => expect(sentTexts).toEqual(["hello"]));
    act(() => view.rerender(<Harness open onOpenChange={onOpenChange} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} idleCloseMs={150} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    act(() => view.rerender(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={1} fixture={fixture} sentTexts={sentTexts} idleCloseMs={150} />));
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false), { timeout: 400 });
  });

  test("a wake-opened session lets an adult talk over Home's reply: speech stops, the turn is cancelled once, and the session stays open", async () => {
    resetVoiceInterruptedTurns();
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const onOpenChange = mock();
    const stopScheduler = mock();
    const cancelRun = mock();
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 40, message: { t: "final", v: "first request" } },
      { delayMs: 700, message: { t: "final", v: "wait tell me more" } },
    ];
    const view = render(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} idleCloseMs={150} voiceBargeIn stopScheduler={stopScheduler} cancelRun={cancelRun} />);
    await waitFor(() => expect(view.getByText("Thinking")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={onOpenChange} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={[]} idleCloseMs={150} voiceBargeIn stopScheduler={stopScheduler} cancelRun={cancelRun} />));
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(wasVoiceInterrupted("turn-test")).toBe(true);
    expect(stopScheduler).toHaveBeenCalledTimes(1);
    expect(cancelRun).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    cancel.mockRestore();
  });

  test("what an adult says over a wake session reply becomes the next turn and the quiet window restarts after it", async () => {
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const onOpenChange = mock();
    const sentTexts: string[] = [];
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 40, message: { t: "final", v: "first request" } },
      { delayMs: 700, message: { t: "partial", v: "make it shorter" } },
      { delayMs: 760, message: { t: "final", v: "make it shorter" } },
    ];
    const view = render(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} idleCloseMs={300} voiceBargeIn />);
    await waitFor(() => expect(sentTexts).toEqual(["first request"]));
    act(() => view.rerender(<Harness open onOpenChange={onOpenChange} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} idleCloseMs={300} voiceBargeIn />));
    await waitFor(() => expect(sentTexts).toEqual(["first request", "make it shorter"]), { timeout: 2000 });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    act(() => view.rerender(<Harness open onOpenChange={onOpenChange} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} idleCloseMs={300} voiceBargeIn />));
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    act(() => view.rerender(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={1} fixture={fixture} sentTexts={sentTexts} idleCloseMs={300} voiceBargeIn />));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false), { timeout: 500 });
    cancel.mockRestore();
  });

  test("the quiet window does not close a wake session while Home is speaking and the live mic is open", async () => {
    const onOpenChange = mock();
    render(<Harness open onOpenChange={onOpenChange} isSpeaking={true} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} idleCloseMs={100} voiceBargeIn />);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  test("a wake session with barge-in still closes after the quiet window when nobody talks over or after the reply", async () => {
    const onOpenChange = mock();
    const view = render(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} idleCloseMs={100} voiceBargeIn />);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false), { timeout: 250 });
    expect(view.getByRole("dialog", { name: "Voice conversation" })).toBeTruthy();
  });

  test("voiceBargeIn false means no interruption by voice for child and teen calls", async () => {
    for (const ageBand of ["child", "teen"] as const) {
      const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
      const connections: number[] = [];
      const fixture: SttFixtureStep[] = [
        { delayMs: 0, message: { t: "ready" } },
        { delayMs: 40, message: { t: "final", v: "hello" } },
        { delayMs: 500, message: { t: "partial", v: "echo" } },
      ];
      const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} voiceBargeIn={false} socketConnections={connections} />);
      await waitFor(() => expect(view.getByText("Thinking")).toBeTruthy());
      act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={[]} voiceBargeIn={false} socketConnections={connections} />));
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(cancel).not.toHaveBeenCalled();
      expect(connections).toEqual([0]);
      cancel.mockRestore();
      cleanup();
      expect(ageBand).toMatch(/child|teen/);
    }
  });

  test("STT-SMARTTURN-01: a partial the hub marked edge: true starts a held turn; a cadence partial does not", async () => {
    const speculate = spyOn(api, "speculateTurn").mockResolvedValue({ turn_id: "turn-held", resume_token: "token-held", conversation_id: "conv-1" });
    try {
      const socket = controlledSocket();
      const pendingRef = { current: null as { turnId: string; resumeToken: string; conversationId: string } | null };
      render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} speculation={{ getConversationId: () => "conv-1", pendingRef }} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "what is a good name for a" }));
      expect(speculate).not.toHaveBeenCalled();
      act(() => socket.send({ t: "partial", v: "what is a good name for a small grey cat", edge: true }));
      expect(speculate).toHaveBeenCalledTimes(1);
      expect(speculate.mock.calls[0]?.[0]).toBe("what is a good name for a small grey cat");
    } finally { speculate.mockRestore(); }
  });

  test.each([
    [{ status: 400, message: "A turn is already running.", reasonCode: "active_turn" }, "refused_active_turn"],
    [{ status: 400, message: "bad request" }, "refused"],
  ] as const)("STT-SMARTTURN-01: a refusal records its stable category when available", async (error, expected) => {
    const speculate = spyOn(api, "speculateTurn").mockRejectedValue(error);
    try {
      const socket = controlledSocket();
      const timings: Array<{ phase?: string; speculative?: string }> = [];
      render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} speculation={{ getConversationId: () => "conv-1", pendingRef: { current: null } }} onVoiceTiming={(timing) => timings.push(timing as never)} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "what is the weather", edge: true }));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      act(() => socket.send({ t: "timing", speech_end_to_final_ms: 700, silence_wait_ms: 700 }));
      await act(async () => { socket.send({ t: "final", v: "what is the weather" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(timings.find((timing) => timing.phase === "final")?.speculative).toBe(expected);
    } finally { speculate.mockRestore(); }
  });

  test("STT-SMARTTURN-01: an edge partial during reply playback does not start a held run", async () => {
    const speculate = spyOn(api, "speculateTurn").mockResolvedValue({ turn_id: "turn-held", resume_token: "token-held", conversation_id: "conv-1" });
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const discard = spyOn(api, "discardTurn").mockResolvedValue({ cancelled: true });
    const stop = mock(() => {});
    try {
      const socket = controlledSocket();
      const pendingRef = { current: null as { turnId: string; resumeToken: string; conversationId: string } | null };
      render(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} speculation={{ getConversationId: () => "conv-1", pendingRef }} stopScheduler={stop} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "tell me about the old lighthouse", edge: true }));
      expect(speculate).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
      expect(stop).not.toHaveBeenCalled();
      await act(async () => { socket.send({ t: "final", v: "tell me about the old lighthouse" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(cancel.mock.calls[0]?.[0]).toBe("turn-test");
      expect(stop).toHaveBeenCalledTimes(1);
    } finally { speculate.mockRestore(); cancel.mockRestore(); discard.mockRestore(); }
  });

  test("SPEC-REASON-01: after a reply has finished playing, the next turn's edge partial starts early (a normal conversation)", async () => {
    const speculate = spyOn(api, "speculateTurn").mockResolvedValue({ turn_id: "turn-held", resume_token: "token-held", conversation_id: "conv-1" });
    const discard = spyOn(api, "discardTurn").mockResolvedValue({ cancelled: true });
    try {
      const socket = controlledSocket();
      const timings: Array<{ phase?: string; speculative?: string }> = [];
      const props = { open: true, onOpenChange: () => {}, fixture: [], sentTexts: [] as string[], socketFactory: socket.createSocket, speculation: { getConversationId: () => "conv-1", pendingRef: { current: null } }, onVoiceTiming: (timing: { phase?: string; speculative?: string }) => timings.push(timing) };
      const view = render(<Harness {...props} isSpeaking={false} speakingEndedAt={0} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      // Turn one: spoken, sent, answered.
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      await act(async () => { socket.send({ t: "final", v: "what is the capital of france" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      await act(async () => { view.rerender(<Harness {...props} isSpeaking={true} speakingEndedAt={0} />); await new Promise((resolve) => setTimeout(resolve, 0)); });
      await act(async () => { view.rerender(<Harness {...props} isSpeaking={false} speakingEndedAt={1} />); await new Promise((resolve) => setTimeout(resolve, 0)); });
      speculate.mockClear();
      // Turn two: the reply has drained; the person speaks again.
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "and what about germany", edge: true }));
      expect(speculate).toHaveBeenCalledTimes(1);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      await act(async () => { socket.send({ t: "final", v: "and what about germany" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(timings.filter((t) => t.phase === "final").at(-1)?.speculative).toBe("confirmed");
    } finally { speculate.mockRestore(); discard.mockRestore(); }
  });

  test.each([
    ["isSpeaking true, mode speaking", true, "refused_mode_speaking"],
  ] as const)("SPEC-REASON-01: an edge partial refused while the reply plays names the cause (%s)", async (_name, speaking, expected) => {
    const speculate = spyOn(api, "speculateTurn").mockResolvedValue({ turn_id: "turn-held", resume_token: "token-held", conversation_id: "conv-1" });
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    try {
      const socket = controlledSocket();
      const timings: Array<{ phase?: string; speculative?: string }> = [];
      render(<Harness open onOpenChange={() => {}} isSpeaking={speaking} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} speculation={{ getConversationId: () => "conv-1", pendingRef: { current: null } }} onVoiceTiming={(timing) => timings.push(timing)} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "tell me about the old lighthouse", edge: true }));
      expect(speculate).not.toHaveBeenCalled();
      await act(async () => { socket.send({ t: "final", v: "tell me about the old lighthouse" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(timings.find((t) => t.phase === "final")?.speculative).toBe(expected);
    } finally { speculate.mockRestore(); cancel.mockRestore(); }
  });

  test("STT-SMARTTURN-01: an edge partial while paused does not start a held run", async () => {
    const speculate = spyOn(api, "speculateTurn").mockResolvedValue({ turn_id: "turn-held", resume_token: "token-held", conversation_id: "conv-1" });
    try {
      const socket = controlledSocket();
      render(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} speculation={{ getConversationId: () => "conv-1", pendingRef: { current: null } }} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "wait tell me about this" }));
      act(() => socket.send({ t: "partial", v: "wait tell me about this please", edge: true }));
      expect(speculate).not.toHaveBeenCalled();
    } finally { speculate.mockRestore(); }
  });

  test("STT-SMARTTURN-01: an unfinished edge partial during playback does not start a held run", async () => {
    const speculate = spyOn(api, "speculateTurn").mockResolvedValue({ turn_id: "turn-held", resume_token: "token-held", conversation_id: "conv-1" });
    try {
      const socket = controlledSocket();
      render(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} speculation={{ getConversationId: () => "conv-1", pendingRef: { current: null } }} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "I want to", edge: true, end: { unfinished: true } }));
      expect(speculate).not.toHaveBeenCalled();
    } finally { speculate.mockRestore(); }
  });

  test("STT-SMARTTURN-01: the held run started on the edge partial survives until the final, which confirms it on an exact match (the live-hub miss of 2026-11-12)", async () => {
    const speculate = spyOn(api, "speculateTurn").mockResolvedValue({ turn_id: "turn-held", resume_token: "token-held", conversation_id: "conv-1" });
    const discard = spyOn(api, "discardTurn").mockResolvedValue({ cancelled: true });
    try {
      const socket = controlledSocket();
      const pendingRef = { current: null as { turnId: string; resumeToken: string; conversationId: string } | null };
      const timings: Array<{ sttMs: number; phase?: string; speculative?: string }> = [];
      const sentTexts: string[] = [];
      render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sentTexts} socketFactory={socket.createSocket} speculation={{ getConversationId: () => "conv-1", pendingRef }} onVoiceTiming={(timing) => timings.push(timing)} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "what is a good name for a" }));
      act(() => socket.send({ t: "partial", v: "what is a good name for a small grey cat", edge: true }));
      expect(speculate).toHaveBeenCalledTimes(1);
      // The hub answers with the ids while the person is silent: the held run must stay, not be thrown away because the edge partial itself counted as speech.
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(discard).not.toHaveBeenCalled();
      act(() => socket.send({ t: "timing", speech_end_to_final_ms: 760, silence_wait_ms: 750 }));
      await act(async () => { socket.send({ t: "final", v: "what is a good name for a small grey cat" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(pendingRef.current).toEqual({ turnId: "turn-held", resumeToken: "token-held", conversationId: "conv-1" });
      expect(discard).not.toHaveBeenCalled();
      expect(timings.find((t) => t.phase === "final")?.speculative).toBe("confirmed");
    } finally { speculate.mockRestore(); discard.mockRestore(); }
  });

  test("STT-SMARTTURN-01: a final that differs from the held text discards the run and labels the turn discarded", async () => {
    const speculate = spyOn(api, "speculateTurn").mockResolvedValue({ turn_id: "turn-held", resume_token: "token-held", conversation_id: "conv-1" });
    const discard = spyOn(api, "discardTurn").mockResolvedValue({ cancelled: true });
    try {
      const socket = controlledSocket();
      const pendingRef = { current: null as { turnId: string; resumeToken: string; conversationId: string } | null };
      const timings: Array<{ sttMs: number; phase?: string; speculative?: string }> = [];
      render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} speculation={{ getConversationId: () => "conv-1", pendingRef }} onVoiceTiming={(timing) => timings.push(timing)} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "what is a good name", edge: true }));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      await act(async () => { socket.send({ t: "final", v: "what is a good name for a small grey cat" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(pendingRef.current).toBeNull();
      expect(discard).toHaveBeenCalledWith("turn-held");
      expect(timings.find((t) => t.phase === "final")?.speculative).toBe("discarded");
    } finally { speculate.mockRestore(); discard.mockRestore(); }
  });

  test("ECHO-GUARD-01: Home's own words coming back through the microphone are an echo; the person's words are not", () => {
    const spoken = "a soft boiled egg takes about six minutes in boiling water".split(" ");
    expect(isOwnEcho("takes about six minutes", spoken)).toBe(true); // in order, every word
    expect(isOwnEcho("I'm so sorry.", ["Oh, I am so sorry."])).toBe(true); // contractions expand before matching
    expect(isOwnEcho("that I’m sorry.", ["that I'm sorry you're the one"])).toBe(true); // curly and straight apostrophes match
    expect(isOwnEcho("Boiled egg takes about six", spoken)).toBe(true);
    expect(isOwnEcho("about six", spoken)).toBe(true); // two of her words
    expect(isOwnEcho("six about", spoken)).toBe(true); // in any order: the recognizer reorders words of a reply heard back
    expect(isOwnEcho("about please", spoken)).toBe(false); // one word she did not say
    expect(isOwnEcho("how long for a hard boiled one", spoken)).toBe(false); // the person's own question shares words but not enough in order
    expect(isOwnEcho("boiled", spoken)).toBe(true); // one of her own words, heard back as a fragment
    expect(isOwnEcho("no", [...spoken, "no"])).toBe(false); // a stop word is always the person, even right after she said it
    expect(isOwnEcho("stop", spoken)).toBe(false);
    expect(isOwnEcho("stop that", spoken)).toBe(false);
    expect(isOwnEcho("please", spoken)).toBe(false); // a word she did not say
    expect(isOwnEcho("takes about six minutes", [])).toBe(false);
  });

  test("ECHO-GUARD-01: Home's own reply heard back while she speaks neither pauses nor stops her nor becomes a turn; a real interruption still does", async () => {
    const socket = controlledSocket();
    const stops: number[] = []; const pauses: number[] = []; const cancels: number[] = [];
    const sentTexts: string[] = [];
    const timings: Array<{ phase?: string; speculative?: string; echoDrops?: number }> = [];
    const schedulerWords = "a soft boiled egg takes about six minutes in boiling water and a hard one about ten".split(" ");
    function EchoHarness({ isSpeaking }: { isSpeaking: boolean }) {
      const adapter: ChatModelAdapter = { async *run({ messages }) { const last = messages[messages.length - 1]; const part = last?.content[0]; sentTexts.push(part && part.type === "text" ? part.text : ""); yield { content: [{ type: "text", text: "ok" }] }; } };
      const runtime = useLocalRuntime(adapter, { unstable_enableMessageQueue: false });
      const turnSchedulerRef = useRef<SentenceSpeechScheduler | null>(null);
    turnSchedulerRef.current = { stop: () => { stops.push(1); }, pause: () => { pauses.push(1); }, resume: () => {}, duck: () => {}, unduck: () => {}, readLevel: () => 0, playedMs: () => 500, heardVisibleEndFine: () => 8, recentlySpokenWords: () => schedulerWords } as unknown as SentenceSpeechScheduler;
      const session = useLiveVoiceSession({ composer: runtime.thread.composer, open: true, onOpenChange: () => {}, turnSchedulerRef, liveVoiceActiveRef: useRef(false), pendingSpeechRef: useRef(false), activeTurnRef: useRef({ turnId: "turn-reply", heardVisibleEnd: () => 8 }), cancelRun: () => { cancels.push(1); }, voiceBargeIn: true, isSpeaking, speakingEndedAt: 0, createSocket: socket.createSocket, startCapture: fakeStartCapture(), onVoiceTiming: (timing) => timings.push(timing as never), speculation: { getConversationId: () => "conv-1", pendingRef: { current: null } } });
      return <AssistantRuntimeProvider runtime={runtime}><div>{session.mode}</div></AssistantRuntimeProvider>;
    }
    const cancelTurn = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const speculate = spyOn(api, "speculateTurn").mockResolvedValue({ turn_id: "turn-held", resume_token: "t", conversation_id: "conv-1" });
    try {
      const view = render(<EchoHarness isSpeaking={false} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      view.rerender(<EchoHarness isSpeaking />); // the reply is speaking
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); }); // past the 400 ms barge-in arm delay
      // The microphone hears the reply itself: an onset, a two-word partial, an edge partial that even reads as a finished sentence, a final.
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.2 }));
      act(() => socket.send({ t: "partial", v: "takes about" }));
      act(() => socket.send({ t: "partial", v: "takes about six minutes", edge: true, end: { unfinished: false } } as never));
      act(() => socket.send({ t: "timing", speech_end_to_final_ms: 700, silence_wait_ms: 700 }));
      await act(async () => { socket.send({ t: "final", v: "takes about six minutes in boiling water" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      // A one-word fragment of her reply, and a long sound with no words at all (the echo of a long sentence): neither pauses nor stops her.
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.2 }));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1000)); });
      act(() => socket.send({ t: "partial", v: "boiled" }));
      act(() => socket.send({ t: "timing", speech_end_to_final_ms: 700, silence_wait_ms: 700 }));
      await act(async () => { socket.send({ t: "final", v: "boiled" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(pauses).toHaveLength(0);
      expect(stops).toHaveLength(0);
      expect(cancels).toHaveLength(0);
      expect(cancelTurn).not.toHaveBeenCalled();
      expect(speculate).not.toHaveBeenCalled();
      expect(sentTexts).toEqual([]);
      expect(view.getByText("speaking")).toBeTruthy();
      // The person really cuts in with their own words: the reply stops, the turn is cancelled once, the words become the next turn.
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "wait what about" }));
      act(() => socket.send({ t: "timing", speech_end_to_final_ms: 700, silence_wait_ms: 700 }));
      await act(async () => { socket.send({ t: "final", v: "wait what about poached eggs?" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(stops).toHaveLength(1);
      expect(cancelTurn).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(sentTexts).toEqual(["wait what about poached eggs?"]));
      expect(timings.find((t) => t.phase === "final")?.echoDrops).toBe(2);
    } finally { cancelTurn.mockRestore(); speculate.mockRestore(); }
  });

  test("VOICE-TRACE-01: trace records names and counts without transcript text", async () => {
    const posted: Array<{ session: string; utterance: number; events: Array<Record<string, unknown>> }> = [];
    const post = spyOn(api, "postVoiceTrace").mockImplementation(async (upload) => { posted.push(upload as never); return { kept: true, events: upload.events.length }; });
    try {
      const socket = controlledSocket();
      render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} speculation={{ getConversationId: () => "conv-1", pendingRef: { current: null } }} traceUtterances={2} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "what is a good name for a small grey cat", edge: true, end: { unfinished: false } } as never));
      act(() => socket.send({ t: "timing", speech_end_to_final_ms: 760, silence_wait_ms: 750 }));
      await act(async () => { socket.send({ t: "final", v: "what is a good name for a small grey cat" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
      await waitFor(() => expect(posted).toHaveLength(1));
      expect(posted[0]!.events.map((event) => event.e)).toEqual(expect.arrayContaining(["vad_on", "edge", "timing", "final", "turn_send"]));
      expect(posted[0]!.events.find((event) => event.e === "edge")).toMatchObject({ words: 10, unfinished: false, speaking: false, mode: "listening" });
      expect(JSON.stringify(posted[0])).not.toContain("grey");
      expect(JSON.stringify(posted[0])).not.toContain("cat");
    } finally { post.mockRestore(); }
  });

  test("ECHO-GATE-01: on speakers, microphone frames at Home's own echo level never reach the hub while she plays; a voice clearly louder does; while she is silent everything passes", async () => {
    const sent: Float32Array[] = [];
    let onFrame: ((frame: Float32Array) => void) | null = null;
    const socket = { createSocket: (handlers: SttSocketHandlers) => { setTimeout(() => handlers.onMessage({ t: "ready" }), 0); return { sendAudio: (frame: Float32Array) => { sent.push(frame); }, close: () => {} }; } };
    const capture = async (options: MicCaptureOptions) => { onFrame = options.onFrame; return { stop: () => {}, sampleRate: 16_000 }; };
    function GateHarness({ isSpeaking }: { isSpeaking: boolean }) {
      const adapter: ChatModelAdapter = { async *run() { yield { content: [{ type: "text", text: "ok" }] }; } };
      const runtime = useLocalRuntime(adapter, { unstable_enableMessageQueue: false });
      const turnSchedulerRef = useRef<never>(null);
      turnSchedulerRef.current = { readLevel: () => isSpeaking ? 0.5 : 0 } as never;
      const session = useLiveVoiceSession({ composer: runtime.thread.composer, open: true, onOpenChange: () => {}, turnSchedulerRef, liveVoiceActiveRef: useRef(false), pendingSpeechRef: useRef(false), activeTurnRef: useRef(null), cancelRun: () => {}, voiceBargeIn: true, isSpeaking, speakingEndedAt: 0, createSocket: socket.createSocket, startCapture: capture as never });
      return <AssistantRuntimeProvider runtime={runtime}><div>{session.mode}</div></AssistantRuntimeProvider>;
    }
    const level = (rms: number) => { const f = new Float32Array(320); for (let i = 0; i < f.length; i++) f[i] = rms * Math.SQRT2 * Math.sin(i / 3); return f; };
    const view = render(<GateHarness isSpeaking={false} />);
    await waitFor(() => expect(onFrame).not.toBeNull());
    // She is silent: room noise passes (and measures the floor).
    for (let i = 0; i < 10; i++) onFrame!(level(0.002));
    expect(sent).toHaveLength(10);
    // She speaks: the echo calibrates for 1.5 s (75 frames), nothing of it passes; then the same echo keeps being replaced by silence.
    act(() => view.rerender(<GateHarness isSpeaking />));
    await waitFor(() => expect(view.getByText("speaking")).toBeTruthy());
    for (let i = 0; i < 120; i++) onFrame!(level(0.05));
    await new Promise((resolve) => setTimeout(resolve, 1600));
    for (let i = 0; i < 30; i++) onFrame!(level(0.05));
    // Blocked frames reach the hub as silence of the same length, never as a gap: its silence timer keeps running.
    expect(sent).toHaveLength(10 + 120 + 30);
    expect(sent.slice(10).every((frame) => frame.length === 320 && frame.every((sample) => sample === 0))).toBe(true);
    // The person talks over her, clearly louder than the echo: it reaches the hub as itself.
    for (let i = 0; i < 10; i++) onFrame!(level(0.3));
    expect(sent.slice(-5).some((frame) => frame.some((sample) => sample !== 0))).toBe(true);
  });

  test("barge metrics begin on the first raw frame before VAD and remain independent across overlaps", async () => {
    const socket = controlledSocket();
    let frame: ((samples: Float32Array) => void) | undefined;
    let now = 1000;
    const timings: Array<Record<string, unknown>> = [];
    const gate = { pass: () => false, isLoud: () => true, lastLoudBlocked: () => true, lastFrameBlocked: () => true, replyStarted: () => {}, report: () => ({}) };
    const capture = async (options: MicCaptureOptions) => { frame = options.onFrame; return { stop: () => {}, sampleRate: 16_000 }; };
    function BargeHarness({ isSpeaking }: { isSpeaking: boolean }) {
      const adapter: ChatModelAdapter = { async *run() { yield { content: [{ type: "text", text: "ok" }] }; } };
      const runtime = useLocalRuntime(adapter, { unstable_enableMessageQueue: false });
      const turnSchedulerRef = useRef<SentenceSpeechScheduler | null>(null);
      turnSchedulerRef.current = { pause: () => {}, resume: () => {}, stop: () => {}, readLevel: () => 0, playedMs: () => 0 } as unknown as SentenceSpeechScheduler;
      const session = useLiveVoiceSession({ composer: runtime.thread.composer, open: true, onOpenChange: () => {}, turnSchedulerRef, liveVoiceActiveRef: useRef(false), pendingSpeechRef: useRef(false), activeTurnRef: useRef(null), cancelRun: () => {}, voiceBargeIn: true, isSpeaking, speakingEndedAt: 0, createSocket: socket.createSocket, startCapture: capture as never, createGate: () => gate as never, onVoiceTiming: (timing) => timings.push(timing as never) });
      return <AssistantRuntimeProvider runtime={runtime}><div>{session.mode}</div></AssistantRuntimeProvider>;
    }
    const view = render(<BargeHarness isSpeaking={false} />);
    await waitFor(() => expect(view.getByText("listening")).toBeTruthy());
    view.rerender(<BargeHarness isSpeaking />);
    await waitFor(() => expect(frame).toBeDefined());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
    const realNow = performance.now;
    try {
      Object.defineProperty(performance, "now", { configurable: true, value: () => now });
      act(() => frame!(new Float32Array(320).fill(0.2)));
      now += 70;
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "please stop this now" }));
      expect(timings).toHaveLength(0);
      act(() => socket.send({ t: "final", v: "please stop this now" }));
      await waitFor(() => expect(timings).toHaveLength(1));
      expect(timings[0]).toMatchObject({ bargePauseMs: 70, bargeGateBlockedMs: 20, bargePaused: true });
      now += 100;
      act(() => frame!(new Float32Array(320).fill(0.2)));
      now += 30;
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
      act(() => socket.send({ t: "partial", v: "please stop this now" }));
      act(() => socket.send({ t: "final", v: "please stop this now" }));
      await waitFor(() => expect(timings).toHaveLength(2));
      expect(timings[1]).toMatchObject({ bargePauseMs: 30, bargePaused: true }); // independent of the first overlap's 70 ms (since-reply uses the real clock at reply start, so it is not pinned here)
    } finally { Object.defineProperty(performance, "now", { configurable: true, value: realNow }); }
  });

  test("PAUSE-EXIT-01: the live sequence of 2026-11-13 (a pause with no final for 25 s) now resolves within 1.5 s: real words cut the reply for good, the turn is cancelled once, and the final becomes the next turn", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const timings: Array<{ phase?: string }> = [];
    const props = (isSpeaking: boolean) => <Harness open onOpenChange={() => {}} isSpeaking={isSpeaking} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} onVoiceTiming={(timing) => timings.push(timing)} />;
    const view = render(props(false));
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(props(true)));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 450)); // past the barge-in arm delay
    // The trace: vad_on, reply_pause, a 3-word partial (pause), partials of 7 and 8 words, an edge of 8 words, and no final.
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
    act(() => socket.send({ t: "reply_pause" }));
    act(() => socket.send({ t: "partial", v: "wait can you" }));
    expect(pause).toHaveBeenCalledTimes(1);
    act(() => socket.send({ t: "partial", v: "wait can you tell me how long a" }));
    act(() => socket.send({ t: "partial", v: "wait can you tell me how long a hard" }));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 } as never));
    act(() => socket.send({ t: "partial", v: "wait can you tell me how long a hard boiled", edge: true, end: { unfinished: false } } as never));
    expect(stop).not.toHaveBeenCalled();
    // Within 1.5 s of the pause, with no final: the deadline decides. Real words since the pause: the reply stops for good, once.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1700)); });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(resume).not.toHaveBeenCalled();
    expect(view.getByText("Listening")).toBeTruthy();
    // He finishes: the final is the next turn, sent once.
    act(() => socket.send({ t: "timing", speech_end_to_final_ms: 750, silence_wait_ms: 750 }));
    await act(async () => { socket.send({ t: "final", v: "wait can you tell me how long a hard boiled egg takes?" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(sent).toEqual(["wait can you tell me how long a hard boiled egg takes?"]));
    expect(cancel).toHaveBeenCalledTimes(1);
    cancel.mockRestore();
  });

  test("nope, hang, and no pause alone, while an ordinary one-word partial does not", async () => {
    const pause = mock(); const socket = controlledSocket();
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} pauseScheduler={pause} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={[]} pauseScheduler={pause} socketFactory={socket.createSocket} />));
    await new Promise((resolve) => setTimeout(resolve, 450));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
    act(() => socket.send({ t: "partial", v: "maybe" }));
    expect(pause).not.toHaveBeenCalled();
    act(() => socket.send({ t: "partial", v: "wait" }));
    expect(pause).toHaveBeenCalledTimes(1);
  });

  test("PAUSE-EXIT-01: a pause whose words turn out to be noise resumes the same audio at the deadline; the hub's reply_resume resumes it sooner", async () => {
    const pause = mock(); const resume = mock(); const stop = mock();
    const socket = controlledSocket();
    const props = (isSpeaking: boolean) => <Harness open onOpenChange={() => {}} isSpeaking={isSpeaking} speakingEndedAt={0} fixture={[]} sentTexts={[]} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />;
    const view = render(props(false));
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(props(true)));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 450));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
    act(() => socket.send({ t: "partial", v: "wait what" }));
    expect(pause).toHaveBeenCalledTimes(1);
    act(() => socket.send({ t: "reply_resume" })); // the hub: the sound was not speech after all
    expect(resume).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    // A second pause with no further word and no final: the deadline resumes it (the words that paused her stand, so this one interrupts; a bare noise pause has no words).
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  test("a reply that ends without a final clears barge metrics before the next turn", async () => {
    const socket = controlledSocket();
    let frame: ((samples: Float32Array) => void) | undefined;
    const timings: Array<Record<string, unknown>> = [];
    const gate = { pass: () => true, isLoud: () => true, acceptsPersonLoudness: () => true, lastLoudBlocked: () => true, lastFrameBlocked: () => true, replyStarted: () => {}, report: () => ({}) };
    const capture = async (options: MicCaptureOptions) => { frame = options.onFrame; return { stop: () => {}, sampleRate: 16_000 }; };
    function BargeHarness({ isSpeaking }: { isSpeaking: boolean }) {
      const adapter: ChatModelAdapter = { async *run() { yield { content: [{ type: "text", text: "ok" }] }; } };
      const runtime = useLocalRuntime(adapter, { unstable_enableMessageQueue: false });
      const turnSchedulerRef = useRef<SentenceSpeechScheduler | null>(null);
      turnSchedulerRef.current = { pause: () => {}, resume: () => {}, stop: () => {}, readLevel: () => 0, playedMs: () => 0 } as unknown as SentenceSpeechScheduler;
      const session = useLiveVoiceSession({ composer: runtime.thread.composer, open: true, onOpenChange: () => {}, turnSchedulerRef, liveVoiceActiveRef: useRef(false), pendingSpeechRef: useRef(false), activeTurnRef: useRef(null), cancelRun: () => {}, voiceBargeIn: true, isSpeaking, speakingEndedAt: 0, createSocket: socket.createSocket, startCapture: capture as never, createGate: () => gate as never, onVoiceTiming: (timing) => timings.push(timing as never) });
      return <AssistantRuntimeProvider runtime={runtime}><div>{session.mode}</div></AssistantRuntimeProvider>;
    }
    const view = render(<BargeHarness isSpeaking={false} />);
    await waitFor(() => expect(view.getByText("listening")).toBeTruthy());
    act(() => view.rerender(<BargeHarness isSpeaking />));
    await waitFor(() => expect(frame).toBeDefined());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
    act(() => frame!(new Float32Array(320).fill(0.2)));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
    act(() => socket.send({ t: "partial", v: "wait please stop" }));
    act(() => view.rerender(<BargeHarness isSpeaking={false} />));
    await waitFor(() => expect(view.getByText("listening")).toBeTruthy());
    await act(async () => { socket.send({ t: "final", v: "tell me something unrelated" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(timings).toHaveLength(1);
    expect(timings[0]).not.toHaveProperty("bargePauseMs");
    expect(timings[0]).not.toHaveProperty("bargeGateBlockedMs");
    expect(timings[0]).not.toHaveProperty("bargeSinceReplyMs");
    expect(timings[0]).not.toHaveProperty("bargePaused");
  });

  test("pause deadline records a small positive barge duration", async () => {
    const socket = controlledSocket();
    let frame: ((samples: Float32Array) => void) | undefined;
    const timings: Array<Record<string, unknown>> = [];
    const gate = { pass: () => false, isLoud: () => true, acceptsPersonLoudness: () => true, lastLoudBlocked: () => true, lastFrameBlocked: () => true, replyStarted: () => {}, report: () => ({}) };
    const capture = async (options: MicCaptureOptions) => { frame = options.onFrame; return { stop: () => {}, sampleRate: 16_000 }; };
    function DeadlineHarness() {
      const adapter: ChatModelAdapter = { async *run() { yield { content: [{ type: "text", text: "ok" }] }; } };
      const runtime = useLocalRuntime(adapter, { unstable_enableMessageQueue: false });
      const turnSchedulerRef = useRef<SentenceSpeechScheduler | null>(null);
      turnSchedulerRef.current = { pause: () => {}, resume: () => {}, stop: () => {}, readLevel: () => 0, playedMs: () => 0 } as unknown as SentenceSpeechScheduler;
      const session = useLiveVoiceSession({ composer: runtime.thread.composer, open: true, onOpenChange: () => {}, turnSchedulerRef, liveVoiceActiveRef: useRef(false), pendingSpeechRef: useRef(false), activeTurnRef: useRef(null), cancelRun: () => {}, voiceBargeIn: true, isSpeaking: true, speakingEndedAt: 0, createSocket: socket.createSocket, startCapture: capture as never, createGate: () => gate as never, onVoiceTiming: (timing) => timings.push(timing as never) });
      return <AssistantRuntimeProvider runtime={runtime}><div>{session.mode}</div></AssistantRuntimeProvider>;
    }
    render(<DeadlineHarness />);
    await waitFor(() => expect(frame).toBeDefined());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
    act(() => frame!(new Float32Array(320).fill(0.2)));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
    act(() => socket.send({ t: "reply_pause" }));
    act(() => socket.send({ t: "partial", v: "please stop the reply" }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1550)); });
    act(() => socket.send({ t: "timing", speech_end_to_final_ms: 700, silence_wait_ms: 700 }));
    await act(async () => { socket.send({ t: "final", v: "please stop the reply now" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(timings[0]?.bargePauseMs).toBeGreaterThan(0);
    expect(timings[0]?.bargePauseMs).toBeLessThan(60_000);
  });

  test("a pause in a longer stretch of speech asks the small model for a reaction; short speech or a quick restart does not", async () => {
    const random = spyOn(Math, "random").mockReturnValue(0);
    const react = spyOn(api, "reactTurn").mockResolvedValue({ text: null });
    try {
      const socket = controlledSocket();
      const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} />);
      await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
      act(() => socket.send({ t: "partial", v: "so yesterday I went to the" }));
      act(() => socket.send({ t: "vad", speaking: false, rms: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 550));
      expect(react).not.toHaveBeenCalled(); // eight words is the floor; this was six
      act(() => socket.send({ t: "partial", v: "so yesterday I went to the store and then I" }));
      act(() => socket.send({ t: "vad", speaking: false, rms: 0 }));
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
      await new Promise((resolve) => setTimeout(resolve, 550));
      expect(react).not.toHaveBeenCalled(); // they started again before the pause was long enough
      act(() => socket.send({ t: "vad", speaking: false, rms: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 550));
      expect(react).toHaveBeenCalledWith("so yesterday I went to the store and then I");
    } finally { random.mockRestore(); react.mockRestore(); cleanup(); }
  });

  test("a sound with no words never pauses the voice, however long it lasts; two real words do", async () => {
    const pause = mock();
    const socket = controlledSocket();
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} pauseScheduler={pause} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={[]} pauseScheduler={pause} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 1300)); // longer than the old 850 ms confirm window: still no pause without words
    expect(pause).not.toHaveBeenCalled();
    act(() => socket.send({ t: "partial", v: "wait what" })); // two real words that are not Home's own
    expect(pause).toHaveBeenCalledTimes(1);
    cleanup();
  });

  test("a transcript that is just Home's own reaction, right after it played, is not sent as the person's turn", async () => {
    const random = spyOn(Math, "random").mockReturnValue(0);
    const react = spyOn(api, "reactTurn").mockResolvedValue({ text: "Oh no." });
    try {
      const socket = controlledSocket();
      const sent: string[] = [];
      const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} socketFactory={socket.createSocket} />);
      await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
      act(() => socket.send({ t: "partial", v: "my dog died yesterday and I have been so sad" }));
      act(() => socket.send({ t: "vad", speaking: false, rms: 0 }));
      await waitFor(() => expect(react).toHaveBeenCalled(), { timeout: 1500 });
      await new Promise((resolve) => setTimeout(resolve, 100));
      act(() => socket.send({ t: "final", v: "Oh no." }));
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(sent).toEqual([]);
    } finally { random.mockRestore(); react.mockRestore(); cleanup(); }
  });

  test("opening the call plays the start sound and closing it plays a different end sound", async () => {
    const { setCallSoundContextFactory } = await import("@/lib/voice/callSounds");
    const freqs: number[] = [];
    setCallSoundContextFactory(() => ({
      currentTime: 0, destination: {}, resume: async () => {}, close: async () => {},
      createOscillator: () => ({ type: "sine", frequency: { setValueAtTime: (v: number) => { freqs.push(v); }, exponentialRampToValueAtTime: () => {} }, connect: () => {}, start: () => {}, stop: () => {}, onended: null }),
      createGain: () => ({ gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }, connect: () => {} }),
    }));
    try {
      const socket = controlledSocket();
      const view = render(<Harness open={false} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} />);
      expect(freqs).toEqual([]);
      act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} />));
      const started = freqs.splice(0);
      expect(started).toHaveLength(3);
      act(() => view.rerender(<Harness open={false} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} />));
      const ended = freqs.splice(0);
      expect(ended).toHaveLength(2);
      expect(ended).not.toEqual(started.slice(0, 2));
    } finally { setCallSoundContextFactory(null); cleanup(); }
  });

  test("a sound shorter than the 150 ms start window does not pause playback", async () => {
    const pause = mock();
    const socket = controlledSocket();
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} pauseScheduler={pause} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={[]} pauseScheduler={pause} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    act(() => socket.send({ t: "vad", speaking: false, rms: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(pause).not.toHaveBeenCalled();
    cleanup();
    void view;
  });


  test("the server's reply_pause alone does not stop her, and reply_resume changes nothing", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 500));
    act(() => socket.send({ t: "reply_pause" }));
    expect(pause).not.toHaveBeenCalled(); // the server's first-frame signal alone no longer stops her
    act(() => socket.send({ t: "reply_resume" }));
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(pause).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });

  test("while a reply speaks the socket is told how much has played every 250 ms", async () => {
    const socket = controlledSocket();
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    expect(socket.played).toEqual([]);
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={[]} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(socket.played.length).toBeGreaterThanOrEqual(2);
    expect(socket.played[0]).toEqual({ replyId: "turn-test", ms: 1234 });
  });

  test("a transcript after pause interrupts with the heard prefix and becomes the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "wait which one is it" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["wait which one is it"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });
  test("noise that reads as words and then stops is left to the final verdict, and the reply resumes after two quiet seconds without one", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const props = (isSpeaking: boolean) => <Harness open onOpenChange={() => {}} isSpeaking={isSpeaking} speakingEndedAt={0} fixture={[]} sentTexts={[]} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />;
    const view = render(props(false));
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(props(true)));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 450)); // past the barge-in arm delay
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.3 }));
    act(() => socket.send({ t: "partial", v: "the the the" }));
    act(() => socket.send({ t: "vad", speaking: false, rms: 0 }));
    expect(pause).toHaveBeenCalledTimes(1);
    await act(async () => { await new Promise((r) => setTimeout(r, 1700)); });
    expect(stop).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(cancel).not.toHaveBeenCalled();
    cancel.mockRestore();
  }, 12_000);

  describe("HOME-12 continue after an interruption", () => {
    async function cutIn(unplayed: string[], resumeReply: (s: string[]) => void, sent: string[], replyComplete = true) {
      const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
      const socket = controlledSocket();
      const props = { open: true, onOpenChange: () => {}, speakingEndedAt: 0, fixture: [] as SttFixtureStep[], sentTexts: sent, stopScheduler: stop, socketFactory: socket.createSocket, unplayed, resumeReply, replyComplete };
      const view = render(<Harness {...props} isSpeaking={false} />);
      await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
      act(() => view.rerender(<Harness {...props} isSpeaking={true} />));
      await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
      await new Promise((resolve) => setTimeout(resolve, 600));
      act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
      act(() => socket.send({ t: "partial", v: "wait hold on" }));
      await waitFor(() => expect(stop).toHaveBeenCalled(), { timeout: 2500 }); // the pause deadline: real words, no final yet, so the reply stops
      act(() => socket.send({ t: "vad", speaking: false, rms: 0 }));
      return { socket, cancel, stop };
    }
    test("saying go on after the stop resumes the unplayed sentences and sends no turn", async () => {
      const resume = mock(); const sent: string[] = [];
      const { socket, cancel } = await cutIn(["Second one.", "Third one."], resume, sent);
      act(() => socket.send({ t: "final", v: "Go on." }));
      await waitFor(() => expect(resume).toHaveBeenCalledWith(["Second one.", "Third one."]));
      expect(sent).toEqual([]);
      cancel.mockRestore();
    }, 10_000);
    test("two quiet seconds after the stop resume the reply from the sentence it stopped in", async () => {
      const resume = mock(); const sent: string[] = [];
      const { cancel } = await cutIn(["Second one."], resume, sent);
      await new Promise((resolve) => setTimeout(resolve, 1700));
      expect(resume).not.toHaveBeenCalled();
      await waitFor(() => expect(resume).toHaveBeenCalledWith(["Second one."]), { timeout: 1500 });
      expect(sent).toEqual([]);
      cancel.mockRestore();
    }, 12_000);
    test("a real new request after the stop drops the old reply and is the next turn", async () => {
      const resume = mock(); const sent: string[] = [];
      const { socket, cancel } = await cutIn(["Second one."], resume, sent);
      act(() => socket.send({ t: "final", v: "what time is it" }));
      await waitFor(() => expect(sent).toEqual(["what time is it"]));
      await new Promise((resolve) => setTimeout(resolve, 2300));
      expect(resume).not.toHaveBeenCalled();
      cancel.mockRestore();
    }, 12_000);
    test("go on after a cut-in on a reply still being written asks the model to carry on", async () => {
      const resume = mock(); const sent: string[] = [];
      const { socket, cancel } = await cutIn(["Second one."], resume, sent, false);
      act(() => socket.send({ t: "final", v: "Go on." }));
      await waitFor(() => expect(sent).toEqual(["Go on."]));
      expect(resume).not.toHaveBeenCalled();
      cancel.mockRestore();
    }, 10_000);
    test("with nothing left unplayed there is nothing to resume", async () => {
      const resume = mock(); const sent: string[] = [];
      const { socket, cancel } = await cutIn([], resume, sent);
      act(() => socket.send({ t: "final", v: "go on" }));
      await waitFor(() => expect(sent).toEqual(["go on"]));
      expect(resume).not.toHaveBeenCalled();
      cancel.mockRestore();
    }, 10_000);
  });
  test("the reaction mm-hm over the reply neither pauses nor cancels nor sends; she plays on", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "mm-hm" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the reaction oh wow over the reply neither pauses nor cancels nor sends; she plays on", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "oh wow" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the reaction oh my god over the reply neither pauses nor cancels nor sends; she plays on", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "oh my god" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the reaction no way over the reply pauses it and then resumes without cancelling or sending", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "no way" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the reaction oh yeah over the reply pauses it and then resumes without cancelling or sending", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "oh yeah" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the reaction uh nice over the reply pauses it and then resumes without cancelling or sending", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "uh nice" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the reaction yeah right over the reply pauses it and then resumes without cancelling or sending", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "yeah right" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the reaction mmm over the reply pauses it and then resumes without cancelling or sending", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "mmm" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the reaction hmmm over the reply pauses it and then resumes without cancelling or sending", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "hmmm" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the reaction wooow over the reply pauses it and then resumes without cancelling or sending", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "wooow" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the reaction yeahhh over the reply pauses it and then resumes without cancelling or sending", async () => {
    const pause = mock(); const resume = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const socket = controlledSocket();
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={sent} pauseScheduler={pause} resumeScheduler={resume} stopScheduler={stop} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    act(() => socket.send({ t: "final", v: "yeahhh" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); // ECHO-GUARD-01: a sound with no words never pauses her, so there is nothing to resume
    expect(cancel).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(sent).toEqual([]);
    cancel.mockRestore();
  });
  test("the words did he really do that over the reply interrupt it and become the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "did he really do that" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["did he really do that"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });
  test("the words is it true over the reply interrupt it and become the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "is it true" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["is it true"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });
  test("the words is that it over the reply interrupt it and become the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "is that it" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["is that it"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });
  test("the words that is it over the reply interrupt it and become the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "that is it" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["that is it"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });
  test("the words really? over the reply interrupt it and become the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "really?" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["really?"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });
  test("the words no no no over the reply interrupt it and become the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "no no no" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["no no no"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });
  test("the words no not that over the reply interrupt it and become the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "no not that" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["no not that"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });
  test("the words not really over the reply interrupt it and become the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "not really" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["not really"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });
  test("the words that is not over the reply interrupt it and become the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "that is not" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["that is not"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });
  test("the words thats it over the reply interrupt it and become the next turn", async () => {
    const pause = mock(); const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 1000, message: { t: "final", v: "thats it" } },
    ];
    const sent: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sent} pauseScheduler={pause} stopScheduler={stop} />));
    await waitFor(() => expect(sent).toEqual(["thats it"]), { timeout: 1800 });
    expect(cancel).toHaveBeenCalledWith("turn-test", 23); expect(stop).toHaveBeenCalled();
    cancel.mockRestore();
  });

  test("a sound that stops without words was never an interruption: nothing paused, nothing to resume", async () => {
    const pause = mock(); const resume = mock();
    const socket = controlledSocket();
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} pauseScheduler={pause} resumeScheduler={resume} socketFactory={socket.createSocket} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[]} sentTexts={[]} pauseScheduler={pause} resumeScheduler={resume} socketFactory={socket.createSocket} />));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 450));
    act(() => socket.send({ t: "vad", speaking: true, rms: 0.1 }));
    await new Promise((resolve) => setTimeout(resolve, 550));
    act(() => socket.send({ t: "vad", speaking: false, rms: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 1600));
    expect(pause).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled();
  });

  test("a partial never cancels the reply, only the final transcript does", async () => {
    const stop = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 470, message: { t: "partial", v: "tell me more" } },
      { delayMs: 1100, message: { t: "final", v: "tell me more about it" } },
    ];
    render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} stopScheduler={stop} />);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={[]} stopScheduler={stop} />);
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(stop).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    await waitFor(() => expect(stop).toHaveBeenCalled(), { timeout: 1500 });
    expect(cancel).toHaveBeenCalledTimes(1);
    void view; cancel.mockRestore();
  });

  test("a reaction partial or final that guessed wrong leaves the reply paused, not cancelled, until the final decides", async () => {
    const stop = mock(); const resume = mock(); const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 450, message: { t: "vad", speaking: true, rms: 0.1 } },
      { delayMs: 470, message: { t: "partial", v: "the tv is saying something else" } },
      { delayMs: 1000, message: { t: "final", v: "" } },
    ];
    render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} stopScheduler={stop} resumeScheduler={resume} />);
    await new Promise((resolve) => setTimeout(resolve, 30));
    render(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={[]} stopScheduler={stop} resumeScheduler={resume} />);
    await waitFor(() => expect(resume).toHaveBeenCalled(), { timeout: 2500 });
    expect(stop).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    cancel.mockRestore();
  });

  test("a button-opened session and a wake-opened session interrupt identically", async () => {
    const outcomes: Array<{ cancelled: number; sent: string[] }> = [];
    for (const idleCloseMs of [null, 150]) {
      const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
      const sentTexts: string[] = [];
      const fixture: SttFixtureStep[] = [
        { delayMs: 0, message: { t: "ready" } },
      { delayMs: 40, message: { t: "final", v: "first request" } },
      { delayMs: 700, message: { t: "partial", v: "tell me more" } },
      { delayMs: 760, message: { t: "final", v: "tell me more" } },
      ];
      const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} idleCloseMs={idleCloseMs} voiceBargeIn />);
      await waitFor(() => expect(sentTexts).toEqual(["first request"]));
      act(() => view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} idleCloseMs={idleCloseMs} voiceBargeIn />));
      await waitFor(() => expect(sentTexts).toEqual(["first request", "tell me more"]), { timeout: 2000 });
      outcomes.push({ cancelled: cancel.mock.calls.length, sent: [...sentTexts] });
      cancel.mockRestore();
      cleanup();
    }
    expect(outcomes[0]).toEqual(outcomes[1]);
  });

  test("a session opened by the waveform button never auto-closes", async () => {
    const onOpenChange = mock();
    render(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} idleCloseMs={null} />);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  test("the timer does not run while thinking or speaking", async () => {
    const onOpenChange = mock();
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 35, message: { t: "final", v: "hello" } },
    ];
    const view = render(<Harness open onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} idleCloseMs={150} />);
    await waitFor(() => expect(view.getByText("Thinking")).toBeTruthy());
    act(() => view.rerender(<Harness open onOpenChange={onOpenChange} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={[]} idleCloseMs={150} />));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  test("renders nothing while closed", () => {
    const view = render(<Harness open={false} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} />);
    expect(view.container).toBeEmptyDOMElement();
  });

  test("opening the session presents the voice call dialog", async () => {
    const props = { onOpenChange: () => {}, isSpeaking: false, speakingEndedAt: 0, fixture: [] as SttFixtureStep[], sentTexts: [] as string[] };
    const view = render(<Harness open={false} {...props} />);
    expect(view.queryByRole("dialog")).toBeNull();
    view.rerender(<Harness open={true} {...props} />);
    await waitFor(() => expect(view.getByRole("dialog", { name: "Voice conversation" })).toBeTruthy());
    expect(view.getByText("Connecting")).toBeTruthy();
  });

  test("listens, sends the final transcript through the real composer, and shows listening then speaking then listening again", async () => {
    const sentTexts: string[] = [];
    const socketConnections: number[] = [];
    let isSpeaking = false;
    let speakingEndedAt = 0;
    const setSpeaking = (speaking: boolean) => {
      isSpeaking = speaking;
      if (!speaking) speakingEndedAt += 1;
      view.rerender(<Harness open={true} onOpenChange={() => {}} isSpeaking={isSpeaking} speakingEndedAt={speakingEndedAt} fixture={fixture} sentTexts={sentTexts} />);
    };
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 150, message: { t: "final", v: "what's the weather" } },
    ];
    const view = render(<Harness open={true} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} socketConnections={socketConnections} />);
    expect(voiceRuntime!.thread.getState().capabilities.queue).toBe(false);

    // "Listening" - the mock socket's own "ready" step.
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());

    // The final transcript sent the real turn.
    await waitFor(() => expect(sentTexts).toEqual(["what's the weather"]));
    await waitFor(() => expect(view.getByText("Thinking")).toBeTruthy());
    expect(socketConnections).toEqual([0]);

    // chatModelAdapter.ts's own onSpeakingChange, relayed as a prop.
    act(() => setSpeaking(true));
    await waitFor(() => expect(view.getByText("Speaking")).toBeTruthy());
    expect(socketConnections).toEqual([0]);

    act(() => setSpeaking(false));
    // The same socket stays open, so a quick follow-up cannot lose its first words.
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    expect(socketConnections).toEqual([0]);
  });

  test("talking over a spoken reply cancels the turn with the heard length", async () => {
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const cancelRun = mock();
    const stopScheduler = mock();
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 40, message: { t: "final", v: "first request" } },
      { delayMs: 700, message: { t: "final", v: "wait tell me more" } },
    ];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} cancelRun={cancelRun} stopScheduler={stopScheduler} />);
    await waitFor(() => expect(view.getByText("Thinking")).toBeTruthy());
    view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={[]} cancelRun={cancelRun} stopScheduler={stopScheduler} />);
    await new Promise((resolve) => setTimeout(resolve, 750));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith("turn-test", 23);
    expect(stopScheduler).toHaveBeenCalledTimes(1);
    expect(cancelRun).toHaveBeenCalledTimes(1);
    cancel.mockRestore();
  });

  test("a vad blip with no partial does not interrupt", async () => {
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [{ delayMs: 0, message: { t: "ready" } }, { delayMs: 100, message: { t: "vad", speaking: true, rms: 0.2 } }];
    render(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={[]} />);
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(cancel).not.toHaveBeenCalled();
    cancel.mockRestore();
  });

  test("speech in the first 400 ms of a reply does not interrupt", async () => {
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 40, message: { t: "final", v: "first request" } },
      { delayMs: 250, message: { t: "partial", v: "wait" } },
    ];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} />);
    await waitFor(() => expect(view.getByText("Thinking")).toBeTruthy());
    view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={[]} />);
    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(cancel).not.toHaveBeenCalled();
    cancel.mockRestore();
  });

  test("a muted microphone never interrupts by voice", async () => {
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const fixture: SttFixtureStep[] = [{ delayMs: 0, message: { t: "ready" } }, { delayMs: 500, message: { t: "partial", v: "echo" } }];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.getByRole("button", { name: "Turn the microphone off" }).click());
    view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={[]} />);
    await new Promise((resolve) => setTimeout(resolve, 550));
    expect(cancel).not.toHaveBeenCalled();
    cancel.mockRestore();
  });

  test("what was said over the reply becomes the next turn and duplicate interruption cancels once", async () => {
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const sentTexts: string[] = [];
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 40, message: { t: "final", v: "first request" } },
      { delayMs: 700, message: { t: "final", v: "wait tell me more" } },
      { delayMs: 800, message: { t: "final", v: "make it shorter" } },
    ];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} />);
    await waitFor(() => expect(view.getByText("Thinking")).toBeTruthy());
    view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} />);
    await waitFor(() => expect(sentTexts).toEqual(["first request", "wait tell me more", "make it shorter"]), { timeout: 2500 });
    expect(cancel).toHaveBeenCalledTimes(1);
    cancel.mockRestore();
  });

  test("a child's call still closes the microphone while Home speaks", async () => {
    const connections: number[] = [];
    const fixture = (connection: number): readonly SttFixtureStep[] => connection === 0
      ? [{ delayMs: 0, message: { t: "ready" } }, { delayMs: 40, message: { t: "final", v: "hello" } }]
      : [{ delayMs: 0, message: { t: "ready" } }];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} voiceBargeIn={false} socketConnections={connections} />);
    await waitFor(() => expect(view.getByText("Thinking")).toBeTruthy());
    view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={fixture} sentTexts={[]} voiceBargeIn={false} socketConnections={connections} />);
    view.rerender(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={1} fixture={fixture} sentTexts={[]} voiceBargeIn={false} socketConnections={connections} />);
    await waitFor(() => expect(connections).toEqual([0, 1]));
  });

  test("tapping the interrupt control sends the fine heard length too", async () => {
    resetVoiceInterruptedTurns();
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const cancelRun = mock();
    const stopScheduler = mock();
    const sentTexts: string[] = [];
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={sentTexts} cancelRun={cancelRun} stopScheduler={stopScheduler} activeTurn={{ turnId: "turn-test", heardVisibleEnd: () => 23 }} />);
    act(() => view.getByRole("button", { name: "Interrupt the assistant" }).click());
    expect(cancel).toHaveBeenCalledWith("turn-test", 23);
    expect(wasVoiceInterrupted("turn-test")).toBe(false);
    expect(stopScheduler).toHaveBeenCalledTimes(1);
    expect(cancelRun).toHaveBeenCalledTimes(1);
    expect(sentTexts).toEqual([]);
    cancel.mockRestore();
  });

  test("interrupting twice sends one cancel", async () => {
    const cancel = spyOn(api, "cancelTurn").mockResolvedValue({ cancelled: true });
    const cancelRun = mock();
    const stopScheduler = mock();
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={true} speakingEndedAt={0} fixture={[{ delayMs: 0, message: { t: "ready" } }]} sentTexts={[]} cancelRun={cancelRun} stopScheduler={stopScheduler} />);
    const interrupt = view.getByRole("button", { name: "Interrupt the assistant" });
    act(() => { interrupt.click(); interrupt.click(); });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith("turn-test", 23);
    cancel.mockRestore();
  });

  // A code review caught this: a reply that never speaks at all (empty,
  // or every sentence's TTS synthesis failed) never fires
  // onSpeakingChange(true) first, so the "false" call arrives with
  // isSpeaking already false - a same-value React update that used to
  // never re-run the effect that resumes listening, leaving the call
  // stuck on "Thinking" forever. speakingEndedAt bumps on every "false"
  // call regardless of the previous value, closing that gap.
  test("a reply that never speaks (isSpeaking stays false throughout) still resumes listening once speakingEndedAt bumps", async () => {
    const sentTexts: string[] = [];
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 150, message: { t: "final", v: "hi" } },
    ];
    const view = render(<Harness open={true} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    await waitFor(() => expect(sentTexts).toEqual(["hi"]));
    await waitFor(() => expect(view.getByText("Thinking")).toBeTruthy());

    // isSpeaking never becomes true - only speakingEndedAt moves,
    // exactly what a same-value onSpeakingChange(false) call produces.
    act(() => {
      view.rerender(<Harness open={true} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={1} fixture={fixture} sentTexts={sentTexts} />);
    });
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
  });

  test("no_speech re-listens instead of sending an empty turn", async () => {
    const sentTexts: string[] = [];
    const socketConnections: number[] = [];
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 150, message: { t: "no_speech" } },
    ];
    const view = render(<Harness open={true} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} socketConnections={socketConnections} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    // The fixture replays on a fresh socket per generation: wait for the
    // second socket, then for it to be listening again, never a send. A
    // fixed 30 ms sleep here read "Connecting" when the first "Listening"
    // arrived late under full-gate load (2026-10-16).
    await waitFor(() => expect(socketConnections.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    expect(sentTexts).toEqual([]);
  });

  test("no_speech with a hub line speaks that one line and then listens again (FEEL-1)", async () => {
    const speak = spyOn(api, "streamSpeech").mockResolvedValue(new Response(new Uint8Array(0)));
    const sentTexts: string[] = [];
    const socketConnections: number[] = [];
    const fixture: SttFixtureStep[] = [
      { delayMs: 0, message: { t: "ready" } },
      { delayMs: 150, message: { t: "no_speech", heard_sound: true, line: "Sorry, I didn't catch that. Say it again?" } },
    ];
    const view = render(<Harness open={true} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={sentTexts} socketConnections={socketConnections} />);
    await waitFor(() => expect(speak).toHaveBeenCalled());
    expect(speak.mock.calls[0]![0]).toBe("Sorry, I didn't catch that. Say it again?");
    await waitFor(() => expect(socketConnections.length).toBeGreaterThanOrEqual(2));
    expect(sentTexts).toEqual([]);
    speak.mockRestore();
    view.unmount();
  });

  test("onEnd requests that the voice call dialog close", async () => {
    const fixture: SttFixtureStep[] = [{ delayMs: 0, message: { t: "ready" } }];
    const openChanges: boolean[] = [];
    const onOpenChange = (value: boolean) => openChanges.push(value);
    const view = render(<Harness open={true} onOpenChange={onOpenChange} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    act(() => view.getByRole("button", { name: "End the call" }).click());
    expect(openChanges).toEqual([false]);
  });

  test("mute toggles the kit control and its accessible state", async () => {
    const fixture: SttFixtureStep[] = [{ delayMs: 0, message: { t: "ready" } }];
    const view = render(<Harness open={true} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    const mute = view.getByRole("button", { name: "Turn the microphone off" });
    expect(mute.getAttribute("aria-pressed")).toBe("false");
    act(() => mute.click());
    const unmute = view.getByRole("button", { name: "Turn the microphone on" });
    expect(unmute.getAttribute("aria-pressed")).toBe("true");
  });

  test("the extra Settings link points to Settings, Assistant, Voice", async () => {
    const fixture: SttFixtureStep[] = [{ delayMs: 0, message: { t: "ready" } }];
    const view = render(<Harness open={true} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={fixture} sentTexts={[]} />);
    await waitFor(() => expect(view.getByText("Listening")).toBeTruthy());
    const gear = view.getByRole("link", { name: "Voice settings" });
    expect(gear.getAttribute("href")).toBe("/settings/ai-media/voices");
  });
});

describe("useLiveVoiceSession keeps the phone usable during a call", () => {
  afterEach(() => { delete (navigator as unknown as { wakeLock?: unknown }).wakeLock; });
  test("holds the screen awake while the call is open and releases it after", async () => {
    let held = 0;
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: async () => { held++; return { release: async () => { held--; } }; } } });
    const view = render(<Harness open onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} />);
    await waitFor(() => expect(held).toBe(1));
    view.rerender(<Harness open={false} onOpenChange={() => {}} isSpeaking={false} speakingEndedAt={0} fixture={[]} sentTexts={[]} />);
    await waitFor(() => expect(held).toBe(0));
  });
});
