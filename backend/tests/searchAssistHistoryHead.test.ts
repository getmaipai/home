import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildFeatures, scoreHead } from "@/lib/searchAssist/score";
import { parseSearchAssistManifest } from "@/lib/searchAssist/weights";
import { previousSearchAssistExchange, searchAssistPairText } from "@/lib/searchAssist/history";

const fixtureDir = new URL("../src/lib/searchAssist/__fixtures__/", import.meta.url);
const manifest = parseSearchAssistManifest(JSON.parse(readFileSync(new URL("weights-history.json", fixtureDir), "utf8")));
const vectors = JSON.parse(readFileSync(new URL("history-score-vectors.json", fixtureDir), "utf8")) as {
  rows: Array<{ id: string; alone: number[]; pair: number[] }>;
};

describe("history-aware search assist head", () => {
  test("pairs the current message with the previous user and assistant text", () => {
    const exchange = previousSearchAssistExchange([
      { role: "user", content: "What is Die Hard Dracula?" },
      { role: "assistant", content: "I have not verified the details." },
    ]);
    expect(searchAssistPairText(exchange, "omg search it")).toBe("Previous question: What is Die Hard Dracula?\nPrevious answer: I have not verified the details.\nNew question: omg search it");
  });

  test("the factual lookup follow-up clears the trained bar and chit-chat thanks does not", () => {
    const bar = manifest.thresholds.websearch!.value!;
    const factual = vectors.rows.find((row) => row.id === "history-recency-die-hard-search-01")!;
    const correction = vectors.rows.find((row) => row.id === "history-recency-die-hard-wrong-01")!;
    const chitChat = vectors.rows.find((row) => row.id === "history-no-tool-thanks")!;
    const factualScore = scoreHead(buildFeatures({ alone: factual.alone, pair: factual.pair }, manifest)!, manifest, "websearch");
    const correctionScore = scoreHead(buildFeatures({ alone: correction.alone, pair: correction.pair }, manifest)!, manifest, "websearch");
    const thanksScore = scoreHead(buildFeatures({ alone: chitChat.alone, pair: chitChat.pair }, manifest)!, manifest, "websearch");
    expect(factualScore.p).toBeGreaterThanOrEqual(bar);
    expect(factualScore.over).toBe(true);
    expect(correctionScore.p).toBeGreaterThanOrEqual(bar);
    expect(correctionScore.over).toBe(true);
    expect(thanksScore.p).toBeLessThan(bar);
    expect(thanksScore.over).toBe(false);
  });
});
