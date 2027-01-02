import { expect, test } from "bun:test";
import { landingFor } from "@/shell/landingPreload";

const routes = await Bun.file(new URL("./Routes.tsx", import.meta.url)).text();
const main = await Bun.file(new URL("../main.tsx", import.meta.url)).text();

test("Home and Chat are not bundled into the shell chunk (UI-SPEED-05)", () => {
  expect(routes).not.toMatch(/^import \{[^}]*\bDashboardPage\b[^}]*\} from "@\/shell\/pages\/DashboardPage";/m);
  expect(routes).not.toMatch(/^import \{[^}]*\bChatPage\b[^}]*\} from "@\/shell\/pages\/ChatPage";/m);
  expect(routes).toContain('lazyNamed(loadDashboardPage, "DashboardPage")');
  expect(routes).toContain('lazyNamed(loadChatPage, "ChatPage")');
});

test("the landing page's chunk starts with the shell's, picked by the address", () => {
  expect(main).toContain("preloadLanding(window.location.pathname)");
  expect(landingFor("/")).toBe("home");
  expect(landingFor("/chat")).toBe("chat");
  expect(landingFor("/chat/conv-1")).toBe("chat");
  expect(landingFor("/chatter")).toBeNull();
  expect(landingFor("/settings")).toBeNull();
});
