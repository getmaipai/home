import { i18n } from "@lingui/core";
import { PageHeading } from "@/shell/PageHeading";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { Avatar, AvatarFallback } from "@maipai/ui/src/ui/avatar";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { Player } from "@maipai/ui/src/primitives/Player";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Chip } from "@maipai/ui/src/primitives/Chip";
import { List } from "@maipai/ui/src/primitives/List";
import { getIcon } from "@maipai/ui/src/icons";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { musicApi, type MusicCard } from "@/lib/musicApi";
import { requestJson } from "@/lib/api";

export type SpeechVoice = { id: string; label: string; kind: "preset" | "clip"; engine: "fish-audio-drama-3" | "chatterbox-turbo"; tags: string[]; description?: string; gender?: "female" | "male" | "neutral"; language?: string };
type SpeechOptions = { voices: SpeechVoice[] };
const PlayIcon = getIcon("play");
const SpinnerIcon = getIcon("loader");
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((word) => word.charAt(0).toUpperCase()).join("") || "?";
const voiceLine = (voice: SpeechVoice) => [voice.gender, voice.language].filter(Boolean).join(" · ");
const matches = (voice: SpeechVoice, search: string) => {
  const needle = search.trim().toLowerCase();
  return !needle || [voice.label, voice.description, voice.gender].some((field) => field?.toLowerCase().includes(needle));
};
const active = (card: MusicCard) => card.state === "queued" || card.state === "running";

export function MusicSpeechPage() {
  const client = useQueryClient();
  const options = useQuery({ queryKey: ["voiceover-options"], queryFn: () => requestJson<SpeechOptions>("/api/voiceover/options"), staleTime: 30_000 });
  const speeches = useQuery({ queryKey: ["music-speeches"], queryFn: () => musicApi.listSpeeches(), refetchInterval: (query) => query.state.data?.some(active) ? 2500 : 20_000 });
  const [script, setScript] = useState("");
  const [delivery, setDelivery] = useState("");
  const [voice, setVoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [sample, setSample] = useState<{ id: string; name: string; url: string } | null>(null);
  const [search, setSearch] = useState("");
  const [loadingSample, setLoadingSample] = useState("");
  const latestSample = useRef(0);
  const voices = options.data?.voices ?? [];
  const selected = voices.find((item) => item.id === voice) ?? voices[0];
  const shown = voices.filter((item) => matches(item, search));
  useEffect(() => () => { if (sample?.url) URL.revokeObjectURL(sample.url); }, [sample?.url]);
  const playSample = async (item: SpeechVoice) => {
    setProblem("");
    const request = ++latestSample.current;
    setLoadingSample(item.id);
    try {
      const response = await fetch(`/api/voice/voices/${encodeURIComponent(item.id)}/preview`, { method: "POST", credentials: "same-origin" });
      if (!response.ok) throw new Error("Sample unavailable");
      const url = URL.createObjectURL(await response.blob());
      if (request !== latestSample.current) { URL.revokeObjectURL(url); return; }
      setSample((old) => { if (old) URL.revokeObjectURL(old.url); return { id: item.id, name: item.label, url }; });
    } catch { if (request === latestSample.current) setProblem(i18n._({ id: "That voice sample is not available right now.", message: "That voice sample is not available right now." })); }
    finally { if (request === latestSample.current) setLoadingSample(""); }
  };
  const make = async () => {
    if (!script.trim() || !selected || busy) return;
    setBusy(true); setProblem("");
    try {
      await musicApi.makeSpeech({ script: script.trim(), voice: selected.id, ...(delivery.trim() ? { delivery: delivery.trim() } : {}) });
      setScript("");
      await client.invalidateQueries({ queryKey: ["music-speeches"] });
    } catch { setProblem(i18n._({ id: "Home could not start that recording. Check the script and try again.", message: "Home could not start that recording. Check the script and try again." })); }
    finally { setBusy(false); }
  };
  return <section className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col gap-6 overflow-y-auto px-4 py-4 pb-24 lg:px-0 lg:pb-0" data-testid="music-speech-page">
    <header className="flex shrink-0 flex-col gap-6 pt-4 sm:pt-8"><div className="mx-auto flex w-full max-w-4xl flex-col gap-2"><PageHeading eyebrow={i18n._({ id: "Create", message: "Create" })}>{i18n._({ id: "Speech", message: "Speech" })}</PageHeading><p className="text-supporting text-muted-foreground max-w-xl">{i18n._({ id: "Turn a script into spoken audio in a voice you can use.", message: "Turn a script into spoken audio in a voice you can use." })}</p></div></header>
    {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
    <div className="flex w-full flex-col gap-4">
      <div className="grid gap-2"><Label htmlFor="speech-script">{i18n._({ id: "Script", message: "Script" })}</Label><Textarea id="speech-script" rows={8} maxLength={4000} value={script} onChange={(event) => setScript(event.currentTarget.value)} placeholder={i18n._({ id: "Write the words to speak.", message: "Write the words to speak." })} /></div>
      <div className="grid gap-2"><Label htmlFor="speech-voice-search">{i18n._({ id: "Search voices", message: "Search voices" })}</Label>
        <Input id="speech-voice-search" type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} placeholder={i18n._({ id: "Search by name", message: "Search by name" })} disabled={!voices.length} />
        <p className="text-supporting text-muted-foreground">{i18n._({ id: "Pick a voice. Press play to hear it say a line.", message: "Pick a voice. Press play to hear it say a line." })}</p>
        {voices.length && !shown.length ? <p className="text-muted-foreground" role="status">{i18n._({ id: "No voice matches that search. Clear the search to see all voices.", message: "No voice matches that search. Clear the search to see all voices." })}</p> : null}
        {shown.length ? <div className="max-h-72 overflow-y-auto">
          <List label={i18n._({ id: "Voices", message: "Voices" })} items={shown} getKey={(item) => item.id} getLabel={(item) => item.label} isSelected={(item) => item.id === selected?.id} onSelect={(item) => setVoice(item.id)}
            renderItem={(item) => <>
              <Avatar><AvatarFallback>{initials(item.label)}</AvatarFallback></Avatar>
              <span className="flex min-w-0 flex-1 flex-col"><span className="flex flex-wrap items-center gap-2"><span className="font-medium">{item.label}</span>{item.kind === "clip" ? <Chip tone="quiet">{i18n._({ id: "Household voice", message: "Household voice" })}</Chip> : null}{item.id === selected?.id ? <Chip tone="quiet" selected>{i18n._({ id: "Selected", message: "Selected" })}</Chip> : null}</span>{voiceLine(item) ? <span className="text-supporting text-muted-foreground">{voiceLine(item)}</span> : null}</span>
            </>}
            renderAction={(item) => <Button type="button" variant="ghost" size="icon" disabled={loadingSample === item.id} aria-label={i18n._({ id: "Play {name}", message: "Play {name}", values: { name: item.label } })} onClick={() => void playSample(item)}>{loadingSample === item.id ? <SpinnerIcon className="animate-spin" aria-hidden="true" /> : <PlayIcon aria-hidden="true" />}</Button>} />
        </div> : null}
        {sample ? <Player src={sample.url} kind="audio" layout="audio" autoPlay title={i18n._({ id: "Sample: {name}", message: "Sample: {name}", values: { name: sample.name } })} /> : null}
      </div>
      <div className="grid gap-2"><Label htmlFor="speech-delivery">{i18n._({ id: "Delivery", message: "Delivery" })}</Label><Input id="speech-delivery" maxLength={240} value={delivery} onChange={(event) => setDelivery(event.currentTarget.value)} placeholder={i18n._({ id: "For example, whisper softly with a short pause.", message: "For example, whisper softly with a short pause." })} /></div>
      <Button type="button" disabled={!script.trim() || !selected || busy} onClick={() => void make()}>{busy ? i18n._({ id: "Starting speech…", message: "Starting speech…" }) : i18n._({ id: "Make speech", message: "Make speech" })}</Button>
    </div>
    <div className="flex flex-col gap-3" data-testid="your-speech"><h2 className="text-section">{i18n._({ id: "Your speech", message: "Your speech" })}</h2>
      {speeches.isError ? <p role="alert">{i18n._({ id: "Your speech could not be loaded.", message: "Your speech could not be loaded." })}</p> : null}
      {!speeches.data?.length && !speeches.isLoading ? <EmptyState icon="music" text={i18n._({ id: "No voiceovers yet. Write a line above and press Make speech to hear it.", message: "No voiceovers yet. Write a line above and press Make speech to hear it." })} /> : null}
      {speeches.data?.map((card) => <SpeechResult key={card.id} card={card} onSave={async () => { await musicApi.saveSpeech(card.id); await client.invalidateQueries({ queryKey: ["music-speeches"] }); }} />)}
    </div>
  </section>;
}

function SpeechResult({ card, onSave }: { card: MusicCard; onSave: () => Promise<void> }) {
  const file = card.versions[0];
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  return <article className="flex w-full flex-col gap-2 border-b border-border py-3" data-testid="speech-result">
    <p className="font-medium">{card.speech?.voice_name ?? i18n._({ id: "Speech recording", message: "Speech recording" })}</p>
    {card.state === "done" && file ? <Player src={file.url} kind="audio" layout="audio" title={card.speech?.voice_name ?? "Speech"} /> : <p className="text-muted-foreground" role="status">{card.stage_label}</p>}
    {card.state === "failed" && card.error_line ? <p role="alert">{card.error_line}</p> : null}
    <div className="flex flex-wrap gap-2"><Button type="button" variant="secondary" disabled={card.state !== "done" || saved || saving} onClick={() => { setSaving(true); void onSave().then(() => setSaved(true)).finally(() => setSaving(false)); }}>{saved ? i18n._({ id: "Saved", message: "Saved" }) : saving ? i18n._({ id: "Saving…", message: "Saving…" }) : i18n._({ id: "Save", message: "Save" })}</Button>{file && card.state === "done" ? <Button asChild variant="outline"><Link to={`/files?file=${encodeURIComponent(file.id)}`}>{i18n._({ id: "Use in a video", message: "Use in a video" })}</Link></Button> : null}</div>
  </article>;
}
