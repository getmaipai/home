import { expect, test } from "bun:test";
import { addSpend, overSpendCap } from "@/lib/spendCap";
const cap = { modelCalls: 10, minutes: 30, pages: 5 };
test("under the cap", () => expect(overSpendCap({ modelCalls: 9, minutes: 29, pages: 4 }, cap)).toEqual([]));
test("reaching a limit counts as over", () => expect(overSpendCap({ modelCalls: 10, minutes: 0, pages: 7 }, cap)).toEqual(["modelCalls", "pages"]));
test("a zero cap means no limit", () => expect(overSpendCap({ modelCalls: 99, minutes: 99, pages: 99 }, { modelCalls: 0, minutes: 0, pages: 0 })).toEqual([]));
test("adds without changing the input", () => { const a = { modelCalls: 1, minutes: 2, pages: 3 }; expect(addSpend(a, { pages: 1 })).toEqual({ modelCalls: 1, minutes: 2, pages: 4 }); expect(a.pages).toBe(3); });
test("ignores negative and non-finite additions", () => expect(addSpend({ modelCalls: 1, minutes: 1, pages: 1 }, { modelCalls: -5, minutes: Number.NaN })).toEqual({ modelCalls: 1, minutes: 1, pages: 1 }));
