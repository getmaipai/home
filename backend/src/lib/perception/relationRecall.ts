// PM-R3: what a person told the robot about who somebody is to them comes back to that person only. When they ask what the robot sees,
// the recognized names carry the relation they stated ("Marlow is your sister."), read off the stated relationship rows lib/relationships.ts
// stores. Nothing here widens permissions: it is one sentence of context for the turn that owns those words.
import { setupI18n } from "@lingui/core";
import { compileMessage } from "@lingui/message-utils/compileMessage";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { entities, people, relationships } from "@/db/schema";
import { getSettingValueForPerson } from "@/lib/settings";
import { householdLocale } from "@/lib/locale";
import { notificationLanguage } from "@/lib/i18nServer";
import { isSupportedLocale } from "@/lib/supportedLocales";

/** At most this many relation phrases ride with one scene line, so a room full of family does not crowd out the picture. */
const MAX_PHRASES = 6;

/** The plain word for a relationship type, used only when the speaker gave no word of their own. */
const TYPE_WORDS: Record<string, string> = {
  sibling_of: "sibling",
  child_of: "parent",
  parent_of: "child",
  friend_of: "friend",
  relative_of: "relative",
};

/** The English template of every line this module says. An i18n magic comment marks each literal so `lingui extract` sees them. */
const COPY = {
  phrase: /*i18n*/ { id: "robot.relation.phrase", message: "{name} is your {called}." },
} as const;

type CopyKey = keyof typeof COPY;

/** Hand-written Spanish for the same lines, keyed like COPY. */
const ES: Record<CopyKey, string> = {
  phrase: "{name} es tu {called}.",
};

const instances = new Map<"en" | "es", ReturnType<typeof setupI18n>>();
function instanceFor(lang: "en" | "es") {
  let instance = instances.get(lang);
  if (!instance) {
    instance = setupI18n({ locale: lang, messages: { [lang]: {} } });
    instance.setMessagesCompiler(compileMessage);
    const messages: Record<string, string> = {};
    for (const [key, line] of Object.entries(COPY)) messages[line.id] = lang === "es" ? ES[key as CopyKey] : line.message;
    instance.load(lang, messages);
    instance.activate(lang);
    instances.set(lang, instance);
  }
  return instance;
}

function line(key: CopyKey, values: Record<string, string>, lang: "en" | "es"): string {
  try {
    return instanceFor(lang)._(COPY[key].id, values);
  } catch {
    return COPY[key].message.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "");
  }
}

/** The language the asker hears these in: Spanish for a Spanish-speaking household, English for everyone else. */
function langFor(personId: string): "en" | "es" {
  const own = getSettingValueForPerson(personId, "person.locale");
  return notificationLanguage(typeof own === "string" && isSupportedLocale(own) ? own : householdLocale());
}

/** The one live entity behind an account person id, or undefined when that person has none yet. */
function entityFor(personId: string): { id: string } | undefined {
  return db.select({ id: entities.id }).from(entities).where(and(eq(entities.accountPersonId, personId), isNull(entities.deletedAt))).get();
}

/** One short sentence per person the asker stated a relation to, at most MAX_PHRASES of them. Unknown ids, inferred edges and anyone
 * whose statement is scoped to another person give nothing. Never throws: a broken lookup yields fewer phrases, not a failed turn. */
export function relationPhrases(asker: { id: string }, personIds: string[]): string[] {
  const phrases: string[] = [];
  try {
    const askerEntity = entityFor(asker.id);
    if (!askerEntity) return phrases;
    // Only the asker's own statements and the household-wide ones: an admin who is not the speaker sees nothing of another person's edge.
    const stated = db.select().from(relationships).where(isNull(relationships.deletedAt)).all()
      .filter((row) => row.validTo === null && row.source === "stated" && (row.scope === "household" || row.person === asker.id));
    const lang = langFor(asker.id);
    for (const personId of personIds) {
      if (phrases.length >= MAX_PHRASES) break;
      const person = entityFor(personId);
      if (!person || person.id === askerEntity.id) continue;
      const row = stated.find((edge) => edge.fromId === askerEntity.id && edge.toId === person.id);
      if (!row) continue;
      const named = db.select({ displayName: people.displayName }).from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get();
      if (!named) continue;
      const called = row.called?.trim() || TYPE_WORDS[row.type] || "relative";
      phrases.push(line("phrase", { name: named.displayName, called }, lang));
    }
  } catch { /* A recall is context, never a hard dependency. */ }
  return phrases;
}