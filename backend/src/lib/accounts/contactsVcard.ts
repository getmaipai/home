/** CONTACTS-CLEANUP-02a: a full vCard reader and a lossless vCard editor.
 * Pure functions, no app imports, no network. Self-contained on purpose: the
 * small legacy reader in contactsDav.ts stays untouched until callers migrate. */

export interface ContactValue {
  value: string;
  /** First TYPE param, upper-cased, e.g. "CELL", "WORK", "HOME". */
  type?: string;
}

export interface ContactCard {
  /** UID property, "" when absent. */
  uid: string;
  /** FN, falling back to "Given Family" built from N. */
  fn: string;
  /** From N (family;given;additional;prefix;suffix), "" when absent. */
  given: string;
  family: string;
  emails: ContactValue[];
  phones: ContactValue[];
  org: string;
  title: string;
  /** Each ADR value as one readable string: non-empty parts joined by ", ". */
  adrs: string[];
  /** NOTE, unescaped (\n becomes a real newline), "" when absent. */
  note: string;
  /** CATEGORIES split on unescaped commas, trimmed, empties dropped. */
  categories: string[];
  /** "group" when KIND:group or X-ADDRESSBOOKSERVER-KIND:group. */
  kind: "individual" | "group";
  /** MEMBER / X-ADDRESSBOOKSERVER-MEMBER values with a leading "urn:uuid:" removed. */
  members: string[];
}

export interface ContactPatch {
  /** Every key optional; a present key replaces that field, an absent key leaves the card alone. */
  fn?: string;
  given?: string;
  family?: string;
  emails?: ContactValue[];
  phones?: ContactValue[];
  org?: string;
  title?: string;
  note?: string;
  categories?: string[];
}

/** One unfolded property line with its name parts already split. */
interface PropLine {
  /** Lower-case group prefix without the dot ("item1"), "" when none. */
  group: string;
  /** Upper-case property name, group prefix removed. */
  name: string;
  /** Raw parameter strings, e.g. "TYPE=WORK", "ENCODING=b". */
  params: string[];
  /** Raw value, still escaped; folding already removed. */
  value: string;
}

/** Split a raw (already unfolded) line into name, params and value. Null when malformed. */
function parsePropLine(line: string): PropLine | null {
  const colon = line.indexOf(":");
  if (colon <= 0) return null;
  const value = line.slice(colon + 1);
  const parts = line.slice(0, colon).split(";");
  const head = (parts[0] ?? "").trim().toUpperCase();
  const params = parts.slice(1);
  let group = "";
  let name = head;
  const dot = head.indexOf(".");
  if (dot > 0) {
    group = head.slice(0, dot).toLowerCase();
    name = head.slice(dot + 1);
  }
  if (!name) return null;
  return { group, name, params, value };
}

/** Lines of the first BEGIN..END card in text; [] when there is no card. */
function cardLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim().toUpperCase() === "BEGIN:VCARD");
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && l.trim().toUpperCase() === "END:VCARD");
  return end < 0 ? lines.slice(start) : lines.slice(start, end + 1);
}

/** Unfold folded lines (a leading space or tab continues the previous line). */
function unfoldLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (/^[ \t]/.test(raw)) {
      const prev = out[out.length - 1];
      if (prev !== undefined) out[out.length - 1] = prev + raw.slice(1);
      continue;
    }
    out.push(raw);
  }
  return out.filter((line) => line.trim() !== "");
}

/** Unfold and parse every property line of the first card in text. */
function parseProps(text: string): PropLine[] {
  const out: PropLine[] = [];
  for (const line of unfoldLines(cardLines(text).join("\n"))) {
    const prop = parsePropLine(line);
    if (prop && prop.name !== "BEGIN" && prop.name !== "END") out.push(prop);
  }
  return out;
}

/** vCard text escaping: \n and \N mean newline; \\, \; and \, stand for themselves. */
function unescapeText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === "\\" && i + 1 < value.length) {
      const next = value[++i]!;
      if (next === "n" || next === "N") out += "\n";
      else out += next;
      continue;
    }
    out += ch;
  }
  return out;
}

/** Escape one text value: backslash, comma, semicolon, newline. */
function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;")
    .replace(/\n/g, "\\n");
}

/** Split a structured value on unescaped semicolons; part contents stay escaped. */
function splitStructured(value: string): string[] {
  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === "\\" && i + 1 < value.length) {
      cur += ch + value[++i];
      continue;
    }
    if (ch === ";") {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

/** Split a text value on unescaped commas (CATEGORIES, TYPE lists). */
function splitUnescapedCommas(value: string): string[] {
  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === "\\" && i + 1 < value.length) {
      cur += ch + value[++i];
      continue;
    }
    if (ch === ",") {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

/** First TYPE param of a property, upper-cased and de-quoted; undefined when none. */
function firstType(paramList: string[]): string | undefined {
  for (const p of paramList) {
    const eq = p.indexOf("=");
    if (eq < 0) continue;
    const key = p.slice(0, eq).trim().toUpperCase();
    if (key !== "TYPE") continue;
    const first = (splitUnescapedCommas(p.slice(eq + 1))[0] ?? "").trim().replace(/^"|"$/g, "");
    return first ? first.toUpperCase() : undefined;
  }
  return undefined;
}

/** Raw value of the first non-empty property with this name; "" when none. */
function firstValue(props: PropLine[], name: string): string {
  for (const p of props) {
    if (p.name === name && p.value.trim()) return p.value;
  }
  return "";
}

/** Parse one vCard text into a ContactCard; null when there is neither FN nor N. */
export function parseContactCard(text: string): ContactCard | null {
  const props = parseProps(text);
  const rawFn = unescapeText(firstValue(props, "FN")).trim();
  const nValue = firstValue(props, "N");
  const nParts = nValue ? splitStructured(nValue).map(unescapeText) : [];
  const family = (nParts[0] ?? "").trim();
  const given = (nParts[1] ?? "").trim();
  if (!rawFn && !nValue) return null;
  const fn = rawFn || [given, family].filter(Boolean).join(" ");

  const emails: ContactValue[] = [];
  const phones: ContactValue[] = [];
  for (const p of props) {
    if (p.name !== "EMAIL" && p.name !== "TEL") continue;
    const value = unescapeText(p.value).trim();
    if (!value) continue;
    const type = firstType(p.params);
    const entry: ContactValue = type ? { value, type } : { value };
    if (p.name === "EMAIL") emails.push(entry);
    else phones.push(entry);
  }

  const org = splitStructured(firstValue(props, "ORG"))
    .map(unescapeText)
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");

  const adrs: string[] = [];
  for (const p of props) {
    if (p.name !== "ADR") continue;
    const readable = splitStructured(p.value)
      .map(unescapeText)
      .map((part) => part.trim())
      .filter(Boolean)
      .join(", ");
    if (readable) adrs.push(readable);
  }

  const categories: string[] = [];
  for (const p of props) {
    if (p.name !== "CATEGORIES") continue;
    for (const part of splitUnescapedCommas(p.value)) {
      const word = unescapeText(part).trim();
      if (word) categories.push(word);
    }
  }

  let kind: "individual" | "group" = "individual";
  for (const p of props) {
    if (
      (p.name === "KIND" || p.name === "X-ADDRESSBOOKSERVER-KIND") &&
      p.value.trim().toLowerCase() === "group"
    ) {
      kind = "group";
    }
  }

  const members: string[] = [];
  for (const p of props) {
    if (p.name !== "MEMBER" && p.name !== "X-ADDRESSBOOKSERVER-MEMBER") continue;
    const value = unescapeText(p.value).trim();
    if (!value) continue;
    const member = value.replace(/^urn:uuid:/i, "");
    // Cards may carry both spellings; keep each member once.
    if (!members.includes(member)) members.push(member);
  }

  return {
    uid: firstValue(props, "UID").trim(),
    fn,
    given,
    family,
    emails,
    phones,
    org,
    title: unescapeText(firstValue(props, "TITLE")).trim(),
    adrs,
    note: unescapeText(firstValue(props, "NOTE")),
    categories,
    kind,
    members,
  };
}

/** Fold one output line above 75 characters: CRLF plus one space per break.
 * Continuation lines carry the leading space, so their payload stops at 74. */
function foldLine(line: string): string {
  if (line.length <= 75) return line;
  const chunks: string[] = [line.slice(0, 75)];
  let rest = line.slice(75);
  while (rest.length > 74) {
    chunks.push(rest.slice(0, 74));
    rest = rest.slice(74);
  }
  chunks.push(rest);
  return chunks.join("\r\n ");
}

/** "NAME;TYPE=X:value" for one ContactValue, escaped and folded. */
function valueLine(name: string, entry: ContactValue): string {
  const head = entry.type ? `${name};TYPE=${entry.type}:` : `${name}:`;
  return foldLine(head + escapeText(entry.value));
}

/** Build a fresh vCard 3.0 card from a uid plus the patch fields; CRLF endings. */
export function buildVcard(i: { uid: string } & ContactPatch): string {
  const lines: string[] = ["BEGIN:VCARD", "VERSION:3.0"];
  lines.push(foldLine(`UID:${i.uid}`));
  const fn = i.fn ?? [i.given ?? "", i.family ?? ""].filter(Boolean).join(" ");
  lines.push(foldLine(`FN:${escapeText(fn)}`));
  lines.push(foldLine(`N:${escapeText(i.family ?? "")};${escapeText(i.given ?? "")};;;`));
  for (const email of i.emails ?? []) lines.push(valueLine("EMAIL", email));
  for (const phone of i.phones ?? []) lines.push(valueLine("TEL", phone));
  if (i.org) lines.push(foldLine(`ORG:${escapeText(i.org)}`));
  if (i.title) lines.push(foldLine(`TITLE:${escapeText(i.title)}`));
  if (i.note) lines.push(foldLine(`NOTE:${escapeText(i.note)}`));
  if (i.categories?.length) {
    lines.push(foldLine(`CATEGORIES:${i.categories.map(escapeText).join(",")}`));
  }
  lines.push("END:VCARD");
  return lines.join("\r\n") + "\r\n";
}

/** True when the line is the END:VCARD terminator. */
function isEndLine(line: string): boolean {
  return line.trim().toUpperCase() === "END:VCARD";
}

/** True when the line starts a property (not a continuation, not BEGIN/END). */
function startsProperty(line: string): boolean {
  if (/^[ \t]/.test(line)) return false;
  const prop = parsePropLine(line);
  return prop !== null && prop.name !== "BEGIN" && prop.name !== "END";
}

/**
 * Apply a patch to an existing vCard without losing anything else.
 * Keeps every property line it does not own (PHOTO, URL, BDAY, X-anything, ADR, REV...)
 * exactly as it appears in baseText, folding included. For each patch key present it
 * removes the old lines of that property plus any X-ABLabel line whose group prefix
 * belonged to a removed line, then writes the new lines before END:VCARD.
 * An empty string or empty list removes the property and writes nothing. When only
 * given or only family is patched, the other half is kept from the current N; FN is
 * rebuilt when it is not itself in the patch but the name changed.
 * Throws Error("not a vCard") when baseText has no BEGIN:VCARD.
 */
export function applyPatch(baseText: string, patch: ContactPatch): string {
  if (!/^BEGIN:VCARD\s*$/im.test(baseText)) throw new Error("not a vCard");
  const lines = baseText.split(/\r?\n/);
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (isEndLine(lines[i]!)) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a vCard");

  // Current N parts, needed when the patch changes only given or only family.
  let curFamily = "";
  let curGiven = "";
  for (const p of parseProps(baseText)) {
    if (p.name !== "N") continue;
    const parts = splitStructured(p.value).map(unescapeText);
    curFamily = (parts[0] ?? "").trim();
    curGiven = (parts[1] ?? "").trim();
    break;
  }

  // Which properties the patch owns.
  const ownedNames = new Set<string>();
  const touchesName = patch.given !== undefined || patch.family !== undefined;
  if (patch.fn !== undefined || touchesName) ownedNames.add("FN");
  if (touchesName) ownedNames.add("N");
  if (patch.emails !== undefined) ownedNames.add("EMAIL");
  if (patch.phones !== undefined) ownedNames.add("TEL");
  if (patch.org !== undefined) ownedNames.add("ORG");
  if (patch.title !== undefined) ownedNames.add("TITLE");
  if (patch.note !== undefined) ownedNames.add("NOTE");
  if (patch.categories !== undefined) ownedNames.add("CATEGORIES");

  // Pass 1: mark whole property blocks (header plus folded continuations) for
  // removal and remember the group prefixes of every removed line.
  interface Block {
    start: number;
    end: number;
    prop: PropLine | null;
  }
  const blocks: Block[] = [];
  let current: Block | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^[ \t]/.test(line) && current) {
      current.end = i;
      continue;
    }
    if (current) blocks.push(current);
    current = { start: i, end: i, prop: startsProperty(line) ? parsePropLine(line) : null };
  }
  if (current) blocks.push(current);

  const removedGroups = new Set<string>();
  const drop = new Set<number>();
  for (const block of blocks) {
    if (block.prop && ownedNames.has(block.prop.name)) {
      for (let i = block.start; i <= block.end; i++) drop.add(i);
      if (block.prop.group) removedGroups.add(block.prop.group);
    }
  }
  // Pass 2: any X-ABLabel whose group belonged to a removed line goes too.
  for (const block of blocks) {
    const prop = block.prop;
    if (prop && prop.name === "X-ABLABEL" && prop.group && removedGroups.has(prop.group)) {
      for (let i = block.start; i <= block.end; i++) drop.add(i);
    }
  }
  const kept = lines.filter((_, i) => !drop.has(i));

  // Build the replacement lines for the patch keys that have content.
  const fresh: string[] = [];
  const newFn = patch.fn ?? [patch.given ?? curGiven, patch.family ?? curFamily].filter(Boolean).join(" ");
  if (ownedNames.has("FN") && newFn) fresh.push(foldLine(`FN:${escapeText(newFn)}`));
  if (ownedNames.has("N")) {
    const family = patch.family ?? curFamily;
    const given = patch.given ?? curGiven;
    if (family || given) {
      fresh.push(foldLine(`N:${escapeText(family)};${escapeText(given)};;;`));
    }
  }
  for (const email of patch.emails ?? []) fresh.push(valueLine("EMAIL", email));
  for (const phone of patch.phones ?? []) fresh.push(valueLine("TEL", phone));
  if (patch.org) fresh.push(foldLine(`ORG:${escapeText(patch.org)}`));
  if (patch.title) fresh.push(foldLine(`TITLE:${escapeText(patch.title)}`));
  if (patch.note) fresh.push(foldLine(`NOTE:${escapeText(patch.note)}`));
  if (patch.categories?.length) {
    fresh.push(foldLine(`CATEGORIES:${patch.categories.map(escapeText).join(",")}`));
  }

  // Write the new lines before END:VCARD.
  const out: string[] = [];
  let wroteEnd = false;
  for (const line of kept) {
    if (!wroteEnd && isEndLine(line)) {
      out.push(...fresh);
      wroteEnd = true;
    }
    out.push(line);
  }
  if (!wroteEnd) out.push(...fresh);
  return out.join("\r\n");
}

/**
 * Build a group card. Carries both spellings (Apple X-ADDRESSBOOKSERVER-* and
 * RFC 6350 KIND/MEMBER) so each client sees its preferred properties.
 * Untested against iCloud.
 */
export function buildGroupVcard(i: { uid: string; name: string; memberUids: string[] }): string {
  const lines: string[] = ["BEGIN:VCARD", "VERSION:3.0"];
  lines.push(foldLine(`UID:${i.uid}`));
  lines.push(foldLine(`FN:${escapeText(i.name)}`));
  lines.push(foldLine(`N:${escapeText(i.name)};;;;`));
  lines.push("X-ADDRESSBOOKSERVER-KIND:group");
  lines.push("KIND:group");
  for (const member of i.memberUids) {
    lines.push(foldLine(`X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:${member}`));
  }
  for (const member of i.memberUids) {
    lines.push(foldLine(`MEMBER:urn:uuid:${member}`));
  }
  lines.push("END:VCARD");
  return lines.join("\r\n") + "\r\n";
}
