import { useState } from "react";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { api, type PersonalWatchView, type WatchDraft, type WatchFieldsBody } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useHubMutation } from "@/lib/useHubMutation";

type Form = { title: string; what_to_check: string; about: string; from: string; every_hours: string; daily_cap: string };
const toForm = (row: { title: string; what_to_check: string; about: string; from: string | null; every_hours: number; daily_cap: number }): Form => ({ title: row.title, what_to_check: row.what_to_check, about: row.about, from: row.from ?? "", every_hours: String(row.every_hours), daily_cap: String(row.daily_cap) });
const whole = (text: string, min: number, max: number): number | null => { const n = Number(text); return text.trim() !== "" && Number.isInteger(n) && n >= min && n <= max ? n : null; };

/** The fields as the person reads them, checked before anything is sent. Null with a line when one is wrong. */
function readForm(form: Form): { ok: true; value: Omit<WatchFieldsBody, "source"> } | { ok: false; line: string } {
  const every = whole(form.every_hours, 1, 24);
  const cap = whole(form.daily_cap, 1, 10);
  if (!form.title.trim() || !form.what_to_check.trim() || !form.about.trim()) return { ok: false, line: i18n._({ id: "Fill in the title, what to check and what to look for.", message: "Fill in the title, what to check and what to look for." }) };
  if (every === null) return { ok: false, line: i18n._({ id: "Check every: pick a whole number of hours from 1 to 24.", message: "Check every: pick a whole number of hours from 1 to 24." }) };
  if (cap === null) return { ok: false, line: i18n._({ id: "Notices a day: pick a whole number from 1 to 10.", message: "Notices a day: pick a whole number from 1 to 10." }) };
  return { ok: true, value: { title: form.title.trim(), what_to_check: form.what_to_check.trim(), about: form.about.trim(), from: form.from.trim() || null, every_hours: every, daily_cap: cap } };
}

function WatchForm({ form, mail, onChange }: { form: Form; mail: boolean; onChange: (next: Form) => void }) {
  const field = (key: keyof Form, label: string, type: "text" | "number" = "text") => <div className="flex min-w-48 flex-1 flex-col gap-1">
    <Label htmlFor={`watch-field-${key}`}>{label}</Label>
    <Input id={`watch-field-${key}`} type={type} value={form[key]} onChange={(event) => onChange({ ...form, [key]: event.target.value })} {...(type === "number" ? { min: 1, inputMode: "numeric" as const } : {})} />
  </div>;
  return <div className="flex flex-wrap gap-3">
    {field("title", i18n._({ id: "Title", message: "Title" }))}
    {field("what_to_check", i18n._({ id: "What to check", message: "What to check" }))}
    {field("about", i18n._({ id: "Look for", message: "Look for" }))}
    {mail ? field("from", i18n._({ id: "From (optional)", message: "From (optional)" })) : null}
    {field("every_hours", i18n._({ id: "Check every (hours)", message: "Check every (hours)" }), "number")}
    {field("daily_cap", i18n._({ id: "Notices a day, at most", message: "Notices a day, at most" }), "number")}
  </div>;
}

function Row({ row, onChanged }: { row: PersonalWatchView; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Form>(() => toForm(row));
  const [line, setLine] = useState<string | null>(null);
  const paused = row.status === "paused";
  const save = useHubMutation({ verb: "save the watch", mutationFn: (value: Omit<WatchFieldsBody, "source">) => api.editPersonalWatch(row.id, value), onSuccess: () => { setEditing(false); onChanged(); } });
  const pause = useHubMutation({ verb: "pause or resume the watch", mutationFn: (next: boolean) => api.pausePersonalWatch(row.id, next), onSuccess: onChanged });
  const remove = useHubMutation({ verb: "remove the watch", mutationFn: () => api.stopPersonalWatch(row.id), onSuccess: onChanged });
  const never = i18n._({ id: "never", message: "never" });
  const busy = save.busy || pause.busy || remove.busy;
  return <li className="flex flex-col gap-3 border-b py-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="m-0">{row.title} {paused ? <Badge variant="secondary">{i18n._({ id: "Paused", message: "Paused" })}</Badge> : null}</p>
        <p className="m-0">{row.what_to_check}</p>
        <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "Checks every {hours} hours during the day. Last checked: {checked}. Last notice: {notice}.", message: "Checks every {hours} hours during the day. Last checked: {checked}. Last notice: {notice}.", values: { hours: row.every_hours, checked: row.last_checked_at ? formatDateTime(row.last_checked_at) : never, notice: row.last_notice_at ? formatDateTime(row.last_notice_at) : never } })}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} aria-label={i18n._({ id: "Edit {title}", message: "Edit {title}", values: { title: row.title } })} onClick={() => { setForm(toForm(row)); setLine(null); setEditing((open) => !open); }}>{i18n._({ id: "Edit", message: "Edit" })}</Button>
        <Button variant="outline" disabled={busy} aria-label={`${paused ? i18n._({ id: "Resume", message: "Resume" }) : i18n._({ id: "Pause", message: "Pause" })} ${row.title}`} onClick={() => void pause.run(!paused)}>{paused ? i18n._({ id: "Resume", message: "Resume" }) : i18n._({ id: "Pause", message: "Pause" })}</Button>
        <Button variant="outline" disabled={busy} aria-label={i18n._({ id: "Delete {title}", message: "Delete {title}", values: { title: row.title } })} onClick={() => void remove.run()}>{i18n._({ id: "Delete", message: "Delete" })}</Button>
      </div>
    </div>
    {editing ? <>
      <WatchForm form={form} mail={row.source === "mail"} onChange={setForm} />
      {line ? <p role="alert" className="m-0 text-supporting">{line}</p> : null}
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => { const read = readForm(form); if (!read.ok) { setLine(read.line); return; } setLine(null); void save.run(read.value); }}>{i18n._({ id: "Save", message: "Save" })}</Button>
        <Button variant="outline" onClick={() => setEditing(false)}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
      </div>
    </> : null}
  </li>;
}

/** The Watches part of the Scheduled list: say a watch in one sentence, check the draft, then keep it. */
export function PersonalWatchRows({ rows, onChanged }: { rows: PersonalWatchView[]; onChanged: () => void }) {
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<WatchDraft | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const drafting = useHubMutation({ verb: "read that watch", mutationFn: (sentence: string) => api.draftWatch(sentence), onSuccess: (next) => {
    // A reply with no sentence in it is not a draft; say so instead of showing empty fields.
    if (!next || typeof next.what_to_check !== "string" || !next.what_to_check.trim()) { setDraft(null); setForm(null); setLine(i18n._({ id: "I could not turn that into a watch. Try saying it another way, like: tell me if the school emails about Friday.", message: "I could not turn that into a watch. Try saying it another way, like: tell me if the school emails about Friday." })); return; }
    setLine(null); setDraft(next); setForm(next.unsupported_reason ? null : toForm(next));
  } });
  const create = useHubMutation({ verb: "save the watch", mutationFn: (body: WatchFieldsBody) => api.createPersonalWatch(body), onSuccess: () => { setDraft(null); setForm(null); setText(""); setLine(null); onChanged(); } });
  const close = () => { setDraft(null); setForm(null); setLine(null); };
  const accept = () => {
    if (!draft || !form || !draft.source) return;
    const read = readForm(form);
    if (!read.ok) { setLine(read.line); return; }
    setLine(null);
    void create.run({ ...read.value, source: draft.source });
  };
  return <>
    <li className="flex flex-col gap-3 border-b py-4">
      <Label htmlFor="watch-in-words">{i18n._({ id: "Add a watch in words", message: "Add a watch in words" })}</Label>
      <div className="flex flex-wrap gap-2">
        <div className="min-w-64 flex-1"><Input id="watch-in-words" value={text} placeholder={i18n._({ id: "Tell me if the school emails about Friday", message: "Tell me if the school emails about Friday" })} onChange={(event) => setText(event.target.value)} /></div>
        <Button disabled={drafting.busy || text.trim() === ""} onClick={() => { setLine(null); void drafting.run(text.trim()); }}>{i18n._({ id: "Draft it", message: "Draft it" })}</Button>
      </div>
      {draft?.unsupported_reason ? <><p className="m-0">{draft.unsupported_reason}</p><div><Button variant="outline" onClick={close}>{i18n._({ id: "Close", message: "Close" })}</Button></div></> : null}
      {draft && form && !draft.unsupported_reason ? <>
        <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "Check the draft, change anything, then add it.", message: "Check the draft, change anything, then add it." })}</p>
        <WatchForm form={form} mail={draft.source === "mail"} onChange={setForm} />
        <div className="flex gap-2">
          <Button disabled={create.busy} onClick={accept}>{i18n._({ id: "Accept", message: "Accept" })}</Button>
          <Button variant="outline" onClick={close}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
        </div>
      </> : null}
      {line ? <p role="alert" className="m-0">{line}</p> : null}
    </li>
    {rows.map((row) => <Row key={`watch-${row.id}`} row={row} onChanged={onChanged} />)}
  </>;
}
