// MEM-06: "you told me" with nothing behind it is softened by code; a backed claim passes untouched.
import { expect, test } from "bun:test";
import { guardMemoryClaims, memoryClaimBacking } from "@/lib/turnMachine/memoryClaim";
import type { ContextItem } from "@/lib/turnMachine/contract";

const item = (id: string, text: string, source: ContextItem["source"]): ContextItem => ({ id, text, source, subjects: [], disclosure: "child_ok" });
const run = (text: string, context: ContextItem[] = [], utterance = "What should I cook tonight?") =>
  guardMemoryClaims(text, memoryClaimBacking(context, utterance), utterance);

test("an unbacked 'you told me' is softened and counted, the rest stays", () => {
  const out = run("You told me you hate mushrooms. Here is a pasta without them.");
  expect(out.text).toBe("I may be misremembering: you told me you hate mushrooms. Here is a pasta without them.");
  expect(out.softened).toBe(1);
});

test("other attribution phrases are checked too", () => {
  for (const reply of ["As you mentioned, you hate mushrooms.", "Last time you said you hate mushrooms.", "I remember you saying you hate mushrooms.", "Earlier you told me that you hate mushrooms."]) {
    const out = run(reply);
    expect(out.softened, reply).toBe(1);
    expect(out.text, reply).toStartWith("I may be misremembering: ");
  }
});

test("a claim about another person's words is softened the same way", () => {
  expect(run("Sage told me she hates mushrooms.").softened).toBe(1);
});

test("a recalled memory that reached the prompt backs the claim", () => {
  const out = run("You told me you hate mushrooms.", [item("memory:1", "Hates mushrooms", "memory")]);
  expect(out.text).toBe("You told me you hate mushrooms.");
  expect(out.softened).toBe(0);
});

test("an earlier user turn backs the claim, an assistant turn does not", () => {
  const user = item("window-user-3", "I really can't stand mushrooms", "window");
  const assistant = item("window-assistant-4", "You hate mushrooms", "window");
  expect(run("You told me you hate mushrooms.", [user]).softened).toBe(0);
  expect(run("You told me you hate mushrooms.", [assistant]).softened).toBe(1);
});

test("loose overlap on content words is enough", () => {
  const out = run("You said you were planning a trip to Lisbon in May.", [item("window-user-1", "We might do Lisbon this spring", "window")]);
  expect(out.softened).toBe(0);
});

test("a question, a quote, and pasted text are left alone", () => {
  expect(run("Did you tell me you hate mushrooms?").softened).toBe(0);
  expect(run('The note says "you told me you hate mushrooms" so I kept that.').softened).toBe(0);
  const pasted = 'Here is the email: "You told me you hate mushrooms" Can you summarize?';
  expect(run("The email says you told me you hate mushrooms.", [], pasted).softened).toBe(0);
});

test("a source attribution that is not the person is untouched", () => {
  expect(run("According to the article, mushrooms are in season.").softened).toBe(0);
  expect(run("The page said mushrooms are cheap this week.").softened).toBe(0);
});

test("a reply with no attribution, or no checkable content, is untouched", () => {
  expect(run("Try a mushroom risotto tonight.").text).toBe("Try a mushroom risotto tonight.");
  expect(run("As you said.").softened).toBe(0);
});

test("the same reply is treated alike for any listener band (no band input)", () => {
  expect(guardMemoryClaims.length).toBe(3);
});
