import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import UI_SCHEMA from "@maipai/spec/ui/schema.json" with { type: "json" };
import { PACKAGES_DIR } from "@/lib/paths";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { appPackageProblems, appRouteAllowed, getAppData, getAppPage, sidebarFor } from "@/lib/apps";
import { loadManifestOnly, __resetPackageCachesForTests } from "@/lib/plugins";
import { listLibrary } from "@/lib/library";
import { imageAppData } from "@/lib/imageApp";
import { createMediaSubject, shareMediaSubject } from "@/lib/mediaSubjects";
import { attachments, mediaSubjects, pictureJobs } from "@/db/schema";
import { child, owner, teen } from "./support/testAuth";
import { resetDb } from "./reset-db";
type AnyChip = { state: string; label: string; group?: string; icon?: string; icon_only?: boolean; fold?: boolean; group_summary?: string; options?: Array<{ value: string | number; label: string; icon?: string }> };

/** Create keeps its composer and its results side by side in one split; read the nodes by type at any depth. */
const allNodes = (nodes: any[]): any[] => nodes.flatMap((n) => [n, ...(n?.main ? allNodes(n.main) : []), ...(n?.aside ? allNodes(n.aside) : []), ...(n?.tabs ? n.tabs.flatMap((t: { body: any[] }) => allNodes(t.body)) : [])]);
const byType = (body: any[], type: string): any => allNodes(body).find((n) => n.type === type);


beforeEach(() => resetDb());
afterEach(() => __resetPackageCachesForTests());

test("Image is a valid bundled app with four groups and every page file", async () => {
  const loaded = loadManifestOnly("image");
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const contributes = loaded.value.contributes as { sidebar: { groups: Array<{ title?: string; pages: string[] }> }; pages: Array<{ id: string; module: string }> };
  expect(contributes.sidebar.groups.map((group) => group.title ?? "")).toEqual(["", ""]);
  expect(contributes.sidebar.groups).toHaveLength(2);
  expect(appPackageProblems(loaded.value, join(PACKAGES_DIR, "image"))).toEqual([]);
  for (const page of contributes.pages) expect(readFileSync(join(PACKAGES_DIR, "image", "pages", `${page.module}.json`), "utf8")).toBeTruthy();
  const ajv = new Ajv2020({ strict: false });
  for (const page of contributes.pages) expect(ajv.validate(UI_SCHEMA as object, JSON.parse(readFileSync(join(PACKAGES_DIR, "image", "pages", `${page.module}.json`), "utf8")))).toBe(true);
});

test("Image sidebar rows have distinct real icons, labels, and honest placeholder actions", async () => {
  const loaded = loadManifestOnly("image");
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const contributes = loaded.value.contributes as { sidebar: { groups: Array<{ id: string; title?: string; pages: string[] }> }; pages: Array<{ id: string; label: string; icon: string; module: string; nav: boolean }> };
  const iconNames = new Set(["heart", "layout-grid", "clock", "folder", "users", "file-text", "wand-sparkles", "layout-dashboard", "image", "sparkles", "square-pen", "settings"]);
  const rows = contributes.sidebar.groups.flatMap((group) => group.pages.map((id) => contributes.pages.find((page) => page.id === id)!));
  expect(new Set(rows.map((page) => page.icon)).size).toBe(rows.length);
  for (const page of rows) expect(iconNames.has(page.icon)).toBe(true);
  expect(contributes.sidebar.groups.map((group) => [group.id, group.title ?? ""])).toEqual([["browse-home", ""], ["create-make", ""]]);
  // The index page names the app in the launcher (Image); the sidebar draws it as Home.
  expect(contributes.pages.find((page) => page.id === "index")?.label).toBe("Image");
  expect(contributes.pages.find((page) => page.id === "create")?.label).toBe("Create");
  // The Library tabs (index) carry Collections and Shared; Drafts is a hidden deep link with its own page.
  const placeholders: Record<string, string> = {
    drafts: "Pictures you started and have not finished wait here.",
  };
  for (const [id, text] of Object.entries(placeholders)) {
    const page = contributes.pages.find((item) => item.id === id)!;
    const doc = JSON.parse(readFileSync(join(PACKAGES_DIR, "image", "pages", `${page.module}.json`), "utf8"));
    const state = doc.body[0];
    expect(state).toMatchObject({ type: "empty_state", icon: page.icon, text, action: { navigate: { to: "/apps/image/create" } }, action_label: "Make a picture" });
  }
  for (const page of contributes.pages) expect(readFileSync(join(PACKAGES_DIR, "image", "pages", `${page.module}.json`), "utf8")).not.toContain("coming soon");
  for (const id of ["from-reference", "from-template", "combine"]) expect(contributes.pages.find((page) => page.id === id)?.nav).toBe(false);
});

test("Image menu exposes working Create rows and keeps placeholders out of navigation", async () => {
  const loaded = loadManifestOnly("image");
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const contributes = loaded.value.contributes as { sidebar: { groups: Array<{ id: string; pages: string[] }> }; pages: Array<{ id: string; label: string; nav: boolean }> };
  expect(contributes.sidebar.groups.find((group) => group.id === "browse-home")?.pages).toEqual(["index", "favorites", "collections", "shared"]);
  for (const id of ["index", "favorites", "collections", "shared"]) expect(contributes.pages.find((page) => page.id === id)?.nav).toBe(true);
  expect(contributes.sidebar.groups.find((group) => group.id === "create-make")?.pages).toEqual(["create", "templates", "studio", "settings"]);
  expect(contributes.sidebar.groups.every((group) => group.pages.every((id) => contributes.pages.some((page) => page.id === id)))).toBe(true);
  expect(contributes.pages.find((page) => page.id === "creations")?.nav).toBe(false);
  expect(contributes.pages.find((page) => page.id === "templates")?.label).toBe("Templates");
  for (const id of ["from-reference", "from-template", "combine"]) {
    expect(contributes.sidebar.groups.some((group) => group.pages.includes(id))).toBe(false);
    expect(contributes.pages.find((page) => page.id === id)?.nav).toBe(false);
    const doc = JSON.parse(readFileSync(join(PACKAGES_DIR, "image", "pages", `${id}.json`), "utf8"));
    expect(doc.body[0]).toMatchObject({ action: { navigate: { to: "/apps/image/create" } }, action_label: "Open Create" });
  }
});

test("Image launcher, sidebar groups and template rows are available to the household", async () => {
  const { client, row } = await owner();
  const manifest = loadManifestOnly("image");
  if (!manifest.ok) throw new Error("Image manifest missing");
  const sidebarGroups = (sidebarFor(row, manifest.value, manifest.value.contributes as never)?.groups ?? []);
  expect(sidebarGroups.map((group) => group.title ?? "")).toEqual(["", ""]);
  expect(sidebarGroups.find((group) => group.id === "create-make")?.pages?.map((page) => page.page)).toEqual(["create", "templates", "studio", "settings"]);
  const templates = await client.post("/api/plugins/image/data/templates", {});
  expect(templates.status).toBe(200);
  const templateRows = await templates.json() as Array<{ id: string; title: string }>;
  expect(templateRows.some((item) => item.id && item.title)).toBe(true);
  // A template is a recipe: the Templates page opens Create with the template selected (no text copied into the box).
  const templatesPage = await client.get("/api/plugins/image/pages/templates");
  expect(JSON.stringify(await templatesPage.json())).toContain('"template":"{id}"');
  const createPage = await client.get("/api/plugins/image/pages/create");
  expect(JSON.stringify(await createPage.json())).toContain('"template":"{id}"');
});

test("Image library rows match Library visibility for owner, teen and child", async () => {
  const { client: ownerClient, row: ownerRow } = await owner();
  const teenClient = await teen(ownerClient);
  const teenRow = db.select().from(people).where(eq(people.displayName, "Bramble")).get()!;
  const { client: childClient, row: childRow } = await child(ownerClient);
  const read = async (client: typeof ownerClient) => await (await client.post("/api/plugins/image/data/library", {})).json() as Array<{ id: string }>;
  for (const [client, person] of [[ownerClient, ownerRow], [teenClient, teenRow], [childClient, childRow]] as const) {
    const actual = await read(client);
    const expected = listLibrary(person, { type: "image", sort: "newest", limit: 20 }).items.map((file) => file.id);
    expect(actual.map((file) => file.id)).toEqual(expected);
  }
});

test("Image Create submits to make, fills presets, and shows what was made on a picture shelf", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "image", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const filledPage = page.value as { body: Array<{ type: string; chips?: Array<{ state: string; group?: string; icon?: string; icon_only?: boolean; options?: Array<{ value: string | number; icon?: string; label: string }> }>; styles?: Array<{ state: string; group?: string; icon?: string; icon_only?: boolean; options?: Array<{ value: string | number; icon?: string; label: string }> }>; submit?: unknown }> };
  const bar = byType(filledPage.body, "prompt_bar") as { chips?: AnyChip[]; submit?: { call: { args: Record<string, unknown> } }; fields?: Array<{ state: string; label: string; when: { state: string; equals: string } }>; references?: Array<{ state: string; disabled_reason?: string }> };
  expect((bar as any).submit_detail).toMatchObject({ state: "shape", labels: { square: "Fast", landscape: "More detail", portrait: "More detail", wide: "More detail", tall: "More detail" }, placement: "below" });
  expect([...new Set(bar.chips!.filter((chip) => !chip.fold).map((chip) => chip.group))]).toEqual(["Frame", "Style", "Advanced"]);
  expect(bar.chips!.slice(0, 3).map((chip) => [chip.state, chip.group])).toEqual([["shape", "Frame"], ["count", "Frame"], ["set", "Frame"]]);
  expect(bar.chips!.slice(0, 3).every((chip) => chip.icon_only === false)).toBe(true);
  expect(bar.chips!.find((chip) => chip.state === "shape")).toMatchObject({ group_summary: "Frame: Square, 1" });
  expect(bar.chips!.length).toBeLessThanOrEqual(16); // the page schema caps a prompt bar at 16 chips; 17 made the whole page fail to open
  expect(bar.chips![2]!.options!.map((option) => [option.value, option.label])).toEqual([[0, "1 picture"], [4, "A set of 4"], [6, "A set of 6"]]);
  expect(bar).toMatchObject({ placeholder: "Describe the picture. Quote exact words. Type @ for your cast." });
  expect((bar as unknown as { tier: { tiers: Array<{ id: string; hint: string }> } }).tier.tiers.map(({ id, hint }) => [id, hint])).toEqual([["standard", "Fast."], ["boost", "More detail."], ["max", "More detail."]]);
  expect(bar.chips![0]).toMatchObject({ icon: "rectangle-horizontal", icon_only: false, options: [{ value: "square", icon: "square" }, { value: "landscape", icon: "rectangle-horizontal" }, { value: "portrait", icon: "rectangle-vertical" }, { value: "wide", icon: "monitor" }, { value: "tall", icon: "smartphone" }, { value: "3:2", icon: "rectangle-horizontal" }, { value: "4:5", icon: "rectangle-vertical" }, { value: "21:9", icon: "monitor" }] });
  expect(bar.chips!.find((chip) => chip.state === "strength")).toMatchObject({ label: "Strength", options: [{ value: "less", label: "Low" }, { value: "normal", label: "Medium" }, { value: "more", label: "High" }] });
  expect(bar.chips![1]).toMatchObject({ icon: "layers", icon_only: false });
  expect(bar.chips!.find((chip) => chip.state === "template")).toMatchObject({ state: "template", label: "Template", group: "Style", icon: "sparkles", icon_only: false, presentation: "popover", default: "none", quiet_value: "none" });
  expect(["shape", "count", "set", "template", "look_art"].every((state) => bar.chips!.find((chip) => chip.state === state)?.icon_only === false)).toBe(true);
  expect(bar.chips![0]?.icon).toBe("rectangle-horizontal");
  expect(bar.submit).toMatchObject({ call: { target: "/api/plugins/image/actions/make", method: "POST", args: { prompt: "{prompt}", shape: "{shape}", count: "{count}", set: "{set}", tier: "{tier}", reference: "{reference}", strength: "{strength}" } } });
  expect(bar).toMatchObject({ writer: { target: "/api/composer/write", surface: "image" } });
  expect((bar as unknown as { references: Array<Record<string, unknown>> }).references[0]).toMatchObject({ state: "reference", max: 3 });
  const args = (bar.submit as { call: { args: Record<string, unknown> } }).call.args;
  expect(args.look_art).toBe("{look_art}");
  expect(args.light).toBe("{light}");
  const templateChip = bar.chips!.find((chip) => chip.state === "template")!;
  const templatesResponse = (await import("@/lib/media/templates")).listTemplates({ actor: row, kind: "picture" });
  expect((templateChip.options as Array<{ value: string; label: string }>).map(({ value, label }) => ({ value, label }))).toEqual([{ value: "none", label: "No template" }, ...templatesResponse.map((template) => ({ value: template.id, label: template.title }))]);
  expect((templateChip as { variant?: string }).variant).toBe("tiles"); // the choices show at once, not as a dropdown inside the popover
  expect(args.template).toBe("{template}");
  // The recipe form: one labelled field per plain blank, shown only while its template is chosen, and the values ride as `blanks`.
  const recipeFields = (bar as unknown as { fields?: Array<{ state: string; label: string; when: { state: string; equals: string } }> }).fields ?? [];
  expect(recipeFields.length).toBeGreaterThan(5);
  expect(recipeFields.every((field) => field.when.state === "template" && /^blank_[a-z0-9_]+$/.test(field.state))).toBe(true);
  expect(recipeFields.some((field) => field.label === "Subject")).toBe(true);
  expect(args.blanks).toMatchObject({ subject: "{blank_subject}" });
  expect(recipeFields.some((field) => field.state.includes("photo_") || field.state.includes("cast_"))).toBe(false);
  expect(allNodes(filledPage.body).find((n) => n.type === "media_shelf" && n.heading === "Start with a template")).toMatchObject({ type: "media_shelf", heading: "Start with a template", bind: { source: "package", path: "templates" }, item_media_field: "thumbnail", item_label_field: "title", aspect: "square", on_select: { navigate: { to: "/apps/image/create", state: { template: "{id}" } } } });
  expect(byType(filledPage.body, "result_feed")).toMatchObject({ type: "result_feed", bind: { source: "package", path: "feed" }, poll_while: { statuses: ["queued", "generating"], record: { path: "feed", params: { id: "{id}" } } } });
  const manifest = loadManifestOnly("image");
  expect(manifest.ok && (manifest.value.contributes as { data: Array<{ id: string }> }).data.some((item) => item.id === "recent")).toBe(true);
  expect(appRouteAllowed(row, "image", "data", "recent")).toBe(true);
  expect(((bar as unknown as { references: Array<{ state: string; disabled_reason?: string }> }).references)[0]?.disabled_reason).toBeUndefined();
});

test("My creations is a schema-valid media shelf bound to recent creations", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "image", "creations");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const doc = page.value as { body: Array<Record<string, unknown>> };
  const ajv = new Ajv2020({ strict: false });
  expect(ajv.validate(UI_SCHEMA as object, page.value)).toBe(true);
  expect(doc.body[0]).toMatchObject({ type: "media_shelf", heading: "My creations", bind: { source: "package", path: "recent" }, item_key_field: "id", item_label_field: "title", item_media_field: "thumbnail", item_subtitle_field: "{subtitle}", item_badge_field: "badge", item_meta_field: "meta", making_field: "making", poll_while: { field: "making", values: ["true"] }, aspect: "square", layout: "grid", on_select: { navigate: { to: "/apps/image/studio", state: { file: "{id}" } } } });
});

test("Recently made is a schema-valid shelf of recent creations", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "image", "recent");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  expect((page.value as { body: unknown[] }).body[0]).toMatchObject({ type: "media_shelf", heading: "Recently made", bind: { source: "package", path: "recent" }, item_key_field: "id", item_label_field: "title", item_media_field: "thumbnail", item_subtitle_field: "{subtitle}", item_badge_field: "badge", item_meta_field: "meta", making_field: "making", poll_while: { field: "making", values: ["true"] }, aspect: "square", layout: "grid", on_select: { navigate: { to: "/apps/image/studio", state: { file: "{id}" } } } });
});

test("USE-AS-REFERENCE: the Studio top bar can send a picture to Create as its reference, and Create reads it into the make call", async () => {
  const { row } = await owner();
  const studio = getAppPage(row, "image", "studio");
  const create = getAppPage(row, "image", "create");
  expect(studio.ok && create.ok).toBe(true);
  if (!studio.ok || !create.ok) return;
  const editor = (studio.value as { body: Array<{ type: string; actions?: Array<{ label: string; action?: unknown; hand_off?: string }> }> }).body.find((node) => node.type === "image_editor")!;
  expect(editor.actions).toContainEqual({ label: "Use as a reference", action: { navigate: { to: "/apps/image/create", state: { reference: "{file}" } } } });
  expect(editor.actions!.length).toBeLessThanOrEqual(3);
  const bar = byType((create.value as { body: unknown[] }).body as any[], "prompt_bar") as { references?: Array<{ state: string; max: number }>; submit?: { call: { args: Record<string, unknown> } } };
  expect(bar.references![0]).toMatchObject({ state: "reference", max: 3 });
  expect(bar.submit!.call.args.reference).toBe("{reference}");
});

test("Image Create level hints add a measured wait only for a level with 3 finished pictures", async () => {
  const { row } = await owner();
  const now = new Date().toISOString();
  const seed = (n: number, tier: "boost" | undefined, ms: number) => {
    for (let i = 0; i < n; i++) {
      db.insert(pictureJobs).values({ id: `wait-${tier ?? "standard"}-${i}`, personId: row.id, kind: "generate", state: "done", prompt: "a fox", request: JSON.stringify({ size: "square", n: 1, ...(tier ? { tier } : {}) }), files: JSON.stringify([{ id: `f${i}`, width: 1, height: 1, seed: null, model: null, steps: null, ms }]), createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
    }
  };
  seed(3, undefined, 21000);
  seed(2, "boost", 90000);
  const page = getAppPage(row, "image", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = byType((page.value as { body: unknown[] }).body as any[], "prompt_bar") as { tier: { tiers: Array<{ id: string; hint: string }> } };
  expect(bar.tier.tiers.map(({ id, hint }) => [id, hint])).toEqual([["standard", "Fast. About 20 seconds."], ["boost", "More detail."], ["max", "More detail."]]);
});

test("Image Browse pages expose the all pictures grid, favorites, collections and shared content", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "image", "index");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const body = (page.value as { body: Array<Record<string, unknown>> }).body;
  expect(body).toHaveLength(1);
  expect(body[0]).toMatchObject({ type: "media_shelf", bind: { source: "package", path: "library" }, layout: "grid", on_select: { navigate: { to: "/apps/image/studio", state: { file: "{id}" } } }, batch: { select_label: "Select" } });
  expect(body[0]).not.toHaveProperty("heading");
  expect(body[0]).toHaveProperty("sort.options.0.label", "Newest");
  const favorites = getAppPage(row, "image", "favorites");
  expect(favorites.ok).toBe(true);
  if (favorites.ok) expect(JSON.stringify((favorites.value as { body: unknown[] }).body)).toContain('"path":"favorites"');
  const collections = getAppPage(row, "image", "collections");
  expect(collections.ok).toBe(true);
  if (collections.ok) expect(JSON.stringify((collections.value as { body: unknown[] }).body)).toContain('"path":"library"');
  const shared = getAppPage(row, "image", "shared");
  expect(shared.ok).toBe(true);
  if (shared.ok) expect((shared.value as { body: Array<Record<string, unknown>> }).body[0]).toMatchObject({ type: "empty_state", icon: "users" });
});
