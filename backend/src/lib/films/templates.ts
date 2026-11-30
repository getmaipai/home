/** FILM-TEMPLATES-01: the template cards of the Film maker. Each is planner text (quoted data), never a model name. */
export interface FilmTemplate { id: string; title: string; subtitle: string; rules: string }
export const FILM_TEMPLATES: FilmTemplate[] = [
  { id: "bond-montage", title: "Bond montage", subtitle: "Years of closeness in a few seconds: short warm moments, one after another.", rules: "Make a bond montage: 4 to 6 short shots, each a warm shared activity (playing outside, a bedtime story in a blanket fort, a teenager in their room, taking care of each other). Step the ages through the cast's age labels where they exist. Each shot 2 to 4 seconds." },
  { id: "busy-life", title: "Busy life", subtitle: "A full life going by: quick cuts between busy moments.", rules: "Make a busy-life montage: short shots of 2 to 3 seconds each showing a life filling up with responsibility, with a cut or dissolve between them. Add one quiet everyday beat (such as picking an outfit) that shows how close things once were." },
  { id: "time-passes", title: "Time passes", subtitle: "Years go by while the subject stays still: only the light, season or dust changes.", rules: "Make a time-skip as a match cut: the main subject stays centered and the camera holds the same framing in every shot. The subject and framing words are identical in every shot of the sequence, and only the light, the season or the dust changes (golden daylight to cold winter gray, seasons outside a window, dust settling, cobwebs forming). Use 4 or 5 shots, joined by plain cuts." },
];
export const templateById = (id: string): FilmTemplate | undefined => FILM_TEMPLATES.find((t) => t.id === id);
/** The planner text for a template id, or undefined for none or an unknown id. */
export const templatePlannerData = (id: string | undefined): string | undefined => (id ? templateById(id)?.rules : undefined);
