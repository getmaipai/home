import { describe, expect, test } from "bun:test";
import { youtubeUrl } from "@/lib/media/youtubeSaved";

describe("saved video source URL validation", () => {
  test("accepts secure video and channel links", () => {
    expect(youtubeUrl("https://youtu.be/abcdefghijk", "link")?.id).toBe("abcdefghijk");
    expect(youtubeUrl("https://www.youtube.com/channel/UC1234567890123456789012", "channel")?.url).toBe("https://www.youtube.com/channel/UC1234567890123456789012");
  });
  test("refuses every non-YouTube or insecure host", () => {
    expect(youtubeUrl("http://youtube.com/watch?v=abcdefghijk", "link")).toBeNull();
    expect(youtubeUrl("https://example.com/watch?v=abcdefghijk", "link")).toBeNull();
  });
});
