import { i18n } from "@lingui/core";
import { useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { FULL_ACCESS_AVAILABLE, permissionDefs, permissionWords, type PermissionMode } from "./composerPick";

/** The session mode for a coding session, one quiet select. A change applies to the next turn. A mode with a warning (Full access) shows it in
 * the menu and applies only after a second tap on "Allow". Muted tones only; the accent stays on send and "needs you". */
export function ModeControl({ mode, label, onMode, fullAccess = FULL_ACCESS_AVAILABLE }: { mode: PermissionMode; label?: string; onMode: (mode: PermissionMode) => void; fullAccess?: boolean }) {
  const [confirming, setConfirming] = useState<{ id: PermissionMode; warning: string } | null>(null);
  const defs = permissionDefs(fullAccess);
  return (
    <span data-slot="mode-control" className="inline-flex"><DropdownMenu onOpenChange={(open) => { if (!open) setConfirming(null); }}>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="xs" data-fact="mode" aria-label={i18n._({ id: "Session mode", message: "Session mode" })} className="text-muted-foreground">{label ?? permissionWords(mode)}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {confirming ? <>
          <p className="max-w-64 px-2 py-1.5 text-supporting text-muted-foreground">{confirming.warning}</p>
          <DropdownMenuItem onSelect={() => { onMode(confirming.id); setConfirming(null); }}>{i18n._({ id: "Allow full access", message: "Allow full access" })}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setConfirming(null)}>{i18n._({ id: "Keep asking", message: "Keep asking" })}</DropdownMenuItem>
        </> : (
          <DropdownMenuRadioGroup value={mode} onValueChange={(next) => {
            const def = defs.find((entry) => entry.id === next);
            if (def?.warning && next !== mode) setConfirming({ id: def.id, warning: def.warning });
            else onMode(next as PermissionMode);
          }}>
            {defs.map((def) => <DropdownMenuRadioItem key={def.id} value={def.id} onSelect={def.warning ? (event) => event.preventDefault() : undefined}>
              <span className="flex flex-col"><span>{def.label}</span><span className="text-supporting text-muted-foreground">{def.line}</span></span>
            </DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu></span>
  );
}
