import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { ActivityFact } from "@/apps/code/codeThreadParts";
import type { CodeTier } from "@/apps/code/codeApi";
import type { PermissionMode } from "./composerPick";
import { ModeControl } from "./ModeControl";
import { LevelControl } from "./LevelControl";
import type { WorkspaceFooterFacts } from "../chatWorkspaceFacts";
import { requestOpenSessionAllowances, requestOpenWorkspaceChanges } from "../workspacePaneSignal";

/** Phone only: the coding meta as one quiet row under the composer (mode chooser, changed files, worker, context), the folder on a muted line below. Muted tones only; the accent stays on send and "needs you". */
export function PhoneMetaRow({ facts, mode, modeLabel, onMode, fullAccessWarning, workerLocked, onWorker, allowedCount, activity, level }: { facts: WorkspaceFooterFacts; mode: PermissionMode; modeLabel?: string; onMode: (mode: PermissionMode) => void; fullAccessWarning?: string; workerLocked: boolean; onWorker: () => void; allowedCount?: number | undefined; activity?: string | null | undefined; level?: { value: CodeTier; tiers: readonly CodeTier[]; onChange: (tier: CodeTier) => void } | undefined }) {
  const files = facts.filesChanged;
  const percent = facts.contextPercent === undefined ? undefined : Math.round(Math.max(0, Math.min(100, facts.contextPercent)));
  const filesLabel = files === undefined ? "" : files === 1 ? i18n._({ id: "1 file changed", message: "1 file changed" }) : i18n._({ id: "{count} files changed", message: "{count} files changed", values: { count: files } });
  return <div data-slot="phone-meta" className="flex flex-col gap-0.5 px-3 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom,0px))] [html[data-keyboard=open]_&]:pb-1 text-supporting text-muted-foreground">
    {/* One line, facts in priority order: a fact that does not fit wraps below the clipped row and is dropped whole, never cut mid-word. */}
    <div data-slot="phone-meta-row" className="flex min-h-6 max-h-6 min-w-0 flex-wrap items-center gap-x-2 overflow-hidden whitespace-nowrap">
        <ModeControl mode={mode} {...(modeLabel ? { label: modeLabel } : {})} onMode={onMode} fullAccessWarning={fullAccessWarning} />
        {level ? <LevelControl value={level.value} tiers={level.tiers} onChange={level.onChange} /> : null}
        {files !== undefined && files > 0 ? <Button variant="ghost" size="xs" data-fact="files" aria-label={filesLabel} className="text-muted-foreground" onClick={requestOpenWorkspaceChanges}><span className="tabular-nums">{filesLabel}</span></Button> : null}
        {facts.model ? <span className="ml-auto"><Button variant="ghost" size="xs" data-fact="model" data-locked={workerLocked ? "true" : undefined} aria-label={i18n._({ id: "Who answers", message: "Who answers" })} className="text-muted-foreground" onClick={onWorker}>{facts.model}</Button></span> : null}
        {activity ? <span data-slot="status-activity"><ActivityFact text={activity} /></span> : null}
        {percent !== undefined ? <span data-fact="context" className={facts.model ? "flex items-center gap-1" : "ml-auto flex items-center gap-1"}>
          <span role="progressbar" aria-label={i18n._({ id: "Context used", message: "Context used" })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-[3px] w-10 overflow-hidden rounded-full bg-border"><span className="block h-full bg-muted-foreground" style={{ width: `${percent}%` }} /></span>
          <span className="font-mono tabular-nums">{percent}%</span>
        </span> : null}
    </div>
    <div className="flex min-w-0 items-center justify-between gap-2">
      {facts.repo ? <div data-slot="phone-meta-folder" className="min-w-0 truncate font-mono text-muted-foreground/70">{facts.repo}</div> : <span />}
      <span className="flex shrink-0 items-center gap-2">
        {allowedCount !== undefined && allowedCount > 0 ? <Button variant="ghost" size="xs" data-fact="allowed" aria-label={i18n._({ id: "Allowed for this session, {count}", message: "Allowed for this session, {count}", values: { count: allowedCount } })} className="shrink-0 text-muted-foreground" onClick={requestOpenSessionAllowances}>{i18n._({ id: "Allowed", message: "Allowed" })} <span className="font-mono tabular-nums">{allowedCount}</span></Button> : null}
      </span>
    </div>
  </div>;
}
