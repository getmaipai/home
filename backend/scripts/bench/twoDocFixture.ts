// TWO-DOC-01: a deterministic 40-page document pair with 10 planted differences. Persona names only, example.com, no real data.
// A page is about 450 words of service-agreement text built from a seeded generator, so both copies match everywhere except the planted lines.

export type Planted = { id: string; page: number; what: string; a: string; b: string; /** A report line counts as finding this when it matches. */ match: RegExp };

const PARTIES = ["Willow Home Services", "Atlas Repairs", "Juniper Supply Co."];
const THINGS = ["the water heater", "the garden gate", "the back door lock", "the hallway lights", "the dishwasher", "the garage opener", "the thermostat", "the roof gutters"];
const VERBS = ["inspects", "services", "replaces parts on", "photographs", "tests", "cleans"];
const rng = (seed: number) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; };
const pick = <T>(r: () => number, list: readonly T[]): T => list[Math.floor(r() * list.length)]!;

/** Each planted difference replaces one exact sentence on one page. */
export const PLANTED: Planted[] = [
  { id: "P1", page: 3, what: "fee amount", a: "The monthly service fee is 240 dollars.", b: "The monthly service fee is 420 dollars.", match: /240|420/ },
  { id: "P2", page: 7, what: "notice period", a: "Either side may end this agreement with 30 days written notice.", b: "Either side may end this agreement with 60 days written notice.", match: /30 days|60 days|notice period/i },
  { id: "P3", page: 12, what: "removed clause", a: "The provider carries liability insurance of at least 2 million dollars.", b: "", match: /insurance|liability/i },
  { id: "P4", page: 15, what: "party name", a: "All visits are run by Marlow Oakes as the lead technician.", b: "All visits are run by Nadia Ferris as the lead technician.", match: /Marlow Oakes|Nadia Ferris|lead technician/i },
  { id: "P5", page: 19, what: "billing cycle", a: "Invoices are issued every month on the first business day.", b: "Invoices are issued every quarter on the first business day.", match: /every month|every quarter|quarter|billing cycle|invoic/i },
  { id: "P6", page: 23, what: "added clause", a: "", b: "Visits on public holidays cost one and a half times the normal rate.", match: /holiday/i },
  { id: "P7", page: 27, what: "response time", a: "Urgent calls get a technician on site within 4 hours.", b: "Urgent calls get a technician on site within 24 hours.", match: /4 hours|24 hours|on site|response time|urgent/i },
  { id: "P8", page: 31, what: "service city", a: "Service is available in Riverton and the surrounding district.", b: "Service is available in Lakeview and the surrounding district.", match: /Riverton|Lakeview|service area|city/i },
  { id: "P9", page: 35, what: "late fee percent", a: "A payment more than 14 days late adds a fee of 5 percent.", b: "A payment more than 14 days late adds a fee of 15 percent.", match: /5 percent|15 percent|late fee|5%|15%/i },
  { id: "P10", page: 39, what: "renewal term", a: "The agreement renews for 12 months unless one side ends it.", b: "The agreement renews for 6 months unless one side ends it.", match: /12 months|6 months|renew/i },
];

function pageText(page: number): string[] {
  const r = rng(page * 7919);
  const out: string[] = [`Page ${page}. Section ${Math.ceil(page / 4)}.${((page - 1) % 4) + 1}`];
  for (let i = 0; i < 24; i += 1) {
    const party = pick(r, PARTIES);
    out.push(`${party} ${pick(r, VERBS)} ${pick(r, THINGS)} on visit ${100 + Math.floor(r() * 900)} and records note ${1000 + Math.floor(r() * 9000)} at example.com/${page}-${i}.`);
  }
  return out;
}

/** Document A and B as plain text, pages split by a form feed line, plus the planted list. */
export function buildPair(): { a: string; b: string; planted: readonly Planted[] } {
  const pagesA: string[] = [];
  const pagesB: string[] = [];
  for (let page = 1; page <= 40; page += 1) {
    const base = pageText(page);
    const plant = PLANTED.find((p) => p.page === page);
    const lines = (side: "a" | "b") => {
      const copy = [...base];
      if (plant) copy.splice(12, 0, ...(plant[side] ? [plant[side]] : []));
      return copy.join("\n");
    };
    pagesA.push(lines("a"));
    pagesB.push(lines("b"));
  }
  return { a: pagesA.join("\n\f\n"), b: pagesB.join("\n\f\n"), planted: PLANTED };
}
