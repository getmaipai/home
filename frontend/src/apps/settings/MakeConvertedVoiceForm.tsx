import { i18n } from "@lingui/core";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Progress } from "@maipai/ui/src/primitives/Progress";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { voicePreviewPlayer } from "@/lib/voice/voicePreviewPlayer";
import { householdVoicesApi, type HouseholdVoice, type PreparedVoiceClips, type VoiceTrainingStatus } from "@/lib/householdVoicesApi";
import { errorLine } from "@/lib/hubReachability";
import { formatNumber } from "@/lib/format";

const FIELD = "flex flex-col gap-1";
const HELP = "text-caption text-muted-foreground";
const POLL_MS = 3000;
const minutes = (seconds: number): string => formatNumber(Math.round(seconds / 6) / 10, { maximumFractionDigits: 1 });

/** MAKE-VOICE-01: make a voice that is trained on a person's recordings. Steps: send recordings, see how much clean speech they hold and how much
 * more is needed, train with progress, listen to a sentence, keep or remove it. The dialog is the kit's, rendered by the caller (design rule 9). */
export function MakeConvertedVoiceForm({ onCancel, onMade, onBusyChange }: { onCancel: () => void; onMade: (name: string) => void; onBusyChange: (busy: boolean) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [clips, setClips] = useState<File[]>([]);
  const [isolate, setIsolate] = useState(true);
  const [prepared, setPrepared] = useState<PreparedVoiceClips | null>(null);
  const [training, setTraining] = useState<VoiceTrainingStatus | null>(null);
  const [proof, setProof] = useState<HouseholdVoice | null>(null);
  const [working, setWorking] = useState<"preparing" | "saving" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const training$ = training && (training.state === "queued" || training.state === "running");
  const busy = working !== null || !!training$;
  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  useEffect(() => {
    if (!training || !(training.state === "queued" || training.state === "running")) return;
    timer.current = setTimeout(async () => {
      try { setTraining(await householdVoicesApi.trainingStatus(training.job)); }
      catch (cause) { setError(errorLine(cause, i18n._({ id: "Could not check the training. Try again.", message: "Could not check the training. Try again." }))); }
    }, POLL_MS);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [training]);

  async function prepare(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || clips.length === 0 || busy) return;
    setWorking("preparing"); setError(null);
    try { setPrepared(await householdVoicesApi.prepareClips({ clips, isolateVoice: isolate })); }
    catch (cause) { setError(errorLine(cause, cause instanceof Error ? cause.message : i18n._({ id: "Could not prepare these recordings. Try again.", message: "Could not prepare these recordings. Try again." }))); }
    finally { setWorking(null); }
  }
  async function train() {
    if (!prepared || busy) return;
    setError(null);
    try { setTraining(await householdVoicesApi.startTraining(prepared.dataset)); }
    catch (cause) { setError(errorLine(cause, cause instanceof Error ? cause.message : i18n._({ id: "Could not start the training. Try again.", message: "Could not start the training. Try again." }))); }
  }
  async function stop() {
    if (!training) return;
    try { await householdVoicesApi.stopTraining(training.job); setTraining(null); }
    catch (cause) { setError(errorLine(cause, i18n._({ id: "Could not stop the training. Try again.", message: "Could not stop the training. Try again." }))); }
  }
  async function save() {
    if (!prepared || !training || busy) return;
    setWorking("saving"); setError(null);
    try {
      const made = await householdVoicesApi.finishConverted({ job: training.job, dataset: prepared.dataset, label: name.trim() });
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["household-voices"] }), queryClient.invalidateQueries({ queryKey: ["stack-voices"] })]);
      setProof(made); void voicePreviewPlayer.start(made.id);
    } catch (cause) { setError(errorLine(cause, cause instanceof Error ? cause.message : i18n._({ id: "Could not save this voice. Try again.", message: "Could not save this voice. Try again." }))); }
    finally { setWorking(null); }
  }
  async function removeProof() {
    if (!proof) return;
    voicePreviewPlayer.stop();
    try {
      await householdVoicesApi.remove(proof.id);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["household-voices"] }), queryClient.invalidateQueries({ queryKey: ["stack-voices"] })]);
      setProof(null); onCancel();
    } catch (cause) { setError(errorLine(cause, i18n._({ id: "Could not remove this voice. Try again.", message: "Could not remove this voice. Try again." }))); }
  }
  function keepProof() { voicePreviewPlayer.stop(); setProof(null); onMade(proof?.label ?? name.trim()); }

  if (proof) return <div id="make-converted-voice" className="flex flex-col gap-4">
    <p className="text-body">{i18n._({ id: "{name} is made. Listen to it say a sentence, then keep it or remove it.", message: "{name} is made. Listen to it say a sentence, then keep it or remove it.", values: { name: proof.label } })}</p>
    {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="outline" onClick={() => void voicePreviewPlayer.start(proof.id)}>{i18n._({ id: "Play again", message: "Play again" })}</Button>
      <Button type="button" variant="outline" onClick={() => void removeProof()}>{i18n._({ id: "Remove voice", message: "Remove voice" })}</Button>
      <Button type="button" onClick={keepProof}>{i18n._({ id: "Keep voice", message: "Keep voice" })}</Button>
    </div>
  </div>;

  const trained = training?.state === "done";
  const failed = training?.state === "failed" || training?.state === "cancelled";
  return <form id="make-converted-voice" onSubmit={(event) => void prepare(event)} className="flex flex-col gap-4">
    <p className={HELP}>{i18n._({ id: "Send recordings of one voice. Home cleans them, finds the speech and teaches a voice model from it. About 10 minutes of clear speech works best.", message: "Send recordings of one voice. Home cleans them, finds the speech and teaches a voice model from it. About 10 minutes of clear speech works best." })}</p>
    <div className={FIELD}><label htmlFor="make-voice-name" className="text-body">{i18n._({ id: "Name", message: "Name" })}</label><Input id="make-voice-name" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} disabled={busy || prepared !== null} /></div>
    <div className={FIELD}>
      <label htmlFor="make-voice-recordings" className="text-body">{i18n._({ id: "Recordings", message: "Recordings" })}</label>
      <Input id="make-voice-recordings" type="file" multiple accept="audio/*,.wav,.mp3,.flac,.m4a" onChange={(event) => { setClips(Array.from(event.target.files ?? [])); setPrepared(null); setTraining(null); }} disabled={busy} />
      <p className={HELP}>{clips.length > 0 ? i18n._({ id: "{count} recordings chosen", message: "{count} recordings chosen", values: { count: clips.length } }) : i18n._({ id: "Choose one or more recordings. Music and sound effects are fine if you turn on the option below.", message: "Choose one or more recordings. Music and sound effects are fine if you turn on the option below." })}</p>
    </div>
    <label className="flex items-center gap-2 text-body"><Checkbox checked={isolate} onCheckedChange={(value) => setIsolate(value === true)} disabled={busy || prepared !== null} />{i18n._({ id: "Isolate the voice (remove music and other sounds)", message: "Isolate the voice (remove music and other sounds)" })}</label>
    {working === "preparing" ? <div className="flex items-center gap-3"><Progress mode="spinner" label={i18n._({ id: "Preparing the recordings", message: "Preparing the recordings" })} /><p className={HELP}>{i18n._({ id: "Preparing the recordings. Long recordings take a few minutes.", message: "Preparing the recordings. Long recordings take a few minutes." })}</p></div> : null}
    {prepared ? <section className="flex flex-col gap-2" aria-label={i18n._({ id: "Clean speech found", message: "Clean speech found" })}>
      <Progress mode="determinate" value={Math.min(100, Math.round((prepared.clean_seconds / Math.max(prepared.needed_seconds, 1)) * 100))} label={i18n._({ id: "Clean speech found", message: "Clean speech found" })} />
      <p className="text-body">{i18n._({ id: "Found {found} minutes of clean speech.", message: "Found {found} minutes of clean speech.", values: { found: minutes(prepared.clean_seconds) } })}</p>
      <p className={HELP}>{prepared.enough
        ? i18n._({ id: "That is enough to train a voice model.", message: "That is enough to train a voice model." })
        : i18n._({ id: "A voice model learns best from {needed} minutes. Send about {more} more minutes of clear speech, or train now for a rougher copy.", message: "A voice model learns best from {needed} minutes. Send about {more} more minutes of clear speech, or train now for a rougher copy.", values: { needed: minutes(prepared.needed_seconds), more: minutes(prepared.more_seconds) } })}</p>
      {prepared.skipped > 0 ? <p className={HELP}>{i18n._({ id: "{count} recordings could not be read and were left out.", message: "{count} recordings could not be read and were left out.", values: { count: prepared.skipped } })}</p> : null}
    </section> : null}
    {training && !failed ? <div className="flex flex-col gap-2">
      <Progress mode="determinate" value={training.progress} label={training.stage_label ?? i18n._({ id: "Training the voice", message: "Training the voice" })} />
      <p className={HELP}>{trained ? i18n._({ id: "The voice model is ready. Save it to hear it speak.", message: "The voice model is ready. Save it to hear it speak." }) : (training.stage_label ?? i18n._({ id: "Waiting to start", message: "Waiting to start" }))}</p>
    </div> : null}
    {failed ? <StatusCard kind="problem" title={i18n._({ id: "The training did not finish", message: "The training did not finish" })} line={training?.error ?? i18n._({ id: "It was stopped. Train again when you are ready.", message: "It was stopped. Train again when you are ready." })} /> : null}
    {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="outline" onClick={() => { if (prepared && !trained) void householdVoicesApi.discardClips(prepared.dataset).catch(() => undefined); onCancel(); }} disabled={working !== null}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
      {training$ ? <Button type="button" variant="outline" onClick={() => void stop()}>{i18n._({ id: "Stop training", message: "Stop training" })}</Button> : null}
      {!prepared ? <Button type="submit" disabled={!name.trim() || clips.length === 0 || busy}>{i18n._({ id: "Prepare recordings", message: "Prepare recordings" })}</Button> : null}
      {prepared && !training$ && !trained ? <Button type="button" onClick={() => void train()} disabled={busy}>{failed ? i18n._({ id: "Train again", message: "Train again" }) : i18n._({ id: "Train voice", message: "Train voice" })}</Button> : null}
      {trained ? <Button type="button" onClick={() => void save()} disabled={busy}>{working === "saving" ? i18n._({ id: "Saving", message: "Saving" }) : i18n._({ id: "Save voice", message: "Save voice" })}</Button> : null}
    </div>
  </form>;
}
