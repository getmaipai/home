import { expect, test } from "bun:test";
import { holidayEvents } from "./calendarExtras";

test("holidays keep their own date on a hub east of UTC", () => {
  const before = process.env.TZ;
  process.env.TZ = "Europe/Paris";
  try {
    const rows = holidayEvents({ country: "FR", kinds: ["public"], from: "2026-12-25", to: "2026-12-25" });
    expect(rows.map((row) => row.start)).toEqual(["2026-12-25"]);
  } finally {
    // bun test runs in UTC with TZ unset; deleting it here would leave the rest of this worker on the machine's own zone.
    process.env.TZ = before ?? "Etc/UTC";
  }
});
