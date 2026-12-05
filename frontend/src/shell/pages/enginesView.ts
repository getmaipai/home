import type { StackEngineInfo } from "@/lib/api";

/** PAR6b: "SAM 2.1 source, Apache-2.0" reads "SAM 2.1": the name before the first build id, platform note, licence or "source". The Stack sends no display name yet, so the label is trimmed. */
export function enginePlainName(label: string): string {
  const cut = label.search(/ \(|,| source\b| v\d+\.\d| \d+\.\d+\.\d/);
  const name = (cut > 0 ? label.slice(0, cut) : label).trim();
  return name.length > 0 ? name : label;
}

export interface EngineGroup { engine: StackEngineInfo; variants: number }

const rank = (engine: StackEngineInfo): number => (engine.installed ? (engine.running !== null ? 3 : 2) : 1) + (engine.needsRestart ? 0.5 : 0);

/** This computer's engines, one per name: the most useful row of each name (installed and running first) stands for the rest. */
export function engineGroups(engines: readonly StackEngineInfo[]): EngineGroup[] {
  const byName = new Map<string, EngineGroup>();
  for (const engine of engines) {
    if (engine.matchesThisMachine === false) continue;
    const seen = byName.get(engine.name);
    if (!seen) byName.set(engine.name, { engine, variants: 1 });
    else byName.set(engine.name, { engine: rank(engine) > rank(seen.engine) ? engine : seen.engine, variants: seen.variants + 1 });
  }
  return [...byName.values()];
}
