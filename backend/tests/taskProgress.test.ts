import { expect, test } from "bun:test";
import { taskProgress } from "@/lib/taskProgress";

test("a task says where it is in plain words", () => {
  expect(taskProgress([], 0, "working")).toBe("Planning");
  expect(taskProgress(["a", "b", "c"], 1, "working")).toBe("Step 2 of 3: b");
  expect(taskProgress(["a", "b"], 2, "working")).toBe("Writing the result");
  expect(taskProgress(["a", "b"], 1, "waiting")).toBe("Waiting for you");
  expect(taskProgress(["a", "b"], 1, "paused")).toBe("Paused at step 2 of 2");
  expect(taskProgress(["a"], 1, "done")).toBe("Done");
  expect(taskProgress(["a"], 0, "cancelled")).toBe("Stopped");
});
