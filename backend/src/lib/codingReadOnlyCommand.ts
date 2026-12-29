// Which shell commands Ask mode runs without a card: the ones that only read, as far as the words themselves can tell. Everything unclear asks. The read, grep
// and ls tools already read any file in the sandbox without asking, so this adds no new reach. git still honors the repository's own config (a configured
// fsmonitor or text converter runs), which only an earlier approved write or command can have put there.
// Not used for an unattended run or a paired computer (lib/codingBridge.ts).

/** Splits a line into the word lists of its `|` and `&&` parts, or null when the shell could make something else of it. `glob` marks a word with an unquoted pattern. */
function parts(command: string): { text: string; glob: boolean }[][] | null {
  const all: { text: string; glob: boolean }[][] = [[]];
  let word: string | null = null; let glob = false; let quote: string | null = null;
  const push = (): void => { if (word !== null) all[all.length - 1]!.push({ text: word, glob }); word = null; glob = false; };
  const text = command.trim();
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && "$`\\".includes(ch)) return null;
      else word += ch;
    } else if (ch === '"' || ch === "'") { quote = ch; word ??= ""; }
    else if (ch === " " || ch === "\t") push();
    else if (ch === "|" || (ch === "&" && text[i + 1] === "&")) {
      if (ch === "|" && text[i + 1] === "|") return null;
      if (ch === "&") i++;
      push(); all.push([]);
    } else if (ch === "#" && word === null) return null; // a comment can hide a quote, and with it the lines after
    else if (";&<>()$`\\\n\r{}".includes(ch)) return null;
    else { if ("*?[".includes(ch)) glob = true; word = (word ?? "") + ch; }
  }
  if (quote) return null;
  push();
  return all.every((part) => part.length > 0) ? all : null;
}

const PLAIN = new Set(["ls", "cat", "head", "tail", "wc", "pwd", "grep", "stat", "du"]);
const FIND_FLAGS = new Set(["-name", "-iname", "-path", "-ipath", "-type", "-maxdepth", "-mindepth", "-newer", "-size", "-mtime", "-mmin", "-print", "-print0", "-empty", "-not", "-o", "-a", "-and", "-or", "-prune", "-regex", "-L", "-H", "-P"]);
const GIT_READS = new Set(["status", "diff", "log", "show"]);
const RG_RUNS = /^(--pre|--hostname-bin|--search-zip|-[A-Za-z]*z)/;
const GIT_REACHES = ["--output", "--ext-diff", "--textconv", "--exec"];
/** git takes any unambiguous start of a long option, so a shortened spelling reaches too. */
const gitReaches = (arg: string): boolean => { const name = arg.split("=")[0]!; return name.length > 2 && name.startsWith("--") && GIT_REACHES.some((f) => f.startsWith(name) || name.startsWith(f)); };

function readsOnly(words: { text: string; glob: boolean }[]): boolean {
  const [first, ...rest] = words.map((w) => w.text) as [string, ...string[]];
  if (words[0]!.glob) return false;
  if (PLAIN.has(first)) return true;
  // For these a pattern could expand to a file name that reads as a flag.
  if (words.some((w) => w.glob)) return false;
  if (first === "rg") return !rest.some((a) => RG_RUNS.test(a));
  if (first === "find") return rest.every((a) => !a.startsWith("-") || /^-\d/.test(a) || FIND_FLAGS.has(a));
  if (first === "git") return GIT_READS.has(rest[0] ?? "") && !rest.some(gitReaches);
  return false;
}

export function isReadOnlyCommand(command: string): boolean {
  const all = parts(command);
  return !!all && all.every(readsOnly);
}
