// REPLY-FILLER-01: the filler guard behind the prompt. Pure module tests; the spoken-path tests are in duplexReplyFiller.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { createFillerFilter, trimFiller, type FillerKind } from "@/lib/replyFiller";

/** Feed pieces the way the stream does (one sentence or clause at a time); returns what is released after each piece and at the end. */
function run(pieces: string[]): { out: string[]; kinds: FillerKind[] } {
  const kinds: FillerKind[] = [];
  const f = createFillerFilter({ onTrim: (k) => kinds.push(k) });
  const out = pieces.map((p) => f.feed(p));
  out.push(f.flush());
  return { out, kinds };
}
const said = (pieces: string[]): string => run(pieces).out.join("").trim();

describe("opening filler", () => {
  test("a praise opener before the answer is dropped", () => {
    expect(said(["Great question! ", "The sky is blue because of scattered light."])).toBe("The sky is blue because of scattered light.");
    expect(said(["That's a great point. ", "Rain is likely after noon."])).toBe("Rain is likely after noon.");
    expect(said(["I love that! ", "Tell me about the dog."])).toBe("Tell me about the dog.");
    expect(said(["Absolutely! ", "It is three o'clock."])).toBe("It is three o'clock.");
    expect(said(["Of course! ", "Here is the timer."])).toBe("Here is the timer.");
  });
  test("an opener joined to the answer is cut and the answer is capitalized", () => {
    expect(said(["Great question, the sky scatters blue light."])).toBe("The sky scatters blue light.");
    expect(said(["Of course, it is three o'clock."])).toBe("It is three o'clock.");
  });
  test("calling itself an AI or assistant is dropped, the answer kept", () => {
    expect(said(["As an AI, I do not get tired. ", "Ask me anything."])).toBe("I do not get tired. Ask me anything.");
    expect(said(["I'm just an AI assistant. ", "It is sunny."])).toBe("It is sunny.");
  });
  test("a warm reaction to the person's own news is kept", () => {
    expect(said(["That's wonderful news! ", "Congratulations on landing the job."])).toBe("That's wonderful news! Congratulations on landing the job.");
    expect(said(["That's fair. ", "What do you think about them?"])).toBe("That's fair. What do you think about them?");
  });
  test("Spanish openers go too", () => {
    expect(said(["¡Buena pregunta! ", "El cielo es azul por la luz."])).toBe("El cielo es azul por la luz.");
    expect(said(["¡Claro! ", "Son las tres."])).toBe("Son las tres.");
    expect(said(["Por supuesto, son las tres."])).toBe("Son las tres.");
  });
});

describe("closing filler after a real answer", () => {
  test("a trailing offer is removed", () => {
    expect(said(["It is three o'clock. ", "Is there anything else I can help you with?"])).toBe("It is three o'clock.");
    expect(said(["Rain after noon. ", "Let me know if you want the forecast for tomorrow."])).toBe("Rain after noon.");
    expect(said(["It is sunny. ", "Would you like me to check the weekend too?"])).toBe("It is sunny.");
    expect(said(["Two hundred. ", "How does that sound?"])).toBe("Two hundred.");
    expect(said(["Owls hunt at night. ", "Want to hear more?"])).toBe("Owls hunt at night.");
  });
  test("stacked closers are all removed", () => {
    expect(said(["Rain after noon. ", "I hope that helps! ", "Let me know if you need anything else."])).toBe("Rain after noon.");
  });
  test("a closer that is followed by more answer is kept (it was not the end)", () => {
    expect(said(["Let me know if it is too loud. ", "Now, the second step is to wait."])).toBe("Let me know if it is too loud. Now, the second step is to wait.");
  });
  test("Spanish offers go too", () => {
    expect(said(["Son las tres. ", "¿Hay algo más en lo que pueda ayudarte?"])).toBe("Son las tres.");
    expect(said(["Lluvia por la tarde. ", "Avísame si quieres el pronóstico de mañana."])).toBe("Lluvia por la tarde.");
    expect(said(["Hace sol. ", "¿Te gustaría que revise el fin de semana?"])).toBe("Hace sol.");
  });
  test("a real question back is kept", () => {
    expect(said(["That sounds tiring. ", "What happened at work?"])).toBe("That sounds tiring. What happened at work?");
    expect(said(["What color do you like best?"])).toBe("What color do you like best?");
  });
});

describe("stacked reassurance", () => {
  test("only the first reassurance is kept", () => {
    expect(said(["That sounds hard. ", "I'm here for you. ", "Don't worry, you've got this."])).toBe("That sounds hard. I'm here for you.");
  });
  test("one reassurance alone is kept", () => {
    expect(said(["I'm just here with you."])).toBe("I'm just here with you.");
  });
});

describe("never empty, never reordered", () => {
  test("a reply that is only filler is kept whole", () => {
    expect(said(["Great question! ", "Let me know if you want more."])).toBe("Great question! Let me know if you want more.");
    expect(said(["Absolutely!"])).toBe("Absolutely!");
    expect(said(["Is there anything else?"])).toBe("Is there anything else?");
    expect(run(["Of course! "]).kinds).toEqual([]);
  });
  test("a reply with no filler passes through byte for byte, as it arrives", () => {
    const r = run(["The time ", "is three o'clock. ", "Enjoy your tea."]);
    expect(r.out.join("")).toBe("The time is three o'clock. Enjoy your tea.");
    expect(r.out[0]).toBe("The time "); // the first words are not held
    expect(r.kinds).toEqual([]);
  });
  test("ordinary greetings release immediately while adjective filler prefixes stay held", () => {
    const greeting = createFillerFilter({});
    expect(greeting.feed("Good morning, ")).toBe("Good morning, ");
    const nice = createFillerFilter({});
    expect(nice.feed("Nice to meet you, ")).toBe("Nice to meet you, ");
    const possible = createFillerFilter({});
    expect(possible.feed("Good ")).toBe("");
    expect(said(["Great question! ", "Here is the answer."])).toBe("Here is the answer.");
    expect(said(["Good question, ", "the sky is blue."])).toBe("The sky is blue.");
  });
  test("a sentence that cannot be filler is released at once; a possible one is held for one sentence only", () => {
    const f = createFillerFilter({});
    expect(f.feed("The sky ")).toBe("The sky ");
    expect(f.feed("is blue. ")).toBe("is blue. ");
    expect(f.feed("Great ")).toBe(""); // might be an opener
    expect(f.feed("weather today. ")).toBe("Great weather today. "); // it was not: released with its sentence
  });
  test("what is released is the original order", () => {
    expect(said(["First. ", "Second. ", "Third."])).toBe("First. Second. Third.");
  });
  test("trimFiller on a whole text gives the same answer as streaming it", () => {
    expect(trimFiller("Great question! The sky is blue. Let me know if you want more.").text).toBe("The sky is blue.");
  });
});

describe("one counted kind per trim, never the words", () => {
  test("kinds are opener, ai_self, closer, reassurance", () => {
    expect(run(["Great question! ", "Rain. ", "Let me know if you want more."]).kinds).toEqual(["opener", "closer"]);
    expect(run(["As an AI, I rest. ", "Fine."]).kinds).toEqual(["ai_self"]);
    expect(run(["Hard day. ", "I'm here for you. ", "You've got this."]).kinds).toEqual(["reassurance"]);
  });
});

describe("real replies from the robot-path bench stay as they are", () => {
  const real = [
    "Good morning.", "Morning.", "That's rough.", "It's fine.", "That's awesome!", "That's nice.", "Sounds like you could use some rest.",
    "I'm just here with you.", "That's wonderful news! Congratulations on landing the job.", "That is fair. What do you think about them?",
    "That's fair — maybe red isn't for everyone. What color do you prefer?", "Just hanging out here with you. What's on your mind?",
    "I don't know where you are yet, so I can't say.", "I like tomato soup best, but pizza's pretty good too.", "I can't see your keys right now.",
    "Two hundred times fifteen is three thousand.", "That's a solid effort.",
  ];
  test("none of them is changed", () => {
    for (const line of real) expect(trimFiller(line).text).toBe(line);
  });
});

describe("20 distinct replies per companion from the 2026-12-25 robot-path bench (tests/fixtures/replyFillerRobotBench.json)", () => {
  const sample = JSON.parse(readFileSync(new URL("../../tests/fixtures/replyFillerRobotBench.json", import.meta.url), "utf8")) as Record<string, string[]>;
  for (const [companion, lines] of Object.entries(sample)) {
    test(`${companion}: the bench's own replies (0 of 1080 saved replies held filler) are not changed`, () => {
      expect(lines.length).toBe(20);
      for (const line of lines) expect(trimFiller(line).text).toBe(line);
    });
  }
});
