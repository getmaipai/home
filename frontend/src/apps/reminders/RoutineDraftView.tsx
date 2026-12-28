// HOME-06: describe a routine in plain words, review the draft as editable rows, accept or discard. Drafting saves nothing;
// accepting a row posts to the same /api/turn-schedules endpoint a hand-made task uses, so its limits and age rules apply.
import { i18n } from "@lingui/core";
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Input } from "@maipai/ui/src/ui/input";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { api, type RoutineEntry } from "@/lib/api";
import { isMinor } from "@/lib/audience";
import { photoUploadsEnabledForBand } from "@/apps/chat/photoUploadAccess";
import { useHubMutation } from "@/lib/useHubMutation";
import { SCHEDULE_DAYS, dayName } from "./scheduleDays";
import { GrantChecklist, NO_GRANTS, grantsBody, type GrantPick } from "./TaskGrants";

const DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const TEXT_MAX = 500;
type Row = RoutineEntry & { key: number };

/** What a saved row says to the assistant. A reminder names who it is for; the schedule itself always belongs to the person signed in. */
export function routineEntryText(entry: RoutineEntry): string {
  const message = entry.message.trim() || entry.title.trim();
  const person = entry.person?.trim();
  const text = entry.kind === "reminder" ? `Remind ${person || "me"}: ${message}` : person ? `${message} (for ${person})` : message;
  return text.slice(0, TEXT_MAX);
}

export function RoutineDraftView({ onChanged }: { onChanged: () => void }) {
  const [words, setWords] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [empty, setEmpty] = useState(false);
  const [grantPick, setGrantPick] = useState<GrantPick>(NO_GRANTS);
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me(), staleTime: 60_000 });
  const personId = me.data?.id;
  const settings = useQuery({ queryKey: ["settings-values", `person:${personId}`], queryFn: () => api.settingsValues(`person:${personId}`), enabled: Boolean(personId) });
  const photoSetting = Array.isArray(settings.data) ? settings.data.find((setting) => setting.key === "chat.photo_uploads") : undefined;
  // The same gate as chat uploads: an adult with the photo setting on. Anything not loaded yet or unknown hides the button.
  const meBand = me.data?.age_band;
  const photosOn = meBand !== undefined && !isMinor({ age_band: meBand, role: "child" }) && photoUploadsEnabledForBand(meBand, photoSetting);
  const fileInput = useRef<HTMLInputElement>(null);
  const showDraft = (result: { entries?: RoutineEntry[]; warnings?: string[] } | undefined) => {
    const entries = Array.isArray(result?.entries) ? result.entries : [];
    setRows(entries.map((entry, key) => ({ ...entry, days: Array.isArray(entry.days) ? entry.days : [], message: entry.message ?? "", key })));
    setWarnings(Array.isArray(result?.warnings) ? result.warnings : []);
    setEmpty(entries.length === 0);
  };
  const draft = useHubMutation({ verb: "draft the routine", mutationFn: () => api.draftRoutine(words.trim()), onSuccess: showDraft });
  const photoDraft = useHubMutation({ verb: "draft the routine", mutationFn: (file: File) => api.draftRoutinePhoto(file), onSuccess: showDraft });
  const accept = useHubMutation({
    verb: "save the routine",
    mutationFn: async (chosen: Row[]) => {
      const saved: number[] = [];
      for (const row of chosen) {
        const days = row.days.map((day) => DAY_KEYS.indexOf(day) + 1).filter((day) => day > 0).sort();
        // A row for one date (from a photo) is saved for that date only, the same as "Only on one date" by hand.
        const when = row.date ? { once_at: new Date(`${row.date}T${row.time}`).toISOString() } : { time: row.time, days };
        try { await api.createTurnSchedule({ text: routineEntryText(row), ...when, ...(grantsBody(grantPick) ? { grants: grantsBody(grantPick) } : {}) }); saved.push(row.key); } catch (error) { if (saved.length === 0) throw error; break; }
      }
      return saved;
    },
    onSuccess: (saved) => { setRows((current) => current.filter((row) => !saved.includes(row.key))); if (saved.length > 0) onChanged(); },
  });
  const change = (key: number, patch: Partial<RoutineEntry>) => setRows((current) => current.map((row) => row.key === key ? { ...row, ...patch } : row));
  const busy = draft.busy || photoDraft.busy || accept.busy;
  return <section className="grid gap-3 border-b p-4" aria-label={i18n._({ id: "Describe a routine", message: "Describe a routine" })}>
    <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); if (words.trim()) void draft.run(undefined); }}>
      <label className="grid gap-1">
        <span>{i18n._({ id: "Describe your routine", message: "Describe your routine" })}</span>
        <Textarea value={words} maxLength={1000} placeholder={i18n._({ id: "Every school morning at 7:15 remind Mia to pack her bag; Fridays also remind about library books.", message: "Every school morning at 7:15 remind Mia to pack her bag; Fridays also remind about library books." })} onChange={(event) => setWords(event.target.value)} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy || !words.trim()}>{i18n._({ id: "Draft it", message: "Draft it" })}</Button>
        {photosOn ? <>
          <Button type="button" variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>{i18n._({ id: "From a photo", message: "From a photo" })}</Button>
          <Input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/heic" className="sr-only" tabIndex={-1} aria-label={i18n._({ id: "From a photo", message: "From a photo" })} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void photoDraft.run(file); }} />
          <span className="text-supporting text-muted-foreground">{i18n._({ id: "A school letter, a medicine label or a timetable. The photo is read here and not kept.", message: "A school letter, a medicine label or a timetable. The photo is read here and not kept." })}</span>
        </> : null}
      </div>
    </form>
    {empty ? <p role="status" className="m-0 text-muted-foreground">{i18n._({ id: "Nothing came back to review. Nothing was saved. Add the times and days and try again.", message: "Nothing came back to review. Nothing was saved. Add the times and days and try again." })}</p> : null}
    {warnings.map((warning) => <p key={warning} role="status" className="m-0 text-supporting text-muted-foreground">{warning}</p>)}
    {rows.length > 0 ? <>
      <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "This is a draft. Nothing is saved until you accept it. Change anything first.", message: "This is a draft. Nothing is saved until you accept it. Change anything first." })}</p>
      <GrantChecklist pick={grantPick} onChange={setGrantPick} />
      <ul className="m-0 grid list-none gap-3 p-0">
        {rows.map((row) => <li key={row.key} className="grid gap-2 border-b pb-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1"><span>{i18n._({ id: "Title", message: "Title" })}</span><Input aria-label={i18n._({ id: "Title of entry", message: "Title of entry" })} maxLength={80} value={row.title} onChange={(event) => change(row.key, { title: event.target.value })} /></label>
            <label className="grid gap-1"><span>{i18n._({ id: "Time", message: "Time" })}</span><Input type="time" aria-label={i18n._({ id: "Time of entry", message: "Time of entry" })} value={row.time} onChange={(event) => change(row.key, { time: event.target.value })} /></label>
            <label className="grid gap-1"><span>{i18n._({ id: "For", message: "For" })}</span><Input aria-label={i18n._({ id: "Person for entry", message: "Person for entry" })} maxLength={60} value={row.person ?? ""} onChange={(event) => change(row.key, { person: event.target.value })} /></label>
          </div>
          {row.date ? <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "Only on {date}", message: "Only on {date}", values: { date: row.date } })}{row.check_date ? <> · <strong>{i18n._({ id: "Check this date", message: "Check this date" })}</strong></> : null}</p> : null}
          <label className="grid gap-1"><span>{i18n._({ id: "Message", message: "Message" })}</span><Input aria-label={i18n._({ id: "Message of entry", message: "Message of entry" })} maxLength={400} value={row.message} onChange={(event) => change(row.key, { message: event.target.value })} /></label>
          <fieldset className="m-0 flex flex-wrap gap-3 border-0 p-0">
            <legend className="mb-1">{i18n._({ id: "Days", message: "Days" })}</legend>
            {SCHEDULE_DAYS.map((day) => { const key = DAY_KEYS[day - 1]!; return <label key={key} className="flex items-center gap-2"><Checkbox checked={row.days.includes(key)} onCheckedChange={(on) => change(row.key, { days: on === true ? [...row.days, key] : row.days.filter((value) => value !== key) })} />{dayName(day)}</label>; })}
          </fieldset>
          <div className="flex gap-2">
            <Button type="button" disabled={busy || !row.title.trim() || row.days.length === 0 || !row.time} aria-label={i18n._({ id: "Accept: {title}", message: "Accept: {title}", values: { title: row.title } })} onClick={() => void accept.run([row])}>{i18n._({ id: "Accept", message: "Accept" })}</Button>
            <Button type="button" variant="outline" disabled={busy} aria-label={i18n._({ id: "Discard: {title}", message: "Discard: {title}", values: { title: row.title } })} onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}>{i18n._({ id: "Discard", message: "Discard" })}</Button>
          </div>
        </li>)}
      </ul>
      <div className="flex gap-2">
        <Button type="button" disabled={busy || rows.some((row) => !row.title.trim() || row.days.length === 0 || !row.time)} onClick={() => void accept.run(rows)}>{i18n._({ id: "Accept all", message: "Accept all" })}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => { setRows([]); setWarnings([]); }}>{i18n._({ id: "Discard all", message: "Discard all" })}</Button>
      </div>
    </> : null}
  </section>;
}
