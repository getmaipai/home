export interface ActionCommand {
  id: string;
  title: string;
  about: string;
  group: string;
  keys?: readonly string[];
  when?: () => boolean;
  why?: string;
  run: () => void;
}

const commands = new Map<string, ActionCommand>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
let snapshot: readonly ActionCommand[] = [];
const refresh = () => { snapshot = [...commands.values()]; changed(); };

export const actionCommandRegistry = {
  register(command: ActionCommand): () => void {
    commands.set(command.id, command);
    refresh();
    return () => {
      if (commands.get(command.id) === command) { commands.delete(command.id); refresh(); }
    };
  },
  getAll(): readonly ActionCommand[] { return snapshot; },
  subscribe(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener); },
};
