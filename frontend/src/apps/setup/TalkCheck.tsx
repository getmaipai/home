import { i18n } from "@lingui/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { getIcon } from "@maipai/ui/src/icons";
import { Button } from "@maipai/ui/src/ui/button";
import { api } from "@/lib/api";
import { StreamingWavPlayer } from "@/lib/streamingWavPlayer";

const CheckIcon = getIcon("check");
const ErrorIcon = getIcon("alert-triangle");

// OPS-02: the last check before "You're all set". It asks the default companion one short question as a temporary chat
// (nothing is stored), shows the answer, and speaks it with the default voice. Each row can fail alone; nothing here blocks finishing.
const QUESTION = "Say hello and tell me one thing you can do.";
const SPOKEN_CHARS = 400;

export interface TalkPlayer {
  running: boolean;
  onFirstAudio?: () => void;
  onEnded?: () => void;
  addChunk(chunk: Uint8Array): void;
  finish(): void;
  stop(): void;
  resume(): Promise<void>;
}

type Row = "idle" | "working" | "ok" | "failed";
type Spoke = Row | "tap";

export function TalkCheck({ onSkip, makePlayer }: { onSkip: () => void; makePlayer?: () => TalkPlayer }) {
  const [asked, setAsked] = useState<Row>("idle");
  const [answered, setAnswered] = useState<Row>("idle");
  const [spoke, setSpoke] = useState<Spoke>("idle");
  const [answer, setAnswer] = useState("");
  const abort = useRef<AbortController | null>(null);
  const player = useRef<TalkPlayer | null>(null);
  const alive = useRef(true);

  const speak = useCallback(async (text: string) => {
    setSpoke("working");
    player.current?.stop();
    const controller = new AbortController();
    abort.current = controller;
    try {
      // Created here, in the same run that follows the Continue tap, so a browser that allows it plays at once.
      const next = makePlayer ? makePlayer() : new StreamingWavPlayer({ rate: false });
      player.current = next;
      next.onFirstAudio = () => { if (alive.current) setSpoke(next.running ? "working" : "tap"); };
      next.onEnded = () => { if (alive.current && next.running) setSpoke("ok"); };
      const response = await api.streamSpeech(text.slice(0, SPOKEN_CHARS), controller.signal);
      const reader = response.body?.getReader();
      if (!reader) throw new Error("no audio");
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        next.addChunk(value);
      }
      if (received === 0) throw new Error("no audio");
      next.finish();
    } catch {
      if (alive.current && !controller.signal.aborted) setSpoke("failed");
    }
  }, [makePlayer]);

  const run = useCallback(async () => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setAnswer(""); setAsked("working"); setAnswered("idle"); setSpoke("idle");
    let text = "";
    try {
      const pending = api.askTemporaryTurn(QUESTION, controller.signal);
      setAsked("ok"); setAnswered("working");
      const reply = await pending;
      text = reply?.reply?.text?.trim() ?? "";
      if (text === "") throw new Error("empty");
    } catch {
      if (!alive.current || controller.signal.aborted) return;
      setAnswered("failed");
      return;
    }
    if (!alive.current) return;
    setAnswer(text); setAnswered("ok");
    await speak(text);
  }, [speak]);

  useEffect(() => {
    alive.current = true;
    void run();
    return () => { alive.current = false; abort.current?.abort(); player.current?.stop(); };
  }, [run]);

  const tapToHear = async () => {
    try { await player.current?.resume(); if (alive.current) setSpoke("ok"); } catch { if (alive.current) setSpoke("failed"); }
  };

  const failed = answered === "failed" || spoke === "failed";
  return (
    <div className="flex flex-col gap-3 pt-3">
      <p className="text-supporting text-muted-foreground">{i18n._({ id: "One last check: Home asks your assistant a question and says the answer out loud.", message: "One last check: Home asks your assistant a question and says the answer out loud." })}</p>
      <ul className="flex flex-col gap-2">
        <StatusRow state={asked} working={i18n._({ id: "Asking", message: "Asking" })} ok={i18n._({ id: "Asked", message: "Asked" })} failed={i18n._({ id: "Asked", message: "Asked" })} />
        <StatusRow state={answered} working={i18n._({ id: "Waiting for the answer", message: "Waiting for the answer" })} ok={i18n._({ id: "Answered", message: "Answered" })} failed={i18n._({ id: "Home could not get an answer. The AI may still be downloading or starting. Try again in a minute.", message: "Home could not get an answer. The AI may still be downloading or starting. Try again in a minute." })} idle={i18n._({ id: "Answered", message: "Answered" })} />
        <StatusRow state={spoke === "tap" ? "working" : spoke} working={spoke === "tap" ? i18n._({ id: "Ready to play", message: "Ready to play" }) : i18n._({ id: "Speaking", message: "Speaking" })} ok={i18n._({ id: "Spoke: Played on this device", message: "Spoke: Played on this device" })} failed={i18n._({ id: "Home could not speak the answer. A voice may not be set up yet. You can add one later in Settings.", message: "Home could not speak the answer. A voice may not be set up yet. You can add one later in Settings." })} idle={i18n._({ id: "Spoke", message: "Spoke" })} />
      </ul>
      {answer ? <p className="rounded-md border p-3 text-supporting" data-testid="talk-check-answer">{answer}</p> : null}
      <div className="flex flex-wrap gap-2">
        {spoke === "tap" ? <Button type="button" onClick={() => void tapToHear()}>{i18n._({ id: "Tap to hear it", message: "Tap to hear it" })}</Button> : null}
        {failed ? <Button type="button" variant="secondary" onClick={() => void (answered === "failed" ? run() : speak(answer))}>{i18n._({ id: "Try again", message: "Try again" })}</Button> : null}
        <Button type="button" variant="ghost" onClick={onSkip}>{i18n._({ id: "Skip this check", message: "Skip this check" })}</Button>
      </div>
    </div>
  );
}

function StatusRow({ state, working, ok, failed, idle }: { state: Row; working: string; ok: string; failed: string; idle?: string }) {
  const label = state === "ok" ? ok : state === "failed" ? failed : state === "working" ? working : (idle ?? working);
  return (
    <li role="status" className="flex items-center gap-2 text-supporting">
      {state === "ok" ? <CheckIcon /> : state === "failed" ? <ErrorIcon /> : <span aria-hidden className="inline-block size-4 rounded-full border" />}
      <span className={state === "idle" ? "text-muted-foreground" : undefined}>{label}</span>
    </li>
  );
}
