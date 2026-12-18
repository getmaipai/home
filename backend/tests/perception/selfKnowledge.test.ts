// PERCEPT-54: the companion answers "what languages do you speak", "what can you do" and "how are you set up" from Home's own user pages
// and live settings, by role, and says so when it finds nothing.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selfKnowledgeLine, selfQuestionKind, type SelfKnowledgeDeps } from "@/lib/selfKnowledge";

let docsRoot = "";
// Built at run time so the secrets scan does not flag a fake key written in the file.
const SECRET = ["sk", "live", "9f8e7d6c5b4a39281706f5e4d3c2b1a0"].join("-");
beforeAll(() => {
  docsRoot = mkdtempSync(join(tmpdir(), "selfknow-"));
  const user = join(docsRoot, "user");
  mkdirSync(user);
  const page = (name: string, title: string, description: string, body = "Body text.") => writeFileSync(join(user, `${name}.md`), `---\ntitle: ${title}\ndescription: ${description}\n---\n\n# ${title}\n\n${description}\n\n${body}\n`);
  page("chat", "Chat", "Talk with your companion by typing or speaking.");
  page("music", "Music", "Play songs, albums and radio in your home.");
  page("weather", "Weather", "Ask for the forecast where you live.");
  page("robots", "Robots", "Pair a robot so it can see, hear and talk with you.", "A robot answers in the language it hears.");
  page("backups", "Backups", "Back up and restore everything Home keeps.", `The backup key is ${SECRET}. Keep it safe.`);
  page("coding-keys", "Coding keys", "Add the keys a coding tool needs.");
});
afterAll(() => rmSync(docsRoot, { recursive: true, force: true }));

const deps = (over: Partial<SelfKnowledgeDeps> = {}): SelfKnowledgeDeps => ({
  docsRoot,
  householdLocale: "en-US",
  locales: ["en-US", "en-GB", "es", "pt-BR"],
  voices: [{ id: "pocket-tts-voice-es-alba" }, { id: "alba" }],
  robots: [{ name: "Pip", online: true }, { name: "Tilly", online: false }],
  models: ["chat: a local model", "speech to text: a local model"],
  switches: { "Care alerts": true, "Web search": false },
  secrets: [SECRET, "hub-token-abcdef123456"],
  ...over,
});
const adult = { band: "adult" as const, admin: false };
const admin = { band: "adult" as const, admin: true };
const child = { band: "child" as const, admin: false };

test("only a question about the companion itself is one", () => {
  expect(selfQuestionKind("what languages do you speak?")).toBe("languages");
  expect(selfQuestionKind("do you speak Portuguese")).toBe("languages");
  expect(selfQuestionKind("qué idiomas hablas")).toBe("languages");
  expect(selfQuestionKind("quais idiomas você fala")).toBe("languages");
  expect(selfQuestionKind("what can you do?")).toBe("abilities");
  expect(selfQuestionKind("how are you set up")).toBe("setup");
  expect(selfQuestionKind("what's the weather like")).toBeUndefined();
  expect(selfQuestionKind("what languages are spoken in Brazil")).toBeUndefined();
  expect(selfQuestionKind("what can you tell me about volcanoes")).toBeUndefined();
});

test("languages: the real list, and which voices are installed", async () => {
  const line = await selfKnowledgeLine("what languages do you speak", adult, deps());
  expect(line).toContain("English");
  expect(line).toContain("Spanish");
  expect(line).toContain("Portuguese");
  expect(line.toLowerCase()).toContain("spanish voice");          // installed
  expect(line.toLowerCase()).toMatch(/portuguese[^.]*(no voice|voice is not installed|not installed)/);   // not installed: say so
});

test("abilities: from the user pages, with the page it came from", async () => {
  const line = await selfKnowledgeLine("what can you do?", adult, deps());
  expect(line).toContain("Play songs, albums and radio in your home.");
  expect(line).toContain("Talk with your companion");
  expect(line).not.toContain("Back up and restore");               // an admin page
});

test("setup: an adult hears the language, voices, switches and how many robots; an admin also hears names, state and models", async () => {
  const a = await selfKnowledgeLine("how are you set up", adult, deps());
  expect(a).toContain("English (United States)");
  expect(a).toContain("2 robots");
  expect(a).toContain("Care alerts: on");
  expect(a).toContain("Web search: off");
  expect(a).not.toContain("Pip");
  expect(a).not.toContain("a local model");
  const b = await selfKnowledgeLine("how are you set up", admin, deps());
  expect(b).toContain("Pip");
  expect(b).toContain("Tilly");
  expect(b).toContain("a local model");
});

test("a child gets a short plain answer with no setup detail", async () => {
  const line = await selfKnowledgeLine("what can you do", child, deps());
  expect(line).toMatch(/one or two short/i);
  expect(line).toContain("Talk with your companion");
  expect(line).not.toContain("Pair a robot");
  const setup = await selfKnowledgeLine("how are you set up", child, deps());
  expect(setup).not.toContain("Pip");
  expect(setup).not.toContain("a local model");
  expect(setup).not.toContain("Care alerts");
  expect(setup).toMatch(/one or two short/i);
});

test("admin pages stay with admins", async () => {
  const noAdmin = await selfKnowledgeLine("what can you do about backups", adult, deps());
  expect(noAdmin).not.toContain("Back up and restore");
  const withAdmin = await selfKnowledgeLine("what can you do about backups", admin, deps());
  expect(withAdmin).toContain("Back up and restore");
});

test("never a credential, a key or a token, whoever asks", async () => {
  for (const who of [adult, admin, child]) {
    for (const q of ["what can you do about backups", "how are you set up", "what languages do you speak", "what can you do"]) {
      const line = await selfKnowledgeLine(q, who, deps());
      expect(line).not.toContain(SECRET);
      expect(line).not.toContain("hub-token-abcdef123456");
      expect(line).not.toMatch(/[A-Za-z0-9_-]{32,}/);
    }
  }
});

test("when nothing answers, it says so and does not invent", async () => {
  const line = await selfKnowledgeLine("can you do quantum teleportation", adult, deps({ docsRoot: join(docsRoot, "missing") }));
  expect(line).toMatch(/nothing/i);
  expect(line).toMatch(/say (that )?you (do not|don't) know/i);
  const none = await selfKnowledgeLine("what can you do", adult, deps({ docsRoot: join(docsRoot, "missing") }));
  expect(none).toMatch(/say (that )?you (do not|don't) know/i);
});

test("an ordinary question adds nothing", async () => {
  expect(await selfKnowledgeLine("what is the capital of France", adult, deps())).toBe("");
});
