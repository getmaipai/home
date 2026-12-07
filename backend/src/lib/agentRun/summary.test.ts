// RUN-FINAL-01 unit level: summaryFromOutcomes builds the code-written reply from the turn's audit rows -
// succeeded searches by their sources' titles and sites, failed calls by tool id and fixed failure kind,
// capped at eight entry lines under one fixed lead line, titles cut at 100 characters, no url shown with a
// query string, and never a raw error text or detail.
import { describe, expect, test } from "bun:test";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { SUMMARY_LEAD_LINE, summaryFromOutcomes } from "@/lib/agentRun/summary";

const search = (title: string, site: string, url = `https://${site}/page`): ToolExecutionOutcome =>
  outcomeOf({
    callId: `c-${site}`,
    packageId: "websearch",
    status: "succeeded",
    result: { ok: true, data: { rows: [{ title, url, content: "A snippet" }] } },
  } as never);

describe("summaryFromOutcomes", () => {
  test("a succeeded search lists its sources by title and site", () => {
    const text = summaryFromOutcomes([search("Why the series ended", "example.com")]);
    expect(text).toContain("- Why the series ended (example.com)");
  });

  test("a failed call lists its tool id and fixed failure kind, never its raw error text", () => {
    const failed = outcomeOf({ callId: "c1", packageId: "websearch", status: "failed", failureKind: "unreachable", detail: "connect EHOSTDOWN 192.0.2.1" } as never);
    const text = summaryFromOutcomes([failed]);
    expect(text).toContain("- websearch: unreachable");
    expect(text).not.toContain("EHOSTDOWN");
    expect(text).not.toContain("192.0.2.1");
  });

  test("one fixed lead line says the answer could not be written and what was found, ahead of the entries", () => {
    const text = summaryFromOutcomes([search("A page", "example.com")]);
    const [first, ...rest] = text.split("\n");
    expect(first).toBe(SUMMARY_LEAD_LINE);
    expect(first).toContain("could not write");
    expect(first).toContain("found");
    expect(rest.length).toBe(1);
  });

  test("at most eight entry lines, whatever the outcomes hold", () => {
    const many: ToolExecutionOutcome[] = Array.from({ length: 5 }, (_, n) =>
      outcomeOf({
        callId: `c${n}`,
        packageId: "websearch",
        status: "succeeded",
        result: { ok: true, data: { rows: Array.from({ length: 5 }, (_, i) => ({ title: `Page ${n}.${i}`, url: `https://site${n}${i}.example/p`, content: "s" })) } },
      } as never),
    );
    const lines = summaryFromOutcomes(many).split("\n");
    expect(lines.length).toBe(9); // the lead line plus eight entries
  });

  test("titles are cut at 100 characters", () => {
    const text = summaryFromOutcomes([search("T".repeat(140), "example.com")]);
    const entry = text.split("\n")[1]!;
    expect(entry).toContain("T".repeat(100));
    expect(entry).not.toContain("T".repeat(101));
  });

  test("no urls with query strings: a source with no title shows its url with the query stripped", () => {
    const noTitle = outcomeOf({
      callId: "c1",
      packageId: "websearch",
      status: "succeeded",
      result: { ok: true, data: { rows: [{ title: "", url: "https://example.com/page?q=river%20level&lang=en", content: "s" }] } },
    } as never);
    const text = summaryFromOutcomes([noTitle]);
    expect(text).toContain("https://example.com/page");
    expect(text).not.toContain("?q=");
  });

  test("outcomes in order: searches first-in stay first, failures sit beside them", () => {
    const failed = outcomeOf({ callId: "c0", packageId: "weather", status: "failed", failureKind: "busy" } as never);
    const text = summaryFromOutcomes([failed, search("A page", "example.com")]);
    const entries = text.split("\n").slice(1);
    expect(entries[0]).toBe("- weather: busy");
    expect(entries[1]).toBe("- A page (example.com)");
  });

  test("a succeeded call with no sources contributes nothing but keeps the lead line", () => {
    const bare = outcomeOf({ callId: "c1", packageId: "weather", status: "succeeded", result: { ok: true, data: {} } } as never);
    expect(summaryFromOutcomes([bare])).toBe(SUMMARY_LEAD_LINE);
  });
});
