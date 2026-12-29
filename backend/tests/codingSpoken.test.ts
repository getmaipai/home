// The spoken end-of-turn line of a coding session is built by code from the recorded facts, and spoken approval is a fixed
// set of phrases matched exactly: anything else answers nothing.
import { describe, expect, test } from "bun:test";
import { APPROVE_PHRASES, DENY_PHRASES, matchApprovalPhrase, spokenTurnSummary, testRunOf, type SpokenTurnFacts } from "@/lib/codingSpoken";

const facts = (over: Partial<SpokenTurnFacts> = {}): SpokenTurnFacts => ({ filesChanged: 0, tests: null, waitingForApproval: false, ...over });

describe("spokenTurnSummary", () => {
  test("says exactly the recorded files, tests and approval state", () => {
    expect(spokenTurnSummary(facts())).toBe("No files are changed.");
    expect(spokenTurnSummary(facts({ filesChanged: 1, tests: { exit: 0 } }))).toBe("1 file is changed. The tests passed.");
    expect(spokenTurnSummary(facts({ filesChanged: 3, tests: { exit: 1 } }))).toBe("3 files are changed. The tests failed.");
  });
  test("a test run that could not finish is neither passed nor failed", () => {
    expect(spokenTurnSummary(facts({ filesChanged: 2, tests: { exit: -1 } }))).toBe("2 files are changed. The tests could not be run.");
  });
  test("an unknown file count is said to be unknown, never zero", () => {
    expect(spokenTurnSummary(facts({ filesChanged: null }))).toBe("I could not check which files changed.");
  });
  test("waiting for approval is said last, and only when it is true", () => {
    expect(spokenTurnSummary(facts({ filesChanged: 1, waitingForApproval: true }))).toBe("1 file is changed. I am waiting for your approval.");
    expect(spokenTurnSummary(facts({ filesChanged: 1 }))).not.toContain("approval");
  });
});

describe("testRunOf", () => {
  test("a plain test command counts; anything whose exit could hide a failure does not", () => {
    for (const c of ["bun test", "bun test notes", "npm run test", "pytest -q", "cargo test", "go test ./..."]) expect(testRunOf(c)).toBe(true);
    for (const c of ["bun test | tail", "bun test; echo ok", "bun test || true", "echo bun test", "git status", "bun testing", "bun test\nls"]) expect(testRunOf(c)).toBe(false);
  });
});

describe("matchApprovalPhrase", () => {
  test("the fixed sets are these and nothing else", () => {
    expect([...APPROVE_PHRASES]).toEqual(["approve", "approve it", "yes approve", "yes approve it"]);
    expect([...DENY_PHRASES]).toEqual(["deny", "deny it", "no", "do not approve", "don't approve"]);
  });
  test("case, outer space, commas, a closing period or exclamation mark and a curly apostrophe do not matter", () => {
    for (const said of ["approve", "Approve.", "  APPROVE IT!  ", "Yes, approve.", "yes,  approve it"]) expect(matchApprovalPhrase(said)).toBe("allow");
    for (const said of ["Deny.", "No", "Do not approve.", "Don\u2019t approve", "DENY IT"]) expect(matchApprovalPhrase(said)).toBe("deny");
  });
  test("anything unclear answers nothing", () => {
    for (const said of ["", "   ", "yes", "ok", "sure", "go ahead", "allow", "approve?", "approve that", "approve it later", "please approve",
      "I approve of the plan", "don't", "not approve", "approve deny", "approve. deny.", "approved", "no, approve it", "approve, no", "a,pprove", "approve...?", "\"approve\""]) {
      expect({ said, answer: matchApprovalPhrase(said) }).toEqual({ said, answer: null });
    }
  });
});
