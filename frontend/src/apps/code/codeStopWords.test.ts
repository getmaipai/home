import { expect, test } from "bun:test";
import { stopWords } from "./codeTranscript";

test("a session stopped by a time limit, idleness or a quiet agent says why, not 'a problem on this computer'", () => {
  expect(stopWords("error", "session_max_time")).toContain("time limit");
  expect(stopWords("error", "session_idle_stop")).toContain("unused");
  expect(stopWords("error", "quiet_stop")).toContain("quiet");
  for (const code of ["session_max_time", "session_idle_stop", "quiet_stop"]) expect(stopWords("error", code)).not.toContain("problem on this computer");
});
