import { expect, test } from "bun:test";
import { pushHostAllowed } from "@/lib/pushHostAllowed";

test("only the known browser push services are called", () => {
  expect(pushHostAllowed("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
  expect(pushHostAllowed("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
  expect(pushHostAllowed("https://web.push.apple.com/abc")).toBe(true);
  expect(pushHostAllowed("https://wns2-par02p.notify.windows.com/w/?token=x")).toBe(true);
  expect(pushHostAllowed("https://fcm.googleapis.com.example.com/x")).toBe(false);
  expect(pushHostAllowed("http://fcm.googleapis.com/x")).toBe(false);
  expect(pushHostAllowed("junk")).toBe(false);
});
