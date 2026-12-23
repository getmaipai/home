// Rule 12 group 13: the unattended run's cycle list and its own branch, shown in the chat workspace pane. Reads the same ["code-session", id] view as the Code app.
import { i18n } from "@lingui/core";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Stack } from "./layout";

export interface UnattendedCycle { passed: boolean; reason?: string }

export function UnattendedTab({ branch, cycles }: { branch: string | null; cycles: UnattendedCycle[] }) {
  if (!branch && !cycles.length) return <EmptyState icon="refresh-cw" text={i18n._({ id: "The unattended run's test cycles show here.", message: "The unattended run's test cycles show here." })} />;
  return (
    <Stack data-slot="code-unattended">
      {branch ? <p>{i18n._({ id: "Branch: {branch}", message: "Branch: {branch}", values: { branch } })}</p> : null}
      <Stack as="ol" gap="tight">
        {cycles.map((cycle, index) => (
          <li key={index}>{cycle.passed
            ? i18n._({ id: "Cycle {n}: tests passed", message: "Cycle {n}: tests passed", values: { n: index + 1 } })
            : i18n._({ id: "Cycle {n}: tests failed", message: "Cycle {n}: tests failed", values: { n: index + 1 } }) + (cycle.reason ? `. ${cycle.reason}` : "")}</li>
        ))}
      </Stack>
    </Stack>
  );
}
