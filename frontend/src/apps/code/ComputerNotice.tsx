// PC-GRANTS-01: what the Code screen says about a session on another computer: admins can see what was run (RULES 6a's exception), and, for whole
// machine access, that there is no sandbox.
import { i18n } from "@lingui/core";

export function ComputerNotice({ level }: { level?: "look" | "folders" | "machine" | null | undefined }) {
  return <div data-slot="code-computer-notice" className="mx-auto flex max-w-(--thread-max-width,44rem) flex-col gap-1 px-4 py-2 text-center text-supporting text-muted-foreground">
    {level === "machine" ? <p>{i18n._({ id: "Whole machine: no sandbox. The agent can read, change and delete anything this account can, and reach the internet. Each command asks first. Stop ends what the agent started, not programs it set to run on their own.", message: "Whole machine: no sandbox. The agent can read, change and delete anything this account can, and reach the internet. Each command asks first. Stop ends what the agent started, not programs it set to run on their own." })}</p> : null}
    <p>{i18n._({ id: "Admins can see who ran which commands on this computer, command text included.", message: "Admins can see who ran which commands on this computer, command text included." })}</p>
  </div>;
}
