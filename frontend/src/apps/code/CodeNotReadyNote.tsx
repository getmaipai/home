// CODE-09 readiness: shown in the chat list when a coding session cannot start. It says plainly which of the three pieces (engine and model, workspace folder, sandbox)
// is ready and which needs attention, what to do, and who to ask. An owner or admin gets the fix per piece and a Repairs link; everyone else the plain line. Read-only.
import { i18n } from "@lingui/core";
import { Link } from "react-router-dom";
import { translateServerLine } from "@/apps/chat/serverLines";
import type { CodeReadiness, CodeReadinessCheck } from "./codeApi";

const PREFIX = "Code is not ready. ";
const down = (check: CodeReadinessCheck): string => {
  if (check.id === "engine_model") return i18n._({ id: "Engine and model need attention", message: "Engine and model need attention" });
  if (check.id === "workspace") return i18n._({ id: "Workspace needs attention", message: "Workspace needs attention" });
  return i18n._({ id: "Sandbox needs attention", message: "Sandbox needs attention" });
};

/** One quiet line (no box): which piece is down, the first thing to do, and the Repairs link for an admin. */
export function CodeNotReadyNote({ readiness }: { readiness: CodeReadiness }) {
  const failing = (readiness.checks ?? []).filter((c) => !c.ok);
  const said = readiness.line ? translateServerLine(readiness.line, false) : i18n._({ id: "Code is not ready. Ask an admin to check it in Settings, Coding.", message: "Code is not ready. Ask an admin to check it in Settings, Coding." });
  const rest = said.startsWith(PREFIX) ? said.slice(PREFIX.length) : said;
  const detail = failing.find((c) => c.line)?.line;
  return (
    <p data-slot="code-not-ready" role="status" className="px-2.5 pb-1 text-supporting text-muted-foreground">
      {i18n._({ id: "Code is not ready", message: "Code is not ready" })}
      {failing.length > 0 ? `: ${failing.map(down).join(", ")}. ` : ". "}
      {detail ? translateServerLine(detail, false) : rest}{" "}
      {readiness.can_fix ? <Link className="underline underline-offset-2" to="/repairs">{i18n._({ id: "Open Repairs", message: "Open Repairs" })}</Link> : null}
    </p>
  );
}
