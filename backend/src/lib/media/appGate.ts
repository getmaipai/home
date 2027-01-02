// The app grant behind a title's kind, for code that cannot import the app host (the app host imports it). The app host
// registers the check when it loads; until then nothing is allowed.
import type { PersonRow } from "@/types";

let allowed: (person: PersonRow, kind: string) => boolean = () => false;
export function registerMediaAppGate(check: (person: PersonRow, kind: string) => boolean): void {
  allowed = check;
}
export const titleAppAllowed = (person: PersonRow, kind: string): boolean => allowed(person, kind);

const APP_KINDS = ["video", "episode", "film", "track", "podcast_episode", "book", "audiobook", "chapter"];
/** Kinds whose app is closed to this person, to leave out of a list query. */
export const deniedTitleKinds = (person: PersonRow): string[] => APP_KINDS.filter((kind) => !titleAppAllowed(person, kind));
