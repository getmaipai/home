// HUM-GREET-04: what the companion says when someone comes back into view. A few plain things a person who lives with you says, with
// no time-of-day formula. Someone seen a short while ago gets a shorter line, and sometimes no words at all (a look and a nod, which
// the caller plays as a gesture). The same person never hears the same line twice running.

type Pool = { name: Array<(n: string) => string>; plain: string[] };
type Table = { away: Pool; back: Pool };

const en: Table = {
  away: {
    name: [(n) => `Oh hey, ${n}.`, (n) => `There you are, ${n}.`, (n) => `Hey ${n}, you're back.`, (n) => `Oh, hi ${n}.`],
    plain: ["Oh hey, you're back.", "There you are.", "Hey, you're back.", "Oh, hi."],
  },
  back: {
    name: [(n) => `Hey ${n}.`, (n) => `Hi again, ${n}.`],
    plain: ["Hey.", "Hi again."],
  },
};

const es: Table = {
  away: {
    name: [(n) => `Ey, ${n}.`, (n) => `Ahí estás, ${n}.`, (n) => `Hola ${n}, ya volviste.`, (n) => `Ah, hola ${n}.`],
    plain: ["Ey, ya volviste.", "Ahí estás.", "Hola, ya volviste.", "Ah, hola."],
  },
  back: {
    name: [(n) => `Hola ${n}.`, (n) => `Otra vez, ${n}.`],
    plain: ["Hola.", "Otra vez."],
  },
};

/** Seen this recently: a shorter line, or only a look and a nod. */
export const SEEN_RECENTLY_MS = 3 * 3600_000;

const lastIndex = new Map<string, number>();

/** The line to say, or null when the greeting is a look and a nod with no words. `awayMs` is how long the person was out of view
 * (undefined when this process never saw them). `variant` is any integer; the caller passes the clock. */
export function greetingLine(input: { personId: string; name: string | null; locale: string; awayMs?: number; variant: number }): string | null {
  const table = input.locale.toLowerCase().startsWith("es") ? es : en;
  const recent = input.awayMs !== undefined && input.awayMs < SEEN_RECENTLY_MS;
  const spin = Math.abs(Math.trunc(input.variant));
  if (recent && spin % 2 === 0) return null;
  const pool = (recent ? table.back : table.away);
  const lines = input.name ? pool.name : pool.plain;
  const key = `${input.personId}|${recent ? "b" : "a"}`;
  let index = spin % lines.length;
  if (lines.length > 1 && lastIndex.get(key) === index) index = (index + 1) % lines.length;
  lastIndex.set(key, index);
  const pick = lines[index]!;
  return typeof pick === "string" ? pick : pick(input.name!);
}

export function __resetGreetingLinesForTests(): void { lastIndex.clear(); }
