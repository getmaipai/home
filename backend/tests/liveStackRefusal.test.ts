import { expect, test } from "bun:test";
import { assertStackUrlAllowed, LIVE_DATA_DIR } from "@/lib/ports";

test("a non-live data directory may not use the live Stack port", () => {
  expect(() => assertStackUrlAllowed("http://127.0.0.1:8770", "/tmp/dev-data", {})).toThrow(/engines\.stack\.url.*MAIPAI_ALLOW_LIVE_STACK/s);
  expect(() => assertStackUrlAllowed("http://localhost:8770/", "/tmp/dev-data", {})).toThrow();
});
test("the live data directory may", () => {
  expect(() => assertStackUrlAllowed("http://127.0.0.1:8770", LIVE_DATA_DIR, {})).not.toThrow();
});
test("the override, another port or another machine is allowed", () => {
  expect(() => assertStackUrlAllowed("http://127.0.0.1:8770", "/tmp/d", { MAIPAI_ALLOW_LIVE_STACK: "1" })).not.toThrow();
  expect(() => assertStackUrlAllowed("http://127.0.0.1:9001", "/tmp/d", {})).not.toThrow();
  expect(() => assertStackUrlAllowed("http://192.0.2.10:8770", "/tmp/d", {})).not.toThrow();
});
test("a moved live Stack port is the one refused", () => {
  expect(() => assertStackUrlAllowed("http://127.0.0.1:8900", "/tmp/d", { MAIPAI_STACK_PORT: "8900" })).toThrow();
});
