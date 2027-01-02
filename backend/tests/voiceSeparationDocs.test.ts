// The design note and the user page both say hearing help is on by default, and the note's measured speed names the Stack route it went through.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (path: string) => readFileSync(resolve(import.meta.dir, "../..", path), "utf8");

test("the design note states the default and names the Stack route in its speed table", () => {
  const note = read("docs/design/voice-separation-2027-01-01.md");
  expect(note).toContain("on by default");
  const speed = note.slice(note.indexOf("**Speed.**"), note.indexOf("## Decision proposed"));
  expect(speed).toContain("POST /v1/audio/separate");
  expect(speed).toContain("| 3.5 s |");
});

test("the user page states the default, that nothing is kept on disk, and how to turn it off", () => {
  const page = read("docs/user/hearing-help.md");
  expect(page).toContain("on by default");
  expect(page).toContain("Listen for household sounds");
  expect(page).toContain("never saved");
});
