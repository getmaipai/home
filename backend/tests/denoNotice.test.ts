import { expect, test } from "bun:test";
import { denoMissingNotice } from "@/lib/denoNotice";

test("names the apps that are off and what to do", () => {
  expect(denoMissingNotice(["Music", "News", "Sports", "Almanac"])).toBe("Music, News, Sports and Almanac are off until Deno is installed. Run the installer again; it installs Deno.");
});
test("one app reads as one", () => {
  expect(denoMissingNotice(["Music"])).toBe("Music is off until Deno is installed. Run the installer again; it installs Deno.");
});
test("two apps", () => expect(denoMissingNotice(["Music", "News"])).toStartWith("Music and News are off"));
test("nothing missing, no line", () => expect(denoMissingNotice([])).toBeNull());
