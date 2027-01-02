// CODE-PR-07: "Fix failing checks by itself". Off by default; on needs the owner's confirmed tap (POST confirm true), off is DELETE. The hub's own sentence shows when it turned itself off.
import { useRef, useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { Label } from "@maipai/ui/src/ui/label";
import { Switch } from "@maipai/ui/src/ui/switch";
import { codeErrorLine } from "./codeShared";
import { Stack } from "./layout";
import { pullRequestChecksApi } from "./pullRequestChecksApi";

export function AutoFixSwitch({ sessionId, note }: { sessionId: string; note?: string }) {
  const queryClient = useQueryClient();
  const key = ["code-pr-autofix", sessionId];
  const state = useQuery({ queryKey: key, queryFn: () => pullRequestChecksApi.autoFix.get(sessionId), retry: false });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const guard = useRef(false);
  const enabled = state.data?.enabled ?? false;
  const toggle = async (next: boolean) => {
    if (guard.current) return;
    guard.current = true; setPending(true); setError("");
    try { await (next ? pullRequestChecksApi.autoFix.on(sessionId) : pullRequestChecksApi.autoFix.off(sessionId)); }
    catch (problem) { setError(codeErrorLine(problem, i18n._({ id: "Could not change Fix by itself. Wait a moment, then tap the switch again.", message: "Could not change Fix by itself. Wait a moment, then tap the switch again." }))); }
    finally { guard.current = false; setPending(false); await queryClient.invalidateQueries({ queryKey: key }); }
  };
  const id = `code-autofix-${sessionId}`;
  return <Stack gap="tight" data-slot="code-autofix">
    <div className="flex items-center justify-between gap-2">
      <Label htmlFor={id}><span className="text-body font-medium">{i18n._({ id: "Fix failing checks by itself", message: "Fix failing checks by itself" })}</span></Label>
      <Switch id={id} checked={enabled} disabled={pending || state.isLoading} onCheckedChange={(next) => void toggle(next)} />
    </div>
    <p className="text-body text-muted-foreground">{i18n._({ id: "Home starts a fix when a check fails, up to 3 times. It never pushes.", message: "Home starts a fix when a check fails, up to 3 times. It never pushes." })}</p>
    {note && !enabled ? <p className="text-body text-muted-foreground">{note}</p> : null}
    {error ? <ErrorState title={error} retrying={false} /> : null}
  </Stack>;
}
