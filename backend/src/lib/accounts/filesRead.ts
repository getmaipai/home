// FILES-READ-01 part A: the file reader on top of one FileSession. Search lists
// visible rows with short ids f1..f10; read returns capped, redacted, fenced
// text through the same contained extractor mail attachments use, never a
// second parser. Excluded rows are dropped before ids are handed out, so a
// hidden file has no id at all. Errors crossing out are FileError kinds only:
// never file content, a path or server text.
import { extractAttachmentText, MAIL_ATTACH_MAX_BYTES, type ExtractRunner } from "./mailAttachExtract";
import { createInboundRedactor, type InboundRedactor } from "./redact";
import type { RunTaint } from "./taint";
import { FileError, type FileRow, type FileSearch, type FileSession } from "./fileSession";
import { isExcluded, type FileExclusions } from "./fileExclusions";

/** File rows and file text carry both taint bits: untrusted other-source data that is the person's own. */
export const FILE_TAINT: RunTaint = { untrusted: true, private: true };

const SEARCH_ROWS_MAX = 10;
const CELL_MAX = 200;

/** One result field: whitespace flattened, through the redactor, then cut short. */
function cell(redactor: InboundRedactor, value: string): string {
  return redactor.redact(value.replace(/\s+/g, " ").trim()).slice(0, CELL_MAX);
}

/** What this reader hides for a row: an exclusion, and nothing else. Every row the session
 * returns is listed unless an exclusion hides it; a type the extractor cannot read fails at
 * read time with FileError("unsupported"). A null path is judged by isExcluded too, so an
 * unresolvable folder is excluded whenever any folder rule exists (fail closed). */
function hidden(row: FileRow, exclusions: FileExclusions): boolean {
  return isExcluded(row, exclusions);
}

/** Redact line by line: the sign-in-code detector's cue window must not reach across lines. */
function redactText(redactor: InboundRedactor, text: string): string {
  return text.split("\n").map((line) => redactor.redact(line)).join("\n");
}

export function createFileReader(session: FileSession, opts: {
  exclusions: FileExclusions;
  extractDeps?: { run?: ExtractRunner };
  redactor?: InboundRedactor;
}) {
  // One redactor per reader, so link ids and the wrap nonce stay stable across calls.
  const redactor = opts.redactor ?? createInboundRedactor();
  // Short id -> real row for the last search; replaced whole by each search.
  let rows = new Map<string, FileRow>();

  async function search(q: FileSearch): Promise<{ rows: { id: string; name: string; path: string | null; type: string; modified: string; size: number }[]; hidden: number; taint: RunTaint }> {
    const found = await guard(() => session.search(q));
    const visible = found.filter((row) => !hidden(row, opts.exclusions)).slice(0, SEARCH_ROWS_MAX);
    rows = new Map<string, FileRow>();
    const out = visible.map((row, index) => {
      const id = `f${index + 1}`;
      rows.set(id, row);
      return {
        id,
        name: cell(redactor, row.name),
        path: row.path === null ? null : cell(redactor, row.path),
        type: row.type,
        modified: row.modified,
        size: row.size,
      };
    });
    return { rows: out, hidden: found.length - visible.length, taint: FILE_TAINT };
  }

  async function read(shortId: string): Promise<{ text: string; truncated: boolean; name: string; taint: RunTaint }> {
    const real = rows.get(shortId);
    // An id this reader never handed out (hidden or guessed) never reaches the session.
    if (real === undefined) throw new FileError("failed");
    const raw = await guard(() => session.read(real.id, { maxBytes: MAIL_ATTACH_MAX_BYTES + 1 }));
    const extracted = await extractAttachmentText({ bytes: raw.bytes, type: raw.type, name: raw.name }, opts.extractDeps);
    if (!extracted.ok) {
      if (extracted.reason === "too_large") throw new FileError("too_large");
      if (extracted.reason === "unsupported") throw new FileError("unsupported");
      throw new FileError("failed");
    }
    const text = redactor.wrap("File from the person's storage", redactText(redactor, extracted.text));
    return { text, truncated: extracted.truncated, name: real.name, taint: FILE_TAINT };
  }

  async function close(): Promise<void> {
    await guard(() => session.close());
  }

  return { search, read, close };
}

/** Run a session call; a FileError passes through and anything else becomes failed. Never keeps foreign text. */
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof FileError) throw err;
    throw new FileError("failed");
  }
}
