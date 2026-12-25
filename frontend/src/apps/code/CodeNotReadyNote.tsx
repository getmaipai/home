// CODE-09 readiness: shown in the chat list when a coding session cannot start. It says plainly which of the three pieces (engine and model, workspace folder, sandbox)
// is ready and which needs attention, what to do, and who to ask. An owner or admin gets the fix per piece and a Repairs link; everyone else the plain line. Read-only.
import { i18n } from "@lingui/core";
import { Link } from "react-router-dom";
import { translateServerLine } from "@/apps/chat/serverLines";
import type { CodeReadiness, CodeReadinessCheck } from "./codeApi";

const PREFIX = "Code is not ready. ";
const label = (check: CodeReadinessCheck): string => {
  if (check.id === "engine_model") return check.ok ? i18n._({ id: "Engine and model: ready", message: "Engine and model: ready" }) : i18n._({ id: "Engine and model: needs attention", message: "Engine and model: needs attention" });
  if (check.id === "workspace") return check.ok ? i18n._({ id: "Workspace: ready", message: "Workspace: ready" }) : i18n._({ id: "Workspace: needs attention", message: "Workspace: needs attention" });
  return check.ok ? i18n._({ id: "Sandbox: ready", message: "Sandbox: ready" }) : i18n._({ id: "Sandbox: needs attention", message: "Sandbox: needs attention" });
};

export function CodeNotReadyNote({ readiness }: { readiness: CodeReadiness }) {
  const checks = readiness.checks ?? [];
  const said = readiness.line ? translateServerLine(readiness.line, false) : i18n._({ id: "Code is not ready. Ask an admin to check it in Settings, Coding.", message: "Code is not ready. Ask an admin to check it in Settings, Coding." });
  const rest = said.startsWith(PREFIX) ? said.slice(PREFIX.length) : said;
  const anyDetail = checks.some((c) => !c.ok && c.line);
  return (
    <div data-slot="code-not-ready" role="status" className="mx-2.5 mb-1 flex flex-col gap-1 rounded-md border border-border px-2.5 py-2 text-body text-muted-foreground">
      <p className="font-medium text-foreground">{i18n._({ id: "Code is not ready", message: "Code is not ready" })}</p>
      {checks.length ? <ul className="flex flex-col gap-0.5">
        {checks.map((check) => (
          <li key={check.id}>
            <span className={check.ok ? "" : "text-foreground"}>{label(check)}</span>
            {!check.ok && check.line ? <span className="block">{translateServerLine(check.line, false)}</span> : null}
          </li>
        ))}
      </ul> : null}
      {!anyDetail ? <p>{rest}</p> : null}
      {readiness.can_fix ? <Link className="underline underline-offset-2" to="/repairs">{i18n._({ id: "Open Repairs", message: "Open Repairs" })}</Link> : null}
    </div>
  );
}
