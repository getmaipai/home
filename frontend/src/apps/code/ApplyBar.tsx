// H3: the "Apply to my folder" bar at the top of the Changes tab, shown only for a hub_folder session. Pressing it reads the plan from the hub,
// shows what would change, writes it into the person's folder on Apply, and Undo puts the folder back the way it was.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@maipai/ui/src/ui/alert";
import { Confirmation } from "@maipai/ui/src/elements/confirmation";
import { getIcon } from "@maipai/ui/src/icons";
import { Stack } from "./layout";
import { codeApi, type ApplyPlan } from "./codeApi";
import { ApiError } from "@/lib/api";

const FolderIcon = getIcon("folder");

type Phase =
  | { kind: "idle" }
  | { kind: "plan"; plan: ApplyPlan }
  | { kind: "nothing"; applied: boolean }
  | { kind: "done" }
  | { kind: "undone" }
  | { kind: "error"; line: string; files: string[] };

const failed = () => i18n._({ id: "The apply did not go through. Check the session is still running, then try again.", message: "The apply did not go through. Check the session is still running, then try again." });

export function ApplyBar({ sessionId, busy }: { sessionId: string; busy: boolean }) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [loading, setLoading] = useState(false);

  async function run(fn: () => Promise<void>) {
    setLoading(true);
    try { await fn(); }
    catch (reason) { setPhase({ kind: "error", line: reason instanceof ApiError && reason.message !== "" ? reason.message : failed(), files: [] }); }
    finally { setLoading(false); }
  }

  function loadPlan() {
    return run(async () => {
      const plan = await codeApi.applyPlan(sessionId);
      setPhase(plan.added.length === 0 && plan.modified.length === 0 && plan.deleted.length === 0 ? { kind: "nothing", applied: plan.applied } : { kind: "plan", plan });
    });
  }

  function apply() {
    return run(async () => {
      const result = await codeApi.apply(sessionId);
      if ("error" in result) setPhase({ kind: "error", line: result.error, files: result.files ?? [] });
      else setPhase({ kind: "done" });
    });
  }

  function undo() {
    return run(async () => { await codeApi.applyUndo(sessionId); setPhase({ kind: "undone" }); });
  }


  // CODE-UI-04: the same parts as the rest of the Changes tab: the plan reads as a short list grouped by what happens, a finished apply is the
  // kit Confirmation with Undo (like a checkpoint), and a problem is the kit status card.
  const group = (label: string, list: readonly string[]) => list.length === 0 ? null : <Stack gap="none" data-slot="code-apply-group">
    <p className="text-supporting text-muted-foreground">{label}</p>
    {list.map((path) => <p key={path} className="text-body truncate font-mono">{path}</p>)}
  </Stack>;
  const undoEarlier = (phase.kind === "nothing" && phase.applied) || (phase.kind === "plan" && phase.plan.applied);

  return <Stack data-slot="code-apply-bar" gap="tight">
    {phase.kind === "idle" ? <Stack row gap="tight" className="items-center">
      <Button size="sm" disabled={busy || loading} onClick={() => void loadPlan()}><FolderIcon aria-hidden />{i18n._({ id: "Apply to my folder", message: "Apply to my folder" })}</Button>
      <p className="text-supporting text-muted-foreground">{i18n._({ id: "See what changes first. You can undo it.", message: "See what changes first. You can undo it." })}</p>
    </Stack> : null}
    {phase.kind === "nothing" ? <Confirmation icon="check" sentence={i18n._({ id: "There is nothing new to apply.", message: "There is nothing new to apply." })} /> : null}
    {phase.kind === "plan" ? <>
      <p className="text-body">{i18n._({ id: "{added} added, {modified} modified, {deleted} deleted", message: "{added} added, {modified} modified, {deleted} deleted", values: { added: phase.plan.added.length, modified: phase.plan.modified.length, deleted: phase.plan.deleted.length } })}</p>
      {group(i18n._({ id: "New", message: "New" }), phase.plan.added)}
      {group(i18n._({ id: "Changed", message: "Changed" }), phase.plan.modified)}
      {group(i18n._({ id: "Removed", message: "Removed" }), phase.plan.deleted)}
      <Stack row gap="tight">
        <Button size="sm" disabled={busy || loading} onClick={() => void apply()}>{i18n._({ id: "Apply", message: "Apply" })}</Button>
        <Button size="sm" variant="ghost" disabled={loading} onClick={() => setPhase({ kind: "idle" })}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
      </Stack>
    </> : null}
    {/* An apply made earlier (before this page was opened) can still be taken back. */}
    {undoEarlier ? <Button size="sm" variant="ghost" disabled={busy || loading} onClick={() => void undo()}>{i18n._({ id: "Undo the last apply", message: "Undo the last apply" })}</Button> : null}
    {phase.kind === "done" ? <Confirmation icon="check" sentence={i18n._({ id: "Applied to your folder.", message: "Applied to your folder." })} undo={{ label: "Undo", action: "undo" }} {...(busy || loading ? {} : { onUndo: () => void undo() })} /> : null}
    {phase.kind === "undone" ? <Confirmation icon="check" sentence={i18n._({ id: "Your folder is back the way it was.", message: "Your folder is back the way it was." })} /> : null}
    {phase.kind === "error" ? <Alert variant="card" kind="problem" stateWord={i18n._({ id: "Not applied", message: "Not applied" })}>
      <AlertTitle>{phase.line}</AlertTitle>
      {phase.files.length > 0 ? <AlertDescription>{phase.files.map((file) => <span key={file} className="block truncate font-mono">{file}</span>)}</AlertDescription> : null}
    </Alert> : null}
  </Stack>;
}
