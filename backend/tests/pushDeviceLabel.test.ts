import { expect, test } from "bun:test";
import { pushDeviceLabel } from "@/lib/pushDeviceLabel";

test("a device is named in plain words", () => {
  expect(pushDeviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19 Safari/604.1")).toBe("Safari on iPhone");
  expect(pushDeviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/140 Safari/537.36")).toBe("Chrome on Mac");
  expect(pushDeviceLabel("Mozilla/5.0 (Windows NT 10.0) Firefox/141")).toBe("Firefox on Windows");
  expect(pushDeviceLabel("")).toBe("A browser");
});
