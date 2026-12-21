import { expect, test } from "bun:test";
import { setPushDevice } from "@/lib/pushDevices";

test("push is opt in per device and only https endpoints are kept", () => {
  const on = setPushDevice([], "d1", "https://push.example.com/a");
  expect(on).toEqual([{ deviceId: "d1", endpoint: "https://push.example.com/a" }]);
  expect(setPushDevice(on, "d1", "https://push.example.com/b")).toEqual([{ deviceId: "d1", endpoint: "https://push.example.com/b" }]);
  expect(setPushDevice(on, "d1", null)).toEqual([]);
  expect(setPushDevice(on, "d2", "http://push.example.com/a")).toEqual(on);
  expect(setPushDevice(on, "d2", "not a url")).toEqual(on);
  expect(on).toHaveLength(1);
});
