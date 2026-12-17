// PERCEPT-36: what the robot is for, as a stored choice. Pure data and pure functions: no db, no settings read.
//
// A scenario is one job the robot takes on, said as the abilities it needs (the bot declares them, so the names come
// from commons bot-host capabilities.KNOWN: camera, motion) and the perception rules its behavior rests on. Only a
// scenario whose every ability and every rule exists is offered; today that is "be a buddy". The care scenarios wait
// on the consent design that does not exist yet, so they stay hidden until it lands.

/** What the robot is doing while it works: keeping company in the room, or watching an empty home. */
export type ScenarioMode = "company" | "watch";

export interface Scenario {
  id: string;
  mode: ScenarioMode;
  /** Bot capability names, from commons bot-host capabilities.KNOWN. */
  abilities: string[];
  /** Perception rule ids this scenario's behavior rests on. */
  rules: string[];
}

/** Every scenario, in the order a picker shows them. */
export const SCENARIOS: Scenario[] = [
  { id: "buddy", mode: "company", abilities: ["camera", "motion"], rules: ["I9"] },
  { id: "away_watch", mode: "watch", abilities: ["camera"], rules: ["A5", "I15"] },
  { id: "senior_companion", mode: "company", abilities: ["camera", "motion"], rules: ["A5", "I15", "I16", "care-consent"] },
  { id: "baby_monitor", mode: "watch", abilities: ["camera"], rules: ["I15", "care-consent"] },
];

/** The rules whose behavior is built today. A scenario resting on any other rule is not offered yet. */
export const BUILT_RULES: ReadonlySet<string> = new Set(["I9", "A5"]);

/** The scenarios this robot may take on: each one whose every ability and every rule the robot has. */
export function offeredScenarios(abilities: ReadonlySet<string>, rules: ReadonlySet<string>): Scenario[] {
  return SCENARIOS.filter((scenario) => scenario.abilities.every((ability) => abilities.has(ability)) && scenario.rules.every((rule) => rules.has(rule)));
}

/** The stored value read as a scenario: the offered one with that id, else the offered buddy, else nothing when even
 * that is out of reach. An id nobody offers reads as the default rather than as an error, so a stale row still works. */
export function scenarioFor(id: unknown, abilities: ReadonlySet<string>, rules: ReadonlySet<string>): Scenario | undefined {
  const offered = offeredScenarios(abilities, rules);
  return offered.find((scenario) => scenario.id === id) ?? offered.find((scenario) => scenario.id === "buddy");
}