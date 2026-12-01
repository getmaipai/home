/** ELEMENTS-HOME-03: the words for a character's four comparable face pictures (the Elements app's Make an element, from words). */

/** Make the requested trait words produce one single portrait per picture. Never ask for "four takes" in the words: the picture model then draws a 2x2 grid inside one picture (found 2026-12-02); the count of four is asked of the picture job instead. */
export function characterFacesPrompt(traits: string): string {
  return `Create a head-and-shoulders portrait of ${traits.trim() || "the described character"}, centered, facing forward, on a plain simple background. One single portrait, no grid.`;
}

/** Keeps minor-generated character art inside the existing child rule: only a cartoon of their own character. */
export function characterFacesForBand(traits: string, band: "adult" | "teen" | "child"): string {
  const portrait = characterFacesPrompt(traits);
  return band === "adult" ? portrait : `${portrait} Make it a cartoon of your own character.`;
}
