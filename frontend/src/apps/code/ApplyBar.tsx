// H3: the "Apply to my folder" bar at the top of the Changes tab, shown only for a hub_folder session. Pressing it reads the plan from the hub,
// shows what would change, writes it into the person's folder on Apply, and Undo puts the folder back the way it was.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Stack } from "./layout";
import { codeApi, type ApplyPlan } from "./codeApi";
import { ApiError } from "@/lib/api";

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

  const paths = (plan: ApplyPlan) => [...plan.added, ...plan.modified, ...plan.deleted];

  return <Stack data-slot="code-apply-bar" gap="tight">
    {phase.kind === "idle" ? <Button variant="outline" disabled={busy || loading} onClick={() => void loadPlan()}>{i18n._({ id: "Apply to my folder", message: "Apply to my folder" })}</Button> : null}
    {phase.kind === "nothing" ? <p className="text-body text-muted-foreground">{i18n._({ id: "There is nothing new to apply.", message: "There is nothing new to apply." })}</p> : null}
    {phase.kind === "plan" ? <>
      <p className="text-body">{i18n._({ id: "{added} added, {modified} modified, {deleted} deleted", message: "{added} added, {modified} modified, {deleted} deleted", values: { added: phase.plan.added.length, modified: phase.plan.modified.length, deleted: phase.plan.deleted.length } })}</p>
      {paths(phase.plan).map((path) => <p key={path} className="truncate font-mono text-body">{path}</p>)}
      <Stack row gap="tight">
        <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => void apply()}>{i18n._({ id: "Apply", message: "Apply" })}</Button>
        <Button size="sm" variant="ghost" disabled={loading} onClick={() => setPhase({ kind: "idle" })}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
      </Stack>
    </> : null}
    {/* An apply made earlier (before this page was opened) can still be taken back. */}
    {(phase.kind === "nothing" && phase.applied) || (phase.kind === "plan" && phase.plan.applied) ? <Button size="sm" variant="ghost" disabled={busy || loading} onClick={() => void undo()}>{i18n._({ id: "Undo the last apply", message: "Undo the last apply" })}</Button> : null}
    {phase.kind === "done" ? <Stack row gap="tight">
      <p className="text-body">{i18n._({ id: "Applied to your folder.", message: "Applied to your folder." })}</p>
      <Button size="sm" variant="ghost" disabled={busy || loading} onClick={() => void undo()}>{i18n._({ id: "Undo", message: "Undo" })}</Button>
    </Stack> : null}
    {phase.kind === "undone" ? <p className="text-body text-muted-foreground">{i18n._({ id: "Your folder is back the way it was.", message: "Your folder is back the way it was." })}</p> : null}
    {phase.kind === "error" ? <div role="alert">
      <p className="text-supporting">{phase.line}</p>
      {phase.files.map((file) => <p key={file} className="truncate font-mono text-supporting">{file}</p>)}
    </div> : null}
  </Stack>;
}
