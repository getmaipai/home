import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PACKAGES_DIR } from "@/lib/paths";

const readPage = (app: string) => JSON.parse(readFileSync(join(PACKAGES_DIR, app, "pages", "create.json"), "utf8"));
const nodes = (items: any[]): any[] => items.flatMap((node) => [node, ...nodes(node.aside ?? []), ...nodes(node.main ?? []), ...(node.tabs ?? []).flatMap((tab: any) => nodes(tab.body ?? []))]);

test("Video and Image Create use the reviewed structured brief route with declared apply keys", () => {
  for (const [app, surface, apply] of [["video", "video", ["prompt", "look", "camera", "orientation"]], ["image", "image", ["prompt", "look", "shape"]]] as const) {
    const prompt = nodes(readPage(app).body).find((node) => node.type === "prompt_bar");
    expect(prompt?.brief).toEqual({ route: "/api/composer/brief", apply });
    expect(prompt?.writer?.surface).toBe(surface);
    expect(prompt?.writer?.target).toBe("/api/composer/brief");
  }
});

