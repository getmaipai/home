import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// A failed Swap or Voiceover clip is an edit; "Another take" refuses edits, so Try again goes back to the page that made it.
for (const page of ["swap", "voiceover"]) {
  test(`${page}: Try again opens the page again and never calls the another-take action`, () => {
    const json = JSON.parse(readFileSync(new URL(`../packages/video/pages/${page}.json`, import.meta.url), "utf8")) as Record<string, any>;
    const text = JSON.stringify(json);
    const tryAgain = JSON.stringify(json).match(/"error_actions":\[(.*?)\],"waiting_actions"/)?.[1] ?? "";
    expect(tryAgain).toContain("Try again");
    expect(tryAgain).not.toContain("/actions/another");
    expect(tryAgain).toContain(`/apps/video/${page}`);
    expect(text.length).toBeGreaterThan(0);
  });
}
