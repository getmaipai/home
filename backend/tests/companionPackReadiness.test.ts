import { afterEach, describe, expect, test } from "bun:test";
import { packReadiness } from "@/lib/companionPackMaker";
import { __setVideoStatusForTests, readyVideoStatusForTests } from "@/lib/videos/ready";
import { __setPictureStatusForTests, readyStatusForTests } from "@/lib/pictures/ready";

afterEach(() => { __setVideoStatusForTests(undefined); __setPictureStatusForTests(undefined); });

describe("pack readiness follows the video lane of the person who asks", () => {
  test("an adult can make a pack when only LTX-2.5 is installed (the quick model is not)", async () => {
    __setPictureStatusForTests(readyStatusForTests());
    __setVideoStatusForTests(readyVideoStatusForTests({ quickMissing: true, ltx25: "ready" }));
    expect(await packReadiness("stylised", true)).toBeNull();
  });
  test("a person on the quick lane still needs the quick model", async () => {
    __setPictureStatusForTests(readyStatusForTests());
    __setVideoStatusForTests(readyVideoStatusForTests({ quickMissing: true, ltx25: "ready" }));
    expect(await packReadiness("stylised", false)).not.toBeNull();
  });
});
