// GOOGLE-SCOPE-02: a new Google link asks for the narrow scopes only (readonly first, send, compose and events only when
// that verb is on), so a stolen token cannot delete mail. Accounts linked earlier with the broad scopes keep working.
import { expect, test } from "bun:test";
import { googleScopes } from "./oauthRoutes";
import { openCalendarSessionFor, openMailSessionFor, type SessionDeps } from "./sessions";
import type { LinkedAccountWire } from "./store";

const G = "https://www.googleapis.com/auth/";

test("mail read alone asks for gmail.readonly and nothing broad", () => {
  expect(googleScopes(["mail_read"])).toEqual([`${G}gmail.readonly`]);
});

test("mail send adds send and compose, never the full mail scope", () => {
  expect(googleScopes(["mail_read", "mail_send"])).toEqual([`${G}gmail.readonly`, `${G}gmail.send`, `${G}gmail.compose`]);
  expect(googleScopes(["mail_send"])).toContain(`${G}gmail.readonly`);
});

test("calendar read asks for calendar.readonly, write adds calendar.events, never the full calendar scope", () => {
  expect(googleScopes(["calendar_read"])).toEqual([`${G}calendar.readonly`]);
  expect(googleScopes(["calendar_read", "calendar_write"])).toEqual([`${G}calendar.readonly`, `${G}calendar.events`]);
  expect(googleScopes(["calendar_write"])).toContain(`${G}calendar.readonly`);
});

test("no verb combination asks for mail.google.com or the full calendar scope", () => {
  const all = googleScopes(["mail_read", "mail_send", "calendar_read", "calendar_write", "contacts_read", "contacts_write"]);
  expect(all).not.toContain("https://mail.google.com/");
  expect(all).not.toContain(`${G}calendar`);
  expect(all).toContain(`${G}carddav`);
  expect(all).toContain(`${G}contacts`);
  expect(new Set(all).size).toBe(all.length);
});

test("contacts alone asks for carddav only, with no mail scope", () => {
  expect(googleScopes(["contacts_read"])).toEqual([`${G}carddav`]);
});

test("an account linked earlier with the broad scopes still opens IMAP and CalDAV", async () => {
  const opened: string[] = [];
  const deps: SessionDeps = {
    openImap: (async () => { opened.push("imap"); return { async close() {} }; }) as never,
    openCaldav: (async () => { opened.push("caldav"); return { async close() {} }; }) as never,
    openGmail: (async () => { opened.push("gmail"); return { async close() {} }; }) as never,
    openGoogleCalendar: (async () => { opened.push("gcal"); return { async close() {} }; }) as never,
  };
  const broad = { id: "acc-old", provider: "google", account: "sage@example.com", auth: "oauth", verbs: ["mail_read", "calendar_read"], granted_scopes: ["https://mail.google.com/", `${G}calendar`] } as unknown as LinkedAccountWire;
  await openMailSessionFor({ id: "person-g2" }, broad, "mail_read", { deps });
  await openCalendarSessionFor({ id: "person-g2" }, broad, "calendar_read", { deps });
  const narrow = { ...broad, granted_scopes: googleScopes(["mail_read", "calendar_read"]) } as LinkedAccountWire;
  await openMailSessionFor({ id: "person-g2" }, narrow, "mail_read", { deps });
  await openCalendarSessionFor({ id: "person-g2" }, narrow, "calendar_read", { deps });
  expect(opened).toEqual(["imap", "caldav", "gmail", "gcal"]);
});
