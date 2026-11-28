import { afterEach, describe, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { classifyWindow } from "@/lib/hearStack";

afterEach(() => __setStackClientForTests(null));
describe("sound event Stack call", () => {
  test("returns event data and maps missing model distinctly", async () => {
    __setStackClientForTests({ audioEvents: async () => ({ data: { events: [{ class: "doorbell", score: 0.9 }] } }) } as never);
    expect(await classifyWindow(new Uint8Array([0, 0]), 16000)).toEqual({ events: [{ class: "doorbell", score: 0.9 }] });
    __setStackClientForTests({ audioEvents: async () => { throw Object.assign(new Error("missing"), { status: 404, code: "component_not_ready" }); } } as never);
    expect(await classifyWindow(new Uint8Array(), 16000)).toEqual({ events: [], status: "not_installed" });
  });
});
