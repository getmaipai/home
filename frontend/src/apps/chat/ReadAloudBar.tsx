import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";

import { ReadAloud } from "@maipai/ui/src/elements/read-aloud";
import { useReadAlong } from "@maipai/ui/src/elements/read-along";
import { readAloudQueue } from "@/lib/readAloudPlayer";
import { splitSentences, type ReadAloudSnapshot } from "@/lib/readAloudQueue";
import { attachReadingBar, readingSession } from "@/lib/readingSession";
import { useSpokenProgress } from "@/lib/useSpokenProgress";
import { useAudioSession } from "@/shell/audioSessionContext";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
/** The next speed up, wrapping round to the slowest. */
const speedAfter = (rate: number): number => SPEEDS.find((speed) => speed > rate) ?? SPEEDS[0]!;

/** The replies of this thread that can be read: finished ones with words in them, oldest first. */
function useReadableReplies(): string[] {
  const joined = useAuiState((s) =>
    s.thread.messages
      .filter((message) => message.role === "assistant" && message.status?.type !== "running" && message.content.some((part) => part.type === "text" && part.text.trim() !== ""))
      .map((message) => message.id)
      .join("\n"),
  );
  return joined ? joined.split("\n") : [];
}

const NOTHING: readonly string[] = [];

/** The player over a thread: play and pause, skip by sentence or reply, speed, and keep reading later replies. It draws
 * nothing while nothing is read, except a finished player left waiting when keep reading is on. `autoSpoken`: this thread
 * already speaks replies as they arrive, so the player does not read them a second time. */
export function ReadAloudBar({ queue = readAloudQueue, autoSpoken = false }: { queue?: typeof readAloudQueue; autoSpoken?: boolean }) {
  const snap = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  const aui = useAui();
  const session = useAudioSession();
  const replies = useReadableReplies();
  const speaking = useAuiState((s) => s.thread.speech?.messageId);
  const { keepReading, messageId: readingId } = useSyncExternalStore(readingSession.subscribe, readingSession.getSnapshot);
  const setKeepReading = (next: boolean) => readingSession.set({ keepReading: next });
  const running = useAuiState((s) => s.thread.isRunning);
  /** Set while a sent message's reply is awaited: the replies that were already there, so only a newer one is read. */
  const [moving, setMoving] = useState<ReadonlySet<string> | null>(null);
  const [, setSpeedShown] = useState(0);
  const last = useRef<ReadAloudSnapshot>(null);
  if (snap) last.current = snap;
  const chatId = useAuiState((s) => s.threadListItem?.remoteId);
  useEffect(attachReadingBar, []);
  // Where the reading was started, so a player drawn on another page can come back to it.
  const chatIdNow = useRef(chatId);
  chatIdNow.current = chatId;
  useEffect(() => {
    if (speaking === undefined) return;
    const here = new URL(window.location.href);
    if (chatIdNow.current && here.pathname === "/chat") here.searchParams.set("conversation", chatIdNow.current);
    readingSession.set({ messageId: speaking, path: here.pathname + here.search });
  }, [speaking]);

  // A chat opened again draws its replies under new ids, so the one being read is then found by its words.
  const known = readingId !== undefined && replies.includes(readingId);
  const words = speaking === undefined && !known && snap ? snap.sentences.join("\n") : undefined;
  const found = useAuiState((s) => words === undefined ? undefined : [...s.thread.messages].reverse()
    .find((message) => message.role === "assistant" && splitSentences(message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n\n")).join("\n") === words)?.id);

  const current = speaking ?? (known ? readingId : found ?? readingId);
  const at = current === undefined ? -1 : replies.indexOf(current);
  const before = at > 0 ? replies[at - 1] : undefined;
  const after = at >= 0 ? replies[at + 1] : undefined;
  const speak = (id: string) => aui.thread().message({ id }).speak();

  const finished = !snap && queue.lastEnd() === "finished";
  const waiting = moving !== null || (keepReading && finished && !autoSpoken && last.current !== null);

  // A message sent while listening: stop the old reply, then read the new one once it is whole.
  const sent = useAuiState((s) => {
    const mine = s.thread.messages.filter((message) => message.role === "user");
    return `${mine.length}\n${mine.at(-1)?.id ?? ""}`;
  });
  const wasSent = useRef(sent);
  useEffect(() => {
    const [count, id] = wasSent.current.split("\n");
    const [nextCount, nextId] = sent.split("\n");
    wasSent.current = sent;
    // A new message of theirs, not a re-keyed or earlier-loaded one, and not the history of a chat that is only now arriving.
    if (count === "0" || Number(nextCount) <= Number(count) || nextId === id || at < 0 || !snap || snap.phase === "paused") return;
    if (!autoSpoken) setMoving(new Set(replies));
    queue.stop();
  }, [sent, at, snap, autoSpoken, replies, queue]);

  const newest = moving ? replies.filter((id) => !moving.has(id)).at(-1) : undefined;
  useEffect(() => {
    if (!moving) return;
    // Something else started reading (the person pressed play): the move is over.
    if (snap) { setMoving(null); return; }
    if (running || !newest) return;
    setMoving(null);
    aui.thread().message({ id: newest }).speak();
  }, [moving, snap, running, newest, aui]);

  useEffect(() => {
    if (moving || !waiting || !after) return;
    // A spoken turn's own voice is not talked over; Play on the player reads on when it is done.
    const playing = session.getSnapshot().current;
    if (playing?.playing && playing.kind === "spoken_reply") return;
    aui.thread().message({ id: after }).speak();
  }, [moving, waiting, after, aui, session]);

  // Stopped (here or from the reply's own button): keep reading ends with it.
  useEffect(() => {
    if (!moving && !snap && queue.lastEnd() === "cancelled") readingSession.set({ keepReading: false });
  }, [snap, queue, moving]);

  const progress = useSpokenProgress(queue, snap);
  // The words light up in the reply itself too, and the thread scrolls with them unless the reader has moved away.
  useReadAlong({ messageId: snap ? current : undefined, sentences: snap?.sentences ?? NOTHING, index: snap?.index ?? 0, progress });

  const view = snap ?? (waiting ? last.current : null);
  if (!view) return null;
  const rate = session.speedFor("spoken_reply");
  const idle = !snap;
  const player = (
    <ReadAloud
      variant="sentences"
      placement="docked"
      sentences={view.sentences}
      index={view.index}
      wordProgress={progress}
      phase={idle ? "paused" : view.phase}
      onPrevious={idle ? undefined : queue.previous}
      onNext={idle ? undefined : queue.next}
      onStop={idle ? () => { setMoving(null); setKeepReading(false); } : queue.stop}
      onToggle={idle ? () => { if (current) speak(current); } : view.phase === "paused" ? queue.resume : queue.pause}
      onPreviousReply={before ? () => speak(before) : undefined}
      onNextReply={after ? () => speak(after) : undefined}
      rate={rate}
      onRateChange={() => {
        const next = speedAfter(rate);
        session.setKindSpeed("spoken_reply", next);
        setSpeedShown(next);
      }}
      keepReading={keepReading}
      onKeepReadingChange={autoSpoken ? undefined : setKeepReading}
    />
  );
  return player;
}
