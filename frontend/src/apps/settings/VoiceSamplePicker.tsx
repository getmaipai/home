import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { householdVoicesApi, type VoiceSampleRanking } from "@/lib/householdVoicesApi";
import { errorLine } from "@/lib/hubReachability";

const FIELD = "flex flex-col gap-1";
const HELP = "text-caption text-muted-foreground";
/** A recording longer than this gets the span picker: the clone uses 6 to 20 seconds of it. */
const LONG_SECONDS = 20;

export type SampleChoice = { spanStart?: number; spanEnd?: number; transcript?: string };

/** COMP-11: ranks the recordings the person chose (best first, a plain reason each). For one long recording it also shows the stretch
 * that will be used, which the person can move, with the words spoken there so they can fix them before they become the reference text. */
export function VoiceSamplePicker({ clips, disabled = false, onChoice }: { clips: File[]; disabled?: boolean; onChoice: (choice: SampleChoice) => void }) {
  const key = clips.map((clip) => `${clip.name}:${clip.size}:${clip.lastModified}`).join("|");
  const [ranking, setRanking] = useState<VoiceSampleRanking | null>(null);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [words, setWords] = useState("");
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setRanking(null); setWords(""); setProblem(null);
    if (clips.length === 0) return;
    let current = true;
    householdVoicesApi.rankSamples(clips).then((result) => {
      if (!current) return;
      setRanking(result);
      setStart(result.span ? String(result.span.start) : "");
      setEnd(result.span ? String(result.span.end) : "");
    }).catch(() => { /* the ranking is a help: when the hub cannot measure, the voice is still made from the recordings as given */ });
    return () => { current = false; };
    // The recordings are identified by `key`; the array itself changes on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const single = clips.length === 1 ? ranking?.samples[0] : undefined;
  const longClip = single !== undefined && single.duration > LONG_SECONDS && ranking?.span != null;
  const startNumber = Number(start), endNumber = Number(end);
  const spanOk = longClip && start.trim() !== "" && end.trim() !== "" && Number.isFinite(startNumber) && Number.isFinite(endNumber) && endNumber - startNumber >= 6 && endNumber - startNumber <= 28 && startNumber >= 0 && endNumber <= single!.duration + 0.5;

  useEffect(() => {
    onChoice(longClip && spanOk ? { spanStart: startNumber, spanEnd: endNumber, ...(words.trim() ? { transcript: words.trim() } : {}) } : {});
    // onChoice is the parent's setter; the choice itself is what changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [longClip, spanOk, startNumber, endNumber, words]);

  async function showWords() {
    if (!spanOk || reading) return;
    setReading(true); setProblem(null);
    try {
      const result = await householdVoicesApi.spanText({ clip: clips[0]!, start: startNumber, end: endNumber });
      setWords(result.text);
    } catch (cause) {
      setProblem(errorLine(cause, i18n._({ id: "Could not read the words. Type them in, or leave this empty.", message: "Could not read the words. Type them in, or leave this empty." })));
    } finally { setReading(false); }
  }

  if (!ranking) return null;
  return <section className="flex flex-col gap-3" aria-label={i18n._({ id: "Recording check", message: "Recording check" })}>
    {clips.length > 1 ? <div className={FIELD}>
      <span className="text-body">{i18n._({ id: "Your recordings, best first", message: "Your recordings, best first" })}</span>
      <ol className="flex flex-col gap-1 text-body">{ranking.samples.map((row) => <li key={row.name}><span>{row.name}</span>{": "}<span className={HELP}>{row.reason}</span></li>)}</ol>
      <p className={HELP}>{i18n._({ id: "The best recording leads the voice. Remove a weak one and choose the files again to leave it out.", message: "The best recording leads the voice. Remove a weak one and choose the files again to leave it out." })}</p>
    </div> : single ? <p className={HELP}>{single.reason}</p> : null}
    {longClip ? <div className="flex flex-col gap-3">
      <span className="text-body">{i18n._({ id: "Choose the part to use", message: "Choose the part to use" })}</span>
      <div className="flex flex-wrap gap-4">
        <div className={FIELD}><label htmlFor="voice-span-start" className="text-body">{i18n._({ id: "Start (seconds)", message: "Start (seconds)" })}</label><Input id="voice-span-start" type="number" min={0} step={0.5} value={start} onChange={(event) => setStart(event.target.value)} disabled={disabled} /></div>
        <div className={FIELD}><label htmlFor="voice-span-end" className="text-body">{i18n._({ id: "End (seconds)", message: "End (seconds)" })}</label><Input id="voice-span-end" type="number" min={0} step={0.5} value={end} onChange={(event) => setEnd(event.target.value)} disabled={disabled} /></div>
      </div>
      <p className={HELP}>{i18n._({ id: "The recording is {seconds} seconds long. The part is chosen for clear, steady speech; use 6 to 20 seconds.", message: "The recording is {seconds} seconds long. The part is chosen for clear, steady speech; use 6 to 20 seconds.", values: { seconds: Math.round(single!.duration) } })}</p>
      {!spanOk ? <p className={HELP}>{i18n._({ id: "Choose a start and an end inside the recording, 6 to 20 seconds apart.", message: "Choose a start and an end inside the recording, 6 to 20 seconds apart." })}</p> : null}
      <div><Button type="button" variant="outline" onClick={() => void showWords()} disabled={!spanOk || reading || disabled}>{reading ? i18n._({ id: "Reading the words", message: "Reading the words" }) : i18n._({ id: "Show the words", message: "Show the words" })}</Button></div>
      <div className={FIELD}>
        <label htmlFor="voice-span-words" className="text-body">{i18n._({ id: "Words in this part", message: "Words in this part" })}</label>
        <Textarea id="voice-span-words" value={words} onChange={(event) => setWords(event.target.value)} rows={3} maxLength={1000} disabled={disabled} />
        <p className={HELP}>{i18n._({ id: "Fix any wrong word. These words are saved with the voice so it matches the recording.", message: "Fix any wrong word. These words are saved with the voice so it matches the recording." })}</p>
      </div>
      {problem ? <p className={HELP}>{problem}</p> : null}
    </div> : null}
  </section>;
}
