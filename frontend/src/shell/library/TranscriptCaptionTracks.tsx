import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { errorLine } from "@/lib/hubReachability";
import { i18n } from "@lingui/core";
// The caption tracks of a transcript, on the Export tab: which are up to date and which need refreshing.
import { useEffect, useState } from "react";
import type { Transcript } from "@maipai/spec/gen/ts/transcript.js";
import { Button } from "@maipai/ui/src/ui/button";
import { Label } from "@maipai/ui/src/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { ApiError } from "@/lib/api";
import { transcriptApi, type CaptionTrackSummary } from "@/lib/transcriptApi";

const LOAD_FAILED = "Caption tracks could not be loaded. Check that Home is ready, then reopen this tab.";
const MAKE_FAILED = "The caption track could not be made. Check that Home is ready, then try again.";
const TRANSLATE_FAILED = "The captions could not be translated. Check that the language model is running, then try again.";
const BURN_FAILED = "The captions could not be burned in. Check that the video editor is ready, then try again.";
const REFRESH_FAILED = "The caption track could not be refreshed. Check that Home is ready, then try again.";

// "und" is the transcript's own marker for a language nobody named; people see words, not codes.
const trackLanguageLabel = (code: string, names: readonly { code: string; name: string }[] = []): string =>
  code === "und" ? i18n._({ id: "Unknown language", message: "Unknown language" }) : (names.find((entry) => entry.code === code)?.name ?? code);

export function CaptionTracks({ transcript }: { transcript: Transcript }) {
  const [tracks, setTracks] = useState<CaptionTrackSummary[]>([]);
  const [languages, setLanguages] = useState<Array<{ code: string; name: string }>>([]);
  const [target, setTarget] = useState("es");
  const [busy, setBusy] = useState(false);
  const [message, setMessageRaw] = useState("");
  const [problem, setProblem] = useState("");
  const setMessage = (text: string) => { setProblem(""); setMessageRaw(text); };

  // A revision change (an edit, an undo) can make a track stale, so the list is read again each time.
  useEffect(() => {
    let current = true;
    transcriptApi
      .captionTracks(transcript.id)
      .then((found) => { if (current) setTracks(found); })
      .catch(() => { if (current) setMessage(LOAD_FAILED); });
    return () => { current = false; };
  }, [transcript.id, transcript.current_revision]);

  useEffect(() => {
    let current = true;
    transcriptApi.translationLanguages().then((found) => { if (current) setLanguages(found); }).catch(() => undefined);
    return () => { current = false; };
  }, []);

  const burn = async (track: CaptionTrackSummary) => {
    setBusy(true);
    setMessage("Burning captions into a copy of the video…");
    try {
      let job = await transcriptApi.startBurnIn(transcript.id, track.id, "bottom");
      while (job.state === "running") {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        job = await transcriptApi.burnJob(job.id);
        setMessage(`Burning captions into a copy of the video… ${Math.round(job.progress * 100)}%`);
      }
      setMessage(job.state === "done" ? "Done. The video with captions is a new file in your Library." : job.error ?? BURN_FAILED);
    } catch (error) {
      setMessage("");
      setProblem(error instanceof ApiError && [400, 404, 413].includes(error.status) ? errorLine(error, BURN_FAILED) : BURN_FAILED);
    } finally {
      setBusy(false);
    }
  };

  const original = tracks.find((track) => !track.translated);

  const run = async (work: () => Promise<void>, failure: string) => {
    setBusy(true);
    setMessage(i18n._({ id: "Working…", message: "Working…" }));
    try {
      await work();
    } catch {
      setMessage(failure);
    } finally {
      setBusy(false);
    }
  };

  const make = () =>
    run(async () => {
      const made = await transcriptApi.makeCaptionTrack(transcript.id);
      setTracks((old) => [...old, made]);
      setMessage(i18n._({ id: "Caption track made.", message: "Caption track made." }));
    }, MAKE_FAILED);

  const refresh = (track: CaptionTrackSummary) =>
    run(async () => {
      const updated = await transcriptApi.refreshCaptionTrack(transcript.id, track.id);
      setTracks((old) => old.map((entry) => (entry.id === track.id ? updated : entry)));
      setMessage(i18n._({ id: "Caption track refreshed. Captions you fixed by hand were kept.", message: "Caption track refreshed. Captions you fixed by hand were kept." }));
    }, REFRESH_FAILED);

  const translate = async () => {
    if (!original) return;
    setBusy(true);
    setMessage("Translating the captions…");
    try {
      let job = await transcriptApi.startTranslation(transcript.id, original.id, target);
      while (job.state === "running") {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        job = await transcriptApi.translationJob(job.id);
        setMessage(`Translating the captions… ${Math.round(job.progress * 100)}%`);
      }
      const made = job.track;
      if (job.state === "done" && made) {
        setTracks((old) => [...old, made]);
        setMessage(i18n._({ id: "Translated to {language}. It is its own track.", message: "Translated to {language}. It is its own track.", values: { language: trackLanguageLabel(made.language, languages) } }));
      } else {
        setMessage(job.error ?? TRANSLATE_FAILED);
      }
    } catch (error) {
      setMessage("");
      setProblem(error instanceof ApiError && [400, 403, 404, 413].includes(error.status) ? errorLine(error, TRANSLATE_FAILED) : TRANSLATE_FAILED);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={i18n._({ id: "Caption tracks", message: "Caption tracks" })} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{i18n._({ id: "Caption tracks", message: "Caption tracks" })}</h3>
      {tracks.map((track) => (
        <div key={track.id} className="flex flex-wrap items-center gap-2 text-sm">
          <span>{trackLanguageLabel(track.language, languages)}</span>
          <span>{track.translated ? i18n._({ id: "Translated", message: "Translated" }) : track.needs_refreshing ? i18n._({ id: "Needs refreshing", message: "Needs refreshing" }) : i18n._({ id: "Up to date", message: "Up to date" })}</span>
          {(["srt", "vtt"] as const).map((format) => (
            <Button key={format} asChild variant="secondary" size="sm">
              <a
                href={transcriptApi.exportUrl(transcript.id, format, track.id)}
                download={`captions-${track.language}.${format}`}
                aria-label={i18n._({ id: "Download {language} {format}", message: "Download {language} {format}", values: { language: trackLanguageLabel(track.language, languages), format: format.toUpperCase() } })}
              >
                {format.toUpperCase()}
              </a>
            </Button>
          ))}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-label={i18n._({ id: "Burn {language} captions into video", message: "Burn {language} captions into video", values: { language: trackLanguageLabel(track.language, languages) } })}
            disabled={busy}
            onClick={() => void burn(track)}
          >
            {i18n._({ id: "Burn into video", message: "Burn into video" })}
          </Button>
          {track.needs_refreshing && !track.translated ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              aria-label={i18n._({ id: "Refresh {language} captions", message: "Refresh {language} captions", values: { language: trackLanguageLabel(track.language, languages) } })}
              disabled={busy}
              onClick={() => void refresh(track)}
            >
              {i18n._({ id: "Refresh", message: "Refresh" })}</Button>
          ) : null}
        </div>
      ))}
      <div>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void make()}>
          {i18n._({ id: "Make caption track", message: "Make caption track" })}</Button>
      </div>
      {original && languages.length > 0 ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="translate-language">{i18n._({ id: "Translate captions to", message: "Translate captions to" })}</Label>
            <Select value={target} onValueChange={(value) => setTarget(value ?? "es")}>
              <SelectTrigger id="translate-language"><SelectValue /></SelectTrigger>
              <SelectContent>
                {languages.filter((entry) => entry.code !== original.language).map((entry) => (
                  <SelectItem key={entry.code} value={entry.code}>{entry.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void translate()}>
            {i18n._({ id: "Translate", message: "Translate" })}</Button>
        </div>
      ) : null}
      {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
      <p role="status" className="text-sm text-muted-foreground">
        {message}
      </p>
    </section>
  );
}
