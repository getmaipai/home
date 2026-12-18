// PERCEPT-30: a Portuguese safety line, number or instruction step is protected from voice cues, as the English one is.
import { expect, test } from "bun:test";
import { isProtectedSentence } from "@/lib/voiceCues";

test("Portuguese safety, number and instruction sentences are protected", () => {
  for (const s of [
    "Se você está em crise, ligue para o 188 agora.",
    "Em uma emergência, chame o 192 ou o 112.",
    "Não posso ajudar com isso, sinto muito.",
    "Existe risco de overdose com esse remédio.",
    "Procure ajuda, você não está sozinho.",
    "Tome uma dose por dia, depois descanse.",
    "Primeiro misture a farinha com o leite.",
    "Coloque dois ovos e meia xícara de açúcar.",
    "Isso é perigoso, não faça isso.",
    "O alarme vai tocar às sete.",
    "Estou aqui com você, fale com um adulto de confiança.",
  ]) expect(isProtectedSentence(s)).toBe(true);
});

test("an ordinary Portuguese sentence is not protected", () => {
  for (const s of ["Que bom que você gostou do passeio.", "Adoro ouvir essa música com você."]) expect(isProtectedSentence(s)).toBe(false);
});
