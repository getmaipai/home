// SHB-08 (docs/design/smart-home-bots-and-cameras-2026-12-31.md, section 2, "Loose names").
// Pure helpers: pick which device a loosely spoken name means, and which room a person names.
import type { HouseEntity } from "./registry";

export type LooseArea = { id: string; name: string; aliases?: string[] };

export type LoosePick =
  | { kind: "match"; entities: HouseEntity[] }
  | { kind: "none"; say: string }
  | { kind: "choose"; say: string; options: HouseEntity[] }
  | { kind: "ask_room"; say: string };

/** The one clarifying question Home asks when it cannot tell which room the person is in. */
export function roomQuestion(): string {
  return "Which room am I in?";
}

/** Lower-case the spoken text, strip punctuation, then find the first area whose name or alias appears as whole words. */
export function matchRoom(spoken: string, areas: readonly LooseArea[]): { id: string; name: string } | null {
  const text = spoken.toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  for (const area of areas) {
    const words = [area.name, ...(area.aliases ?? [])]
      .map((value) => value.toLowerCase())
      .filter((value) => value.length > 0);
    if (words.some((word) => new RegExp(`(?:^|\\s)${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`).test(text))) {
      return { id: area.id, name: area.name };
    }
  }
  return null;
}

/** Choose what a loose name points at: nothing found, one device, several devices, or ask which room. */
export function pickLooseTargets(input: {
  matched: readonly string[] | null;
  usable: readonly HouseEntity[];
  botArea: string | null;
  lookedFor: string;
  areas: readonly LooseArea[];
}): LoosePick {
  const { matched, usable, botArea, lookedFor, areas } = input;
  const wanted = new Set(matched ?? []);
  let hits = usable.filter((entity) => wanted.has(entity.id));

  if (hits.length === 0) {
    const noun = lookedFor.trim().split(/\s+/).pop() ?? lookedFor;
    const room = botArea ? areas.find((area) => area.id === botArea) : undefined;
    const say = room
      ? `I did not find a ${lookedFor} in the ${room.name}. Which ${noun} do you mean?`
      : `I did not find a ${lookedFor}. Which ${noun} do you mean?`;
    return { kind: "none", say };
  }

  if (hits.length === 1) return { kind: "match", entities: [hits[0]!] };

  if (botArea) {
    const inBotArea = hits.filter((entity) => entity.area === botArea);
    if (inBotArea.length >= 1 && inBotArea.length < hits.length) hits = inBotArea;
    else if (inBotArea.length === hits.length && inBotArea.length === 1) hits = inBotArea;
  }

  if (hits.length === 1) return { kind: "match", entities: [hits[0]!] };

  const distinctAreas = new Set(hits.map((entity) => entity.area));
  if (distinctAreas.size > 1 && botArea === null) {
    return { kind: "ask_room", say: roomQuestion() };
  }

  const options = hits.slice(0, 3);
  const names = options.map((entity) => entity.name);
  const list = names.length === 2 ? `${names[0]} or ${names[1]}` : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
  return { kind: "choose", say: `Which one: ${list}?`, options };
}
