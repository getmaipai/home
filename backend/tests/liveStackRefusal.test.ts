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

// Wired path: the real settings read (getStackUrl) and the real client constructor refuse it.
import { afterEach, beforeEach } from "bun:test";
import { setHouseholdSettingValue } from "@/lib/settings";
import { checkStackUrlAtBoot, assertStackUrlConfigAllowed, getStackUrl, __resetStackEngineForTests } from "@/lib/stackEngine";
import { createStackClient } from "@/lib/stack/client";

let savedAllow: string | undefined;
beforeEach(() => {
  savedAllow = process.env.MAIPAI_ALLOW_LIVE_STACK;
  delete process.env.MAIPAI_ALLOW_LIVE_STACK;
  setHouseholdSettingValue("engines.stack.where", "this_computer");
});
afterEach(() => {
  if (savedAllow === undefined) delete process.env.MAIPAI_ALLOW_LIVE_STACK;
  else process.env.MAIPAI_ALLOW_LIVE_STACK = savedAllow;
  setHouseholdSettingValue("engines.stack.url", "");
  __resetStackEngineForTests();
});

test("a test Home with engines.stack.url on 8770 fails in the settings read and at start, naming the variable", () => {
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
  expect(() => getStackUrl()).toThrow(/MAIPAI_ALLOW_LIVE_STACK/);
  expect(() => assertStackUrlConfigAllowed()).toThrow(/MAIPAI_ALLOW_LIVE_STACK/);
});
test("the client constructor refuses the live port from a non-live data directory", () => {
  expect(() => createStackClient({ baseUrl: "http://127.0.0.1:8770" })).toThrow(/MAIPAI_ALLOW_LIVE_STACK/);
});
test("another port and the override still work through the wired path", () => {
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:9001");
  expect(getStackUrl()).toBe("http://127.0.0.1:9001");
  expect(() => assertStackUrlConfigAllowed()).not.toThrow();
  process.env.MAIPAI_ALLOW_LIVE_STACK = "1";
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
  expect(getStackUrl()).toBe("http://127.0.0.1:8770");
});

test("0.0.0.0, localhost and [::1] on the live port are refused like 127.0.0.1", () => {
  for (const url of ["http://0.0.0.0:8770", "http://localhost:8770", "http://[::1]:8770"]) {
    expect(() => assertStackUrlAllowed(url, "/tmp/dev-data", {})).toThrow(/MAIPAI_ALLOW_LIVE_STACK/);
  }
});
test("a hub with no MAIPAI_DATA_DIR that runs from the install folder is the live hub", () => {
  expect(() => assertStackUrlAllowed("http://127.0.0.1:8770", "/var/root/moved-records", {}, "/usr/local/maipai-home/backend/src/lib")).not.toThrow();
  expect(() => assertStackUrlAllowed("http://127.0.0.1:8770", "/var/root/moved-records", { MAIPAI_DATA_DIR: "/tmp/x" }, "/usr/local/maipai-home/backend/src/lib")).toThrow();
});
test("the boot check warns and never throws", () => {
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
  const warnings: string[] = [];
  expect(() => checkStackUrlAtBoot((m) => warnings.push(m))).not.toThrow();
  expect(warnings.join(" ")).toMatch(/MAIPAI_ALLOW_LIVE_STACK/);
});
