import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const mainTsx = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");
const offlineHtml = readFileSync(
  new URL("../public/offline.html", import.meta.url),
  "utf8"
);

const BANNED = /\b(?:api|server|backend|request|requests|request failed|http|json|timeout|endpoint|fetch|exception|stack trace|hub)\b/i;
const reachability = readFileSync(new URL("./lib/hubReachability.ts", import.meta.url), "utf8");
const stackDown = readFileSync(new URL("./apps/settings/stack/StackDown.tsx", import.meta.url), "utf8");
const notifySource = readFileSync(new URL("./lib/notify.ts", import.meta.url), "utf8");
const musicSources = ["./shell/pages/MakeSongPage.tsx", "./shell/pages/MusicComposer.tsx", "./apps/chat/MusicCardView.tsx"].map((path) => readFileSync(new URL(path, import.meta.url), "utf8"));

/** Every i18n message in a source file: the sentence the person reads. */
const messages = (source: string): string[] => [...source.matchAll(/message: "((?:[^"\\]|\\.)*)"/g)].map((match) => match[1] ?? "");
const visibleText = (html: string): string => html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ");

describe("offline and boot copy", () => {
  test("the offline page, the boot failure and the hub-down line use no technical words", () => {
    expect(visibleText(offlineHtml)).not.toMatch(BANNED);
    const boot = mainTsx.slice(mainTsx.indexOf("function renderBootFailure"), mainTsx.indexOf("const bootStorage"));
    expect(boot.replace(/style="[^"]*"/g, "")).not.toMatch(BANNED);
    for (const line of [...messages(reachability), ...messages(stackDown), ...messages(notifySource)]) expect(line, line).not.toMatch(BANNED);
  });

  test("each problem line says what happened and what to do next", () => {
    const hubDown = messages(reachability)[0] ?? "";
    expect(hubDown).toMatch(/not answering/i);
    expect(hubDown).toMatch(/try again/i);
    expect(visibleText(offlineHtml)).toMatch(/back in a minute/i);
    expect(visibleText(offlineHtml)).toMatch(/reconnect/i);
    expect(mainTsx).toMatch(/Try closing and reopening this page/);
  });

  test("music start failures no longer tell the person to check a request", () => {
    for (const source of musicSources) expect(source).not.toMatch(/Check the request/);
  });

  test("main.tsx says restart MaiPai instead of restart the hub", () => {
    expect(mainTsx).not.toContain("restart the hub");
    expect(mainTsx).toContain("If it keeps happening, restart MaiPai.");
  });

  test("offline.html has no hub wording", () => {
    expect(offlineHtml).not.toMatch(/\bhub\b/i);
  });

  test("offline.html declares a light theme", () => {
    expect(offlineHtml).toContain("prefers-color-scheme: light");
  });
});
