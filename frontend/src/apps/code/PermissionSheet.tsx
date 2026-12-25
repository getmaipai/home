// W3-G: the "Runs in" sheet. It says where the session works, how it works there, and what it may do without asking again; Remove takes one of those
// allowances back, so the next identical command shows its card once more.
import { i18n } from "@lingui/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@maipai/ui/src/ui/sheet";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { codeApi, type CodeAllowance, type CodeSession } from "./codeApi";
import { codeErrorLine } from "./codeShared";
import { repoLine } from "./codeTranscript";
import { modeName } from "./codeWords";
import { Stack } from "./layout";

const allowanceKey = (id: string) => ["code-allowances", id];

/** Words for what an allowance covers, so the row reads as a thing rather than a field name. */
function effectWords(effect: string): string {
  switch (effect) {
    case "file_write": return i18n._({ id: "File", message: "File" });
    case "host_new": return i18n._({ id: "Host", message: "Host" });
    case "push": return i18n._({ id: "Push", message: "Push" });
    case "pull_request": return i18n._({ id: "Pull request", message: "Pull request" });
    default: return i18n._({ id: "Command", message: "Command" });
  }
}

export function PermissionSheet({ open, onOpenChange, session, isPhone }: { open: boolean; onOpenChange: (open: boolean) => void; session: CodeSession; isPhone: boolean }) {
  const queryClient = useQueryClient();
  const allowances = useQuery({ queryKey: allowanceKey(session.id), queryFn: () => codeApi.allowances(session.id), enabled: open, retry: false });
  const remove = useMutation({
    mutationFn: (allowanceId: string) => codeApi.removeAllowance(session.id, allowanceId),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: allowanceKey(session.id) }),
  });
  const listed: CodeAllowance[] = allowances.data ?? [];
  return <><Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent side={isPhone ? "bottom" : "right"}>
      <SheetHeader>
        <SheetTitle>{i18n._({ id: "Runs in", message: "Runs in" })}</SheetTitle>
        <SheetDescription>{i18n._({ id: "Where this session works and what it may do without asking again.", message: "Where this session works and what it may do without asking again." })}</SheetDescription>
      </SheetHeader>
      <div className="px-4 pb-4"><Stack gap="tight" data-slot="code-permissions">
        <p className="text-row">{repoLine(session.repo)}</p>
        <p className="text-supporting">{modeName(session.mode)}</p>
        <p className="text-supporting">{i18n._({ id: "Network: only the hosts you allow", message: "Network: only the hosts you allow" })}</p>
        <h3 className="text-row">{i18n._({ id: "Allowed for this session", message: "Allowed for this session" })}</h3>
        {allowances.isError ? <ErrorState title={codeErrorLine(allowances.error, i18n._({ id: "Could not read what this session allows. Check your connection, then open the sheet again.", message: "Could not read what this session allows. Check your connection, then open the sheet again." }))} retrying={allowances.isFetching} onRetry={() => void allowances.refetch()} layout="inline" /> : null}
        {listed.length === 0 && !allowances.isError ? <p className="text-supporting">{i18n._({ id: "Nothing yet.", message: "Nothing yet." })}</p> : null}
        {listed.map((allowance) => <div key={allowance.id} className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span className="max-w-full min-w-0 font-mono text-row wrap-anywhere" title={`${effectWords(allowance.effect)}: ${allowance.detail}`}>{allowance.detail}</span>
          <div className="shrink-0"><Button size="sm" variant="outline" disabled={remove.isPending} onClick={() => remove.mutate(allowance.id)}>{i18n._({ id: "Remove allowance", message: "Remove allowance" })}</Button></div>
        </div>)}
        {remove.isError ? <ErrorState title={codeErrorLine(remove.error, i18n._({ id: "That allowance is still on the list. Open the sheet again to see what stands.", message: "That allowance is still on the list. Open the sheet again to see what stands." }))} retrying={remove.isPending} onRetry={() => void allowances.refetch()} layout="inline" /> : null}
      </Stack></div>
    </SheetContent>
  </Sheet></>;
}