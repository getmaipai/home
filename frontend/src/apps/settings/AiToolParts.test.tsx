// PICTURE-TOOLS-HOME, FEATURE-TOOLS-TAB-01: the tool parts under Settings > Stack > Models, drawn in the Tools tab of the feature that uses each one. The Stack answers `/api/components`; this draws only its "tools" group,
// one row each with what it is for, where it stands and the one action that fits (install it, or remove it), and asks again every few seconds while one is
// downloading. A part that cannot be installed says why in the Stack's own sentence beside a disabled button; no tools for a feature means no Tools tab for it, and a tool no feature claims is drawn once as "Other tools".
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { toolFeaturesOf, useAiToolParts } from "@/apps/settings/AiToolParts";
import type { ComponentRow } from "@/lib/componentsApi";

const realFetch = globalThis.fetch;
let rows: ComponentRow[] = [];
let calls: string[] = [];

/** One component as `/api/components` answers it, with only what a test cares about changed. */
const tool = (over: Partial<ComponentRow> & { id: string }): ComponentRow => ({
  label: over.label ?? "Remove background", summary: "Takes the background out of a picture.", group: "tools", kind: "model",
  state: "notInstalled", size_bytes: 1_000_000, download_bytes: 0, full_bytes: 1_000_000, required_free_bytes: 2_000_000,
  plan_need: "optional", requirement: "optional", requirement_reason: null, last_used_at: null, used_by: [], depends_on: [],
  job: null, percent: null, failure: null, can_install: true, install_block: null, can_uninstall: false, uninstall_block: null, ...over,
});

beforeEach(() => {
  rows = []; calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(typeof input === "string" ? input : input.toString(), "http://localhost").pathname;
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path}`);
    if (method === "GET" && path === "/api/components") return Response.json({ stack: "ok", message: null, tier: null, free_disk_bytes: null, disk_margin_bytes: 0, installed_bytes: 0, components: rows });
    if (method === "POST" && /^\/api\/components\/[^/]+\/install$/.test(path)) return Response.json({ job: "job-1", component: decodeURIComponent(path.split("/")[2]!) });
    if (method === "DELETE" && /^\/api\/components\/[^/]+$/.test(path)) return Response.json({ component: decodeURIComponent(path.split("/")[2]!), freed_bytes: 0, removed: true });
    return Response.json({ error: `unscripted ${method} ${path}`, code: "unscripted" }, { status: 500 });
  }) as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

/** Draws what the Models page would hand its feature sheets: the Pictures tab's tools, then the parts nobody claims. */
function Harness({ feature = "pictures" }: { feature?: string }) { const parts = useAiToolParts(); return <>{parts.forFeature(feature)}{parts.other}</>; }
const open = (feature?: string) => renderWithQueryClient(<Harness feature={feature} />);
const loaded = async (view: ReturnType<typeof open>) => { await waitFor(() => expect(calls).toContain("GET /api/components")); return view; };

describe("the tool parts", () => {
  test("a tool that is not installed offers Install, and pressing it asks the Stack to install that part", async () => {
    rows = [tool({ id: "remove-background" })];
    const view = await loaded(open());
    const row = await view.findByTestId("picture-tool-remove-background");
    expect(row.textContent).toContain("Not installed");
    fireEvent.click(view.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(calls).toContain("POST /api/components/remove-background/install"));
  });

  test("an installed tool offers Remove, and pressing it asks the Stack to take that part off", async () => {
    rows = [tool({ id: "upscale", label: "Upscale", state: "installed", can_install: false, install_block: null, can_uninstall: true })];
    const view = await loaded(open());
    const row = await view.findByTestId("picture-tool-upscale");
    expect(row.textContent).toContain("Installed");
    expect(view.queryByRole("button", { name: "Install" })).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls).toContain("DELETE /api/components/upscale"));
  });

  test("a tool that is downloading says how far it has got", async () => {
    rows = [tool({ id: "erase", label: "Erase", state: "installing", percent: 40, can_install: false })];
    const view = await loaded(open());
    expect((await view.findByTestId("picture-tool-erase")).textContent).toContain("Installing 40%");
  });

  test("a tool that stopped says so with the Stack's line about what went wrong", async () => {
    rows = [tool({ id: "depth", label: "Depth", state: "failed", failure: "The download stopped halfway.", can_uninstall: true })];
    const view = await loaded(open());
    expect((await view.findByTestId("picture-tool-depth")).textContent).toContain("Failed");
    expect(view.getByText("The download stopped halfway.")).toBeTruthy();
  });

  test("a tool that cannot be installed yet shows why beside a disabled button", async () => {
    rows = [tool({ id: "remove-background", can_install: false, install_block: "Not enough free space on this computer." })];
    const view = await loaded(open());
    expect((await view.findByTestId("picture-tool-remove-background")).textContent).toContain("Not enough free space on this computer.");
    expect((view.getByRole("button", { name: "Install" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("only the tools group is drawn, and no tools at all means nothing is drawn", async () => {
    rows = [tool({ id: "chat-model", group: "chat", label: "Chat model" })];
    const withOtherGroup = await loaded(open());
    expect(withOtherGroup.queryByTestId("feature-tools-pictures")).toBeNull();
    expect(withOtherGroup.queryByTestId("other-tools")).toBeNull();
    cleanup();
    rows = [tool({ id: "image-tools", label: "Image editor" }), tool({ id: "chat-model", group: "chat", label: "Chat model" })];
    const withTools = await loaded(open());
    expect(await withTools.findByTestId("feature-tools-pictures")).toBeTruthy();
    expect(withTools.queryByText("Chat model")).toBeNull();
  });

  test("each tool is drawn under the features that use it, and a tool no feature claims is drawn once as other tools", async () => {
    rows = [tool({ id: "image-tools", label: "Image editor" }), tool({ id: "fpcalc", label: "Chromaprint" }), tool({ id: "mystery", label: "Mystery part" })];
    const pictures = await loaded(open("pictures"));
    const mine = await pictures.findByTestId("feature-tools-pictures");
    expect(mine.textContent).toContain("Image editor");
    expect(mine.textContent).not.toContain("Chromaprint");
    expect((await pictures.findByTestId("other-tools")).textContent).toContain("Mystery part");
    cleanup();
    const music = await loaded(open("music"));
    expect((await music.findByTestId("feature-tools-music")).textContent).toContain("Chromaprint");
    expect(music.queryByTestId("feature-tools-pictures")).toBeNull();
  });

  test("a part is mapped to features by its Stack id", () => {
    const row = (id: string) => tool({ id });
    expect(toolFeaturesOf(row("ffmpeg"))).toEqual(["video", "music", "voice"]);
    expect(toolFeaturesOf(row("seedvr2-3b"))).toEqual(["pictures", "video"]);
    expect(toolFeaturesOf(row("tool-look"))).toEqual(["vision"]);
    expect(toolFeaturesOf(row("unknown-part"))).toEqual([]);
  });
  test("VOICES-02b3: until the Stack lists the starter voices part, the Voice tab shows a plain pending row with no Install button", async () => {
    rows = [];
    const view = await loaded(open("voice"));
    const row = await view.findByTestId("starter-voices-pending");
    expect(row.textContent).toContain("Starter voices");
    expect(row.textContent).toMatch(/not ready yet/i);
    expect(view.queryByRole("button", { name: "Install" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/pinned|sha|clip/i);
  });

  test("VOICES-02b3: once the Stack lists starter-voices it is drawn as a normal row in the Voice tab and no pending row remains", async () => {
    rows = [tool({ id: "starter-voices", label: "Starter voices" })];
    const view = await loaded(open("voice"));
    expect((await view.findByTestId("picture-tool-starter-voices")).textContent).toContain("Not installed");
    expect(view.queryByTestId("starter-voices-pending")).toBeNull();
  });
});
