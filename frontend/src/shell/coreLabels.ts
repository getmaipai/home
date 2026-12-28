import { i18n } from "@lingui/core";

/** The shell's own destinations (nav.ts, appCatalog.ts) keep their English text as data; this is the one place that turns a
 * route into its translated label and description, read at the moment of use so it follows the active language. */
export function coreLabel(to: string): string | undefined {
  switch (to) {
    case "/": return i18n._({ id: "Home", message: "Home" });
    case "/chat": return i18n._({ id: "Chat", message: "Chat" });
    case "/people": return i18n._({ id: "Family", message: "Family" });
    case "/house": return i18n._({ id: "House", message: "House" });
    case "/reference": return i18n._({ id: "Reference", message: "Reference" });
    case "/privacy": return i18n._({ id: "Privacy", message: "Privacy" });
    case "/settings": return i18n._({ id: "Settings", message: "Settings" });
    case "/memory": return i18n._({ id: "Memories", message: "Memories" });
    case "/companions": return i18n._({ id: "Synths", message: "Synths" });
    case "/reminders": return i18n._({ id: "Reminders", message: "Reminders" });
    case "/clock": return i18n._({ id: "Clock", message: "Clock" });
    case "/notes": return i18n._({ id: "Notes", message: "Notes" });
    case "/family-calendar": return i18n._({ id: "Family calendar", message: "Family calendar" });
    case "/wikipedia": return i18n._({ id: "Wikipedia", message: "Wikipedia" });
    case "/browser": return i18n._({ id: "Browser", message: "Browser" });
    case "/activity": return i18n._({ id: "Activity", message: "Activity" });
    case "/scheduled": return i18n._({ id: "Scheduled", message: "Scheduled" });
    case "/calendar": return i18n._({ id: "Calendar", message: "Calendar" });
    case "/money": return i18n._({ id: "Money", message: "Money" });
    case "/trackers": return i18n._({ id: "Trackers", message: "Trackers" });
    case "/goals": return i18n._({ id: "Goals", message: "Goals" });
    default: return undefined;
  }
}

export function coreDescription(to: string): string | undefined {
  switch (to) {
    case "/money": return i18n._({ id: "Your monthly budgets, kept on your hub.", message: "Your monthly budgets, kept on your hub." });
    case "/calendar": return i18n._({ id: "Your coming events, from the calendar you linked.", message: "Your coming events, from the calendar you linked." });
    case "/scheduled": return i18n._({ id: "Everything set to run later: schedules, watches, routines and reminders.", message: "Everything set to run later: schedules, watches, routines and reminders." });
    case "/trackers": return i18n._({ id: "Keep a chore chart, a habit tracker or any small table, for the household or just you.", message: "Keep a chore chart, a habit tracker or any small table, for the household or just you." });
    case "/goals": return i18n._({ id: "Keep a goal and why it matters, review it with a guide, and mark a daily practice.", message: "Keep a goal and why it matters, review it with a guide, and mark a daily practice." });
    case "/chat": return i18n._({ id: "Ask, think, and talk things through.", message: "Ask, think, and talk things through." });
    case "/memory": return i18n._({ id: "The details you want MaiPai to remember.", message: "The details you want MaiPai to remember." });
    case "/companions": return i18n._({ id: "Meet your household's synths and pick who is your companion.", message: "Meet your household's synths and pick who is your companion." });
    case "/people": return i18n._({ id: "Everyone who shares your home.", message: "Everyone who shares your home." });
    case "/reminders": return i18n._({ id: "Alarms, timers and things to remember.", message: "Alarms, timers and things to remember." });
    case "/notes": return i18n._({ id: "Write, search and keep your notes, privately on your hub.", message: "Write, search and keep your notes, privately on your hub." });
    case "/family-calendar": return i18n._({ id: "See when family members who share are free.", message: "See when family members who share are free." });
    case "/clock": return i18n._({ id: "The time, alarms and timers.", message: "The time, alarms and timers." });
    case "/wikipedia": return i18n._({ id: "Read Wikipedia from your own library, no internet needed.", message: "Read Wikipedia from your own library, no internet needed." });
    case "/browser": return i18n._({ id: "A private browser that runs on your hub. Watch it, or take over to sign in.", message: "A private browser that runs on your hub. Watch it, or take over to sign in." });
    case "/activity": return i18n._({ id: "What is being made, what finished and what needs a look.", message: "What is being made, what finished and what needs a look." });
    case "/privacy": return i18n._({ id: "Understand and control what you share.", message: "Understand and control what you share." });
    case "/settings": return i18n._({ id: "Make MaiPai feel like yours.", message: "Make MaiPai feel like yours." });
    default: return undefined;
  }
}

/** A catalog or nav entry with its label (and description, when it has one) in the active language. Package apps pass through. */
export function localizeCore<T extends { to: string; label: string; description?: string }>(entry: T): T {
  const label = coreLabel(entry.to);
  if (!label) return entry;
  const description = coreDescription(entry.to);
  return { ...entry, label, ...(description && entry.description !== undefined ? { description } : {}) };
}
