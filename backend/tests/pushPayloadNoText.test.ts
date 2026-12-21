import { expect, test } from "bun:test";
import { closedBrowserPayload } from "@/lib/closedBrowserPayload";

test("a closed-browser push never carries the message", () => {
  const payload = closedBrowserPayload({ id: "note-1", title: "Sage: take your medicine", body: "The blue one at 9", url: "/activity" });
  expect(payload).toEqual({ id: "note-1", title: "MaiPai Home", body: "Something is waiting for you.", url: "/activity" });
  expect(JSON.stringify(payload)).not.toContain("medicine");
  expect(JSON.stringify(payload)).not.toContain("blue one");
});

test("a link that leaves the app is replaced", () => {
  for (const url of ["https://example.com/x", "//example.com/x", "javascript:alert(1)", "/\\example.com", "/\t/example.com", "/chat?q=secret words", ""]) {
    expect(closedBrowserPayload({ id: "n", title: "t", body: "b", url }).url).toBe("/activity");
  }
});
