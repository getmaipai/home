import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, type ResolvedSetting } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { VoicePreviewController, type VoicePreviewState } from "@/lib/voice/voicePreviewPlayer";

const KEY = "voice.pronunciations";
const MAX_ENTRIES = 200, MAX_WORD = 40, MAX_SAY_AS = 80;
interface Pronunciation { word: string; say_as: string }

/** COMP-16: speaks the replacement text through the same speak route replies use, with the voice the person is in right now. */
const hearIt = new VoicePreviewController(undefined, undefined, (text, signal) => api.streamSpeech(text, signal));

/** Settings, Voices (owner and admin): words Home says wrong and how to say them. Only spoken replies change; written text stays as it is. */
export function PronunciationsEditor() {
  const queryClient = useQueryClient();
  const query = useQuery<ResolvedSetting[]>({ queryKey: ["settings-values", "household"], queryFn: () => api.settingsValues("household") });
  const [rows, setRows] = useState<Pronunciation[] | null>(null);
  const [word, setWord] = useState("");
  const [sayAs, setSayAs] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState<VoicePreviewState>(hearIt.getState());

  useEffect(() => {
    const unsubscribe = hearIt.subscribe(setPlaying);
    return () => { unsubscribe(); hearIt.stop(); };
  }, []);

  const saved = query.data?.find((entry) => entry.key === KEY)?.value;
  const list: Pronunciation[] = rows ?? (Array.isArray(saved) ? (saved as Pronunciation[]) : []);

  async function save(next: Pronunciation[]) {
    setError(null); setBusy(true);
    try {
      const result = await api.setSetting("household", KEY, next);
      queryClient.setQueryData<ResolvedSetting[]>(["settings-values", "household"], (old) => (old ?? []).some((item) => item.key === result.key) ? (old ?? []).map((item) => item.key === result.key ? result : item) : [...(old ?? []), result]);
      setRows(next);
      return true;
    } catch (cause) {
      setError(errorLine(cause, i18n._({ id: "Could not save the pronunciations. Try again.", message: "Could not save the pronunciations. Try again." })));
      return false;
    } finally { setBusy(false); }
  }

  async function add() {
    const entry = { word: word.trim(), say_as: sayAs.trim() };
    if (!entry.word || !entry.say_as) { setError(i18n._({ id: "Type the word and how to say it.", message: "Type the word and how to say it." })); return; }
    if (list.some((row) => row.word.toLocaleLowerCase() === entry.word.toLocaleLowerCase())) { setError(i18n._({ id: "That word is already in the list. Remove it first to change it.", message: "That word is already in the list. Remove it first to change it." })); return; }
    if (await save([...list, entry])) { setWord(""); setSayAs(""); }
  }

  const heard = (text: string) => playing.voiceId === text;
  return <section className="flex flex-col gap-3" aria-labelledby="pronunciations-title">
    <div className="flex flex-col gap-1">
      <h3 id="pronunciations-title" className="text-section font-medium">{i18n._({ id: "Pronunciations", message: "Pronunciations" })}</h3>
      <p className="text-body text-muted-foreground">{i18n._({ id: "Words Home says wrong, and how to say them instead. Only spoken replies change. Written text stays as it is.", message: "Words Home says wrong, and how to say them instead. Only spoken replies change. Written text stays as it is." })}</p>
    </div>
    {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
    {playing.error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={playing.error} /> : null}
    {list.length === 0 ? <p className="text-body text-muted-foreground">{i18n._({ id: "No fixes yet. Add a word below, like Nguyen said as win.", message: "No fixes yet. Add a word below, like Nguyen said as win." })}</p> : <ul className="flex flex-col divide-y divide-[var(--border)]">
      {list.map((row) => <li key={row.word} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
        <span className="min-w-0 flex-1 text-body"><span className="font-medium">{row.word}</span> <span className="text-muted-foreground">{i18n._({ id: "said as", message: "said as" })}</span> <span className="font-medium">{row.say_as}</span></span>
        <Button type="button" variant="outline" aria-label={i18n._({ id: "Hear {value}", message: "Hear {value}", values: { value: row.word } })} onClick={() => heard(row.say_as) ? hearIt.stop() : void hearIt.start(row.say_as)}>{heard(row.say_as) && !playing.busy ? i18n._({ id: "Stop", message: "Stop" }) : i18n._({ id: "Hear it", message: "Hear it" })}</Button>
        <Button type="button" variant="outline" disabled={busy} aria-label={i18n._({ id: "Remove {value}", message: "Remove {value}", values: { value: row.word } })} onClick={() => void save(list.filter((other) => other !== row))}>{i18n._({ id: "Remove", message: "Remove" })}</Button>
      </li>)}
    </ul>}
    <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void add(); }}>
      <label className="flex min-w-40 flex-1 flex-col gap-1 text-body text-muted-foreground">{i18n._({ id: "Word", message: "Word" })}
        <Input value={word} maxLength={MAX_WORD} onChange={(event) => setWord(event.target.value)} placeholder={i18n._({ id: "Nguyen", message: "Nguyen" })} />
      </label>
      <label className="flex min-w-40 flex-1 flex-col gap-1 text-body text-muted-foreground">{i18n._({ id: "Say it as", message: "Say it as" })}
        <Input value={sayAs} maxLength={MAX_SAY_AS} onChange={(event) => setSayAs(event.target.value)} placeholder={i18n._({ id: "win", message: "win" })} />
      </label>
      <Button type="button" variant="outline" disabled={!sayAs.trim()} onClick={() => void hearIt.start(sayAs.trim())}>{i18n._({ id: "Hear it", message: "Hear it" })}</Button>
      <Button type="submit" disabled={busy || list.length >= MAX_ENTRIES}>{i18n._({ id: "Add", message: "Add" })}</Button>
    </form>
    {list.length >= MAX_ENTRIES ? <p className="text-body text-muted-foreground">{i18n._({ id: "The list is full at {count} words. Remove one to add another.", message: "The list is full at {count} words. Remove one to add another.", values: { count: MAX_ENTRIES } })}</p> : null}
  </section>;
}
