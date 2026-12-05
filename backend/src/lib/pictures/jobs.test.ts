import { expect, test } from "bun:test";
import { __pictureQueueHelpersForTests } from "./jobs";

test("picture queue typical time uses a household median and waits for three samples", () => {
  expect(__pictureQueueHelpersForTests.measuredMedian([11, 30])).toBeUndefined();
  expect(__pictureQueueHelpersForTests.measuredMedian([30, 12, 18, 0, Infinity])).toBe(18);
});

test("local likeness work starts queued for household admission", () => {
  expect(__pictureQueueHelpersForTests.initialPictureState(async () => [])).toBe("queued");
});

test("queued edit byte closures have a bounded oldest-first retention window", () => {
  expect(__pictureQueueHelpersForTests.maxPendingSubmits).toBe(32);
  const jobs = Array.from({ length: 33 }, (_, i) => ({ id: `job-${i}`, createdAt: new Date(i * 1000).toISOString() }));
  expect(__pictureQueueHelpersForTests.overflowIds(jobs.map((job) => job.id), 31, jobs)).toEqual(["job-0", "job-1"]);
});
