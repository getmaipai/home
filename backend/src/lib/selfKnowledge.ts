import { isChildBand } from "@/lib/audience";
// PERCEPT-54: the companion knows itself. A question about its own languages, abilities or setup is answered from real sources only:
// Home's user pages (searched here) and live settings (installed voices, supported languages, switches, robots, models). The answer is
// given as one line of facts for the prompt, by role: a child gets a short plain answer, an adult the household setup, an admin the detail.
// Nothing is invented: when the sources say nothing, the line tells the companion to say it does not know.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type SelfQuestionKind = "languages" | "abilities" | "setup";
export type SelfAudience = { band: "child" | "teen" | "adult"; admin: boolean };

export interface SelfKnowledgeDeps {
  /** The folder holding `user/*.md`. */
  docsRoot: string;
  householdLocale: string;
  locales: readonly string[];
  voices: ReadonlyArray<{ id: string }>;
  robots: ReadonlyArray<{ name: string; online: boolean }>;
  /** `role: model` lines, admin only. */
  models: readonly string[];
  /** Plain feature names with their on or off state. */
  switches: Readonly<Record<string, boolean>>;
  /** Values that must never appear in an answer, whatever the sources say. */
  secrets: readonly string[];
}

const LOCALE_NAMES: Record<string, string> = { "en-US": "English (United States)", "en-GB": "English (United Kingdom)", es: "Spanish", "pt-BR": "Portuguese (Brazil)" };
const LANGUAGE_NAMES: Record<string, string> = { es: "Spanish", pt: "Portuguese" };
/** The language voices Home picks by itself (voiceForSpeech.ts LANGUAGE_VOICES), by language. */
const VOICE_IDS: Record<string, string> = { es: "pocket-tts-voice-es-alba", pt: "pocket-tts-voice-pt-alba" };
/** Pages only an admin should hear from. */
const ADMIN_PAGES = new Set(["backups", "coding-keys", "coding-mode", "coding-settings", "engine-computer", "install-upgrade-uninstall", "keep-on-this-device", "opencode", "performance", "repairs", "storage", "updates", "choose-where-files-live", "status", "settings"]);
/** The pages a child may be told about. */
const CHILD_PAGES = new Set(["chat", "voice", "music", "weather", "clock", "lists-reminders-alarms", "songs", "shows"]);

const SELF = /\b(?:you|your|yourself)\b|\btú\b|\btu\b|\bvocê\b|\bvoce\b|\busted\b/i;
/** What the question is about, when it is about the companion itself. */
export function selfQuestionKind(text: string): SelfQuestionKind | undefined {
  const t = text.toLowerCase().replace(/[?¿!¡.]/g, " ").replace(/\s+/g, " ").trim();
  if (/\b(?:what|which) (?:languages?|tongues)\b.*\b(?:you|your)\b|\bdo you (?:speak|understand|know|talk) (?:in )?(?:english|spanish|portuguese|french|german|other languages?|any other)\b|\bwhat languages? (?:do|can|are) you\b|\bqu[eé] idiomas?\b|\bquais idiomas\b|\bque l[ií]nguas?\b|\bhablas? (?:espa[nñ]ol|ingl[eé]s|portugu[eé]s)\b|\bfala (?:portugu[eê]s|ingl[eê]s|espanhol)\b/.test(t)) return "languages";
  if (/\bwhat (?:can|could) you (?:do|help)\b(?! (?:tell|say|find|show))|\bwhat (?:are|r) you (?:able|good at|capable)\b|\bwhat do you do\b|\bwhat are your (?:features|abilities|skills|powers)\b|\bhow can you help\b|\bqu[eé] puedes hacer\b|\bo que voc[eê] (?:pode|sabe) fazer\b|\bcan you (?:do|help (?:me )?with) /.test(t) && SELF.test(t)) return "abilities";
  if (/\bhow are you (?:set ?up|configured|connected)\b|\bwhat(?:'s| is) your (?:setup|configuration|config|set ?up)\b|\bwhat (?:are you|is this) (?:running|set up with|using)\b|\bwhat (?:models?|voices?) (?:are you|do you) (?:using|use|running)\b|\bwhat are you connected to\b|\bwho are you connected to\b|\bwhat(?:'s| is) installed\b/.test(t)) return "setup";
  return undefined;
}

type Page = { name: string; title: string; description: string; text: string };

function readPages(docsRoot: string): Page[] {
  const dir = join(docsRoot, "user");
  if (!existsSync(dir)) return [];
  const pages: Page[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md").sort()) {
    const raw = readFileSync(join(dir, file), "utf8");
    const front = /^---\n([\s\S]*?)\n---/.exec(raw)?.[1] ?? "";
    const field = (key: string) => new RegExp(`^${key}:\\s*(.+)$`, "m").exec(front)?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
    const text = raw.replace(/^---\n[\s\S]*?\n---\n?/, "");
    const title = field("title") || /^#\s+(.+)$/m.exec(text)?.[1] || file.replace(/\.md$/, "");
    pages.push({ name: file.replace(/\.md$/, ""), title, description: field("description"), text });
  }
  return pages;
}

const STOP = new Set(["what", "can", "you", "do", "how", "are", "your", "the", "and", "for", "with", "about", "does", "this", "that", "have", "will", "home", "set", "up", "any", "who", "which", "from", "into", "out", "its"]);
function words(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter((w) => !STOP.has(w)))];
}

/** The pages that mention what was asked, best first. With nothing specific asked, every page a role may hear of, in name order. */
function pagesFor(question: string, who: SelfAudience, deps: SelfKnowledgeDeps): Page[] {
  const allowed = readPages(deps.docsRoot).filter((p) => (who.admin ? true : !ADMIN_PAGES.has(p.name)) && (!isChildBand(who.band) || CHILD_PAGES.has(p.name)));
  const asked = words(question);
  const scored = allowed
    .map((p) => {
      const hay = `${p.title} ${p.description}`.toLowerCase();
      const body = p.text.toLowerCase();
      const score = asked.reduce((n, w) => n + (hay.includes(w) ? 3 : 0) + (body.includes(w) ? 1 : 0), 0);
      return { p, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.length ? scored.map((x) => x.p) : [];
}

function allPages(who: SelfAudience, deps: SelfKnowledgeDeps): Page[] {
  return readPages(deps.docsRoot).filter((p) => (who.admin ? true : !ADMIN_PAGES.has(p.name)) && (!isChildBand(who.band) || CHILD_PAGES.has(p.name)));
}

/** A line with anything secret-like taken out: a configured secret value, or a long run of key characters. */
function scrub(text: string, deps: SelfKnowledgeDeps): string {
  let out = text;
  for (const secret of deps.secrets) if (secret) out = out.split(secret).join("[hidden]");
  return out.replace(/[A-Za-z0-9_-]{32,}/g, "[hidden]");
}

function languagesFacts(deps: SelfKnowledgeDeps): string[] {
  const names = deps.locales.map((l) => LOCALE_NAMES[l] ?? l);
  const lines = [`Home's screens and replies come in: ${names.join(", ")}. The household's own language is ${LOCALE_NAMES[deps.householdLocale] ?? deps.householdLocale}.`];
  lines.push("It listens in English, Spanish and Portuguese, and a robot answers in the language it hears when that is a real phrase.");
  for (const [code, name] of Object.entries(LANGUAGE_NAMES)) {
    const installed = deps.voices.some((v) => v.id === VOICE_IDS[code]);
    lines.push(installed ? `A ${name} voice is installed, so spoken replies in ${name} use it.` : `A ${name} voice is not installed, so spoken replies in ${name} use the default voice.`);
  }
  return lines;
}

function setupFacts(who: SelfAudience, deps: SelfKnowledgeDeps): string[] {
  const lines = [`The household's language is ${LOCALE_NAMES[deps.householdLocale] ?? deps.householdLocale}.`, ...languagesFacts(deps).slice(2)];
  const robots = deps.robots.length;
  lines.push(`${robots} ${robots === 1 ? "robot is" : "robots are"} paired.`);
  const switches = Object.entries(deps.switches).map(([name, on]) => `${name}: ${on ? "on" : "off"}`);
  if (switches.length) lines.push(`Switches: ${switches.join(", ")}.`);
  if (who.admin) {
    if (robots) lines.push(`Robots: ${deps.robots.map((r) => `${r.name} (${r.online ? "online" : "offline"})`).join(", ")}.`);
    if (deps.models.length) lines.push(`Models in use: ${deps.models.join("; ")}.`);
  }
  return lines;
}

const NOT_KNOWN = "Nothing in my documentation or settings answers that. Say that you do not know; do not guess.";
const CHILD_STYLE = "Answer in one or two short, plain sentences.";

/** The facts line for this question, or "" when it is not a question about the companion itself. */
export async function selfKnowledgeLine(question: string, who: SelfAudience, deps: SelfKnowledgeDeps): Promise<string> {
  const kind = selfQuestionKind(question);
  if (!kind) return "";
  const facts: string[] = [];
  if (kind === "languages") facts.push(...languagesFacts(deps));
  else if (kind === "setup") {
    if (isChildBand(who.band)) facts.push(...languagesFacts(deps).slice(0, 1));
    else facts.push(...setupFacts(who, deps));
  } else {
    const specific = pagesFor(question, who, deps);
    const pages = specific.length ? specific : allPages(who, deps);
    for (const p of pages.slice(0, isChildBand(who.band) ? 4 : 8)) facts.push(`${p.title}: ${p.description || p.text.split("\n").find((l) => l.trim() && !l.startsWith("#"))?.trim() || ""}`.trim());
  }
  const usable = facts.filter((f) => f.replace(/[^A-Za-z]/g, "").length > 3);
  if (!usable.length) return scrub(`${isChildBand(who.band) ? `${CHILD_STYLE} ` : ""}${NOT_KNOWN}`, deps);
  const intro = "Self-knowledge, from Home's own pages and live settings. Answer only from these facts; if they do not cover what was asked, say that you do not know.";
  return scrub([intro, ...(isChildBand(who.band) ? [CHILD_STYLE] : []), ...usable.map((f) => `- ${f}`)].join("\n"), deps);
}

/** Where Home's docs sit when installed or in a checkout: the folder above `backend`. */
export function defaultDocsRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "docs");
}
