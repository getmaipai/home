// PC-GRANTS-01: what the Code screen says about a session on another computer: admins can see what was run (RULES 6a's exception), and, for whole
// machine access, that there is no sandbox.
import { useState } from "react";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";

/** The quiet note is shown until the person dismisses it; the choice is remembered in this browser. */
const DISMISSED_KEY = "maipai.code.admin-note-dismissed";
const wasDismissed = (): boolean => { try { return window.localStorage.getItem(DISMISSED_KEY) === "1"; } catch { return false; } };

export function ComputerNotice({ level, quiet = false }: { level?: "look" | "folders" | "machine" | null | undefined; quiet?: boolean }) {
  const [dismissed, setDismissed] = useState(quiet && wasDismissed());
  if (dismissed) return null;
  // `quiet`: inside a coding chat the notice is one small muted line at the start of the thread, never a centered paragraph.
  return <div data-slot="code-computer-notice" className={quiet ? "flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-1 text-supporting text-muted-foreground" : "mx-auto flex max-w-(--thread-max-width,44rem) flex-col gap-1 px-4 py-1 text-center text-supporting text-muted-foreground"}>
    <div className={quiet ? "flex min-w-0 flex-1 basis-60 flex-col gap-1" : "contents"}>
    {level === "machine" ? <p>{i18n._({ id: "Whole machine: no sandbox. The agent can read, change and delete anything this account can, and reach the internet. Each command asks first. Stop ends what the agent started, not programs it set to run on their own.", message: "Whole machine: no sandbox. The agent can read, change and delete anything this account can, and reach the internet. Each command asks first. Stop ends what the agent started, not programs it set to run on their own." })}</p> : null}
    <p>{i18n._({ id: "Admins can see who ran which commands on this computer, command text included.", message: "Admins can see who ran which commands on this computer, command text included." })}</p>
    </div>
    {quiet ? <Button type="button" size="sm" variant="ghost" onClick={() => { try { window.localStorage.setItem(DISMISSED_KEY, "1"); } catch { /* storage may be unavailable */ } setDismissed(true); }}>{i18n._({ id: "Got it", message: "Got it" })}</Button> : null}
  </div>;
}
