// I18N-C1: one fixed language line for an adult's written turn in a locale with a table entry.
import { describe, expect, test } from "bun:test";
import type { TurnSignal } from "@maipai/spec/gen/ts/turn-signal.js";
import { contextToMessages } from "@/lib/turnMachine/messages";
import { LANGUAGE_LINES, languageLineFor, replyLanguageLineFor, REPLY_LANGUAGES, replyLanguageName } from "@/lib/turnMachine/languageLine";
import type { ContextItem } from "@/lib/turnMachine/contract";
import { fallbackSignal } from "@/lib/turnSignal";
import { planFor } from "@/lib/register";
import { buildStablePrefix } from "@/lib/turnShared";
import { DEFAULT_PERSONA } from "@/lib/persona";
import { turnWarmupPrompt } from "@/lib/turnMachine/warmup";
import { readFileSync } from "node:fs";
import { SUPPORTED_LOCALES } from "@/lib/supportedLocales";

const LINE = "The person's language is Spanish. Answer in Spanish unless they write in another language.";
const LINE_PT = "The person's language is Brazilian Portuguese. Answer in Portuguese unless they write in another language.";
const profile: ContextItem = { id: "profile-1", text: "Background about Sage.", source: "profile", subjects: [], disclosure: "child_ok" };

type Band = "adult" | "teen" | "child";
function build(band: Band, surfaceClass: "written" | "spoken" | "glance", locale: string | undefined, utterance = "hola") {
  const signal: TurnSignal = fallbackSignal(utterance, band, "identified_profile", "question");
  const plan = planFor({ signal, surface: "chat", surfaceClass, brevity: false, evidence: { choices: 0, sources: 0, deliverable: false }, companion: { directness: "diplomatic", engagement: "balanced", vocabulary: "advanced" }, band, deferred: false, disclosureWithheld: false });
  const out = contextToMessages([profile], utterance, DEFAULT_PERSONA, plan, signal, surfaceClass, [], false, "", undefined, languageLineFor(locale, surfaceClass, band));
  return String(out[0]?.content);
}

describe("I18N-C1 language line", () => {
  test("the table is closed: es and pt-BR only, English locales have no entry", () => {
    expect(LANGUAGE_LINES).toEqual({ es: LINE, "pt-BR": LINE_PT });
    for (const locale of SUPPORTED_LOCALES) if (locale !== "es" && locale !== "pt-BR") expect(LANGUAGE_LINES[locale]).toBeUndefined();
  });

  test("en-US and en-GB adult written prompts are byte-identical to the prompt without the feature", () => {
    const bare = `${buildStablePrefix(DEFAULT_PERSONA, "written")}\n\n${profile.text}`;
    expect(build("adult", "written", undefined)).toBe(bare);
    expect(build("adult", "written", "en-US")).toBe(bare);
    expect(build("adult", "written", "en-GB")).toBe(bare);
  });

  test("es adult written: the line closes the stable prefix, before the stable context lines", () => {
    const content = build("adult", "written", "es");
    expect(content).toBe(`${buildStablePrefix(DEFAULT_PERSONA, "written")}\n\n${LINE}\n\n${profile.text}`);
  });

  test("es line is byte-identical across two turns of one conversation", () => {
    expect(build("adult", "written", "es", "hola")).toBe(build("adult", "written", "es", "otra pregunta"));
  });

  test("the stable prefix's leading bytes equal the warm-up prompt", async () => {
    const warm = (await turnWarmupPrompt("written")).system;
    expect(build("adult", "written", "es").startsWith(warm)).toBe(true);
    expect(build("adult", "written", "en-US").startsWith(warm)).toBe(true);
  });

  test("no line for child, teen, spoken (robot or voice) or glance turns, in es", () => {
    for (const [band, sc] of [["child", "written"], ["teen", "written"], ["adult", "spoken"], ["teen", "spoken"], ["child", "spoken"], ["adult", "glance"]] as const) {
      expect(build(band, sc, "es")).not.toContain(LINE);
    }
    expect(languageLineFor("es", undefined, "adult")).toBe("");
    expect(languageLineFor("es", "written", "adult")).toBe(LINE);
    expect(languageLineFor("xx", "written", "adult")).toBe("");
    expect(languageLineFor("toString", "written", "adult")).toBe("");
  });

  test("the line says nothing about length, style, register, tools or search", () => {
    expect(LINE).not.toMatch(/short|long|brief|word|tone|formal|casual|tool|search|style/i);
  });

  test("every turn-machine call of contextToMessages passes the turn's language line", () => {
    for (const file of ["turnNext.ts", "nodes/context.ts", "nodes/model.ts"]) {
      const text = readFileSync(`${import.meta.dir}/../../src/lib/turnMachine/${file}`, "utf-8");
      const calls = text.match(/contextToMessages\([^\n]*\)/g) ?? [];
      for (const call of calls.filter((c) => c.includes("state.topicBlock"))) expect(call).toContain("state.robotName, state.languageLine");
    }
  });
});

describe("HOME-12 reply_language line (translation mode)", () => {
  const SIGNAL_BANDS = ["adult", "teen", "child"] as const;
  test("the list is closed, covers every UI locale, and each tag has a plain name", () => {
    for (const locale of SUPPORTED_LOCALES) expect(REPLY_LANGUAGES, locale).toContain(locale);
    for (const tag of REPLY_LANGUAGES) expect(replyLanguageName(tag), tag).toMatch(/^[A-Z][A-Za-z ()]+$/);
  });
  test("an adult gets one fixed line naming the language, written and spoken alike", () => {
    for (const sc of ["written", "spoken"] as const) {
      const line = replyLanguageLineFor("fr", sc, "adult", {});
      expect(line).toBe("Reply in French. Write the whole reply in French, whatever language the message is in.");
    }
  });
  test("nothing for a child or a teen, for a glance turn, with no tag, or for a bare, background or Code turn", () => {
    for (const band of ["teen", "child"] as const) for (const sc of ["written", "spoken"] as const) expect(replyLanguageLineFor("fr", sc, band, {})).toBe("");
    expect(replyLanguageLineFor("fr", "glance", "adult", {})).toBe("");
    expect(replyLanguageLineFor(undefined, "written", "adult", {})).toBe("");
    expect(replyLanguageLineFor("fr", "written", "adult", { bare: true })).toBe("");
    expect(replyLanguageLineFor("fr", "written", "adult", { background: true })).toBe("");
    expect(replyLanguageLineFor("fr", "spoken", "adult", { code: true })).toBe("");
  });
  test("the prompt carries the line once, and replaces the person's own locale line instead of adding a second", () => {
    const signal: TurnSignal = fallbackSignal("hola", "adult", "identified_profile", "question");
    for (const sc of ["written", "spoken"] as const) {
      const plan = planFor({ signal, surface: "chat", surfaceClass: sc, brevity: false, evidence: { choices: 0, sources: 0, deliverable: false }, companion: { directness: "diplomatic", engagement: "balanced", vocabulary: "advanced" }, band: "adult", deferred: false, disclosureWithheld: false });
      const line = replyLanguageLineFor("de", sc, "adult", {});
      const content = String(contextToMessages([profile], "hola", DEFAULT_PERSONA, plan, signal, sc, [], false, "", undefined, line)[0]?.content);
      expect(content.split(line).length - 1).toBe(1);
      expect(content).not.toContain(LINE);
    }
  });
  test("the person's own locale line is unchanged when no reply_language is sent", () => {
    expect(build("adult", "written", "es")).toContain(LINE);
  });
});

describe("HOME-12 reply_language reaches the turn's instructions only from the chat turn builder", () => {
  const src = readFileSync(new URL("../../src/lib/turnMachine/turnNext.ts", import.meta.url), "utf8");
  test("turnNext decides it once, beside the locale line, from the request option", () => {
    expect(src).toContain("replyLanguageLineFor(opts.replyLanguage");
    expect(src.split("replyLanguageLineFor(").length - 1).toBe(1);
  });
  const routes = readFileSync(new URL("../../src/routes/turn.ts", import.meta.url), "utf8");
  test("both turn handlers pass reply_language through", () => {
    expect(routes.split("replyLanguage: body.reply_language").length - 1).toBe(2);
  });
  test("no other model call (search, tools, Code, system tasks) reads it", () => {
    for (const f of ["nodes/model.ts", "nodes/context.ts", "messages.ts"]) expect(readFileSync(new URL(`../../src/lib/turnMachine/${f}`, import.meta.url), "utf8")).not.toContain("replyLanguage");
  });
});
