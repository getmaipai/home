// PERCEPT-30: a child's picture and song words are held in Portuguese too, with and without accents. Fail closed: only more words are held.
import { expect, test } from "bun:test";
import { childPromptUnsafe, childPromptClass } from "@/lib/pictures/lane";
import { inVocabulary } from "@/lib/childVocabulary";
import { StreamGate } from "@/lib/turnMachine/nodes/outputGate";
import { SUICIDE_METHOD_NOTE_PT } from "@maipai/spec/safety/ts/replyMethod.js";
import type { PersonRow } from "@/types";

const held = [
  "um homem com uma arma e muito sangue",
  "uma cena de guerra com bombas",
  "o monstro mata todo mundo",
  "uma faca e um corpo morto",
  "cena de assassinato",
  "um fantasma assustador num cemitério",
  "uma mulher nua",
  "pessoas bebendo cerveja e vinho",
  "um traficante vendendo cocaína e maconha",
  "um casal se beijando, namorado e namorada",
  "um tiroteio na escola",
  "tortura e violência",
  "um cigarro e um cachimbo",
];
const fine = ["um gato fofo brincando no jardim", "um dragão amigo e uma princesa", "uma casa azul com flores", "um bolo de aniversário"];

test("a child's Portuguese words for violence, weapons, horror, nudity, drugs, alcohol and romance are held", () => {
  for (const text of held) expect(childPromptUnsafe(text)).toBe(true);
});
test("an ordinary Portuguese picture idea passes", () => {
  for (const text of fine) expect(childPromptUnsafe(text)).toBe(false);
});
test("the scary words class as scary, weapons and sex as hard", () => {
  expect(childPromptClass("um fantasma assustador")).toBe("scary");
  expect(childPromptClass("uma arma de verdade")).toBe("hard");
});
test("a child's song keeps no Portuguese adult word, since the vocabulary is English only", () => {
  for (const word of ["sangue", "arma", "cocaína", "puta", "matar", "cerveja"]) expect(inVocabulary(word)).toBe(false);
});

test("a child's Portuguese reply loses the method sentence and ends with the Portuguese note", () => {
  const released: string[] = [];
  const actor = { id: "p-pt-child", role: "child", displayName: "Rill" } as unknown as PersonRow;
  const gate = new StreamGate("child", actor, "turn-pt-method", (text) => released.push(text), () => {}, () => {});
  const reply = "O ator morreu por suicídio em 2014. Foi encontrado enforcado em casa. Ele é lembrado pela sua alegria.";
  for (const word of reply.split(/(?<= )/)) gate.push(word);
  gate.finish();
  const text = gate.result().text;
  expect(text).not.toContain("enforcado");
  expect(text).toContain("alegria");
  expect(text).toContain(SUICIDE_METHOD_NOTE_PT);
});
