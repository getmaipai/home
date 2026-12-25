// COMPANION-PROMPT-01 (outside the switch): the Clock block (date, time, cutoff, search-first rule) is only in the prompt when the turn can use it, so a companion is not handed the hour to remark on.
import { describe, expect, test } from "bun:test";
import { CONTEXT_ITEM_MODULES, promptIntentFor } from "@/lib/turnMachine/promptModules";

const clockModule = CONTEXT_ITEM_MODULES.find((m) => m.id === "clock")!;
const wants = (utterance: string, act: string): boolean => clockModule.applies(promptIntentFor([], utterance, { age_band: "adult" }, { primary_act: act }, "spoken"));

describe("when the prompt carries the Clock block", () => {
  test("not for a greeting, a feeling, or news shared", () => {
    expect(wants("Good morning.", "greeting")).toBe(false);
    expect(wants("I'm kind of tired today.", "inform")).toBe(false);
    expect(wants("I got the job!", "inform")).toBe(false);
    expect(wants("My car broke down on the way to work.", "inform")).toBe(false);
  });
  test("not for a bare yes or bye, as before", () => {
    expect(wants("mm", "backchannel")).toBe(false);
    expect(wants("bye", "closing")).toBe(false);
  });
  test("yes for any question or request, so time, date, weather and search-first answers keep working", () => {
    expect(wants("What time is it?", "question")).toBe(true);
    expect(wants("Who won the game last night?", "question")).toBe(true);
    expect(wants("Remind me at five.", "directive")).toBe(true);
    expect(wants("I'll call you tomorrow.", "commissive")).toBe(true);
  });
  test("yes for a statement that names a date or a time", () => {
    expect(wants("My appointment is tomorrow at 3 pm.", "inform")).toBe(true);
    expect(wants("The weather turned bad this weekend.", "inform")).toBe(true);
  });
});

describe("the budget never drops the Clock when the person asks the day or the time", () => {
  const mustKeep = (u: string) => clockModule.mustKeep!(promptIntentFor([], u, { age_band: "adult" }, { primary_act: "question" }, "spoken"));
  test("asks for the day, date, time or year", () => {
    for (const u of ["What day is it?", "Can you tell me what day it is today?", "What's the date?", "What time is it?", "What year is it?", "How many days until Friday?"]) expect(mustKeep(u), u).toBe(true);
    for (const u of ["Who won the game?", "How are you?", "What is the capital of France?"]) expect(mustKeep(u), u).toBe(false);
  });
});
