// Rule 12 group 13: the unattended run's cycle list and its own branch, shown in the chat workspace pane. Reads the same ["code-session", id] view as the Code app.
import { i18n } from "@lingui/core";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Stack } from "./layout";
import { CommitList } from "./CommitList";
import type { CodeSession } from "./codeApi";

export interface UnattendedCycle { passed: boolean; reason?: string }

/** The one line a person reads first in the morning. */
function runVerdict(cycles: UnattendedCycle[], state: CodeSession["state"] | undefined): string | null {
  if (!cycles.length) return null;
  if (state === "blocked") return cycles.at(-1)?.reason ?? i18n._({ id: "Stopped after repeated failing tests. Nothing was pushed.", message: "Stopped after repeated failing tests. Nothing was pushed." });
  const passed = cycles.filter((cycle) => cycle.passed).length;
  return i18n._({ id: "{passed} of {total} test cycles passed. Nothing was pushed.", message: "{passed} of {total} test cycles passed. Nothing was pushed.", values: { passed, total: cycles.length } });
}

export function UnattendedTab({ branch, cycles, state, session }: { branch: string | null; cycles: UnattendedCycle[]; state?: CodeSession["state"]; session?: CodeSession }) {
  const verdict = runVerdict(cycles, state);
  if (!branch && !cycles.length) return <EmptyState icon="refresh-cw" text={i18n._({ id: "The unattended run's test cycles show here.", message: "The unattended run's test cycles show here." })} />;
  return (
    <Stack data-slot="code-unattended">
      {verdict ? <p data-slot="code-unattended-verdict" className="text-body font-semibold">{verdict}</p> : null}
      {branch ? <p>{i18n._({ id: "Branch: {branch}", message: "Branch: {branch}", values: { branch } })}</p> : null}
      <Stack as="ol" gap="tight">
        {cycles.map((cycle, index) => (
          <li key={index}>{cycle.passed
            ? i18n._({ id: "Cycle {n}: tests passed", message: "Cycle {n}: tests passed", values: { n: index + 1 } })
            : i18n._({ id: "Cycle {n}: tests failed", message: "Cycle {n}: tests failed", values: { n: index + 1 } }) + (cycle.reason && state !== "blocked" ? `. ${cycle.reason}` : "")}</li>
        ))}
      </Stack>
      {session ? <CommitList session={session} /> : null}
    </Stack>
  );
}
