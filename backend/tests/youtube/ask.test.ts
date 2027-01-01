import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../reset-db";
import { setupVideoPeople } from "./extraHelpers";
import { askAboutVideo } from "@/lib/media/youtubeExtras";
import { __setStackClientForTests } from "@/lib/stackEngine";
import * as llm from "@/lib/llm";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("child on an unapproved video makes no Stack or model call", async () => {
  const { child, video } = await setupVideoPeople();
  let stackCalls = 0;
  __setStackClientForTests({ youtubeSession: async () => { stackCalls++; throw new Error("must not run"); } } as never);
  const model = spyOn(llm, "complete");
  expect(await askAboutVideo({ person: child, video, question: "What happens?", position_s: 20 })).toEqual({ summary: null, answer: null, moments: [], recap: null });
  expect(stackCalls).toBe(0); expect(model).not.toHaveBeenCalled();
  model.mockRestore();
});

