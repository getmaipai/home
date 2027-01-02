// A page an agent wrote, rebuilt so it can only be looked at (docs/design/code-file-preview-2027-01-02.md). parse5 reads the page the way a browser does, and a
// new page is written from what is on the lists below: nothing of the source's own markup is copied, so a part that is not listed cannot get through.
// It runs in a worker (codingStillPageWorker.ts), so this file must not import the database.
import { defaultTreeAdapter, html, parse, type DefaultTreeAdapterTypes } from "parse5";
import { credentialRanges, redactCredentials, REDACTED } from "@/lib/codingRedact";

export const STILL_POLICY = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><style>:root{color-scheme:light;background:Canvas;color:CanvasText}</style>`;
/** More elements than this is a page built to stall the reader, not to be read. */
const ELEMENT_CAP = 100_000;

const words = (list: string) => new Set(list.split(" "));
const INLINE = words("a abbr b bdi bdo cite code data del dfn em i ins kbd mark q rp rt ruby s samp small span strong sub sup time u var wbr font img");
const BLOCKS = words("html body address article aside blockquote br caption center col colgroup dd details div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre search section summary table tbody td tfoot th thead tr ul");
const EMPTY = words("br col hr img wbr");
/** Left out with everything inside. Any other tag that is not listed is left out too, but the words inside it stay. */
const DROPPED = words("applet audio base canvas datalist embed frame frameset iframe input link meta noembed noframes noscript object param plaintext portal script select source template textarea title track video xmp");
const ATTRIBUTES = words("align alt bgcolor border cellpadding cellspacing class color colspan datetime dir face headers height hidden id lang open reversed role rowspan scope size span start style title type valign value width");
const attributeListed = (tag: string, name: string) => ATTRIBUTES.has(name) || /^(?:aria|data)-[a-z0-9_-]+$/.test(name) || (tag === "img" && name === "src") || (tag === "style" && name === "media");

const PICTURE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)[;,]/i;
const CSS_DATA = /^\s*["']?data:(?:image\/(?:png|jpe?g|gif|webp|avif|bmp)|font\/[\w-]+|application\/(?:x-)?font[\w-]*)[;,]/i;
const cssUnescaped = (css: string) => css.replace(/\\(?:([0-9a-f]{1,6})\s?|([^\n]))/gi, (_, hex: string | undefined, char: string | undefined) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : char!));

/** Styles with nothing to fetch: only pictures and fonts written inside the file stay. A sheet that hides an address behind escapes is dropped whole. */
export function stillCss(source: string): string {
  const css = source
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ")
    .replace(/@import(?:"[^"]*"|'[^']*'|url\([^)]*\)|[^;"'{}])*;?/gi, " ")
    .replace(/url\((?:\s*"[^"]*"\s*\)|\s*'[^']*'\s*\)|[^)]*\)?)/gi, (whole) => (CSS_DATA.test(whole.slice(4)) ? whole : "url(data:,)"))
    .replace(/(?:-webkit-)?image-set\(|(?<![\w-])(?:src|image)\(/gi, "blocked(")
    .replace(/<(?=[a-z/!?])/gi, "\\3c "); // no tag is ever spelled out inside a style
  const read = cssUnescaped(css);
  const fetches = /@import|image-set\(|(?<![\w-])(?:src|image)\(/i.test(read) || [...read.matchAll(/url\(/gi)].some((m) => {
    const rest = read.slice(m.index + 4, m.index + 80);
    return !rest.startsWith("data:,)") && !CSS_DATA.test(rest);
  });
  return fetches ? "" : css;
}

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/\u00a0/g, "&nbsp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

type Piece = { kind: "markup" | "text" | "break"; text: string };

function openTag(tag: string, attrs: readonly { name: string; value: string }[]): string {
  let out = `<${tag}`;
  for (const { name, value } of attrs) {
    if (!attributeListed(tag, name)) continue;
    if (name === "src") { if (PICTURE.test(value)) out += ` src="${escaped(value)}"`; continue; }
    const kept = redactCredentials(name === "style" ? stillCss(value) : value).text;
    out += ` ${name}="${escaped(kept)}"`;
  }
  return `${out}>`;
}

const countedTree = () => {
  let made = 0;
  return { ...defaultTreeAdapter, createElement: (...args: Parameters<typeof defaultTreeAdapter.createElement>) => {
    if (++made > ELEMENT_CAP) throw new Error("too many elements");
    return defaultTreeAdapter.createElement(...args);
  } };
};
// As the frame reads it: scripts are off there, so <noscript> is ordinary markup.
const read = (page: string) => parse(page, { scriptingEnabled: false, treeAdapter: countedTree() });

/** The listed parts of the page, in order. A loop, not recursion: a page can nest deeper than the stack. */
function pieces(page: string): Piece[] {
  const out: Piece[] = [];
  const todo: (DefaultTreeAdapterTypes.ChildNode | Piece)[] = [...read(page).childNodes].reverse();
  const inside = (node: DefaultTreeAdapterTypes.Element) => { for (let at = node.childNodes.length - 1; at >= 0; at--) todo.push(node.childNodes[at]!); };
  for (let node = todo.pop(); node; node = todo.pop()) {
    if ("kind" in node) { out.push(node); continue; }
    if (node.nodeName === "#text") { out.push({ kind: "text", text: (node as DefaultTreeAdapterTypes.TextNode).value }); continue; }
    if (!("tagName" in node) || node.namespaceURI !== html.NS.HTML || DROPPED.has(node.tagName)) continue;
    const tag = node.tagName;
    if (tag === "style") {
      const css = redactCredentials(stillCss(node.childNodes.map((child) => ("value" in child ? child.value : "")).join(""))).text;
      out.push({ kind: "markup", text: `${openTag(tag, node.attrs)}${css}</style>` });
      continue;
    }
    const block = !INLINE.has(tag);
    if (block) out.push({ kind: "break", text: "" });
    if (!INLINE.has(tag) && !BLOCKS.has(tag)) { todo.push({ kind: "break", text: "" }); inside(node); continue; }
    out.push({ kind: "markup", text: openTag(tag, node.attrs) });
    if (EMPTY.has(tag)) continue;
    todo.push({ kind: block ? "break" : "markup", text: `</${tag}>` });
    inside(node);
  }
  return out;
}

/** Removes a credential that is whole only once the tags are gone ("mai<b>pai_..."). `between` is what a block's edge counts as. */
function redactAcross(list: Piece[], between: string): void {
  const read = (piece: Piece) => (piece.kind === "text" ? piece.text : piece.kind === "break" ? between : "");
  const ranges = credentialRanges(list.map(read).join(""));
  let at = 0; let next = 0;
  for (const piece of list) {
    const from = at; const length = read(piece).length; at += length;
    if (piece.kind !== "text") continue;
    while (next < ranges.length && ranges[next]!.end <= from) next++;
    let text = ""; let done = from;
    for (let r = next; r < ranges.length && ranges[r]!.start < at; r++) {
      const { start, end } = ranges[r]!;
      if (start >= from) text += piece.text.slice(done - from, start - from) + REDACTED;
      done = Math.min(end, at);
    }
    piece.text = text + piece.text.slice(done - from);
  }
}

/** Reads the finished page again, as a browser would, and says whether anything in it is off the lists. */
export function offTheLists(page: string): string | null {
  const todo: DefaultTreeAdapterTypes.Node[] = [read(page)];
  let metas = 0;
  for (let node = todo.pop(); node; node = todo.pop()) {
    if ("tagName" in node) {
      const tag = node.tagName;
      if (tag === "meta" && ++metas <= 2) continue; // the two in STILL_POLICY, which comes first
      if (node.namespaceURI !== html.NS.HTML || !(INLINE.has(tag) || BLOCKS.has(tag) || tag === "head" || tag === "style")) return tag;
      for (const { name, value } of node.attrs) if (!attributeListed(tag, name) || (name === "src" && !PICTURE.test(value))) return `${tag} ${name}`;
    }
    if ("childNodes" in node) for (const child of node.childNodes) todo.push(child);
  }
  return null;
}

/** A page that can only be looked at, credentials removed. Throws when the page cannot be made so. */
export function stillHtml(page: string): string {
  const list = pieces(redactCredentials(page).text);
  redactAcross(list, "");
  redactAcross(list, "\n");
  const still = STILL_POLICY + list.map((piece) => (piece.kind === "text" ? escaped(piece.text) : piece.text)).join("");
  const off = offTheLists(still);
  if (off) throw new Error(`the cleaned page still holds ${off}`);
  return still;
}
