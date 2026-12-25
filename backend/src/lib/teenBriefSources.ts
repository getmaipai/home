// HOME-04: the real readers for the teen brief. Each reads only the teen's own things, through the module that already enforces who sees what.
// No mail, calendar account, linked account or account address is imported here; the audit test pins this file's imports.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { lists, people } from "@/db/schema";
import { jobLabel, whenText } from "@/lib/alarmChat";
import { activityForViewer } from "@/lib/activity";
import { pendingReminders } from "@/lib/reminderActions";
import { fetchSceneWeather } from "@/lib/sceneWeather";
import type { PersonRow } from "@/types";
import type { TeenBriefReaders } from "./teenBrief";

const personOf = (personId: string): PersonRow | undefined => db.select().from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get() as PersonRow | undefined;

export const realTeenBriefReaders: TeenBriefReaders = {
  reminders(personId) {
    return pendingReminders({ id: personId }).slice(0, 5).map((job) => {
      const label = jobLabel(job.inputs).trim();
      const when = Date.parse(job.nextRunAt);
      return label ? `${label}${Number.isNaN(when) ? "" : ` (${whenText(new Date(when))})`}` : "";
    }).filter(Boolean);
  },
  // Only lists that belong to this person: a shared list can carry what other people typed.
  tasks(personId) {
    const rows = db.select().from(lists).where(and(isNull(lists.deletedAt), eq(lists.scope, "person"), eq(lists.person, personId), eq(lists.kind, "todo"))).all();
    const out: string[] = [];
    for (const row of rows) {
      let items: unknown;
      try { items = JSON.parse(row.items); } catch { continue; }
      if (!Array.isArray(items)) continue;
      for (const item of items as Array<{ text?: unknown; done?: unknown; checked?: unknown }>) {
        if (typeof item.text === "string" && item.done !== true && item.checked !== true) out.push(item.text);
      }
    }
    return out.slice(0, 5);
  },
  // The teen's own picture, clip, song and job rows. Shared family rows and agent tasks (which may have touched accounts) are left out.
  activity(personId) {
    const person = personOf(personId);
    if (!person) return [];
    return activityForViewer(person).items
      .filter((item) => !item.family && !item.id.startsWith("errand:") && (item.state === "attention" || item.state === "waiting" || item.state === "making" || item.state === "done"))
      .slice(0, 5)
      .map((item) => `${item.title}: ${item.state === "done" ? "ready" : item.state === "attention" ? "needs a look" : item.state === "making" ? "being made" : "waiting"}`);
  },
  async weather(personId) {
    const person = personOf(personId);
    if (!person) return [];
    const cue = await fetchSceneWeather({ conversationId: `teen-brief:${personId}`, actor: person, band: "teen", now: Date.now() }).catch(() => null);
    if (!cue) return [];
    const temp = cue.temp_f !== undefined ? `${Math.round(cue.temp_f)}°F` : cue.temp_c !== undefined ? `${Math.round(cue.temp_c)}°C` : "";
    return [`${[temp, cue.sky].filter(Boolean).join(", ")}${cue.change ? `. ${cue.change}` : ""}`.trim()].filter(Boolean);
  },
};
