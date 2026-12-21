import { i18n } from "@lingui/core";
import { useState } from "react";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { RadioGroup, RadioGroupItem } from "@maipai/ui/src/dashboard/components/ui/radio-group";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";

type Backup = { filename: string; createdAt: string; bytes: number };
type RestoreApi = {
  setupRestoreKey: (key: string) => Promise<unknown>;
  setupRestoreBackups: () => Promise<Backup[]>;
  setupRestoreUpload: (file: File) => Promise<Backup>;
  setupRestoreStage: (filename: string) => Promise<{ next: string }>;
};
export function RestoreFlow({ api, onBack }: { api: RestoreApi; onBack: () => void }) {
  const [step, setStep] = useState(0);
  const [key, setKey] = useState("");
  const [backups, setBackups] = useState<Backup[]>([]);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [next, setNext] = useState("");
  const backLabel = i18n._({ id: "Back", message: "Back" });
  async function importKey() {
    setBusy(true); setError("");
    try { await api.setupRestoreKey(key); setStep(1); setBusy(false); await refreshBackups(); }
    catch (e) { setError(e instanceof Error ? e.message : i18n._({ id: "Could not import this key. Check it and try again.", message: "Could not import this key. Check it and try again." })); }
    finally { setBusy(false); }
  }
  async function refreshBackups() {
    setBusy(true); setError("");
    try { setBackups(await api.setupRestoreBackups()); }
    catch (e) { setError(e instanceof Error ? e.message : i18n._({ id: "Could not list backups. Try again.", message: "Could not list backups. Try again." })); }
    finally { setBusy(false); }
  }
  async function upload(file?: File) {
    if (!file) return;
    setBusy(true); setError("");
    try { const item = await api.setupRestoreUpload(file); setBackups((items) => [...items.filter((b) => b.filename !== item.filename), item]); setSelected(item.filename); }
    catch (e) { setError(e instanceof Error ? e.message : i18n._({ id: "Upload failed. Choose the file and try again.", message: "Upload failed. Choose the file and try again." })); }
    finally { setBusy(false); }
  }
  async function stage() {
    setBusy(true); setError("");
    try { const result = await api.setupRestoreStage(selected); setNext(result.next); setStep(2); }
    catch (e) { setError(e instanceof Error ? e.message : i18n._({ id: "Could not stage this backup. Check the file and try again.", message: "Could not stage this backup. Check the file and try again." })); }
    finally { setBusy(false); }
  }
  return <section aria-label={i18n._({ id: "Restore from a backup", message: "Restore from a backup" })} className="flex flex-col gap-4">
    {step === 0 ? <><Label htmlFor="restore-key">{i18n._({ id: "Emergency kit key", message: "Emergency kit key" })}</Label><Input id="restore-key" value={key} onChange={(e) => setKey(e.target.value)} /><Button type="button" disabled={!key.trim() || busy} onClick={() => void importKey()}>{busy ? i18n._({ id: "Checking key…", message: "Checking key…" }) : i18n._({ id: "Continue", message: "Continue" })}</Button></> : null}
    {step === 1 ? <><Label htmlFor="restore-file">{i18n._({ id: "Backup file", message: "Backup file" })}</Label><Input id="restore-file" type="file" accept=".db.enc" disabled={busy} onChange={(e) => void upload(e.target.files?.[0])} />{backups.length ? <RadioGroup value={selected} onValueChange={setSelected}><ItemGroup variant="card" aria-label={i18n._({ id: "Available backups", message: "Available backups" })}>{backups.map((b) => <Item key={b.filename} size="setting"><ItemContent><ItemTitle>{b.filename}</ItemTitle><ItemDescription>{i18n._({ id: "{bytes} bytes", message: "{bytes} bytes", values: { bytes: b.bytes } })}</ItemDescription></ItemContent><RadioGroupItem value={b.filename} aria-label={b.filename} /></Item>)}</ItemGroup></RadioGroup> : <p>{i18n._({ id: "No backup files are listed yet. Choose a file to upload.", message: "No backup files are listed yet. Choose a file to upload." })}</p>}<Button type="button" disabled={!selected || busy} onClick={() => setStep(3)}>{i18n._({ id: "Continue", message: "Continue" })}</Button>{error ? <Button type="button" variant="outline" onClick={() => void refreshBackups()}>{i18n._({ id: "Try again", message: "Try again" })}</Button> : null}</> : null}
    {step === 3 ? <><p>{i18n._({ id: "Restore backup {filename}? Home will use it after restart.", message: "Restore backup {filename}? Home will use it after restart.", values: { filename: selected } })}</p><Button type="button" disabled={busy} onClick={() => void stage()}>{busy ? i18n._({ id: "Staging backup…", message: "Staging backup…" }) : i18n._({ id: "Restore this backup", message: "Restore this backup" })}</Button></> : null}
    {step === 2 ? <p>{next}</p> : null}
    {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
    <Button type="button" variant="outline" disabled={busy} onClick={() => step === 0 ? onBack() : setStep(step === 3 ? 1 : 0)}>{backLabel}</Button>
  </section>;
}
