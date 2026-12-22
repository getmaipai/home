// CODE-13 (pure parts): the rules an unattended coding run follows. Each cycle is edit then test. A run stops as BLOCKED after
// three failed cycles in a row, commits once per successful step on its own branch, and never pushes.

export type NextAction = { kind: "continue" } | { kind: "blocked"; failedCycles: number; reason: string };

const MAX_BRANCH_LENGTH = 50;
const BRANCH_PREFIX = "code/unattended-";

/** Count the trailing run of failed cycles. Three or more stops the run. */
export function nextAction(cycles: { passed: boolean }[]): NextAction {
  let failedCycles = 0;
  for (let i = cycles.length - 1; i >= 0; i--) {
    if (cycles[i]?.passed) break;
    failedCycles++;
  }
  if (failedCycles >= 3) {
    return {
      kind: "blocked",
      failedCycles,
      reason: `Stopped after ${failedCycles} failed cycles in a row. Nothing was pushed.`,
    };
  }
  return { kind: "continue" };
}

/** Slugify a task title: lowercase, non-alphanumerics collapsed to single dashes, trimmed. */
function slugify(task: string): string {
  return task
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Branch name "code/unattended-<slug>-<id>", at most 50 characters. The slug shrinks, never the id. */
export function branchNameFor(task: string, id: string): string {
  const slug = slugify(task);
  if (!slug) return `${BRANCH_PREFIX}${id}`;
  const suffix = `-${id}`;
  const budget = MAX_BRANCH_LENGTH - BRANCH_PREFIX.length - suffix.length;
  const cutSlug = budget > 0 ? slug.slice(0, budget).replace(/-+$/g, "") : "";
  return cutSlug ? `${BRANCH_PREFIX}${cutSlug}${suffix}` : `${BRANCH_PREFIX}${suffix.replace(/^-/, "")}`;
}

/** One commit message per step: "step N: summary", one line, summary cut to 72 characters. */
export function commitMessageFor(step: number, summary: string): string {
  const oneLine = summary.replace(/\s+/g, " ").trim();
  return `step ${step}: ${oneLine.slice(0, 72)}`;
}

const SHELLS = new Set(["sh", "bash", "zsh"]);

/** True when argv is a git push in any spelling: direct git forms or sh/bash/zsh -c/-lc command strings. */
export function isPushCommand(argv: string[]): boolean {
  if (argv.length === 0) return false;
  const program = (argv[0] ?? "").split("/").pop() ?? "";
  if (program === "git") {
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i] ?? "";
      if (arg.startsWith("-")) {
        // Skip option values for -C <path> and -c <k=v>, plus other leading options.
        if ((arg === "-C" || arg === "-c") && i + 1 < argv.length) i++;
        continue;
      }
      return arg === "push";
    }
    return false;
  }
  if (SHELLS.has(program)) {
    let command: string | undefined;
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if ((arg === "-c" || arg === "-lc") && i + 1 < argv.length) {
        command = argv[i + 1];
        i++;
      }
    }
    if (command !== undefined) {
      return /\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*push\b/.test(command);
    }
  }
  return false;
}