// SHB-06 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 4; RULES.md I15 and I19 as amended 2026-12-31): an adult asks,
// in the app or chat, to be told when a car arrives or a person is somewhere. The alert is theirs alone: it goes only to them, in fixed
// words, in the app and (when they say so) once on their own robots. It is never made by speaking to a bot, and never sent outside the home.
import type { CameraAlertRule } from "@maipai/spec/gen/ts/camera-alert-rule.js";
import type { HouseArea } from "@/lib/house/registry";
import { matchRoom } from "@/lib/house/looseName";
import { frigateSlug } from "@/lib/perception/frigateCameras";

export type AlertWhat = "car" | "person";
export type AlertPlace = { name: string; areas: string[]; cameras: string[] };
const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const WORDS_TO_DROP = new Set(["the", "a", "an", "in", "at", "my", "our", "on"]);

/** The fixed lines. The place is the only part that varies, and it is the household's own name for it. */
export const ALERT_LINES: Record<string, (place: string) => string> = {
  car_entered: (place) => `A car just pulled into the ${place}.`,
  person_present: (place) => `Someone is in the ${place}.`,
};
export const alertLine = (wording: string, place: string): string | null => ALERT_LINES[wording]?.(place.toLowerCase()) ?? null;

/** Where an asked-for alert watches: a Home Assistant area by name, else the Frigate cameras whose own names say the place. */
export function alertPlace(spoken: string, areas: readonly HouseArea[], frigateNames: readonly string[]): AlertPlace | null {
  const area = matchRoom(spoken, areas);
  if (area) return { name: area.name, areas: [area.id], cameras: [] };
  const words = spoken.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((word) => word && !WORDS_TO_DROP.has(word));
  const cameras = words.length ? frigateNames.filter((name) => words.every((word) => frigateSlug(name).split("_").includes(word))) : [];
  return cameras.length ? { name: words.join(" "), areas: [], cameras: cameras.map((name) => `source-frigate-${slug(name)}`) } : null;
}

export const askedAlertId = (ownerId: string, what: AlertWhat, place: AlertPlace): string => `alert-rule-mine-${slug(ownerId.replace(/^person-/, ""))}-${what}-${slug(place.name)}`;

/** The rule an adult's own request becomes. One per person, thing and place; asking again replaces it. */
export function askedAlertRule(input: { ownerId: string; what: AlertWhat; place: AlertPlace; speakOn: readonly string[] }): CameraAlertRule {
  const car = input.what === "car";
  return {
    id: askedAlertId(input.ownerId, input.what, input.place), name: input.place.name, enabled: true, cameras: input.place.cameras, areas: input.place.areas,
    match: { kind: car ? "vehicle" : "person" }, trigger: car ? "entered" : "present", zones: [], when: { windows: [], home_mode: "any" }, min_confidence: 0.7,
    cooldown: { seconds: 0, scope: "area" }, rearm_seconds: 600, owner: input.ownerId, recipients: [input.ownerId],
    channels: input.speakOn.length ? ["in_app", "robot"] : ["in_app"], speak_on: [...input.speakOn], wording: car ? "car_entered" : "person_present",
  } as CameraAlertRule;
}

export type AskAlertDeps = {
  areas: () => HouseArea[];
  frigate: () => Promise<string[]>;
  robotsOf: (personId: string) => string[];
  rules: () => CameraAlertRule[];
  save: (rule: CameraAlertRule) => void;
  remove: (id: string) => void;
};
const thing = (rule: CameraAlertRule): string => (rule.wording === "car_entered" ? "a car pulls into" : "someone is in");
const mine = (deps: AskAlertDeps, ownerId: string): CameraAlertRule[] => deps.rules().filter((rule) => (rule as CameraAlertRule & { owner?: string }).owner === ownerId);

/** One asked-for alert request: make one, list mine, or stop one. `adult` and `onBot` are decided by the caller from the turn. */
export async function askAlert(input: { ownerId: string; adult: boolean; onBot: boolean; alert: string; place?: string; speak?: boolean; deps: AskAlertDeps }): Promise<{ text: string; ok: boolean }> {
  const { deps } = input;
  if (input.onBot) return { text: "I cannot set up an alert from here. Ask in the MaiPai app.", ok: false };
  if (!input.adult) return { text: "Only an adult can set up a camera alert. Have an adult ask instead.", ok: false };
  if (input.alert === "list") {
    const rules = mine(deps, input.ownerId);
    return { text: rules.length ? `You are told when ${rules.map((rule) => `${thing(rule)} the ${rule.name.toLowerCase()}`).join(", and when ")}.` : "You have no camera alerts set up.", ok: true };
  }
  const frigateNames = await deps.frigate().catch(() => [] as string[]);
  if (input.alert === "off") {
    const place = input.place ? alertPlace(input.place, deps.areas(), frigateNames) : null;
    const gone = mine(deps, input.ownerId).filter((rule) => !place || rule.name.toLowerCase() === place.name.toLowerCase());
    for (const rule of gone) deps.remove(rule.id);
    return { text: gone.length ? `Okay. I stopped ${gone.length === 1 ? "that alert" : `those ${gone.length} alerts`}.` : "You have no alert like that.", ok: true };
  }
  if (input.alert !== "car" && input.alert !== "person") return { text: "I can tell you when a car arrives or when a person is somewhere. Say which.", ok: false };
  if (frigateNames.length === 0) return { text: "Camera alerts need Frigate, and it is not answering. Check it in Settings, Connections, then ask again.", ok: false };
  const place = input.place ? alertPlace(input.place, deps.areas(), frigateNames) : null;
  if (!place) return { text: "Say where to watch, the way your home names the place: for example the driveway.", ok: false };
  const speakOn = input.speak ? deps.robotsOf(input.ownerId) : [];
  const rule = askedAlertRule({ ownerId: input.ownerId, what: input.alert, place, speakOn });
  deps.save(rule);
  const said = input.speak ? (speakOn.length ? " and your robot will say it once" : ", but you have no robot of your own to say it") : "";
  return { text: `Okay. I will tell you once each time ${thing(rule)} the ${place.name.toLowerCase()}${said}. It will not repeat while the same one is still there.`, ok: true };
}
