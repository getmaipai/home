import { useSyncExternalStore } from "react";
import type { PaletteCommand } from "@maipai/ui/src/elements/command-palette";
import { actionCommandRegistry } from "./registry";

export function useActionCommands(): PaletteCommand[] {
  const commands = useSyncExternalStore(actionCommandRegistry.subscribe, actionCommandRegistry.getAll, actionCommandRegistry.getAll);
  return commands.map((command) => ({
    id: command.id,
    label: command.title,
    group: command.group,
    keys: command.keys ?? [],
    about: command.about,
    disabledReason: command.when && !command.when() ? command.why : undefined,
  }));
}
