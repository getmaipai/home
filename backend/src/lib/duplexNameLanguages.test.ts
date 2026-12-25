// NAME-RULE and other languages. The word lists (auxiliaries, past verbs, "about" openers) are English. A Spanish line that starts or ends with the name
// never meets them, so it takes the older default: a name at the start or end of a line is a call ("address"). So today a Spanish speaker calling the
// companion IS answered with the judge down, and a Spanish statement about it ("Rivet es muy lindo") is also answered when the name is first or last (2 of 3 below), wrongly. Owner ruling for today:
// do not grow the lists for other languages; this test records the present behavior so a change is seen. Flip the about-lines to not answered when
// Spanish support lands.
import { describe, expect, test } from "bun:test";
import { makeRig } from "@/lib/duplexSpokenRig";

const SPANISH_CALLS = ["Rivet, ¿qué hora es?", "Rivet puedes poner música", "¿qué piensas, Rivet?"];
const SPANISH_ABOUT = ["Rivet es muy lindo", "ayer Rivet bailó con mi hermana", "el robot de mi amigo se llama Rivet"];

async function outcomes(lines: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const line of lines) { const rig = makeRig(); const r = await rig.say(line); out.push(r?.outcome ?? "none"); rig.close(); }
  return out;
}

describe("a name said in Spanish, judge down (present behavior)", () => {
  test("calls are answered by the older name-at-the-edge default", async () => {
    expect(await outcomes(SPANISH_CALLS)).toEqual(["answered", "answered", "answered"]);
  }, 60_000);
  test("statements about the robot are also answered, a known gap", async () => {
    const got = await outcomes(SPANISH_ABOUT);
    console.log("SPANISH about, judge down: " + got.join(", "));
    expect(got).toEqual(["answered", "dropped-not-addressed", "answered"]);
  }, 60_000);
});
