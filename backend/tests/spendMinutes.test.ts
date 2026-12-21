import { expect, test } from "bun:test";
import { minutesSpent } from "@/lib/spendCap";
test("a started minute counts", () => expect(minutesSpent(0, 1)).toBe(1));
test("whole minutes round up", () => expect(minutesSpent(0, 60_001)).toBe(2));
test("no time is zero", () => expect(minutesSpent(5, 5)).toBe(0));
test("a clock that went back is zero", () => expect(minutesSpent(10, 0)).toBe(0));
