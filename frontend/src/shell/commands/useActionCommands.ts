import { useSyncExternalStore } from "react";
import type { HeaderSearchAction } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderSearch";
import { actionCommandRegistry } from "./registry";

export function useActionCommands(): HeaderSearchAction[] {
  const commands = useSyncExternalStore(actionCommandRegistry.subscribe, actionCommandRegistry.getAll, actionCommandRegistry.getAll);
  return commands.map((command) => ({
    kind: "action" as const,
    id: command.id,
    label: command.title,
    disabled: command.when ? !command.when() : false,
    disabledReason: command.when && !command.when() ? command.why : undefined,
  }));
}

export function runActionCommand(id: string): void {
  const command = actionCommandRegistry.getAll().find((item) => item.id === id);
  if (command && (!command.when || command.when())) command.run();
}
