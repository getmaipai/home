// Image app shelves read templates and files through their existing access boundaries.
import { listLibrary } from "@/lib/library";
import { listTemplates } from "@/lib/media/templates";
import { templateCoverUrl } from "@/lib/templateCovers";
import { registerAppData, registerAppPageFill } from "@/lib/apps";
import { pictureFragmentChips } from "@/lib/media/pictureFragments";
import { favoriteFileIds } from "@/lib/videos/favorites";
import { studioOperationRows, studioPickerRows, studioRows } from "@/lib/mediaOps/studio";
import { attachments, pictureJobs } from "@/db/schema";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { getPictureJob } from "@/lib/pictures/jobStore";
import { typicalWait } from "@/lib/pictures/quality";
import { peekPictureEngineStatus, pictureReferenceLimit } from "@/lib/pictures/ready";
import { pictureJobLockState } from "@/lib/pictures/lock";
import { lockItemOfProvenance, lockState } from "@/lib/adultLock";
import { pictureActivityItem } from "@/lib/activity";
import type { PersonRow } from "@/types";

const rows = (person: PersonRow, body: unknown, madeOnly = false) => {
  const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const limit = Math.min(60, Math.max(1, Number.isInteger(input.limit) ? Number(input.limit) : 20));
  const sort = input.sort === "oldest" || input.sort === "name" ? input.sort : "newest";
  // Only the person's own pictures: the Studio opens a file for its owner alone, so a picture merely shared with the person must not be offered here (the Studio would answer "Could not open this picture.").
  const page = listLibrary(person, { type: "image", owner: "me", ...(madeOnly ? { origin: "made" as const } : {}), sort, limit });
  const finished = page.items.map((file) => ({ id: file.id, title: file.name, subtitle: file.owner.display_name, thumbnail: file.thumb_url, kind: "image", created_at: file.created_at, progress: null, badge: "", meta: "" }));
  if (!madeOnly) return finished;
  const jobs = db.select({ id: pictureJobs.id, state: pictureJobs.state, files: pictureJobs.files }).from(pictureJobs).where(and(eq(pictureJobs.personId, person.id), isNull(pictureJobs.purpose), isNull(pictureJobs.conversationId))).orderBy(desc(pictureJobs.updatedAt)).limit(60).all();
  const making = jobs.flatMap((row) => {
    const { id } = row;
    const job = getPictureJob(person, id);
    if (!job || job.conversationId) return [];
    const lock = pictureJobLockState(person, job);
    if (lock === "hidden") return [];
    if (lock === "locked") return [{ id: `picture-job:${id}`, title: "Locked picture", subtitle: "Unlock your adult items to see it.", thumbnail: "", kind: "image", created_at: job.updatedAt, progress: null, badge: "Locked", meta: "", making: job.state === "queued" || job.state === "running" }];
    if (job.state === "done" && job.files.length) return [];
    const activity = pictureActivityItem(person, job);
    if (!activity) return [];
    return [{ id: `picture-job:${id}`, title: activity.title, subtitle: activity.line ?? (activity.state === "done" ? "Done" : ""), thumbnail: "", kind: "image", created_at: job.updatedAt, progress: activity.percent === null ? null : activity.percent / 100, badge: activity.state === "waiting" ? "Waiting" : activity.state === "making" ? "Making" : activity.state === "failed" ? "Failed" : activity.state === "done" ? "Done" : "", meta: "", making: activity.state === "waiting" || activity.state === "making" }];
  });
  making.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const lockedFinished = db.select({ id: attachments.id, owner: attachments.ownerPersonId, provenance: attachments.provenance, createdAt: attachments.createdAt }).from(attachments)
    .where(and(eq(attachments.ownerPersonId, person.id), isNull(attachments.deletedAt))).all()
    .filter((file) => lockState(lockItemOfProvenance(file.owner, file.provenance), person) === "locked")
    .filter((file) => {
      try {
        const note = JSON.parse(file.provenance.slice(file.provenance.indexOf(":") + 1)) as { job?: string };
        const job = jobs.find((candidate) => candidate.id === note.job);
        return !!note.job && job?.state === "done" && getPictureJob(person, note.job)?.files.some((output) => output.id === file.id) === true;
      } catch { return false; }
    })
    .map((file) => {
      const note = JSON.parse(file.provenance.slice(file.provenance.indexOf(":") + 1)) as { job: string };
      return { id: `picture-job:${note.job}`, fileId: file.id, title: "Locked picture", subtitle: "Unlock your adult items to see it.", thumbnail: "", kind: "image", created_at: file.createdAt, progress: null, badge: "Locked", meta: "", making: false };
    });
  const lockedIds = new Set(lockedFinished.map((file) => String(file.fileId)));
  const visibleFinished = finished.filter((file) => !lockedIds.has(String(file.id)));
  const lockedJobIds = new Set(lockedFinished.map((file) => String(file.id)));
  const lockRows = [...making.filter((file) => !lockedJobIds.has(String(file.id))), ...lockedFinished].map((file) => {
    const { fileId: _fileId, ...visible } = file as typeof file & { fileId?: string };
    return visible;
  }).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return [...lockRows, ...visibleFinished];
};

/** IMAGE-FEED: one `rows` tile as a `result_feed` row. A job tile (`picture-job:` id) has no Library file behind it, so its src is empty;
 * a finished row's poster is the full-size content address the Studio link uses. A failed tile keeps its plain failure line. */
function feedRow(item: Record<string, unknown>, hearted: ReadonlySet<string>) {
  const id = String(item.id ?? "");
  const jobTile = id.startsWith("picture-job:");
  const badge = String(item.badge ?? "");
  const status = badge === "Locked" || badge === "Done" ? "ready" : badge === "Failed" ? "failed" : badge === "Waiting" ? "queued" : badge === "Making" ? "generating" : "ready";
  return {
    id,
    words: String(item.title ?? ""),
    status,
    progress: typeof item.progress === "number" ? item.progress : null,
    making: item.making === true,
    locked: badge === "Locked",
    poster: jobTile ? "" : `/api/files/${encodeURIComponent(id)}/content`,
    src: "",
    favorite: hearted.has(id),
    created_at: String(item.created_at ?? ""),
    ...(badge === "Failed" ? { error: String(item.subtitle ?? "") || "I couldn't make that picture. Try again." } : {}),
  };
}

/** The person's newest 30 made picture rows for the Create feed (the same rows `rows` builds for "recent", restated for the feed).
 * With `body.id` (the feed's poll record) only that one row comes back. */
const feedRows = (person: PersonRow, body: unknown) => {
  const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const items = rows(person, { ...input, limit: Number.isInteger(input.limit) ? Number(input.limit) : 30 }, true);
  const hearted = favoriteFileIds(person, items.map((item) => item.id));
  const feed = items.map((item) => feedRow(item as unknown as Record<string, unknown>, hearted));
  if (typeof input.id !== "string" || input.id === "") return feed;
  const matching = feed.filter((row) => row.id === input.id);
  if (matching.length > 0 || !input.id.startsWith("picture-job:")) return matching;
  return [{ id: input.id, words: "", status: "ready", progress: null, making: false, locked: false, poster: "", src: "", favorite: false, created_at: "" }];
};

export function imageAppData(person: PersonRow, dataId: string, body: unknown): unknown | null {
  if (dataId === "templates") return listTemplates({ actor: person, kind: "picture" }).filter((template) => { const want = (body as { category?: unknown } | null)?.category; return typeof want !== "string" || want === "" || want === "all" || (template as { category?: string }).category === want; }).map((template) => ({ id: template.id, title: template.title, subtitle: template.summary, summary: template.summary, thumbnail: templateCoverUrl(template.id) }));
  // The Library groups its tiles by day when the list is by date; an A to Z list has no date on its rows, so the page draws no day groups.
  if (dataId === "library") { const list = rows(person, body); return (body as { sort?: unknown } | null)?.sort === "name" ? list.map(({ created_at: _day, ...row }) => row) : list; }
  if (dataId === "recent") return rows(person, body, true);
  // IMAGE-FEED: the Create page's results feed: the newest 30 made rows in the kit `result_feed` shape. Finished pictures are ready rows
  // (words = the file name, src = the full-size address, poster = the thumbnail, favorite from the heart marks); jobs still in flight keep
  // the making tiles `rows` builds (queued or generating with progress, failed with its plain line), and locked pictures stay lock tiles.
  if (dataId === "feed") return feedRows(person, body);
  // IMAGE-FAVORITES: Favorites holds the person's hearted pictures. The mark lives on the Library file id (video_favorites), so a
  // wider page of the newest images is read first and then kept down to the hearted ones; none hearted means an empty shelf.
  if (dataId === "favorites") {
    const items = rows(person, { limit: 60 });
    const hearted = favoriteFileIds(person, items.map((item) => item.id));
    return items.filter((item) => hearted.has(item.id)).map((item) => ({ ...item, favorite: true }));
  }
  // Create > How it works: three numbered steps, each with a real template picture, so a new person sees what to do first.
  if (dataId === "how-it-works") {
    const covers = listTemplates({ actor: person, kind: "picture" }).map((template) => templateCoverUrl(template.id) ?? "");
    const steps = [
      { id: "describe", title: "Describe it", subtitle: "Say what you want to see. Put exact words in quotes." },
      { id: "choose", title: "Pick a look", subtitle: "Choose a shape and a style, or start from a template." },
      { id: "make", title: "Make it", subtitle: "Press Make picture. It shows up here when it is done." },
    ];
    return steps.map((step, index) => ({ ...step, step: String(index + 1), thumbnail: covers[index] ?? "" }));
  }
  // Settings > Models: the makers the Stack lists (names come from the Stack, never from Home), with whether each is on this home computer.
  if (dataId === "settings-models") {
    const status = peekPictureEngineStatus();
    return (status?.models ?? []).map((model) => ({ id: model.id, title: model.label ?? model.id, subtitle: model.installed ? "Ready on this home computer." : "Not on this home computer yet.", badge: model.default || model.id === status?.default_model ? "Default" : "" }));
  }
  // Settings > Engine: the picture maker's state and each level with the time it usually takes on this home computer (this hub's own finished pictures).
  if (dataId === "settings-engine") {
    const ready = peekPictureEngineStatus() !== null;
    const level = (id: "standard" | "boost" | "max", title: string, fallback: string) => ({ id, title, subtitle: typicalWait(levelWaitMs(id)) ?? fallback });
    return [
      { id: "maker", title: "Picture maker", subtitle: ready ? "Ready on this home computer." : "Not ready yet. Check the Stack page, then try again." },
      level("standard", "Standard", "Fast. Not enough pictures yet to say how long."),
      level("boost", "Boost", "More detail. Not enough pictures yet to say how long."),
      level("max", "Max", "Best quality. Not enough pictures yet to say how long."),
    ];
  }
  // IMG-STUDIO-02: the Studio page. `studio` is the opened picture (one row, empty until a picture is chosen), `studio-tools` the registry's extra operations
  // for it, `studio-picker` the person's own pictures to choose from.
  const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
  if (dataId === "studio") return studioRows(person, input);
  if (dataId === "studio-tools") return studioOperationRows(person, input);
  if (dataId === "studio-picker") return studioPickerRows(person, input);
  return null;
}


registerAppData("image", imageAppData);
/** CREATOR-13: the Create page's preset chips (Look by family, Light, Angle, Format), from the preset records. A Create page chip holds at most 24 options,
 * and each chip is its own popover (the kit's popover has no height limit, so one popover over all 79 options is 3,100 px tall and cannot be reached).
 * The composer's mode list reads this page's chips, so the Home ask box and every other composer show the same ones. */
/** The last 20 finished pictures of a level, as the time each took (the sum of its files' ms). A job stored before ms was kept is skipped. */
function levelWaitMs(level: "standard" | "boost" | "max"): number[] {
  const rows = db.select({ request: pictureJobs.request, files: pictureJobs.files }).from(pictureJobs).where(eq(pictureJobs.state, "done")).orderBy(desc(pictureJobs.updatedAt)).limit(400).all();
  const out: number[] = [];
  for (const row of rows) {
    try {
      const request = JSON.parse(row.request) as { tier?: string };
      if ((request.tier ?? "standard") !== level) continue;
      const files = JSON.parse(row.files) as Array<{ ms?: number | null }>;
      const ms = files.reduce((sum, file) => sum + (typeof file.ms === "number" ? file.ms : 0), 0);
      if (ms > 0) out.push(ms);
    } catch { /* a malformed row is skipped */ }
    if (out.length >= 20) break;
  }
  return out;
}

registerAppPageFill("image", "create", (person, page) => {
  const bar = findPromptBar(page.body);
  if (!bar) return;
  bar.placeholder = "Describe the picture. Quote exact words. Type @ for your cast.";
  const tier = bar.tier as { tiers?: Array<{ id?: string; hint?: string }> } | undefined;
  for (const item of tier?.tiers ?? []) {
    if (item.id === "standard") item.hint = "Fast.";
    if (item.id === "boost" || item.id === "max") item.hint = "More detail.";
    if (item.id === "standard" || item.id === "boost" || item.id === "max") {
      const wait = typicalWait(levelWaitMs(item.id));
      if (wait && item.hint) item.hint = `${item.hint} ${wait}`;
    }
  }
  const reference = Array.isArray(bar.references) ? (bar.references as Array<Record<string, unknown>>).find((item) => item.state === "reference") : undefined;
  // The composer slot holds at most 3 (spec prompt_bar.references.max); the engine may take fewer.
  const engine = peekPictureEngineStatus();
  // WRITE-IT-01: expose the shared plain-text writer as the explicit Enhance control.
  bar.writer = { target: "/api/composer/write", surface: "image" };
  if (reference) reference.max = engine ? Math.min(3, pictureReferenceLimit(engine)) : 3;
  const templates = listTemplates({ actor: person, kind: "picture" });
  const templateState = page.state && typeof page.state === "object" ? (page.state as Record<string, unknown>).template : undefined;
  const selectedTemplate = typeof templateState === "string" ? templates.find((item) => item.id === templateState) : undefined;
  // A template is a recipe: each plain blank is its own labelled field above the box (shown only while that template is chosen) and the
  // values ride as `blanks`. Cast and photo blanks use the cast and picture slots instead.
  const blankFields: Array<{ state: string; label: string; placeholder: string; max_length: number; when: { state: string; equals: string } }> = [];
  const blankNames = new Set<string>();
  for (const template of templates) {
    for (const match of template.prompt.matchAll(/\{\{([a-z][a-z0-9_]*)\|([^|}]+)\|([^}]*)\}\}/g)) {
      const name = match[1]!;
      if (name.startsWith("cast_") || name.startsWith("photo_")) continue;
      blankNames.add(name);
      blankFields.push({ state: `blank_${name}`, label: match[2]!.trim().slice(0, 40), placeholder: match[3]!.trim().slice(0, 120), max_length: 200, when: { state: "template", equals: template.id } });
    }
  }
  if (blankFields.length) (bar as Record<string, unknown>).fields = blankFields;
  if (selectedTemplate) bar.placeholder = "Fill in the fields above, or just press Make picture to use the examples.";
  const existing = Array.isArray(bar.chips) ? bar.chips as unknown[] : [];
  const templateChip = {
    state: "template", label: "Template", group: "Style", icon: "sparkles", icon_only: false,
    presentation: "popover", default: "none", quiet_value: "none", variant: "tiles",
    options: [{ value: "none", label: "No template" }, ...templates.map((template) => ({ value: template.id, label: template.title }))],
  };
  const call = (bar.submit as { call?: { args?: Record<string, unknown> } } | undefined)?.call;
  const shelf = findRecentShelf(page.body);
  if (shelf) {
    shelf.item_badge_field = "badge";
    shelf.item_meta_field = "meta";
    shelf.item_progress_field = "progress";
    shelf.making_field = "making";
    shelf.poll_while = { field: "making", values: ["true"] };
  }
  // IMAGE-FEED: the results feed polls while a row is being made (the same stamp the shelves get above).
  const feed = findResultFeed(page.body);
  if (feed) feed.poll_while = { statuses: ["queued", "generating"], record: { path: "feed", params: { id: "{id}" } } };
  if (call?.args) {
    call.args.template = "{template}";
    if (blankNames.size) call.args.blanks = Object.fromEntries([...blankNames].map((name) => [name, `{blank_${name}}`]));
  }
  const chips = pictureFragmentChips(person);
  if (chips.length === 0) {
    const frameChips = existing.map((item) => item && typeof item === "object" ? { ...(item as Record<string, unknown>), group: "Frame", icon_only: false, ...((item as Record<string, unknown>).state === "shape" ? { group_summary: "Frame: Square, 1" } : {}) } : item);
    bar.chips = [...frameChips, templateChip, ...advancedPlaceholderChips()];
    return;
  }
  for (const item of existing) if (item && typeof item === "object") {
    const chip = item as Record<string, unknown>;
    if (chip.state === "shape") {
      chip.group = "Frame";
      chip.icon = "rectangle-horizontal";
      chip.icon_only = false;
      chip.group_summary = "Frame: Square, 1";
      const icons: Record<string, string> = { square: "square", landscape: "rectangle-horizontal", portrait: "rectangle-vertical", wide: "monitor", tall: "smartphone", "3:2": "rectangle-horizontal", "4:5": "rectangle-vertical", "21:9": "monitor" };
      if (Array.isArray(chip.options)) for (const option of chip.options as Array<Record<string, unknown>>) option.icon = icons[String(option.value)];
    }
    if (chip.state === "count" || chip.state === "set") { chip.group = "Frame"; chip.icon = "layers"; chip.icon_only = false; }
    // A short list of plain choices shows as tiles in the popover, so the options are visible at once (not a dropdown inside a popover).
    if (chip.state === "shape" || chip.state === "count" || chip.state === "set") chip.variant = "tiles";
  }
  const hasLooks = chips.some((chip) => chip.id.startsWith("look_"));
  const strengthChip = { state: "strength", label: "Strength", group: "Style", icon: "gauge", icon_only: false, variant: "tiles", presentation: "popover", default: "normal", quiet_value: "normal", options: [{ value: "less", label: "Low" }, { value: "normal", label: "Medium" }, { value: "more", label: "High" }] };
  if (call?.args && hasLooks) call.args.strength = "{strength}";
  bar.chips = [...existing, templateChip, ...chips.map((chip) => ({ state: chip.id, label: chip.label, group: chip.id.startsWith("look_") ? "Style" : "Advanced", fold: !chip.id.startsWith("look_"), icon: chip.id.startsWith("look_") ? "palette" : "sparkles", icon_only: chip.id.startsWith("look_") ? false : true, variant: "tiles", presentation: "popover", default: "none", quiet_value: "none", options: chip.options })), ...(hasLooks ? [strengthChip] : []), ...advancedPlaceholderChips()];
  // The page schema allows at most 16 chips: keep real controls (Strength included) and trim the trailing placeholders.
  if (Array.isArray(bar.chips) && bar.chips.length > 16) bar.chips = bar.chips.slice(0, 16);
  if (call?.args) for (const chip of chips) call.args[chip.id] = `{${chip.id}}`;
});
registerAppPageFill("image", "index", (_person, page) => {
  const shelf = findRecentShelf(page.body);
  if (!shelf) return;
  shelf.item_badge_field = "badge";
  shelf.item_meta_field = "meta";
  shelf.item_progress_field = "progress";
  shelf.making_field = "making";
  shelf.poll_while = { field: "making", values: ["true"] };
});
registerAppPageFill("image", "recent", (_person, page) => {
  const shelf = findRecentShelf(page.body);
  if (!shelf) return;
  shelf.item_badge_field = "badge";
  shelf.item_meta_field = "meta";
  shelf.item_progress_field = "progress";
  shelf.making_field = "making";
  shelf.poll_while = { field: "making", values: ["true"] };
});
registerAppPageFill("image", "creations", (_person, page) => {
  const shelf = findRecentShelf(page.body);
  if (!shelf) return;
  shelf.item_badge_field = "badge";
  shelf.item_meta_field = "meta";
  shelf.item_progress_field = "progress";
  shelf.making_field = "making";
  shelf.poll_while = { field: "making", values: ["true"] };
});
/** IMG-CREATE-ADV: the Advanced group on Create. Four quiet icon-only chips (the page schema allows 16 chips on a bar and the Style chips already take 12), each a popover with one plain
 * option saying what happens today. They hold state only; none of them rides in the submit args yet. */
function advancedPlaceholderChips(): Array<Record<string, unknown>> {
  const chip = (state: string, label: string, icon: string, note: string): Record<string, unknown> => ({
    state, label, group: "Advanced", icon,
    presentation: "popover", default: "auto", quiet_value: "auto",
    options: [{ value: "auto", label: "Automatic", note }],
  });
  return [
    chip("adv_model", "Model", "cpu", "Picked from your quality level."),
    chip("adv_size", "Size", "maximize", "Set by the Shape chip."),
    chip("adv_steps", "Steps", "gauge", "Set by the quality level."),
    chip("adv_seed", "Seed", "shuffle", "A new random seed each time."),
  ];
}
function findResultFeed(value: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(value)) { for (const item of value) { const hit = findResultFeed(item); if (hit) return hit; } return undefined; }
  if (!value || typeof value !== "object") return undefined;
  const node = value as Record<string, unknown>;
  if (node.type === "result_feed") return node;
  for (const child of Object.values(node)) { const hit = findResultFeed(child); if (hit) return hit; }
  return undefined;
}
function findRecentShelf(value: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(value)) { for (const item of value) { const hit = findRecentShelf(item); if (hit) return hit; } return undefined; }
  if (!value || typeof value !== "object") return undefined;
  const node = value as Record<string, unknown>;
  if (node.type === "media_shelf" && (node.bind as { path?: unknown } | undefined)?.path === "recent") return node;
  for (const child of Object.values(node)) { const hit = findRecentShelf(child); if (hit) return hit; }
  return undefined;
}
function findPromptBar(value: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(value)) { for (const item of value) { const hit = findPromptBar(item); if (hit) return hit; } return undefined; }
  if (!value || typeof value !== "object") return undefined;
  const node = value as Record<string, unknown>;
  if (node.type === "prompt_bar") return node;
  for (const child of Object.values(node)) { const hit = findPromptBar(child); if (hit) return hit; }
  return undefined;
}
