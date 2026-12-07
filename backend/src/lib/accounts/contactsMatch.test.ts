import { expect, test } from "bun:test";
import type { ContactCard } from "./contactsVcard";
import {
  emailDomain,
  findBadContacts,
  findDuplicateGroups,
  mergePatch,
  normalizeAddress,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  type IndexedCard,
} from "./contactsMatch";

function card(over: Partial<ContactCard> = {}): ContactCard {
  return {
    uid: "",
    fn: "",
    given: "",
    family: "",
    emails: [],
    phones: [],
    org: "",
    title: "",
    adrs: [],
    note: "",
    categories: [],
    kind: "individual",
    members: [],
    ...over,
  };
}

function ic(url: string, over: Partial<ContactCard> = {}): IndexedCard {
  return { url, card: card(over) };
}

test("normalizePhone returns E.164 for US numbers", () => {
  expect(normalizePhone("(415) 555-2671")).toBe("+14155552671");
  expect(normalizePhone("+1 415-555-2671")).toBe("+14155552671");
});

test("normalizePhone uses defaultRegion for national-format numbers", () => {
  expect(normalizePhone("415.555.2671", "US")).toBe("+14155552671");
  expect(normalizePhone("415.555.2671", "GB")).not.toBe("+14155552671");
  expect(normalizePhone("not a phone")).toBeNull();
});

test("normalizeEmail lowercases, trims and strips mailto:", () => {
  expect(normalizeEmail("  Ann@Example.COM ")).toBe("ann@example.com");
  expect(normalizeEmail("mailto:Ann@Example.com")).toBe("ann@example.com");
  expect(normalizeEmail("MAILTO: ann@example.com ")).toBe("ann@example.com");
  expect(normalizeEmail("ann at example.com")).toBeNull();
  expect(normalizeEmail("")).toBeNull();
});

test("emailDomain returns the eTLD+1", () => {
  expect(emailDomain("a@mail.example.co.uk")).toBe("example.co.uk");
  expect(emailDomain("a@example.com")).toBe("example.com");
  expect(emailDomain("no-at-sign")).toBeNull();
});

test("normalizeName removes accents, punctuation and extra whitespace", () => {
  expect(normalizeName("Ann  Lee")).toBe("ann lee");
  expect(normalizeName("José  García-López!")).toBe("jose garcia lopez");
});

test("normalizeAddress swaps common street-type words", () => {
  expect(normalizeAddress("123 Main Street")).toBe("123 main st");
  expect(normalizeAddress("5 Oak Avenue, Apt 2")).toBe("5 oak ave apt 2");
  expect(normalizeAddress("90 River Road")).toBe("90 river rd");
  expect(normalizeAddress("4 Pine Drive")).toBe("4 pine dr");
});

test("two cards with the same phone group with reason phone", () => {
  const groups = findDuplicateGroups([
    ic("/c/1", { fn: "Sage", phones: [{ value: "(415) 555-2671" }] }),
    ic("/c/2", { fn: "Marlow", phones: [{ value: "+1 415-555-2671" }] }),
  ]);
  expect(groups.length).toBe(1);
  expect(groups[0]!.cards.map((c) => c.url)).toEqual(["/c/1", "/c/2"]);
  expect(groups[0]!.reasons).toEqual(["phone"]);
});

test("dot-separated phone matches with region US but not GB", () => {
  const cards = [
    ic("/c/1", { fn: "Sage", phones: [{ value: "415.555.2671" }] }),
    ic("/c/2", { fn: "Marlow", phones: [{ value: "+14155552671" }] }),
  ];
  expect(findDuplicateGroups(cards, { defaultRegion: "US" }).length).toBe(1);
  expect(findDuplicateGroups(cards, { defaultRegion: "GB" }).length).toBe(0);
});

test("two cards sharing only an email group with reason email", () => {
  const groups = findDuplicateGroups([
    ic("/c/1", { fn: "Sage", emails: [{ value: "sage@Example.com" }] }),
    ic("/c/2", { fn: "Nova", emails: [{ value: "mailto:SAGE@example.com" }] }),
  ]);
  expect(groups.length).toBe(1);
  expect(groups[0]!.reasons).toEqual(["email"]);
});

test("two-word names group by name regardless of case and spacing", () => {
  const groups = findDuplicateGroups([
    ic("/c/1", { fn: "Ann Lee" }),
    ic("/c/2", { fn: "ann  lee" }),
  ]);
  expect(groups.length).toBe(1);
  expect(groups[0]!.reasons).toEqual(["name"]);
});

test("single-word names do not group by name", () => {
  expect(findDuplicateGroups([ic("/c/1", { fn: "Sage" }), ic("/c/2", { fn: "sage" })]).length).toBe(0);
});

test("group cards never group", () => {
  const groups = findDuplicateGroups([
    ic("/c/1", { fn: "Family", emails: [{ value: "family@example.com" }], kind: "group" }),
    ic("/c/2", { fn: "Family", emails: [{ value: "family@example.com" }], kind: "group" }),
  ]);
  expect(groups.length).toBe(0);
});

test("address match needs a matching family name", () => {
  const adr = "123 Main Street";
  const sameFamily = findDuplicateGroups([
    ic("/c/1", { fn: "Ann Lee", family: "Lee", adrs: [adr] }),
    ic("/c/2", { fn: "Ben Lee", family: "Lee", adrs: ["123 Main St"] }),
  ]);
  expect(sameFamily.length).toBe(1);
  expect(sameFamily[0]!.reasons).toEqual(["address"]);

  const diffFamily = findDuplicateGroups([
    ic("/c/1", { fn: "Ann Lee", family: "Lee", adrs: [adr] }),
    ic("/c/2", { fn: "Ben Novak", family: "Novak", adrs: ["123 Main St"] }),
  ]);
  expect(diffFamily.length).toBe(0);
});

test("a three-card chain collapses into one group of three", () => {
  const groups = findDuplicateGroups([
    ic("/c/1", { fn: "Sage", phones: [{ value: "+14155552671" }] }),
    ic("/c/2", { fn: "Marlow", phones: [{ value: "(415) 555-2671" }], emails: [{ value: "marlow@example.com" }] }),
    ic("/c/3", { fn: "Nova", emails: [{ value: "MARLOW@example.com" }] }),
  ]);
  expect(groups.length).toBe(1);
  expect(groups[0]!.cards.length).toBe(3);
  expect(groups[0]!.reasons).toEqual(["email", "phone"]);
});

test("mergePatch unions emails and phones without duplicates and joins notes", () => {
  const patch = mergePatch([
    card({
      fn: "Ann Lee",
      given: "Ann",
      family: "Lee",
      emails: [{ value: "ann@example.com", type: "HOME" }, { value: "work@Example.com" }],
      phones: [{ value: "(415) 555-2671", type: "CELL" }],
      org: "Acme",
      title: "Gardener",
      note: "prefers email",
      categories: ["Friends", "work"],
    }),
    card({
      fn: "Anna Lee",
      given: "Anna",
      family: "Lee",
      emails: [{ value: "mailto:ANN@example.com" }, { value: "extra@example.org" }],
      phones: [{ value: "+1 415 555 2671" }],
      org: "Other Org",
      note: "met at the market",
      categories: ["WORK", "neighbor"],
    }),
  ]);
  expect(patch.fn).toBe("Anna Lee");
  expect(patch.given).toBe("Anna");
  expect(patch.family).toBe("Lee");
  expect(patch.emails?.map((e) => e.value)).toEqual([
    "ann@example.com",
    "work@Example.com",
    "extra@example.org",
  ]);
  expect(patch.emails?.[0]?.type).toBe("HOME");
  expect(patch.phones?.map((p) => p.value)).toEqual(["(415) 555-2671"]);
  expect(patch.phones?.[0]?.type).toBe("CELL");
  expect(patch.org).toBe("Acme");
  expect(patch.title).toBe("Gardener");
  expect(patch.note).toBe("prefers email\n---\nmet at the market");
  expect(patch.categories).toEqual(["Friends", "work", "neighbor"]);
});

test("findBadContacts reports each reason", () => {
  const bad = findBadContacts([
    ic("/c/empty", {}),
    ic("/c/name-only", { fn: "Sage" }),
    ic("/c/bad-email", { fn: "Marlow", emails: [{ value: "not an email" }] }),
    ic("/c/bad-phone", { fn: "Nova", phones: [{ value: "12345" }] }),
    ic("/c/good", { fn: "Rene", emails: [{ value: "rene@example.com" }] }),
    ic("/c/group-kind-empty", { fn: "", kind: "group" }),
  ]);
  expect(bad).toEqual([
    { url: "/c/empty", reason: "empty" },
    { url: "/c/name-only", reason: "no_contact_info" },
    { url: "/c/bad-email", reason: "bad_email" },
    { url: "/c/bad-phone", reason: "bad_phone" },
  ]);
});
