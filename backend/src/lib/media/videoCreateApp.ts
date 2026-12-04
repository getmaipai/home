// VIDEO-CREATE-01, VIDEO-UI-06: the Video package's Create data, added to the shared media host. The manifest's `contributes.data` is at the spec's
// cap of 16 ids, so one id, `recipes`, answers by `scope`: none = the recipe list (lib/videos/recipes.ts), "templates" = the video templates (with `filter: "inspiration"` the Inspiration rail, TEMPLATE-01), "feed" = the person's own Create clips
// as result_feed rows (newest first, with the Favorites only and Type filters), "job" = one of those rows by id (what the feed's `poll_while`
// re-reads while a clip is made), "clips" = My clips (Library files made at home, own and shared, or the person's uploaded pictures, by `view`).
// Only the two Create pages bind it and both have an adult floor, so appRouteAllowed refuses the rest.
import { doneVideoJobsFor } from "@/lib/videos/jobs";
import { audienceBand, isGuestRole } from "@/lib/audience";
import { lockedVideoTile } from "@/lib/videos/lock";
import { feedRowById, feedRowOf, feedRows, levelOfJob } from "@/lib/videos/feed";
import { favoriteFileIds } from "@/lib/videos/favorites";
import { studioHeaderRows, studioLevelSteps, studioLimits, studioProjectRows, studioReadiness, studioRows } from "@/lib/videos/studio";
import { listLibrary } from "@/lib/library";
import { suggestStyles } from "@/lib/loras/suggest";
import { requestProof } from "@/lib/adultLock";
import { adultStateOf } from "@/lib/adultMarks";
import { DEFAULT_VIDEO_VOICES, VIDEO_LOOKS, VIDEO_RECIPES, VIDEO_VOICES, videoLookFor, videoRecipeFor } from "@/lib/videos/recipes";
import { laneOfPerson } from "@/lib/pictures/laneGate";
import { styleChips, type StyleTier } from "@/lib/videos/createStyles";
import { refreshLoras } from "@/lib/loras/stackLibrary";
import { betterLabel, higherLabel } from "@/lib/videos/draftFirst";
import { MAX_NEEDS_ADMIN_LINE, allowedQuality, maxOffered } from "@/lib/tiers";
import { QUICK_MAX_SECONDS, DETAILED_MAX_SECONDS, h3EndPictureReady, h3VideoReady, ltx25EndPictureReady, ltx25MaxReady, ltx25VideoReady, maxSecondsFor } from "@/lib/videos/quality";
import { peekVideoEngineStatus, videoEngineStatus, videoMaxNotReadyReason, videoStatusReady } from "@/lib/videos/ready";
import { MAX_TAKE_SECONDS, decodeParams, takeProgress } from "@/lib/videos/longTake";
import { listMediaProductions } from "@/lib/mediaProductions";
import { estimateClearerMinutes, estimateVideoMinutes } from "@/lib/videos/estimate";
import { householdActiveVideoJobs } from "@/lib/videos/jobs";
import { registerAppPageFill, registerAppPageWarm } from "@/lib/apps";
import { readCreationByFile } from "@/lib/creations/store";
import { backfillCreationForFile } from "@/lib/creations/backfill";
import { getVideoJobByFileFor, getVideoJobFor } from "@/lib/videos/jobs";
import { getLoraRecord } from "@/lib/loras/stackLibrary";
import { listFragments, listTemplates, templateBlanks, videoTemplateSettings } from "@/lib/media/templates";
import { templateCoverUrl } from "@/lib/templateCovers";
import { packageAssetFile } from "@/lib/packageAssets";
import { meetsMinRole } from "@/lib/plugins";
import { fillFilmMakerPage, filmRepairRows, filmRows, filmShotRows, filmTemplateRows } from "@/lib/films/pageFilm";
import { allowed as filmAllowed } from "@/lib/films/background";
import { listFilmRunsInStates, type FilmRunState } from "@/lib/films/store";
import { filmControlRows, renderPlanRows, storyboardRows } from "@/lib/films/storyboardRows";
import { voicedOfferRows, voicedRows } from "@/lib/films/voicedRows";
import { filmProgressPageRows } from "@/lib/films/filmProgress";
import { getMediaProduction } from "@/lib/mediaProductions";
import type { PersonRow } from "@/types";
import { captionEditRows, captionLineRows, captionMakeRows } from "@/lib/videos/captionsPage";
import { MIX_LEVEL_IDS } from "@/lib/videos/editPlan";
import { makingNotice } from "@/lib/failureCopy";
import { makingStateOf } from "@/lib/pictures/plainLine";
import { listClonedVoices } from "@/lib/clonedVoices";
import { getOfferedVoices, peekOfferedVoices } from "@/lib/voiceResolve";
import { EDIT_TOOL_ROWS } from "./editToolTiles";
import { madeFiles, registerMadeFileView, registerMediaAppData } from "./appHost";

/** Why Boost sits disabled when this person's pass or lane does not allow it (the make action refuses it the same way). */
const BOOST_NOT_ALLOWED_REASON = "Boost needs the optional video engine. Ask an admin to enable it in Settings.";
/** Why Max sits disabled for an adult whose pass lacks Max (an admin turns the grant on). */
const MAX_NOT_FOR_THIS_ACCOUNT_REASON = "Max needs an admin's OK for your account. Ask an admin to turn it on in Settings.";
/** Why Max sits disabled when this computer's video maker has no Max engine at all. */
const MAX_ENGINE_MISSING_REASON = "Max needs the optional Max video engine. Ask an admin to enable it in Settings.";

/** VIDEO-TIERS-02: the Max entry of the level segment. The level is always listed; what changes is whether it can be picked. It is enabled only when the Stack reports the Max model ready AND this person holds Max (an adult, by grant or role).
 * A person who holds Max, on a Stack that has the Max engine but not its pack ready, gets the one status line (`videoMaxNotReadyReason`; the pack installs from Settings, Models and storage, which carries the size and the licence prompt).
 * A Stack without the Max engine, or a person whose pass or lane lacks Max, gets it disabled with the plain reason instead of the level vanishing. */
function maxTierEntry(person: PersonRow, engine: ReturnType<typeof peekVideoEngineStatus>): Record<string, unknown> {
  // `maxOffered` reads the pass and the lane: a person outside the adult lane, or whose pass lacks Max, does not hold it.
  const holds = maxOffered(person, "video", undefined, true);
  if (!holds) return { id: "max", label: "Max", disabled_reason: audienceBand(person) === "adult" ? MAX_NOT_FOR_THIS_ACCOUNT_REASON : MAX_NEEDS_ADMIN_LINE };
  if (ltx25MaxReady(engine)) return { id: "max", label: "Max", hint: "Sharpest picture, with sound" };
  if (engine?.qualities?.ltx25max) return { id: "max", label: "Max", disabled_reason: videoMaxNotReadyReason(engine) };
  return { id: "max", label: "Max", disabled_reason: MAX_ENGINE_MISSING_REASON };
}

/** Whether Make it Max can be offered to this person now: an adult who holds Max, on a Stack that reports the Max model ready. */
function maxOfferedNow(person: PersonRow): boolean {
  return maxOffered(person, "video", undefined, true) && ltx25MaxReady(peekVideoEngineStatus());
}

/** Every level, always (VIDEO-TIERS-02): the choice stays visible whenever media is made or edited. Standard is always enabled and the default; Boost and Max stay
 * listed when this person cannot use them right now, each carrying a plain `disabled_reason` saying why and what to do. A disabled level is never submittable: the make action still refuses it. */
export function videoTierSegment(person: PersonRow): Record<string, unknown> {
  // VIDEO-TIERS-01: with LTX-2.5 serving an adult (the page is adult-only), Standard is up to 10 seconds with sound and Boost up to 5 seconds with sound;
  // otherwise today's words. The ceilings come from `maxSecondsFor` (quality.ts), the one definition.
  const engine = peekVideoEngineStatus();
  const ltx25 = ltx25VideoReady(engine);
  const boostOffered = allowedQuality(person, "video", "detailed") === "detailed";
  const tiers = [
    { id: "standard", label: "Standard", hint: ltx25 ? `Fast · sound · up to ${maxSecondsFor("quick", "ltx25", engine)} seconds` : engine === null ? "Fast · sound · up to 10 seconds when available" : `Silent · up to ${QUICK_MAX_SECONDS} seconds · fastest` },
    ...(boostOffered
      ? [{ id: "boost", label: "Boost", hint: ltx25 ? `Sharper picture · sound · up to ${maxSecondsFor("detailed", "ltx25", engine)} seconds` : "Needs a video engine for sharper picture and sound", ...(!ltx25 ? { disabled_reason: "Boost's sharper picture and sound require an optional video engine. Ask an admin to enable it in Settings." } : {}) }]
      : [{ id: "boost", label: "Boost", disabled_reason: BOOST_NOT_ALLOWED_REASON }]),
    maxTierEntry(person, engine),
  ];
  return { state: "tier", label: "Level", default: "standard", tiers };
}

/** The levels this person can actually pick right now (a `disabled_reason` means the level shows but cannot be submitted). Callers that list what is offered,
 * the time labels and the Style gate, use this so a listed-but-disabled level never counts as available. */
function enabledTierIds(segment: { tiers?: unknown } | null | undefined): string[] {
  return ((segment?.tiers ?? []) as Array<{ id: string; disabled_reason?: string }>).filter((entry) => !entry.disabled_reason).map((entry) => entry.id);
}

/** VIDEO-COMPOSER-04: the levels that make sound. Where the engine makes sound at every level the Sound chip is always open; where Standard is silent the chip is
 * disabled (and shows no sound) at Standard, so choosing a level turns the choice on or off. */
function soundTiers(): Record<string, unknown> {
  const engine = peekVideoEngineStatus();
  if (engine === null || ltx25VideoReady(engine)) return {};
  return { enabled_tiers: ["boost", "max"], disabled_reason: "This level makes silent clips. Choose Boost or Max for sound." };
}

/** The lengths the Length chip offers: five seconds and the longest available level makes here now. A level that makes less is cut to fit and says so. */
function lengthOptions(): number[] {
  const engine = peekVideoEngineStatus();
  // With no Stack answer yet, show the Standard ceiling as a choice instead of trapping the draft at Quick's five seconds.
  // Once a Stack answers, its real installed model limits the list.
  if (engine === null) return [QUICK_MAX_SECONDS, 10];
  const longest = Math.max(
    ltx25VideoReady(engine) ? maxSecondsFor("quick", "ltx25", engine) : QUICK_MAX_SECONDS,
    ltx25VideoReady(engine) ? maxSecondsFor("detailed", "ltx25", engine) : DETAILED_MAX_SECONDS,
  );
  return [...new Set([QUICK_MAX_SECONDS, longest])];
}

/** One Shot (LONGTAKE-02 in part): Create's Length also lists whole multiples of the longest single piece up to the longest unbroken take (`MAX_TAKE_SECONDS`).
 * Those lengths are made as parts that continue from each other (lib/videos/longTake.ts) and say so on the option. Only when LTX-2.5 serves, as the chain needs it. */
export function createLengthOptions(): Array<{ value: number; label: string }> {
  const single = lengthOptions();
  const options = single.map((value) => ({ value, label: `${value} seconds` }));
  const engine = peekVideoEngineStatus();
  if (engine === null || !ltx25VideoReady(engine)) return options;
  const piece = Math.max(...single);
  for (let n = 2; piece * n <= MAX_TAKE_SECONDS; n += 1) options.push({ value: piece * n, label: `${piece * n} seconds, made in parts` });
  return options;
}

/** The first node of one type anywhere in a page's body (the prompt bar sits inside the page's split view). */
function findNode(nodes: unknown, type: string): Record<string, unknown> | undefined {
  if (Array.isArray(nodes)) {
    for (const node of nodes) { const hit = findNode(node, type); if (hit) return hit; }
    return undefined;
  }
  if (typeof nodes !== "object" || nodes === null) return undefined;
  const node = nodes as Record<string, unknown>;
  if (node.type === type) return node;
  return findNode(node.main, type) ?? findNode(node.aside, type) ?? findNode(node.children, type) ?? findNode(node.tabs, type) ?? findNode(node.body, type);
}

/** The Create page's lists, each from its one source: lengths from the engine ceilings (quality.ts), Look and Camera cards (with each card's loop)
 * from recipes.ts, levels from tiers.ts, the look, camera, length and tier choices from the one lists. The page JSON holds none of them. */
/** The level segment reads the Stack's video status without waiting (`peekVideoEngineStatus`), which is empty on the first page after Home starts and
 * left Max out of the segment until a reload. The page awaits one real read first, for at most this long, so a slow Stack costs the page a moment, never the page. */
export const VIDEO_STATUS_WARM_MS = 1500;
registerAppPageWarm("video", "create", async () => {
  await Promise.race([Promise.all([videoEngineStatus(), refreshLoras()]).then(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, VIDEO_STATUS_WARM_MS))]);
});

/** The time under Generate, in plain words per level (docs/design/video-tiers-2026-11-02.md section 3: Standard 10 s about 43 s, Boost 5 s 42 to 74 s,
 * Max 10 s 205 s). Never credits, memory or model names. */
export const VIDEO_TIME_WORDS = { standard: "Standard, under a minute", boost: "Boost, about a minute", max: "Max, about four minutes" } as const;

/** TAKES-02: the plain line under Generate for one level: the time (this home's own finished clips when there are enough, else the fixed words above) and where the engine stands.
 * The kit has no read-only status chip, so the engine's state rides in this one line. Never memory, credits or model names. */
export function videoEngineLine(): string | null {
  const engine = peekVideoEngineStatus();
  if (engine === null) return null;
  if (!videoStatusReady(engine, true)) return "Video is not set up on this computer yet";
  // The Stack's `memory.fits` only says whether a clip could be admitted next to what is resident now (another job holds the room): a wait, never "too big".
  // A clip that can never fit is refused at submit with `never_fits` and said plainly then. Generate stays pressable; the job queues.
  if (engine.memory?.fits === false) return "Waiting for room, it starts by itself";
  const ahead = householdActiveVideoJobs();
  return ahead === 0 ? "Ready" : `Busy: ${ahead} ahead of you`;
}
export function videoTimeLine(tier: "standard" | "boost" | "max", seconds: number): string {
  const { minutes } = estimateVideoMinutes({ tier, seconds });
  return minutes === null ? VIDEO_TIME_WORDS[tier] : `About ${minutes} min`;
}

/** The Create console owns engine availability in its status line; the duration caption stays about duration only. */
function fillVideoCreateStatus(bar: Record<string, any>, person: PersonRow): void {
  const engine = peekVideoEngineStatus();
  if (!engine) { delete bar.status; return; }
  const cause = makingStateOf(engine.code);
  if (cause === "mode_change") {
    const notice = makingNotice("video", "unavailable", cause)!;
    bar.status = { state: "blocked", text: notice[audienceBand(person)] };
    return;
  }
  if (engine.state === "building") {
    bar.status = { state: "loading", text: "Setting up video making." };
    return;
  }
  if (videoStatusReady(engine, audienceBand(person) === "adult")) { delete bar.status; return; }
  const notice = makingNotice("video", "unavailable", cause);
  bar.status = { state: "blocked", text: notice?.[audienceBand(person)] ?? "Video making is not set up on this computer yet." };
}

/** The kit page schema allows at most 16 chips on a prompt bar. When styles, characters and strength all show beside the seven shot cards the set is over, so the shot cards give way first (Grade, then Film stock, then the two Details chips, then Light, then any other card). The quiet "Advanced" placeholder chips are kept: only if the rest still does not fit does the tail of the non-Advanced chips get dropped. */
export function capChips(chips: Array<Record<string, unknown>>, max = 16): Array<Record<string, unknown>> {
  const out = [...chips];
  const drop = (chip: Record<string, unknown>): boolean => typeof chip.state === "string" && chip.state.startsWith("card_");
  for (const state of ["card_grade", "card_film_stock", "card_pace", "card_atmosphere", "card_light"]) {
    if (out.length <= max) break;
    const at = out.findIndex((chip) => chip.state === state);
    if (at >= 0) out.splice(at, 1);
  }
  // Trim the remaining shot cards before touching anything else.
  for (let i = out.length - 1; i >= 0 && out.length > max; i -= 1) if (drop(out[i]!)) out.splice(i, 1);
  // Last resort: drop from the end, but never an Advanced chip.
  for (let i = out.length - 1; i >= 0 && out.length > max; i -= 1) if (out[i]!.group !== "Advanced") out.splice(i, 1);
  return out;
}

registerAppPageFill("video", "create", (person, page) => {
  // A card whose loop is not in the package (not made yet, or removed) is a plain tile with its label, never a broken video.
  const media = (loop: string): { media?: string } => (packageAssetFile("video", loop) ? { media: loop } : {});
  const bar = findNode(page.body, "prompt_bar");
  if (!bar) return;
  fillVideoCreateStatus(bar, person);
  const chips = Array.isArray(bar.chips) ? bar.chips as unknown[] : [];
  // The Template chip lists the starters; the Inspiration ideas (TEMPLATE-01) are their own rail, and the chip holds at most 24 options.
  // listTemplates returns the bundled starters first, then the viewer's saved ones (TEMPLATE-02): the cap keeps starters in and leaves saved ones to the Templates page once the chip is full
  // (the kit allows 24 options, one of them "No template").
  const templates = listTemplates({ actor: person, kind: "video" }).filter((row) => !row.id.startsWith(INSPIRATION_PREFIX)).slice(0, 23);
  const templateChip = { state: "template", label: "Template", group: "Template", icon: "sparkles", icon_only: true, presentation: "popover", default: "none", quiet_value: "none", options: [{ value: "none", label: "No template" }, ...templates.map((row) => ({ value: row.id, label: row.title }))] };
  const selectedTemplate = templates.find((row) => row.id === (page.state as Record<string, unknown> | undefined)?.template);
  if (selectedTemplate) {
    templateChip.default = selectedTemplate.id;
    const state = page.state as Record<string, unknown> | undefined;
    if (state) state.template = selectedTemplate.id;
  }
  const call = (bar.submit as { call?: { args?: Record<string, unknown> } } | undefined)?.call;
  if (call?.args) call.args.template = "{template}";
  // A template is a recipe (same shape as Images): each plain blank is a labelled field above the box, shown only while that template is chosen, and the values ride as `blanks`.
  const blankFields: Array<{ state: string; label: string; placeholder: string; max_length: number; when: { state: string; equals: string } }> = [];
  const blankNames = new Set<string>();
  for (const template of templates) for (const blank of templateBlanks(template.prompt)) {
    if (blank.name.startsWith("cast_") || blank.name.startsWith("photo_")) continue;
    blankNames.add(blank.name);
    blankFields.push({ state: `blank_${blank.name}`, label: blank.label.slice(0, 40), placeholder: blank.example.slice(0, 120), max_length: 300, when: { state: "template", equals: template.id } });
  }
  if (blankFields.length) (bar as Record<string, unknown>).fields = blankFields;
  if (selectedTemplate) bar.placeholder = "Fill in the field above, add any extra direction here, or just press Make video to use the example.";
  // The page fills `{state}` only in top-level arguments, so each blank rides as its own `blank_<name>` argument and the server gathers them.
  if (call?.args) for (const name of blankNames) call.args[`blank_${name}`] = `{blank_${name}}`;
  const lengths = lengthOptions();
  // The console exposes Frame, Quality, Look, Camera and Sound. Other choices sit under More.
  for (const item of chips) {
    const chip = item as Record<string, unknown>;
    if (chip?.state !== "orientation") continue;
    chip.icon = "rectangle-horizontal";
    chip.icon_only = false;
    chip.group = "Frame";
    chip.label = "Shape";
    const icons: Record<string, string> = { landscape: "rectangle-horizontal", portrait: "rectangle-vertical" };
    if (Array.isArray(chip.options)) for (const option of chip.options as Array<Record<string, unknown>>) if (icons[String(option.value)]) option.icon = icons[String(option.value)];
  }
  const allChips = [
    { ...templateChip, fold: true },
    ...chips,
    { state: "seconds", label: "Length", group: "Frame", icon: "clock", icon_only: false, presentation: "popover", default: QUICK_MAX_SECONDS, options: createLengthOptions() },
    // TAKES-01: how many takes of the prompt one press makes (different seeds, one queue). The most a level allows is checked when Generate runs.
    { state: "takes", label: "Takes", group: "Settings", icon: "layers", icon_only: true, fold: true, presentation: "popover", default: 1, quiet_value: 1, options: [1, 2, 3, 4].map((value) => ({ value, label: value === 1 ? "1 take" : `${value} takes` })) },
    { state: "look", label: "Look", icon: "palette", icon_only: false, variant: "cards", presentation: "popover", group: "Style", default: VIDEO_LOOKS[0]!.id, quiet_value: VIDEO_LOOKS[0]!.id, options: VIDEO_LOOKS.map(({ id, label, loop }) => ({ value: id, label: id === VIDEO_LOOKS[0]!.id ? "Auto" : label, ...media(loop) })) },
    // Auto is the start for both: Look's Auto is `natural` (adds no words; a clip's tag still says "Natural"), Camera's Auto is "none" (the route reads it as not given).
    { state: "camera", label: "Camera", icon: "clapperboard", icon_only: false, variant: "cards", presentation: "popover", group: "Style", default: "none", quiet_value: "none", options: [{ value: "none", label: "Auto" }, ...VIDEO_RECIPES.map(({ id, label, loop }) => ({ value: id, label, ...media(loop) }))] },
    { state: "voices", label: "Sound", align: "end", icon: "volume-2", icon_only: false, default: DEFAULT_VIDEO_VOICES, quiet_value: DEFAULT_VIDEO_VOICES, ...soundTiers(), options: VIDEO_VOICES.map(({ id }) => id === "clean" ? ({ value: id, label: "No music or effects", icon: "volume-x" }) : ({ value: id, label: "Music and effects", icon: "volume-2" })) },
    // VIDEO-LORA-09: Styles, Characters and Strength join the Style popover; the person's own access and the Stack's LoRA report decide what shows and when it is disabled.
    ...styleChips({ person, engine: peekVideoEngineStatus(), offered: enabledTierIds(videoTierSegment(person)) as StyleTier[] }),
    ...shotCardChips(person),
  ];
  // A short list of plain choices opens as tiles inside the popover, so the choices are visible at once (a dropdown inside a popover looks empty).
  bar.chips = capChips(allChips as Array<Record<string, unknown>>).map((chip) => {
    if (chip.state === "seconds") { chip.group = "Frame"; chip.icon_only = false; }
    const folded = !["orientation", "seconds", "look", "camera", "voices"].includes(String(chip.state));
    return { ...chip, ...(folded ? { fold: true } : {}), ...(chip.presentation === "popover" && chip.variant === undefined && chip.kind !== "slider" && Array.isArray(chip.options) && chip.options.length <= 12 ? { variant: "tiles" } : {}) };
  });
  const seenStates = new Set<string>();
  bar.chips = (bar.chips as Array<Record<string, unknown>>).filter((chip) => {
    const state = String(chip.state ?? "");
    if (state !== "orientation" && state !== "seconds") return true;
    if (seenStates.has(state)) return false;
    seenStates.add(state);
    return true;
  });
  (bar as Record<string, unknown>).changed_count_chip = "fold";
  // VIDEO-SHOT-CARDS: each shot card chip that survived the cap rides in the submit arguments as `{card_<group>}` so the maker receives the chosen id.
  if (call?.args) for (const chip of bar.chips as Array<Record<string, unknown>>) {
    const state = chip.state;
    if (typeof state === "string" && state.startsWith("card_")) call.args[state] = `{${state}}`;
  }
  // VIDEO-INPUTS-03: a second picture slot (the clip ends on it) only where the maker reports `end_image`; the kit's `row` slot sits beside the Start picture's field slot.
  const engineNow = peekVideoEngineStatus();
  const refs = Array.isArray(bar.references) ? (bar.references as Array<Record<string, unknown>>).filter((ref) => ref.state !== "end_frame") : [];
  if (h3EndPictureReady(engineNow) || ltx25EndPictureReady(engineNow) || ltx25EndPictureReady(engineNow, true)) refs.push({ state: "end_frame", label: "End image", kind: "picture" });
  bar.references = refs;
  // Make it Max shows only when this person holds Max and the Stack reports the Max model ready (the same offer the level segment makes); otherwise the
  // action is not drawn, so nobody presses a button whose answer is a refusal.
  const feed = findNode(page.body, "result_feed");
  if (feed && Array.isArray(feed.actions) && !maxOfferedNow(person)) feed.actions = (feed.actions as Array<{ action?: { call?: { target?: string } } }>).filter((entry) => !entry.action?.call?.target?.endsWith("/actions/max"));
  // DRAFT-FIRST-01: the time on Make this one better, from this home's own clearer copies ("no estimate yet" under three).
  if (feed && Array.isArray(feed.actions)) {
    const better = (feed.actions as Array<{ label?: string; action?: { call?: { target?: string } } }>).find((entry) => entry.action?.call?.target?.endsWith("/actions/better"));
    if (better) better.label = betterLabel(estimateClearerMinutes());
    const higher = (feed.actions as Array<{ label?: string; action?: { call?: { target?: string } } }>).find((entry) => entry.action?.call?.target?.endsWith("/actions/higher"));
    if (higher) higher.label = higherLabel(estimateVideoMinutes({ tier: "boost", seconds: QUICK_MAX_SECONDS }).minutes);
  }
  const tier = videoTierSegment(person);
  // TAKES-02: the time and the engine's state under Generate, per level. Only a level this person can pick gets a time; a listed-but-disabled level has none.
  bar.tier = { ...tier, label: "Quality", presentation: "segment" };
  const labels: Record<string, string> = {};
  for (const id of enabledTierIds(tier) as Array<"standard" | "boost" | "max">) labels[id] = videoTimeLine(id, QUICK_MAX_SECONDS);
  bar.submit_detail = { state: "tier", labels, placement: "below" };
});

// VOICEOVER-PAGE: the voices the Voiceover page offers are the ones the edit tool accepts (voiceChoice): the person's usual voice, the household's own voices, then the
// voices the engine in use offers. The engine's list is read in the warm-up (cached 30 s); the fill only peeks.
registerAppPageWarm("video", "voiceover", async () => { await getOfferedVoices(); });

const LEVEL_WORDS: Record<(typeof MIX_LEVEL_IDS)[number], string> = { quiet: "Quiet", soft: "Soft", balanced: "Balanced", loud: "Loud", very_loud: "Very loud" };
const clip40 = (text: string): string => text.length > 40 ? `${text.slice(0, 39).trimEnd()}\u2026` : text;

export function voiceoverVoiceOptions(): Array<{ value: string; label: string; icon: string }> {
  const seen = new Set<string>(["default"]);
  const options = [{ value: "default", label: "My usual voice", icon: "mic" }];
  for (const voice of listClonedVoices()) if (!seen.has(voice.id)) { seen.add(voice.id); options.push({ value: voice.id, label: clip40(voice.label), icon: "mic" }); }
  for (const voice of peekOfferedVoices() ?? []) if (!seen.has(voice.id)) { seen.add(voice.id); options.push({ value: voice.id, label: clip40(voice.name), icon: "mic" }); }
  return options.slice(0, 24);
}

registerAppPageFill("video", "voiceover", (_person, page) => {
  const bar = findNode(page.body, "prompt_bar");
  if (!bar) return;
  fillVideoToolStatus(bar, _person);
  bar.chips = [
    { state: "voice", label: "Voice", icon: "mic", icon_only: true, presentation: "popover", group: "Voice", default: "default", quiet_value: "default", options: voiceoverVoiceOptions() },
    { state: "level", label: "Loudness", icon: "volume-2", icon_only: true, presentation: "popover", group: "Voice", default: "balanced", quiet_value: "balanced", options: MIX_LEVEL_IDS.map((id) => ({ value: id, label: LEVEL_WORDS[id] })) },
  ];
});

/** Keep the Edit tool bar aligned with Create: a ready engine has no status line, while a known Stack refusal gets the shared, age-appropriate line. */
function fillVideoToolStatus(bar: Record<string, any>, person: PersonRow): void {
  const engine = peekVideoEngineStatus();
  const cause = makingStateOf(engine?.code);
  if (cause === "mode_change") {
    const notice = makingNotice("video", "unavailable", cause)!;
    bar.status = { state: "blocked", text: notice[audienceBand(person)] };
    return;
  }
  if (videoStatusReady(engine, audienceBand(person) === "adult")) {
    delete bar.status;
    return;
  }
  const notice = makingNotice("video", "unavailable", cause);
  if (!notice) return;
  const band = audienceBand(person);
  bar.status = { state: "blocked", text: notice[band] };
}

const VIDEO_TOOL_HOWTO: Record<string, Array<{ id: string; title: string; subtitle: string }>> = {
  "captions-how-it-works": [
    { id: "pick", title: "Pick a clip", subtitle: "Choose the clip that needs words." },
    { id: "make", title: "Make captions", subtitle: "Press Make captions to find the spoken words." },
    { id: "fix", title: "Review the lines", subtitle: "Fix a line, add a title, or save the words." },
  ],
  "swap-how-it-works": [
    { id: "clip", title: "Pick a clip", subtitle: "Choose a clip with one person in view." },
    { id: "cast", title: "Choose a cast member", subtitle: "Pick who should appear in the clip." },
    { id: "make", title: "Make the swap", subtitle: "Choose where to start, then press Swap character." },
  ],
  "voiceover-how-it-works": [
    { id: "clip", title: "Pick a clip", subtitle: "Choose the clip that needs a voice." },
    { id: "words", title: "Write the line", subtitle: "Type the words you want spoken." },
    { id: "voice", title: "Choose a voice", subtitle: "Pick a voice and press Make voiceover." },
  ],
  "talking-avatar-how-it-works": [
    { id: "cast", title: "Choose a cast member", subtitle: "Pick who will speak on screen." },
    { id: "words", title: "Write what they say", subtitle: "Type a short line for them to say." },
    { id: "make", title: "Make the clip", subtitle: "Choose a shape and press Generate." },
  ],
};

for (const pageId of ["captions", "swap"] as const) {
  registerAppPageFill("video", pageId, (_person, page) => {
    const bar = findNode(page.body, "prompt_bar");
    if (bar) fillVideoToolStatus(bar, _person);
  });
}

// CREATOR-26: reuse Create's own Shape and Quality fill so the option lists and icons have one definition.
// FILM-PAGE-01: the Film maker page's style and shot choices.
registerAppPageFill("video", "film-maker", fillFilmMakerPage);

registerAppPageFill("video", "talking-avatar", (person, page) => {
  const bar = findNode(page.body, "prompt_bar");
  if (!bar) return;
  fillVideoToolStatus(bar, person);
  const chips = Array.isArray(bar.chips) ? bar.chips as Array<Record<string, unknown>> : [];
  for (const chip of chips) {
    if (chip.state === "orientation") {
      chip.icon = "rectangle-horizontal";
      chip.icon_only = true;
      const icons: Record<string, string> = { landscape: "rectangle-horizontal", portrait: "rectangle-vertical" };
      if (Array.isArray(chip.options)) for (const option of chip.options as Array<Record<string, unknown>>) if (icons[String(option.value)]) option.icon = icons[String(option.value)];
    }
  }
  const tier = videoTierSegment(person);
  // The Length chip's value rides in the Make call (it was shown but never sent).
  const submitArgs = (bar.submit as { call?: { args?: Record<string, unknown> } } | undefined)?.call?.args;
  if (submitArgs) submitArgs.seconds = "{seconds}";
  bar.chips = [...chips, { state: "seconds", label: "Length", group: "Settings", icon: "clock", icon_only: true, presentation: "popover", default: QUICK_MAX_SECONDS, options: lengthOptions().map((value) => ({ value, label: `${value} seconds` })) }, { state: "tier", label: "Quality", icon: "sparkles", icon_only: true, presentation: "popover", default: tier.default, options: (tier.tiers as Array<{ id: string; label: string }>).map((entry) => ({ value: entry.id, label: entry.label })) }];
});

/** CREATOR-20b: the Video composer reads the all-ages shot-card vocabulary from the fragment catalog. */
function shotCardChips(person: PersonRow): Array<Record<string, unknown>> {
  // The kit page schema allows at most 16 chips on a prompt bar.
  // DETAIL-LIB-01: related groups share one chip so the bar stays inside the cap: Light also lists Time of day, Lens also lists Depth (focus), and two Details chips
  // (Atmosphere: air, hair, atmosphere, texture; Pace: pace, feeling). None is on by default; the shared prompt writer adds the automatic ones.
  const groups: Array<[string, string, string[], string, string]> = [
    ["framing", "Framing", ["framing"], "Shot", "camera"], ["camera", "Camera", ["camera"], "Shot", "camera"], ["lens", "Lens", ["lens", "depth"], "Shot", "camera"], ["light", "Light", ["light", "time_of_day"], "Shot", "camera"],
    ["film_stock", "Film stock", ["film_stock"], "Shot", "camera"], ["look", "Look", ["look"], "Shot", "camera"], ["grade", "Grade", ["grade"], "Shot", "camera"],
    ["atmosphere", "Atmosphere", ["air", "hair", "atmosphere", "texture"], "Details", "wind"], ["pace", "Pace and feeling", ["pace", "feeling"], "Details", "footprints"],
  ];
  return groups.flatMap(([state, label, sources, group, icon]) => {
    const rows = sources.flatMap((source) => listFragments({ actor: person, group: source as never }));
    return rows.length ? [{ state: `card_${state}`, label, group, icon, icon_only: true, presentation: "popover", default: "none", quiet_value: "none", options: [{ value: "none", label: "None" }, ...rows.map((row) => ({ value: row.id, label: row.title }))] }] : [];
  });
}

/** CLIPS-FEED-01: Make another opens the Create page, which is for adults; a person below that floor gets the feed without the button. */
registerAppPageFill("video", "clips-feed", (person, page) => {
  if (meetsMinRole(person.role, "adult")) return;
  const feed = findNode(page.body, "clip_feed");
  const actions = feed?.actions as Record<string, unknown> | undefined;
  if (actions) delete actions.remake;
});

/** Words for a clip's frame shape; pixel dimensions stay internal. */
/** The words the Create page's own Shape setting uses, so a card never says "Tall" for what the setting calls Portrait. */
export const VIDEO_SHAPE_WORDS = { wide: "Landscape", tall: "Portrait", square: "Square" } as const;
export function videoShape(width: number, height: number): "wide" | "tall" | "square" {
  return width > height ? "wide" : height > width ? "tall" : "square";
}

/** Only labels and values already held by the maker's guarded creation record are returned. */
export function creationDetailsFor(person: PersonRow, fileId: string): Array<{ label: string; value: string }> {
  // The feed row id is the job id; a file id also works.
  const job = getVideoJobFor(person, fileId);
  const fileOf = job ? (job.files.find((f) => f.id && !f.poster_id) ?? job.files[0])?.id ?? fileId : fileId;
  const read = readCreationByFile(person, fileOf, undefined, backfillCreationForFile);
  if (read.state !== "ok" || read.creation.kind !== "video") return [];
  const creation = read.creation;
  const rows: Array<{ label: string; value: string }> = [];
  const add = (label: string, value: string | null | undefined) => { if (value) rows.push({ label, value }); };
  add("Prompt", creation.words?.written ?? creation.words?.composed);
  add("Length", creation.generation?.duration_s ? `${creation.generation.duration_s} seconds` : creation.settings?.seconds ? `${creation.settings.seconds} seconds` : null);
  const { width, height } = creation.settings ?? {};
  add("Shape", width && height ? VIDEO_SHAPE_WORDS[videoShape(width, height)] : null);
  // VF-EDIT-04: no seed in the person's view (a number they cannot use; the owner's record keeps it).
  const styles = (creation.settings?.styles ?? []).map((style) => getLoraRecord(style.style_id)?.name).filter((name): name is string => Boolean(name));
  if (styles.length) add("Styles", styles.join(", "));
  if (creation.sources.length) add("Started from", creation.sources.map((source) => source.role === "start" ? "source picture" : source.role === "sheet" ? "reference sheet" : source.role === "reference" ? "reference picture" : source.role === "edit_source" ? "source clip" : "source clip").join(", "));
  if (creation.cast.length) add("Cast", creation.cast.length === 1 ? "1 person or character" : `${creation.cast.length} people or characters`);
  if (creation.parent_id) add("Made from", "another clip (a take or an edit)");
  const checks = creation.checks;
  if (checks && typeof checks === "object") {
    const findings = (checks as { findings?: unknown }).findings;
    if (Array.isArray(findings) && findings.length) add("Clip checks", findings.filter((item): item is string => typeof item === "string").join("; ") || null);
  }
  return rows;
}

/** Shot notes on the watch page: the maker's own clip adds its engine, length, size, seed and styles under the facts line. The same rows as How it was made;
 * a clip made by someone else, or one with no record, adds nothing. */
registerMadeFileView("video", (person, file, view) => {
  const notes = creationDetailsFor(person, file.id).filter((row) => row.label !== "Prompt" && row.label !== "Clip checks");
  if (notes.length === 0) return view;
  const lines = notes.map((row) => `${row.label}: ${row.value}`).join(" · ");
  const existing = (view as { facts?: string }).facts;
  return { ...view, facts: existing ? `${existing} · ${lines}` : lines } as typeof view;
});

/** VIDEO-STUDIO-07: Export is offered only where the Stack can take an edit job: Home runs the AI on this computer and the Stack is set up. One plain line
 * where the person acts (the page shows it beside the button), never a raw error after a press. */
registerAppPageFill("video", "studio", (person, page) => {
  const studio = findNode(page.body, "studio");
  if (!studio) return;
  studio.limits = studioLimits;
  studio.level_steps = studioLevelSteps;
  const { tool_reasons, export_disabled_reason } = studioReadiness(person);
  if (Object.keys(tool_reasons).length > 0) studio.tool_reasons = tool_reasons;
  if (export_disabled_reason) studio.export_disabled_reason = export_disabled_reason;
});

/** The My clips rows: Library clips made at home (the person's own and the ones shared with them, as the Library lists them), or the pictures the
 * person uploaded (what a Start frame can be). Each row carries its day and its Favorite mark. */
function clipRows(person: PersonRow, view: string | undefined, limit: number): Array<Record<string, unknown>> {
  if (view === "uploaded") {
    const rows: Array<Record<string, unknown>> = [];
    let cursor: string | undefined;
    do {
      const page = listLibrary(person, { type: "image", owner: "me", sort: "newest", limit: 60, ...(cursor ? { cursor } : {}) });
      for (const file of page.items) if (file.origin === "sent") rows.push({ id: file.id, title: file.name, subtitle: "Picture you added", thumbnail: file.thumb_url, duration_s: null, created_at: file.created_at, favorite: false, kind: "image" });
      cursor = rows.length >= limit ? undefined : page.next_cursor ?? undefined;
    } while (cursor);
    return rows.slice(0, limit);
  }
  const files = madeFiles(person, "video");
  const favorites = favoriteFileIds(person, files.map((file) => file.id));
  // The person's own jobs say the level and length of a clip they made; a clip shared by someone else shows its maker's name.
  const jobOf = new Map(doneVideoJobsFor(person, null, false).flatMap((job) => job.files.map((file) => [file.id, job] as const)));  // SPATIAL-04: every file of a clip, so its 5.1 sibling reads as the same clip
  const rows = files.filter((file) => view !== "favorites" || favorites.has(file.id)).slice(0, limit).map((file) => {
    const job = jobOf.get(file.id);
    const seconds = job?.files[0]?.seconds ?? file.duration_seconds;
    const level = job ? levelWords(job) : null;
    const adult = adultStateOf(person, file.id);
    const actionFlags = file.owner.id === person.id ? { can_unmark: adult?.can_clear ?? false, can_mark: adult?.can_mark ?? false } : {};
    return { id: file.id, title: file.name, subtitle: job ? [level, seconds ? `${Math.round(seconds)} s` : null].filter(Boolean).join(", ") : file.owner.display_name || "Made at home", thumbnail: file.thumb_url, duration_s: file.duration_seconds, created_at: file.created_at, favorite: favorites.has(file.id), kind: "video", ...actionFlags, ...(file.audience === "adult-only" ? { adult_only: true } : {}) };
  });
  // ADULT-LOCK-02: locked clips are not in the list (the Library query leaves them out); one tile stands for all of them, leading the list.
  const locked = lockedVideoTile(person);
  // The All tab is the whole list; Favorites and Uploaded are narrower lists a locked clip is not part of (the tile would count it in).
  return locked && (!view || view === "all") ? [locked, ...rows] : rows;
}

/** CLIPS-FEED-01: a short clip is one of 60 seconds or less (a clip with no known length is not drawn in the feed). */
export const SHORT_CLIP_MAX_S = 60;
export const isShortClip = (seconds: number | null | undefined): boolean => typeof seconds === "number" && seconds > 0 && seconds <= SHORT_CLIP_MAX_S;
/** The most clips one Clips feed loads. */
const SHORT_CLIP_LIMIT = 60;

/** CLIPS-FEED-01: the Clips view's rows (`recipes` scope `short`): the short Library clips made at home that this person sees, newest first, exactly as the
 * Library lists them (own and shared; a locked or age-held clip is not in the list, so it is not here). No new store: the heart is the Favorite mark.
 * `prompt` (the clip's own words, for Make another on the Create page) goes only to a person who may open Create and only for their own jobs. A child's first
 * row says `autoplay: false`, so nothing plays or scrolls on its own for a child (docs/design/kid-mode-app-voice-2026-10-17.md section 8). */
export function shortClipRows(person: PersonRow): Array<Record<string, unknown>> {
  const files = madeFiles(person, "video").filter((file) => isShortClip(file.duration_seconds)).slice(0, SHORT_CLIP_LIMIT);
  const favorites = favoriteFileIds(person, files.map((file) => file.id));
  const mayCreate = meetsMinRole(person.role, "adult");
  const jobOf = mayCreate ? new Map(doneVideoJobsFor(person, null, false).flatMap((job) => job.files.map((file) => [file.id, job] as const))) : new Map<string, never>();
  const rows = files.map((file) => {
    const prompt = jobOf.get(file.id)?.prompt;
    return { id: file.id, title: file.name, subtitle: file.owner.display_name || "Made at home", src: `/api/files/${encodeURIComponent(file.id)}/content`, poster: file.thumb_url, duration_s: file.duration_seconds, liked: favorites.has(file.id), ...(prompt ? { prompt } : {}) } as Record<string, unknown>;
  });
  if (rows.length > 0 && laneOfPerson(person) === "child") rows[0] = { ...rows[0], autoplay: false };
  return rows;
}

/** VF-UI-02: the viewer's own top-level film runs for the two library shelves. */
export function filmShelfRows(person: PersonRow, states: FilmRunState[]): Array<Record<string, unknown>> {
  if (!filmAllowed(person)) return [];
  return listFilmRunsInStates(states).filter((run) => run.person_id === person.id && !run.parent_id).map((run) => {
    const production = run.production_id ? getMediaProduction(person, run.production_id) : null;
    const still = production?.episodes.flatMap((episode) => episode.scenes.flatMap((scene) => scene.shots)).find((shot) => shot.picture_file_id)?.picture_file_id;
    const words = run.idea.trim().split(/\s+/).filter(Boolean);
    const title = run.plan?.title || (words.length > 6 ? `${words.slice(0, 6).join(" ")}…` : words.join(" ")) || "Your film";
    const subtitles: Record<string, string> = { planning: "Planning the film", running: "Making the shots", waiting_for_go: "Waiting for your go", failed: "Did not finish", cancelled: "Stopped" };
    return { id: run.id, title, subtitle: subtitles[run.state], ...(still ? { thumbnail: `/api/files/${encodeURIComponent(still)}/thumb?w=320` } : {}) };
  });
}

/** VF-UI-03b: the newest take of the Create feed as the one row of the page's media_stage: a finished take loops, a take being made waits with its progress, a failed take shows
 * its plain error with Try again. Nothing here names a model or a pixel size; the facts line is the shape word and the length. A locked take (the feed's lock tile) makes no stage. */
/** A long take is a media production, and its parts are background jobs with no page behind them, so the feed never lists them. The newest take (running, stopped or failed) that is
 * newer than the feed's newest clip is the stage's one row: running shows the part it is on and the share done; a take that did not finish says so in plain words, and "Try again"
 * (the `another` action, which resumes a take) and "Change the words" act on it. A finished take is a normal clip in the feed. */
function longTakeStage(person: PersonRow, newestClipIso: string): Array<Record<string, unknown>> {
  let best: { production: ReturnType<typeof listMediaProductions>[number]; progress: NonNullable<ReturnType<typeof takeProgress>>; params: NonNullable<ReturnType<typeof decodeParams>> } | null = null;
  for (const production of listMediaProductions(person)) {
    if (production.owner_person_id !== person.id || !production.provenance.includes('"long-take"')) continue;
    const progress = takeProgress(person, production.id);
    const params = decodeParams(production.summary);
    if (!progress || !params || progress.state === "done") continue;
    if (progress.state !== "running" && production.created_at < newestClipIso) continue;
    if (!best || production.created_at > best.production.created_at) best = { production, progress, params };
  }
  if (!best) return [];
  const { production, progress, params } = best;
  const words = params.prompt.trim().split(/\s+/).filter(Boolean);
  const title = words.length > 8 ? `${words.slice(0, 8).join(" ")}…` : words.join(" ");
  const running = progress.state === "running";
  const part = Math.min(progress.parts_done + 1, progress.parts_total);
  const orientation = params.orientation ?? "landscape";
  return [{
    id: production.id, prompt: params.prompt, still: null, loop: null, position: null, description: `The clip: ${title}`,
    look: "", camera: "none", start_frame: "", seconds: params.parts * params.per_part, tier: params.tier, orientation,
    stage_state: running ? "waiting" : "error",
    eyebrow: running ? `Part ${part} of ${progress.parts_total}` : "Did not finish",
    title, subtitle: `${params.parts * params.per_part} seconds, made in ${params.parts} parts`,
    progress: running ? Math.round((progress.parts_done / progress.parts_total) * 100) : null,
    error_message: running ? null : progress.state === "stopped" ? `This long take was stopped after ${progress.parts_done} of ${progress.parts_total} parts. Try again to carry on, or change the words.` : `Part ${Math.min(progress.parts_done + 1, progress.parts_total)} of ${progress.parts_total} did not finish. Try again to carry on, or change the words.`,
  }];
}

/** VF-EDIT-02: what an edited copy is called on the stage, from the job's own record of what was done (no model names, never the old clip's words). */
const EDIT_TITLES: Record<string, string> = {
  upscale: "Clearer copy", reframe: "New shape", grade: "Colorized copy", mix: "Sound added", speed: "Speed changed", captions: "Captions added", trim: "Trimmed copy",
  join: "Joined clip", remove_background: "Background removed", spatial_sound: "Spatial sound added", restyle: "Restyled copy", swap: "Swapped copy", ingredients: "New clip from pictures",
};

/** What the stage says while an edit runs, when the job has no queue words of its own. */
const EDIT_DOING: Record<string, string> = {
  upscale: "Making a clearer copy", reframe: "Changing the shape", grade: "Colorizing it", mix: "Adding the sound", speed: "Changing the speed", captions: "Adding the captions", trim: "Trimming it",
  join: "Joining the clips", remove_background: "Removing the background", spatial_sound: "Placing the sound", restyle: "Restyling it", swap: "Swapping the person", ingredients: "Making the clip",
};

/** The newest Create row made from `from` (a clip's job id or its file id): an edit of it (`request.edit.from`) or another take of it (`anotherOf`). */
function newestMadeFrom(person: PersonRow, from: string): Record<string, unknown> | undefined {
  const source = getVideoJobFor(person, from) ?? getVideoJobByFileFor(person, from);
  const ids = new Set([from, ...(source ? [source.id, ...source.files.map((file: { id: string }) => file.id)] : [])]);
  for (const row of feedRows(person, { limit: 30 })) {
    if (typeof row.id !== "string" || row.locked === true) continue;
    const job = getVideoJobFor(person, row.id);
    const request = job?.request as { edit?: { from?: string }; anotherOf?: string } | undefined;
    if (request && ((request.edit?.from && ids.has(request.edit.from)) || (request.anotherOf && ids.has(request.anotherOf)))) return row;
  }
  return undefined;
}

/** Elapsed time, and the time left once the clip is past a few percent (from the pace so far), in plain words. Never the word job. */
export function waitingTimes(startedAt: unknown, percent: unknown, now = Date.now()): string | null {
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return null;
  const elapsed = Math.max(0, Math.round((now - startedAt) / 1000));
  const span = (seconds: number): string => seconds < 60 ? `${Math.max(1, seconds)} s` : `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
  const pct = typeof percent === "number" ? percent : 0;
  const left = pct >= 5 && pct < 100 ? Math.round(elapsed * (100 - pct) / pct) : null;
  return `${span(elapsed)} so far${left !== null ? `, ${left < 60 ? "under a minute left" : `about ${Math.round(left / 60)} min left`}` : ""}`;
}

export function stageRows(person: PersonRow, filter: { from?: string } = {}): Array<Record<string, unknown>> {
  const row = filter.from ? newestMadeFrom(person, filter.from) : feedRows(person, { limit: 1 })[0];
  const take = filter.from ? [] : longTakeStage(person, row && typeof row.created_at === "string" ? row.created_at : "");
  if (take.length) return take;
  if (!row || typeof row.id !== "string" || row.locked === true || row.status === "locked" || row.status === "cancelled") return [];
  const job = getVideoJobFor(person, row.id);
  const editChange = (job?.request as { edit?: { change?: string } } | undefined)?.edit?.change;
  const words = String(row.prompt ?? "").trim().split(/\s+/).filter(Boolean);
  const title = editChange && EDIT_TITLES[editChange] ? EDIT_TITLES[editChange]! : words.length > 8 ? `${words.slice(0, 8).join(" ")}…` : words.join(" ");
  const [width, height] = (job?.request.size ?? "").split("x").map(Number);
  const seconds = job?.files[0]?.seconds ?? job?.request.seconds ?? null;
  const shape = width && height ? videoShape(width, height) : null;
  const facts = [shape ? VIDEO_SHAPE_WORDS[shape] : null, seconds ? `${seconds} seconds` : null].filter(Boolean).join(" · ");
  const made = row.state === "done";
  const waiting = row.state === "queued" || row.state === "running";
  const failed = row.state === "failed";
  const still = typeof row.still === "string" ? row.still : null;
  return [{
    ...row,
    still, loop: made && typeof row.src === "string" ? row.src : null, position: null,
    description: title ? `The clip: ${title}` : "Your latest clip",
    stage_state: failed ? "error" : waiting ? "waiting" : made ? (typeof row.src === "string" ? "looping" : "idle") : "paused",
    eyebrow: failed ? "Did not finish" : waiting ? (editChange && EDIT_DOING[editChange] && (!row.phase || row.phase === "Making your video") ? EDIT_DOING[editChange]! : typeof row.phase === "string" && row.phase ? row.phase : "Waiting for its turn") : editChange && EDIT_TITLES[editChange] ? "Ready" : "Latest take",
    title,
    // The page's own status (no second mechanism): the kit's progress strip, a plain stage line in the eyebrow, elapsed and time left under the title, and Stop under the strip.
    progress: waiting ? (typeof row.percent === "number" ? row.percent : 0) : null,
    subtitle: [facts, waiting ? waitingTimes(row.started_at, row.percent) : null].filter(Boolean).join(" · ") || null,
    error_message: failed ? String(row.error ?? "It did not finish. Try again.") : null,
  }];
}

const levelWords = (job: Parameters<typeof feedRowOf>[1]): string => ({ standard: "Standard", boost: "Boost", max: "Max" })[levelOfJob(job)];

/** TEMPLATE-01: the video templates as rows. The Inspiration ideas are video templates too (id `mtpl-inspiration<name>`, a clip and poster at `showcase/<id>` in the package); the Templates
 * shelf leaves them out and the Inspiration rail shows only them. A tile whose poster is not in the package is left out of the rail, never a broken picture. */
const INSPIRATION_PREFIX = "mtpl-inspiration";
/** TEMPLATE-02 pages: `filter` "private" (my saved templates not shared), "shared" (mine, shared with home) and "household" (shared by someone else) feed the three shelves, and "starter" (the bundled ones, no owner) feeds the first on the Templates page; each saved row says
 * whether it is mine, whether it is shared and whether this person may press Share with home (a child may not; the backend still refuses a locked one with its own plain line). */
function templateRows(person: PersonRow, inspiration: boolean, limit = 100, filter?: string): Array<Record<string, unknown>> {
  const mineOf = (row: { owner_person_id?: string }) => row.owner_person_id === person.id;
  const sharedOf = (row: { shared_with?: string }) => row.shared_with === "household";
  const rows = listTemplates({ actor: person, kind: "video" }).filter((row) => row.id.startsWith(INSPIRATION_PREFIX) === inspiration).filter((row) =>
    filter === "private" ? mineOf(row) && !sharedOf(row) : filter === "shared" ? mineOf(row) && sharedOf(row) : filter === "household" ? !!row.owner_person_id && !mineOf(row) && sharedOf(row) : filter === "starter" ? !row.owner_person_id : true);
  return rows.slice(0, Math.min(Math.max(limit, 1), 100)).flatMap<Record<string, unknown>>((row) => {
    if (!inspiration) return [{ id: row.id, title: row.title, subtitle: sharedOf(row) && !mineOf(row) ? "Shared with home" : row.summary, thumbnail: templateCoverUrl(row.id), can_share: mineOf(row) && !sharedOf(row) && audienceBand(person) !== "child" && !isGuestRole(person.role) }];
    if (!packageAssetFile("video", `showcase/${row.id}.jpg`)) return [];
    const settings = videoTemplateSettings()[row.id];
    const look = videoLookFor(settings?.look)!, camera = videoRecipeFor(settings?.camera);
    return [{ id: row.id, title: row.title, subtitle: row.summary, thumbnail: `/api/plugins/video/assets/showcase/${row.id}.jpg`, loop: `/api/plugins/video/assets/showcase/${row.id}.mp4`, prompt: row.prompt, look: look.id, camera: camera?.id ?? "none" }];
  });
}

registerMediaAppData("video", (person, dataId, params) => {
  if (dataId !== "recipes") return null;
  // CLIPS-FEED-01: the Clips page is open to every role, and it binds `recipes`, so the page-level gate no longer keeps a child or teen out of the other scopes
  // (the Create pages' feed, jobs, Studio): they answer nothing unless the person holds the Create pages' adult floor.
  if (!["short", "making-films", "unfinished-films"].includes(String(params.scope)) && !meetsMinRole(person.role, "adult")) return null; // the film shelves answer no rows below an adult (filmShelfRows)
  switch (params.scope) {
    // TEMPLATE-01: one list. The Templates shelf and page read it as it is; the Inspiration rails ask for `filter: "inspiration"` (the ideas that have their own clip) and each row then also
    // carries its words, look and camera for the press, and its clip and poster from the package.
    case "templates": return templateRows(person, params.filter === "inspiration", params.limit, params.filter);
    case "captions-how-it-works":
    case "swap-how-it-works":
    case "voiceover-how-it-works":
    case "talking-avatar-how-it-works": return (VIDEO_TOOL_HOWTO[params.scope] ?? []).map((row, index) => ({ ...row, step: String(index + 1) }));
    case "short": return shortClipRows(person);
    // `filter: "edit"` (the edit tools' pages): the result of an edit of the chosen clip, so with no clip chosen there is nothing to show (never the newest unrelated take).
    case "stage": return params.filter === "edit" && !(typeof params.id === "string" && params.id) ? [] : stageRows(person, { ...(typeof params.id === "string" && params.id ? { from: params.id } : {}) });
    // VOICED-ROUGH-CUT-HOME-01: the page binds one storyboard. A fresh voiced preview's rows (timed lines with their audio and waves) replace the silent animatic's; with none, or once the plan has changed, the silent rows stay.
    case "storyboard": { const voiced = voicedRows(person, params.id); return voiced.length ? voiced : storyboardRows(person, params.id); }
    case "storyboard-voiced": return voicedRows(person, params.id);
    case "film-voiced": return voicedOfferRows(person, params.id);
    case "film-repairs": return filmRepairRows(person, params.id);
    case "render-plan": return renderPlanRows(person, params.id);
    case "film-stop": return filmControlRows(person, "stop", params.id);
    case "film-resume": return filmControlRows(person, "resume", params.id);
    case "film-progress": return filmProgressPageRows(person, params.id);
    case "making-films": return filmShelfRows(person, ["planning", "running"]);
    case "unfinished-films": return filmShelfRows(person, ["waiting_for_go", "failed", "cancelled"]);
    case undefined: return VIDEO_RECIPES.map(({ id, label, hint }) => ({ id, label, hint }));
    // VIDEO-STUDIO-08: shared header data for the Studio surface. The same for everyone who may open the page.
    case "header": return [{ title: "Make any video" }];
    // STYLES-04: up to two styles for the words typed so far. The matcher reads the person's own access (a locked or minor list never holds an adult style).
    case "style-suggestions": return suggestStyles({ person, media: "video", text: params.query ?? "", surface: "own_written", proof: requestProof() }).items.map((l) => ({ id: l.id, name: l.name, kind: l.kind === "character" ? "character" : "style" }));
    case "feed": {
      const rows = feedRows(person, { favorites: params.favorites === true, hidden: params.hidden === true, type: params.type, limit: params.limit });
      // VF-UI-03b: the stage above the feed shows the newest take, so the unfiltered feed starts at the second newest (one take, one place). A locked newest take makes no stage and stays in the feed.
      const plain = params.favorites !== true && params.hidden !== true && (!params.type || params.type === "all");
      // A failed take stays in the feed too: the stage's error strip can clip its words on a phone, and the feed row always shows them in full.
      const onStage = params.view === "after-stage" && plain ? stageRows(person)[0] : undefined;
      return onStage && onStage.stage_state !== "error" ? rows.slice(1) : rows;
    }
    case "job": return feedRowById(person, params.id);
    // FILM-PAGE-01: the Film maker page (lib/films/pageFilm.ts): the newest film, and its shots as cards.
    case "film": return filmRows(person, params.id);
    case "film-shots": return filmShotRows(person, params.id);
    case "film-templates": return filmTemplateRows(person);
    case "how-made": return params.id ? creationDetailsFor(person, params.id) : [];
    case "clips": return clipRows(person, params.view, Math.min(params.limit ?? 200, 200));
    // VIDEO-STUDIO-07: the Studio page. `studio` is the opened clip as the TrackStudio's row, `studio-header` its header row, `studio-picker` the clips to
    // pick from while none is open (no rows once one is, so the shelf under the Studio is not drawn).
    // The Edit page: one tile per tool page (design spec 1.3).
    case "edit-tools": return EDIT_TOOL_ROWS.map((row) => ({ ...row }));
    // Create > How it works: three numbered steps with a clip still each (the page may not say "model": levels and looks only).
    case "how-it-works": return [
      { id: "describe", step: "1", title: "Describe it", subtitle: "Say what should happen. Put each person's line in quotes.", thumbnail: "/api/plugins/video/assets/showcase/mtpl-inspirationvalleyaerial.jpg" },
      { id: "choose", step: "2", title: "Pick a look", subtitle: "Choose a length, a shape and a look, or start from a template.", thumbnail: "/api/plugins/video/assets/loops/film.jpg" },
      { id: "make", step: "3", title: "Make it", subtitle: "Press Generate. Your clip shows up under History when it is done.", thumbnail: "/api/plugins/video/assets/loops/aerial.jpg" },
    ];
    // Settings > Models: the maker the Stack reports (its name comes from the Stack, never from Home) and whether it is on this home computer.
    case "settings-models": {
      const model = peekVideoEngineStatus()?.model;
      return model ? [{ id: model.id, title: model.id, subtitle: model.installed ? "Ready on this home computer." : "Not on this home computer yet.", badge: "Default" }] : [];
    }
    // Settings > Engine: the video maker's state and the levels this person is offered, with the plain line each level carries on Create.
    case "settings-engine": {
      const tiers = videoTierSegment(person).tiers as Array<{ id: string; label: string; hint?: string; disabled_reason?: string }>;
      return [
        { id: "maker", title: "Video maker", subtitle: peekVideoEngineStatus() !== null ? "Ready on this home computer." : "Not ready yet. Check the Stack page, then try again." },
        ...tiers.map((tier) => ({ id: tier.id, title: tier.label, subtitle: (tier.hint ?? "").length > 8 ? tier.hint! : (tier.disabled_reason ?? "").length > 8 ? tier.disabled_reason! : tier.id === "max" ? "Best quality. Pick it when you make a clip." : `${tier.label}. Pick it when you make a clip.` })),
      ];
    }
    // Settings > Defaults / Limits / About: plain rows built from the same values Create uses.
    case "settings-defaults": return [
      { id: "length", title: "Length", subtitle: `A new clip starts at ${QUICK_MAX_SECONDS} seconds. Change it on Create.` },
      { id: "shape", title: "Shape", subtitle: "A new clip starts as landscape. Pick portrait on Create for phones." },
      { id: "quality", title: "Quality", subtitle: "A new clip starts at the default level. Open Engine to see the levels." },
      { id: "sound", title: "Sound", subtitle: "Clips are made with sound when the level supports it." },
    ];
    case "settings-limits": {
      const longest = Math.max(...lengthOptions());
      return [
        { id: "length", title: "Longest clip", subtitle: `Up to ${longest} seconds in one go. Join clips to go longer.` },
        { id: "queue", title: "One at a time", subtitle: "Clips are made one after another. The next one starts when this one ends." },
        { id: "keep", title: "Where clips live", subtitle: "Every clip stays on this home computer until you delete it." },
      ];
    }
    case "settings-about": return [
      { id: "what", title: "Video", subtitle: "Make, watch and change clips. Everything stays in your home." },
      { id: "tools", title: "Tools", subtitle: "Studio, Swap character, Voiceover, Captions and Talking avatar are under Edit." },
      { id: "private", title: "Private", subtitle: "Nothing is sent outside your home to make a clip." },
    ];
    case "studio": return studioRows(person, params.id);
    case "studio-project": return studioProjectRows(person, params.id);
    case "studio-header": return studioHeaderRows(person, params.id);
    case "studio-picker": return params.id && !params.id.startsWith("$") ? [] : clipRows(person, "all", 60);
    // CAPTIONS-PAGE-01: the Captions page: the clip's caption lines, the one row that opens them as text, and the one row that makes them.
    case "caption-lines": return captionLineRows(person, params.id);
    case "caption-edit": return captionEditRows(person, params.id);
    case "caption-make": return captionMakeRows(person, params.id);
    // A scope this page does not know (the three old pages' scopes are gone) answers nothing.
    default: return [];
  }
});
