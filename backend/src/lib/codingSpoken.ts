// The spoken end-of-turn line is built from recorded facts only, so it never claims what did not happen.
// Spoken approval is matched exactly against fixed phrases, so unclear speech never approves.

export interface SpokenTurnFacts {
  filesChanged: number | null;
  tests: { exit: number } | null;
  waitingForApproval: boolean;
}

export function spokenTurnSummary(facts: SpokenTurnFacts): string {
  const sentences: string[] = [];
  if (facts.filesChanged === null) {
    sentences.push("I could not check which files changed.");
  } else if (facts.filesChanged === 0) {
    sentences.push("No files are changed.");
  } else if (facts.filesChanged === 1) {
    sentences.push("1 file is changed.");
  } else {
    sentences.push(`${facts.filesChanged} files are changed.`);
  }
  // No recorded run says nothing: the agent may have run tests in a way Home cannot read.
  if (facts.tests === null) {
    // silent
  } else if (facts.tests.exit === 0) {
    sentences.push("The tests passed.");
  } else if (facts.tests.exit < 0) {
    sentences.push("The tests could not be run.");
  } else {
    sentences.push("The tests failed.");
  }
  if (facts.waitingForApproval) {
    sentences.push("I am waiting for your approval.");
  }
  return sentences.join(" ");
}

/** A whole command that is a test run, so its exit code is the tests' own: no pipe, chain or second line that could hide a failure. */
export function testRunOf(command: string): boolean {
  return /^(?:(?:bun|npm|pnpm|yarn)(?: run)? test|pytest|cargo test|go test)(?: [^;&|`$<>\n]*)?$/.test(command.trim());
}

export const APPROVE_PHRASES = ["approve", "approve it", "yes approve", "yes approve it"] as const;
export const DENY_PHRASES = ["deny", "deny it", "no", "do not approve", "don't approve"] as const;

function normalizeUtterance(said: string): string {
  let text = said.toLowerCase().replace(/\u2019/g, "'").trim();
  // Remove a trailing run of periods and exclamation marks. A question mark is never removed.
  text = text.replace(/[.!]+$/, "");
  // A comma directly after a word and followed by whitespace becomes a space.
  text = text.replace(/(\w),\s+/g, "$1 ");
  // Collapse whitespace runs to one space.
  text = text.replace(/\s+/g, " ").trim();
  return text;
}

export function matchApprovalPhrase(said: string): "allow" | "deny" | null {
  const normalized = normalizeUtterance(said);
  if (normalized.length === 0) return null;
  if ((APPROVE_PHRASES as readonly string[]).includes(normalized)) return "allow";
  if ((DENY_PHRASES as readonly string[]).includes(normalized)) return "deny";
  return null;
}