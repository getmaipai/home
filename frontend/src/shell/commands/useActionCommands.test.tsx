import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { actionCommandRegistry } from "./registry";
import { runActionCommand, useActionCommands } from "./useActionCommands";

const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).forEach((cleanup) => cleanup()); });

test("registered commands become header actions and run through their command", () => {
  let ran = false;
  cleanups.push(actionCommandRegistry.register({ id: "test:run", title: "Run it", about: "", group: "Test", run: () => { ran = true; } }));
  const hook = renderHook(() => useActionCommands());
  expect(hook.result.current).toContainEqual({ kind: "action", id: "test:run", label: "Run it", disabled: false, disabledReason: undefined });
  runActionCommand("test:run");
  expect(ran).toBe(true);
  hook.unmount();
});

test("a command unavailable in its current context is disabled and cannot run", () => {
  let ran = false;
  cleanups.push(actionCommandRegistry.register({ id: "test:blocked", title: "Blocked", about: "", group: "Test", when: () => false, why: "Open a clip in the Studio first", run: () => { ran = true; } }));
  const hook = renderHook(() => useActionCommands());
  expect(hook.result.current.find((action) => action.id === "test:blocked")).toMatchObject({ disabled: true, disabledReason: "Open a clip in the Studio first" });
  act(() => runActionCommand("test:blocked"));
  expect(ran).toBe(false);
  hook.unmount();
});
