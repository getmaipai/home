/** Syntax helpers for reading the scene lines Home itself renders. */
export const SCENE_OPTIONAL_LINES = [
  / Ambient events:[^.]*\./, / Weather alert:.*?\./, / Weather change:[^.]*\./,
  / Weather here:[^.]*\./, / Light:[^.]*\./, / Temperature:[^.]*\./, / Place:[^.]*\./,
] as const;

export function hasWeatherAlertLine(text: string): boolean {
  return (text.match(/ Weather alert:.*?\./g)?.length ?? 0) > 0;
}
export function removeFirstWeatherAlertLine(text: string): string { return text.replace(/ Weather alert:.*?\./, ""); }
export function findPeopleHereLine(text: string): RegExpMatchArray | null { return text.match(/People here: ([^.]+)\./); }
export function isHomeAssistantEntityId(value: string): boolean { return /^[a-z0-9_]+\.[a-z0-9_]+$/.test(value); }
export function replaceSpeakerLine(text: string, line: string): string { return text.replace(/^Speaker:.*$/m, line); }
export function findRobotMotionLine(text: string): string { return text.match(/The robot is (?:being carried|falling)\./)?.[0] ?? ""; }
export function countSceneWords(text: string): number { return text.split(/\s+/).length; }
export function countWeatherSceneWords(lines: string[]): number { return lines.filter((line) => line.startsWith("Weather ")).join(" ").split(/\s+/).filter(Boolean).length; }
