// PC-GRANTS-01: what the Code screen says about a session on another computer: admins can see what was run (RULES 6a's exception), and, for whole
// machine access, that there is no sandbox.
import { i18n } from "@lingui/core";

export function ComputerNotice({ level, quiet = false }: { level?: "look" | "folders" | "machine" | null | undefined; quiet?: boolean }) {
  // `quiet`: inside a coding chat the notice is one small muted line at the start of the thread, never a centered paragraph.
  return <div data-slot="code-computer-notice" className={quiet ? "relative z-10 mx-auto flex w-full max-w-3xl flex-col gap-1 bg-background px-4 pt-1 text-supporting text-muted-foreground" : "mx-auto flex max-w-(--thread-max-width,44rem) flex-col gap-1 px-4 py-1 text-center text-supporting text-muted-foreground"}>
    {level === "machine" ? <p>{i18n._({ id: "Whole machine: no sandbox. The agent can read, change and delete anything this account can, and reach the internet. Each command asks first. Stop ends what the agent started, not programs it set to run on their own.", message: "Whole machine: no sandbox. The agent can read, change and delete anything this account can, and reach the internet. Each command asks first. Stop ends what the agent started, not programs it set to run on their own." })}</p> : null}
    <p>{i18n._({ id: "Admins can see who ran which commands on this computer, command text included.", message: "Admins can see who ran which commands on this computer, command text included." })}</p>
  </div>;
}
