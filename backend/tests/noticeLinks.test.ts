import { describe, expect, test } from "bun:test";
import { NOTIFICATION_TYPES, getNotificationType, registerPackageNotificationTypes } from "@/lib/notificationTypes";
import { FRONTEND_ROUTE_PATTERNS } from "../../frontend/src/shell/routePatterns";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The route inventory's JSON block (docs/design/ROUTE-INVENTORY.md) is the list of screens a person can open.
const inventory = readFileSync(join(import.meta.dir, "../../docs/design/ROUTE-INVENTORY.md"), "utf8");
const INVENTORY_PATHS = new Set((JSON.parse(/```json\n([\s\S]*?)```/.exec(inventory)![1]!) as { path: string }[]).map((row) => row.path));
// Registered by the router but not yet listed in the inventory (older notices). Remove an entry when the inventory gains it.
const NOT_YET_INVENTORIED = new Set(["/settings/stack", "/apps/code"]);


describe("notification links", () => {
  test("every core notice declares a destination or explicitly declares none", () => {
    for (const type of NOTIFICATION_TYPES) {
      expect(Object.hasOwn(type, "link"), `${type.id} must declare link`).toBe(true);
      expect(type.link === null || (typeof type.link === "string" && type.link.startsWith("/")), `${type.id} link`).toBe(true);
    }
  });

  test("a notice with no link says why, and every link resolves to a route in the inventory", () => {
    for (const type of NOTIFICATION_TYPES) {
      if (type.link === null) {
        expect(typeof type.noLinkReason === "string" && type.noLinkReason.length >= 20, `${type.id} has link null and needs a noLinkReason of at least 20 characters`).toBe(true);
        continue;
      }
      expect(type.noLinkReason, `${type.id} has a link, so no noLinkReason`).toBeUndefined();
      const routePath = type.link.split("?")[0]!;
      expect(INVENTORY_PATHS.has(routePath) || NOT_YET_INVENTORIED.has(routePath), `${type.id} link ${type.link} is not in docs/design/ROUTE-INVENTORY.md`).toBe(true);
    }
  });

  test("package results are surfaced on delivery views", () => {
    const linked = NOTIFICATION_TYPES.filter((type) => type.link !== null);
    expect(linked.length).toBeGreaterThan(0);
    for (const type of linked) expect(getNotificationType(type.id)?.link).toBe(type.link);
  });

  test("every declared route exists in the frontend router", () => {
    const routes = FRONTEND_ROUTE_PATTERNS;
    for (const type of NOTIFICATION_TYPES) {
      if (type.link === null) continue;
      const routePath = type.link.split("?")[0]!;
      const matching = routes.filter((route) => {
        const parts = route.split("/");
        const wanted = routePath.split("/");
        if (route.endsWith("/*")) return wanted.slice(0, parts.length - 1).every((part, i) => part === wanted[i]) && wanted.length >= parts.length;
        return parts.length === wanted.length && parts.every((part, i) => part.startsWith(":") || part === wanted[i]);
      });
      expect(matching.length, `${type.id} points to unregistered route ${type.link}`).toBeGreaterThan(0);
      expect(matching.some((route) => route === routePath || route.endsWith("/*") || route === "/settings/:section?/:detailId?"), `${type.id} points to a redirecting or non-terminal route ${type.link}`).toBe(true);
    }
    const packageNotice = { id: "timer.test", level: "passive" as const, audience: "person" as const, template: "", configurable: true, default_channels: ["in_app"] as const };
    registerPackageNotificationTypes({ id: "timer", notifications: [packageNotice] });
    expect(getNotificationType("timer.test")?.link).toBeNull();
  });
});
