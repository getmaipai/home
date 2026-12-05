import { describe, expect, test } from "bun:test";
import { plainFailure, splitIdea } from "@/lib/music/lyricsWriter";

describe("plain lyric checks", () => {
  test("splits the final style marker", () => {
    expect(splitIdea("a worker finds a hidden danger. Style: heavy metal, palm-muted riffs, double bass")).toEqual({
      topic: "a worker finds a hidden danger.", style: "heavy metal, palm-muted riffs, double bass",
    });
  });

  test("flags music words unless music is the topic", () => {
    const lyrics = "[Verse]\nI play my guitar\nThe riff is loud\n[Chorus]\nI hear the guitar\nI love that riff";
    expect(plainFailure(lyrics, "a worker finds a hidden danger")).toContain("instruments");
    expect(plainFailure(lyrics, "a person learning to play guitar")).toBeNull();
  });

  test("flags cliché density and similes", () => {
    const cliches = "[Verse]\nFire, shadows, thunder, broken wings, endless night, lost in the dark, burning desire, crystal tears, fading light, chasing dreams, dancing in the rain, world of pain";
    expect(plainFailure(cliches, "a person walks home")).toContain("stock phrases");
    const similes = "[Verse]\nYou run like a deer\nYou hide as if the room were safe\n[Chorus]\nI stay here\nWe wait all day";
    expect(plainFailure(similes, "a person waits")).toContain("similes");
  });

  test("accepts a natural rhyme and rejects a four-line section with no rhyme", () => {
    expect(plainFailure("[Verse]\nI walk beside the rain\nWe take the window train\n[Chorus]\nI will be here today\nYou know the way", "a person travels")).toBeNull();
    expect(plainFailure("[Verse]\nI walk beside the rain\nWe take the window train\nI wake and greet the day\nWe head along the way", "a person travels")).toBeNull();
    expect(plainFailure("[Verse]\nI walk beside the river\nWe stop beside the station\nI wake beside the kitchen\nWe leave before the summer", "a person travels")).toBeNull();
    expect(plainFailure("[Verse]\nWe walk by the river\nWe wait at the station\nWe sit in the kitchen\nWe leave in the morning", "a person travels")).toContain("rhyme");
  });
});
