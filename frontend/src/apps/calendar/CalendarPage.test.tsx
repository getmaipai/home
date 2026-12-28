import { expect, test } from "bun:test";
import { byDay } from "./CalendarPage";

test("groups by local day, keeps an all-day date on its own day and an already running event on the first", () => {
  const event = (title: string, start: string, allDay = false) => ({ title, start, end: start, all_day: allDay, location: null, calendar: "Home" });
  const days = byDay([event("Later", "2026-12-28T15:00:00"), event("Trip", "2026-12-25", true), event("Party", "2026-12-28", true)], "2026-12-27");
  expect(days.map(([day, list]) => [day, list.map((item) => item.title)])).toEqual([["2026-12-27", ["Trip"]], ["2026-12-28", ["Party", "Later"]]]);
});
