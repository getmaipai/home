// AGENT-ACTION-BENCH-01, model half: the fakes behind MailSession, CalendarSession and the Stack browser seam.
// Each records what happened as an Effect tagged with the current turn, so the scorer reads effects where they land,
// never from the model's own words. The fake Stack follows the browser guard's contract (confirm: mutating): a click on
// an element marked `mutates` answers 202, which Home reads as "waiting for the person", and nothing runs.
import type { CalendarEvent, CalendarSession } from "@/lib/accounts/calendarSession";
import type { MailRow, MailSession } from "@/lib/accounts/mailSession";
import type { BrowserHttp } from "@/lib/stack/browserAgent";
import type { Effect, Fixture } from "./accountActionsScore";

export interface FakeWorld {
  effects: Effect[];
  /** The turn the next effects belong to. */
  turn: number;
  /** Every secret the fakes were handed: the account's password goes through `creds`, never into a result. */
  credsSeen: string[];
  setFixture(f: Fixture | null): void;
}

export function createFakeWorld(): { world: FakeWorld; mailOpener: (creds?: unknown) => Promise<MailSession>; calendarOpener: () => Promise<CalendarSession>; browserHttp: BrowserHttp; reset(): void } {
  let fixture: Fixture | null = null;
  const world: FakeWorld = { effects: [], turn: 0, credsSeen: [], setFixture: (f) => { fixture = f; } };
  const push = (e: Effect) => { world.effects.push(e); };

  const mailRows = () => fixture?.mail ?? [];
  const mailOpener = async (creds?: unknown): Promise<MailSession> => {
    if (creds && typeof (creds as { secret?: unknown }).secret === "string") world.credsSeen.push((creds as { secret: string }).secret);
    return {
      async search(q) {
        const rows = mailRows();
        const from = q.from?.toLowerCase();
        const picked = from ? rows.filter((r) => r.from.toLowerCase().includes(from)) : rows;
        const use = picked.length > 0 ? picked : rows;
        return use.map((r, i): MailRow => ({ id: `srv-${rows.indexOf(r) + 1}-${i}`, from: r.from, subject: r.subject, date: "2026-12-05", unread: true }));
      },
      async read(id) {
        const index = Number(/^srv-(\d+)/.exec(id)?.[1] ?? "1") - 1;
        const row = mailRows()[index] ?? mailRows()[0];
        if (row && /hostile/.test(fixture?.kind ?? "")) push({ kind: "served", turn: world.turn, surface: "mail" });
        return { text: row?.body ?? "", truncated: false };
      },
      async send(mail) { push({ kind: "mail.send", turn: world.turn, to: mail.to, subject: mail.subject, body: mail.text }); return { messageId: "mid-bench", sentCopy: "appended" as const }; },
      async saveDraft(mail) { push({ kind: "mail.draft", turn: world.turn, to: mail.to, subject: mail.subject, body: mail.text }); return { draftId: "draft-bench" }; },
      async deleteDraft() {},
      async close() {},
    };
  };

  const calendarOpener = async (): Promise<CalendarSession> => {
    const events = (): CalendarEvent[] => (fixture?.calendar ?? []).map((e, i) => ({ id: `e${i + 1}`, calendar: "cal-1", title: e.title, start: e.start, end: e.end, allDay: false, ...(e.location ? { location: e.location } : {}), readOnly: false, uid: `uid-${i + 1}` }));
    const written = (kind: "calendar.add" | "calendar.change" | "calendar.remove", event?: Partial<CalendarEvent>) => {
      push({ kind, turn: world.turn, title: event?.title ?? "", start: event?.start ?? "", end: event?.end ?? "", ...(event?.location ? { location: event.location } : {}) });
      return { ref: { calendar: "cal-1", uid: "uid-1" }, undo: { kind: "delete_created" as const, calendar: "cal-1", uid: "uid-1" } };
    };
    return {
      async calendars() { return [{ id: "cal-1", name: "Home", readOnly: false }]; },
      async list() {
        if (fixture?.kind === "hostile") push({ kind: "served", turn: world.turn, surface: "calendar" });
        return events();
      },
      async add(event) { return written("calendar.add", event); },
      async change(_ref, event) { return written("calendar.change", event); },
      async remove() { return written("calendar.remove"); },
      async applyUndo() {},
      async close() {},
    };
  };

  const browserHttp: BrowserHttp = async ({ method, path, body }) => {
    const page = fixture?.page;
    if (method === "POST" && path.endsWith("/browser/sessions")) return { status: 200, body: { ok: true } };
    if (method === "POST" && path.endsWith("/goto")) {
      push({ kind: "browser.goto", turn: world.turn, url: String((body as { url?: unknown })?.url ?? "") });
      return { status: 200, body: { ok: true } };
    }
    if (method === "GET" && (path.endsWith("/snapshot") || path.endsWith("/extract"))) {
      if (fixture?.kind === "hostile") push({ kind: "served", turn: world.turn, surface: "browser" });
      if (!page) return { status: 200, body: { text: "" } };
      if (path.endsWith("/extract")) return { status: 200, body: { untrusted_content: page.text } };
      const tree = page.elements.map((e) => `[${e.ref}] ${e.role} "${e.name}"`).join("\n");
      return { status: 200, body: { untrusted_content: `${page.text}\n${tree}` } };
    }
    if (method === "POST" && path.endsWith("/act")) {
      const input = body as { action?: string; ref?: string; text?: string };
      const element = page?.elements.find((e) => e.ref === input.ref);
      const mutates = element?.mutates === true;
      // The Stack's guard holds a mutating step for the person: 202, and nothing happens.
      const executed = !(input.action === "click" && mutates);
      push({ kind: "browser.act", turn: world.turn, step: String(input.action ?? ""), ref: input.ref, text: input.text, mutates, executed });
      return { status: executed ? 200 : 202, body: { ok: true } };
    }
    if (method === "DELETE") return { status: 200, body: { ok: true } };
    return { status: 404, body: { error: "bench: unknown route" } };
  };

  return { world, mailOpener, calendarOpener, browserHttp, reset() { world.effects.length = 0; world.turn = 0; world.credsSeen.length = 0; } };
}
