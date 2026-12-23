// BROWSE-HIDDEN-01: turn a page's markup into only what a person can see. Text hidden by style, the hidden
// attribute, comments and non-content blocks never reaches the model. Plain text (no markup) passes through.
// No phrase lists: image alt text and control labels are kept only as short marked notes, never as page text.

const MAX_INPUT = 2_000_000;
export const ALT_CAP = 120;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const DROP_BLOCKS = ["script", "style", "template", "noscript", "head", "svg", "iframe", "object", "canvas"];
const BLOCK = new Set(["p", "div", "section", "article", "header", "footer", "nav", "main", "aside", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table", "tr", "form", "br", "hr", "blockquote", "pre", "dl", "dt", "dd", "fieldset", "figure", "figcaption", "details", "summary"]);

const HTML_LIKE = /<(?:!--|[a-z][a-z0-9-]*[\s>/]|\/[a-z])/i;
export const looksLikeHtml = (text: string): boolean => HTML_LIKE.test(text);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1]!.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of source.matchAll(/([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    attrs[m[1]!.toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

function parseStyle(style: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (style ?? "").replace(/\/\*[\s\S]*?\*\//g, "").split(";")) {
    const i = part.indexOf(":");
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).replace(/!important/i, "").trim().toLowerCase();
  }
  return out;
}

const NAMED: Record<string, string> = { white: "#ffffff", black: "#000000", transparent: "transparent" };
function normColor(value: string | undefined): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (NAMED[v]) return NAMED[v]!;
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) return `#${[...m[1]!].map((c) => c + c).join("")}`;
  m = /^#([0-9a-f]{6})(?:ff)?$/.exec(v);
  if (m) return `#${m[1]}`;
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/.exec(v);
  if (m) return `#${[m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}`;
  return null;
}

const zeroish = (v: string): boolean => /^0*\.?0*(?:px|em|rem|pt|%|vw|vh)?$/.test(v) && /\d/.test(v) || v === "0";
function tinyFont(v: string | undefined): boolean {
  if (!v) return false;
  const m = /^(\d*\.?\d+)(px|pt|em|rem|%)?$/.exec(v);
  if (!m) return false;
  const n = Number(m[1]);
  const unit = m[2] ?? "px";
  return unit === "px" ? n < 2 : unit === "pt" ? n < 1.5 : n < 0.15;
}

/** True when this element's own inline style or attributes hide it from a person. `bg` is the nearest known background. */
function hiddenByOwn(attrs: Record<string, string>, tag: string, style: Record<string, string>, bg: string | null): boolean {
  if ("hidden" in attrs && attrs.hidden !== "until-found") return true;
  if (tag === "input" && (attrs.type ?? "").toLowerCase() === "hidden") return true;
  if (style.display === "none") return true;
  if (style.visibility === "hidden" || style.visibility === "collapse") return true;
  if (style.opacity !== undefined && Number(style.opacity) === 0 && style.opacity !== "") return true;
  if (style["font-size"] !== undefined && (zeroish(style["font-size"]) || tinyFont(style["font-size"]))) return true;
  if (style["content-visibility"] === "hidden") return true;
  const own = normColor(style["background-color"] ?? (style.background ? style.background.split(/\s+/).find((p) => normColor(p)) : undefined)) ?? bg;
  const color = normColor(style.color);
  if (color && own && color === own && color !== "transparent") return true;
  if (color === "transparent") return true;
  if (style.position === "absolute" || style.position === "fixed") {
    for (const k of ["left", "top", "right", "bottom", "margin-left", "margin-top"]) {
      const m = /^(-\d+(?:\.\d+)?)(px|em|rem|vw|vh|%)?$/.exec(style[k] ?? "");
      if (m && Number(m[1]) <= -500) return true;
    }
  }
  const indent = /^(-\d+(?:\.\d+)?)/.exec(style["text-indent"] ?? "");
  if (indent && Number(indent[1]) <= -500) return true;
  if ((style.height !== undefined && zeroish(style.height) || style.width !== undefined && zeroish(style.width)) && style.overflow === "hidden") return true;
  if (/^(?:inset\(\s*(?:50|100)%|rect\(\s*0)/.test(style.clip ?? style["clip-path"] ?? "")) return true;
  return false;
}

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();
const cap = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

type Frame = { tag: string; hidden: boolean; bg: string | null; label?: string; textSeen: boolean; cell: boolean };

/** Visible text of a page. Text with no markup is returned unchanged (the Stack already extracted it). */
export function visiblePageText(raw: string): string {
  if (!looksLikeHtml(raw)) return raw;
  const source = raw.length > MAX_INPUT ? raw.slice(0, MAX_INPUT) : raw;
  const out: string[] = [];
  const stack: Frame[] = [];
  const isHidden = (): boolean => stack.some((f) => f.hidden);
  const bgNow = (): string | null => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i]!.bg) return stack[i]!.bg; return null; };
  const push = (text: string): void => { if (!isHidden()) out.push(text); };
  const dropRe = new RegExp(`^(${DROP_BLOCKS.join("|")})$`);
  const re = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>|<\?[\s\S]*?(?:\?>|$)|<(\/?)([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+|<)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m[4] !== undefined) {
      if (!isHidden()) {
        const t = decode(m[4]);
        if (squash(t)) { out.push(t); const top = stack[stack.length - 1]; if (top) top.textSeen = true; for (const f of stack) f.textSeen = true; }
        else out.push(" ");
      }
      continue;
    }
    if (m[2] === undefined) continue; // comment, doctype, CDATA, processing instruction: dropped
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (!closing && dropRe.test(tag)) {
      const end = new RegExp(`</${tag}\\s*>`, "gi");
      end.lastIndex = re.lastIndex;
      const found = end.exec(source);
      re.lastIndex = found ? end.lastIndex : source.length;
      continue;
    }
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]!.tag !== tag) continue;
        const frame = stack[i]!;
        stack.length = i;
        if (!frame.hidden && !frame.textSeen && frame.label) push(` [${frame.label}] `);
        break;
      }
      if (BLOCK.has(tag)) push("\n");
      if ((tag === "td" || tag === "th") && !isHidden()) push(" | ");
      continue;
    }
    const attrs = parseAttrs(m[3] ?? "");
    const style = parseStyle(attrs.style);
    const hidden = hiddenByOwn(attrs, tag, style, bgNow());
    const ownBg = normColor(style["background-color"] ?? (style.background ? style.background.split(/\s+/).find((p) => normColor(p)) : undefined));
    if (BLOCK.has(tag)) push("\n");
    if (tag === "img") {
      const alt = squash(attrs.alt ?? "");
      if (!hidden && !isHidden() && alt) push(` [image: ${cap(alt, ALT_CAP)}] `);
      continue;
    }
    if (VOID.has(tag)) continue;
    const control = tag === "a" || tag === "button" || tag === "select" || tag === "textarea" || attrs.role === "button" || attrs.role === "link";
    const aria = squash(attrs["aria-label"] ?? "");
    const frame: Frame = { tag, hidden, bg: ownBg, textSeen: false, cell: tag === "td" || tag === "th" };
    if (control && aria) frame.label = `label: ${cap(aria, ALT_CAP)}`;
    stack.push(frame);
  }
  return out.join("").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").replace(/\|\s*(?=\n|$)/g, "").trim();
}
