import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import type { CodeSession } from "@/apps/code/codeApi";
import { modeName } from "@/apps/code/codeWords";
import type { WorkspaceFooterFacts } from "../chatWorkspaceFacts";

/** Asks the shell to open the workspace pane sheet on its Changes tab. The shell's pane listens for this name. */
export const OPEN_WORKSPACE_CHANGES_EVENT = "maipai:open-workspace-changes";
export const requestOpenWorkspaceChanges = (): void => { window.dispatchEvent(new Event(OPEN_WORKSPACE_CHANGES_EVENT)); };

const CHOICES: CodeSession["mode"][] = ["ask", "plan", "auto_edit"];

/** Phone only: the coding meta as one quiet row under the composer (mode chooser, changed files, worker, context), the folder on a muted line below. Muted tones only; the accent stays on send and "needs you". */
export function PhoneMetaRow({ facts, mode, onMode }: { facts: WorkspaceFooterFacts; mode: CodeSession["mode"]; onMode: (mode: CodeSession["mode"]) => void }) {
  const files = facts.filesChanged;
  const percent = facts.contextPercent === undefined ? undefined : Math.round(Math.max(0, Math.min(100, facts.contextPercent)));
  const filesLabel = files === undefined ? "" : files === 1 ? i18n._({ id: "1 file changed", message: "1 file changed" }) : i18n._({ id: "{count} files changed", message: "{count} files changed", values: { count: files } });
  return <div data-slot="phone-meta" className="flex flex-col gap-0.5 px-3 py-1 text-supporting text-muted-foreground">
    <div data-slot="phone-meta-row" className="flex min-w-0 items-center justify-between gap-2 whitespace-nowrap">
      <span className="flex min-w-0 items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="xs" data-fact="mode" aria-label={i18n._({ id: "Session mode", message: "Session mode" })} className="text-muted-foreground">{modeName(mode)}</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup value={mode} onValueChange={(next) => onMode(next as CodeSession["mode"])}>
              {CHOICES.map((choice) => <DropdownMenuRadioItem key={choice} value={choice}>{modeName(choice)}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {files !== undefined ? <Button variant="ghost" size="xs" data-fact="files" aria-label={filesLabel} className="text-muted-foreground" onClick={requestOpenWorkspaceChanges}><span className="font-mono tabular-nums">{files}</span></Button> : null}
      </span>
      <span className="flex min-w-0 items-center gap-2">
        {facts.model ? <span data-fact="model" className="truncate font-mono">{facts.model}</span> : null}
        {percent !== undefined ? <span data-fact="context" className="flex items-center gap-1">
          <span role="progressbar" aria-label={i18n._({ id: "Context used", message: "Context used" })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-[3px] w-10 overflow-hidden rounded-full bg-border"><span className="block h-full bg-muted-foreground" style={{ width: `${percent}%` }} /></span>
          <span className="font-mono tabular-nums">{percent}%</span>
        </span> : null}
      </span>
    </div>
    {facts.repo ? <div data-slot="phone-meta-folder" className="truncate font-mono text-muted-foreground/70">{facts.repo}</div> : null}
  </div>;
}
