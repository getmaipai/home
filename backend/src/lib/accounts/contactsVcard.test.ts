import { expect, test } from "bun:test";

import {
  applyPatch,
  buildGroupVcard,
  buildVcard,
  parseContactCard,
} from "./contactsVcard";
import { parseVCard } from "./contactsDav";

/** Apple-style export: itemN property groups, a folded NOTE with an escaped
 * comma and an escaped newline, two TELs with types, a multipart ORG,
 * CATEGORIES and a PHOTO line. */
const APPLE_CARD =
  [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "UID:apple-uid-1",
    "N:Smith;Jane;;Dr;",
    "FN:Jane Smith",
    "item1.X-ABLabel:_$!<Work>$_",
    "item1.EMAIL;type=WORK:jane@example.com",
    "item2.X-ABLabel:_$!<Home>$_",
    "item2.EMAIL:jane@home.example.com",
    "item3.X-ABLabel:_$!<Mobile>$_",
    "item3.TEL;TYPE=CELL,VOICE:+15550100",
    "item4.X-ABLabel:_$!<Work>$_",
    "item4.TEL;TYPE=WORK:+15550101",
    "ORG:Acme Labs;R\\&D Group",
    "TITLE:Engineer",
    "CATEGORIES:team\\, alpha,vip",
    "ADR:;;12 Main St;Springfield;CA;90000;US",
    "NOTE:Hi Jane\\, a long note that got fold\r\n ed across lines with an escaped newline \\n second line",
    "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRg==",
    "END:VCARD",
  ].join("\r\n") + "\r\n";

test("parseContactCard reads an Apple-style card", () => {
  const card = parseContactCard(APPLE_CARD);
  expect(card).not.toBeNull();
  if (!card) return;
  expect(card.uid).toBe("apple-uid-1");
  expect(card.fn).toBe("Jane Smith");
  expect(card.given).toBe("Jane");
  expect(card.family).toBe("Smith");
  // Group-prefixed EMAIL and TEL lines are read as plain EMAIL/TEL properties.
  expect(card.emails).toEqual([
    { value: "jane@example.com", type: "WORK" },
    { value: "jane@home.example.com" },
  ]);
  expect(card.phones).toEqual([
    { value: "+15550100", type: "CELL" },
    { value: "+15550101", type: "WORK" },
  ]);
  expect(card.org).toBe("Acme Labs, R&D Group");
  expect(card.title).toBe("Engineer");
  expect(card.adrs).toEqual(["12 Main St, Springfield, CA, 90000, US"]);
  // Folded NOTE rejoined; escaped comma and \n unescaped.
  expect(card.note).toBe(
    "Hi Jane, a long note that got folded across lines with an escaped newline \n second line",
  );
  expect(card.categories).toEqual(["team, alpha", "vip"]);
  expect(card.kind).toBe("individual");
  expect(card.members).toEqual([]);
});

test("the contacts reader extracts full and iCloud yearless BDAY values", () => {
  const full = parseVCard("BEGIN:VCARD\nFN:Alex Example\nEMAIL:a@example.com\nBDAY:1984-07-09\nEND:VCARD");
  const yearless = parseVCard("BEGIN:VCARD\nFN:Sam Example\nEMAIL:s@example.com\nBDAY;VALUE=date:--12-31\nEND:VCARD");
  expect(full?.birthday).toBe("1984-07-09");
  expect(yearless?.birthday).toBe("12-31");
});

test("applyPatch with note only keeps PHOTO and the emails byte for byte", () => {
  const patched = applyPatch(APPLE_CARD, { note: "Fresh note" });
  expect(patched).toContain("PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRg==");
  expect(patched).toContain("item1.EMAIL;type=WORK:jane@example.com");
  expect(patched).toContain("item2.EMAIL:jane@home.example.com");
  expect(patched).toContain("NOTE:Fresh note");
  // The old NOTE is gone and nothing else changed.
  expect(patched).not.toContain("a long note that got fold");
  const card = parseContactCard(patched);
  expect(card?.note).toBe("Fresh note");
  expect(card?.emails.length).toBe(2);
});

test("applyPatch replacing phones removes the old TELs and their item labels", () => {
  const patched = applyPatch(APPLE_CARD, { phones: [{ value: "+15550199", type: "CELL" }] });
  expect(patched).not.toContain("item3.TEL");
  expect(patched).not.toContain("item3.X-ABLabel");
  expect(patched).not.toContain("item4.TEL");
  expect(patched).not.toContain("item4.X-ABLabel");
  expect(patched).toContain("TEL;TYPE=CELL:+15550199");
  // Emails and their labels survive untouched.
  expect(patched).toContain("item1.EMAIL;type=WORK:jane@example.com");
  expect(patched).toContain("item1.X-ABLabel:_$!<Work>$_");
  const card = parseContactCard(patched);
  expect(card?.phones).toEqual([{ value: "+15550199", type: "CELL" }]);
  expect(card?.emails.length).toBe(2);
});

test("buildVcard then parseContactCard round trips a comma and a semicolon in the name", () => {
  const text = buildVcard({
    uid: "rt-1",
    given: "Sage, Lee",
    family: "Doe; X",
    emails: [{ value: "sage@example.com", type: "HOME" }],
  });
  const card = parseContactCard(text);
  expect(card).not.toBeNull();
  if (!card) return;
  expect(card.given).toBe("Sage, Lee");
  expect(card.family).toBe("Doe; X");
  expect(card.fn).toBe("Sage, Lee Doe; X");
  expect(card.emails).toEqual([{ value: "sage@example.com", type: "HOME" }]);
  expect(text.endsWith("END:VCARD\r\n")).toBe(true);
});

test("folding keeps every line at 75 characters or less", () => {
  const text = buildVcard({ uid: "fold-1", given: "Nova", family: "Marlow", note: "n".repeat(300) });
  for (const line of text.split("\r\n")) {
    expect(line.length).toBeLessThanOrEqual(75);
  }
  // The folded value still parses back intact.
  expect(parseContactCard(text)?.note).toBe("n".repeat(300));
});

test("buildGroupVcard parses back as kind group with members", () => {
  const text = buildGroupVcard({ uid: "g-1", name: "Trail Team", memberUids: ["m-1", "m-2"] });
  const card = parseContactCard(text);
  expect(card).not.toBeNull();
  if (!card) return;
  expect(card.kind).toBe("group");
  expect(card.fn).toBe("Trail Team");
  expect(card.members).toEqual(["m-1", "m-2"]);
});

test("applyPatch throws when baseText has no BEGIN:VCARD", () => {
  expect(() => applyPatch("just some text", { note: "x" })).toThrow("not a vCard");
});
