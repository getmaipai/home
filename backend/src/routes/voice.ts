import { existsSync } from "node:fs";
// The wake-word pipeline's asset routes (2026-09-04, phase 1 of the
// wake-word plan in docs/dev.md). Any signed-in person, no role gate:
// these are static model bytes and a list of what's available, the same
// posture /api/llm/chat and /api/tts already take for their own
// non-privileged reads.
import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import type { Context } from "hono";
import { requireAuth } from "@/middleware/auth";
import {
  WAKEWORD_ALL_ASSETS,
  WAKEWORD_STOCK_DETECTOR,
  areWakewordAssetsInstalled,
  ensureWakewordAssets,
  wakewordAssetPath,
} from "@/lib/wakewordAssets";
import { getVoiceCatalog, isVoiceCatalogPath } from "@/lib/voiceCatalog";
import { buildVoiceLibrary, searchVoiceLibrary, VCTK_ATTRIBUTION, type LibraryVoice } from "@/lib/voiceLibrary";
import { VoiceLibraryEntry } from "@maipai/spec/gen/ts/voice-library-entry.js";
import { findVoiceEntry, listVoiceLibrary, voiceLibraryClip, VoiceSourceError } from "@/lib/voiceSources";
import { fetchVoiceSample, LIBRARY_SAMPLE_PATH, voiceSampleUrl } from "@/lib/voiceSources/vctkSource";
import { setPersonTtsVoiceUnchecked, resolveForResponse } from "@/lib/settings";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { getStackUrl, getStackClient, stackFailureResult, isStackConfigured } from "@/lib/stackEngine";
import { isOwnerOrAdmin, mayUseClipVoices } from "@/lib/access";
import { finishConvertedVoice, stackMake } from "@/lib/voiceMake";
import { setClonedVoiceTranscript, transcribeSpanDraft } from "@/lib/clonedVoiceTranscript";
import { analyseVoiceSamples, cutVoiceSpan } from "@/lib/voiceSampleRank";
import { requireRole } from "@/middleware/auth";
import { storeVoiceTrace, VoiceTraceUploadSchema } from "@/lib/voiceTrace";
import { ResolvedSettingSchema } from "@/routes/settings";
import { joinReferenceClips, prepareStyleClip, readClipPcm } from "@/lib/voiceSamples";
import { rankVoiceSamples } from "@/lib/voiceSampleRank";
import {
  listClonedVoices,
  saveStyleSample,
  updateClonedVoice,
  readClonedVoiceClip,
  saveClonedVoice,
  saveInspiredVoice,
  previewInspiredVoice,
  deleteClonedVoice,
  getClonedVoiceFile,
  whisperSamplePath,
  clonedVoiceExists,
  renameClonedVoice,
  householdVoiceEntries,
  householdVoiceSpeech,
  isClonedVoiceTokenValid,
  MAX_BYTES as MAX_CLONED_VOICE_BYTES,
  saveVoiceConversion, deleteVoiceConversion, getVoiceConversionFile, isConversionTokenValid,
} from "@/lib/clonedVoices";
import type { AppEnv } from "@/types";
import { apiRouter, errorResponses } from "@/lib/openapi";
import type { StackVoice } from "@/lib/stack/types";
import { StackError } from "@/lib/stack/errors";
import { speakerAgeBand } from "@/lib/ageBand";
import { liveClipEngine } from "@/lib/clipVoiceEngine";
import { childMayHearVoice } from "@/lib/starterVoices";
import { cacheHouseholdPreview, dropHouseholdPreview, householdPreviewAudio, renderHouseholdVoice } from "@/lib/householdVoiceCheck";

export const voiceRoutes = apiRouter();

// VOICE-TRACE-01: an owner's live voice trace (event names and numbers only; see lib/voiceTrace.ts). Owner or admin only.
const voiceTraceRoute = createRoute({
  method: "post",
  path: "/trace",
  tags: ["Voice"],
  summary: "Keep one utterance's voice-client trace (owner or admin)",
  description: "Diagnostic: the voice client's timeline for one utterance, as event names from a fixed list and numbers (milliseconds, counts, booleans). No audio, no transcript, no words. The hub keeps the last 20 in local-app/voice-trace.json.",
  middleware: [requireRole("owner", "admin")] as const,
  request: { body: { content: { "application/json": { schema: VoiceTraceUploadSchema } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ kept: z.boolean(), events: z.number() }) } }, description: "Kept." },
    ...errorResponses({ 400: "Not a valid trace", 401: "Not signed in", 403: "Owner or admin only" }),
  },
});
voiceRoutes.openapi(voiceTraceRoute, (c) => {
  const upload = c.req.valid("json");
  const row = storeVoiceTrace(upload, c.get("person").role);
  return c.json({ kept: true, events: row.events.length }, 200);
});

/** A form field that is absent or blank is "not given"; anything else is parsed as a number (NaN is refused by the lib). */
function optionalNumber(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return Number(value);
}

const stackVoicesRoute = createRoute({
  method: "get", path: "/voices", tags: ["Voice"], summary: "List voices available from the Stack",
  description: "Lists every voice the Stack can render, with friendly metadata when available.",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ voices: z.array(z.object({
      id: z.string(), name: z.string(), description: z.string(), language: z.string(), country: z.string(),
      gender: z.enum(["female", "male", "neutral", "unknown"]), source: z.enum(["preset", "starter", "community", "cloned", "unknown"]),
      engine: z.string().optional(), onDisk: z.boolean(), licence: z.string().nullable(), revision: z.string(),
    })) }) } }, description: "The voices available from the Stack." },
    ...errorResponses({ 401: "Not signed in", 503: "The Stack is required or did not answer" }),
  },
});

voiceRoutes.openapi(stackVoicesRoute, async (c) => {
  const outageHelp = isOwnerOrAdmin(c.get("person"))
    ? "Open Settings, then Engines, and start it."
    : "Ask the person who manages Home to start it in Settings, then Engines.";
  if (!isStackConfigured()) return c.json({ error: `The Stack that speaks for Home is not running. ${outageHelp}` }, 503);
  try {
    const stackVoices: StackVoice[] = await getStackClient().voices();
    // Voices made from a clip are offered only beside an engine that can speak a clip (Chatterbox Turbo or VoxCPM2), to every member but a guest.
    const clipEngine = liveClipEngine(stackVoices);
    const clipVoices = mayUseClipVoices(c.get("person")) && clipEngine ? householdVoiceEntries(clipEngine) : [];
    const all: StackVoice[] = [...stackVoices, ...clipVoices];
    // Owner ruling 2026-10-17: an owner or admin lists every voice (a voice not yet downloaded installs on first
    // preview); everyone else sees only voices already on disk, so Test never ends in a refusal.
    const voices = isOwnerOrAdmin(c.get("person")) ? all : all.filter((voice) => voice.onDisk);
    return c.json({ voices }, 200);
  } catch (err) {
    const failure = stackFailureResult(err, "tts");
    return c.json({ error: `${failure.error}. ${outageHelp}` }, failure.status);
  }
});

const voicePreviewRoute = createRoute({
  method: "post", path: "/voices/{id}/preview", tags: ["Voice"], summary: "Preview a voice",
  description: "Streams the Stack's cached sample for a voice, or installs it through the Stack before rendering the first sample.",
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }) },
  responses: {
    200: { content: { "audio/wav": { schema: z.string().openapi({ format: "binary" }) } }, description: "The fixed voice preview WAV." },
    ...errorResponses({ 400: "Voice cannot be safely installed", 401: "Not signed in", 403: "This voice is not available to this person", 404: "Unknown voice", 409: "Voice cloning is unavailable", 503: "The Stack did not answer" }),
  },
});

voiceRoutes.openapi(voicePreviewRoute, async (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const help = isOwnerOrAdmin(actor)
    ? "Open Settings, then Engines, and check the voice setup."
    : "Ask the person who manages Home to check the voice setup in Settings.";
  if (!isStackConfigured()) return c.json({ error: `Home could not prepare this voice preview. ${help}` }, 503);
  if (householdVoiceSpeech(id)) {
    if (!mayUseClipVoices(actor)) return c.json({ error: "This voice is not available for your account. Ask the person who manages Home to choose a voice." }, 403);
    let audio = householdPreviewAudio(id);
    if (!audio) {
      const rendered = await renderHouseholdVoice(id, c.req.raw.signal);
      if (!rendered.ok) return c.json({ error: rendered.error }, 400);
      if (!rendered.audio || rendered.audio.byteLength <= 44) return c.json({ error: `Home could not prepare this voice preview. ${help}` }, 503);
      cacheHouseholdPreview(id, rendered.audio);
      audio = rendered.audio;
    }
    return new Response(audio, { status: 200, headers: { "content-type": "audio/wav", "cache-control": "private, max-age=86400" } });
  }
  try {
    const client = getStackClient();
    const voices = await client.voices();
    const voice = voices.find((candidate) => candidate.id === id);
    if (!voice) return c.json({ error: "That voice is not on this home's list. Reload the page to see the current voices." }, 404);
    if (speakerAgeBand(actor, new Date()) === "child" && !childMayHearVoice(voice)) {
      return c.json({ error: "This voice is not available for your account. Ask the person who manages Home to choose a voice." }, 403);
    }
    if (!voice.onDisk && !isOwnerOrAdmin(actor)) {
      return c.json({ error: "This voice is not on this home yet. Ask the person who manages Home to add it." }, 403);
    }
    const response = await client.voicePreview(id, { signal: c.req.raw.signal });
    return new Response(response.body, { status: 200, headers: { "content-type": "audio/wav", "cache-control": "private, max-age=86400" } });
  } catch (err) {
    const failure = stackFailureResult(err, "tts");
    const reason = err instanceof StackError ? err.reason : undefined;
    if (reason === "voice-cloning-unavailable") {
      const step = isOwnerOrAdmin(actor) ? "Open Settings, then Engines, turn on voice cloning, and restart the voice service." : "Ask the person who manages Home to check voice cloning in Settings.";
      return c.json({ error: `Home cannot preview this voice yet. ${step}` }, 409);
    }
    if (reason === "voice-not-pinnable") {
      const step = isOwnerOrAdmin(actor) ? "Open Settings, then Voices, and choose a voice Home can safely add." : "Ask the person who manages Home to choose a voice Home can safely add.";
      return c.json({ error: `Home cannot safely add this voice. ${step}` }, 400);
    }
    return c.json({ error: `Home could not prepare this voice preview. ${help}` }, failure.status);
  }
});

// What the browser pipeline should load: the shared stage file names plus
// every available per-phrase detector, and whether the complete stock
// detector pipeline is already on disk. The settings registry uses this
// installed bit to hide the opt-in until local inference can actually run.
const wakewordsRoute = createRoute({
  method: "get",
  path: "/wakewords",
  tags: ["Voice"],
  summary: "List available wake-word detectors",
  description:
    "The fixed list of wake-word detectors the browser pipeline can load. " +
    "Returns the shared stage file names and every available per-phrase detector.",
  middleware: [requireAuth] as const,
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            detectors: z.array(
              z.object({
                id: z.string(),
                label: z.string(),
                file: z.string(),
              }),
            ),
            installed: z.boolean(),
          }),
        },
      },
      description: "The list of available wake-word detectors.",
    },
    ...errorResponses({ 401: "Not signed in" }),
  },
});

voiceRoutes.openapi(wakewordsRoute, async (c) => {
  return c.json(
    {
      detectors: [{ id: "hey_jarvis", label: "openWakeWord \"hey jarvis\"", file: WAKEWORD_STOCK_DETECTOR.file }],
      installed: areWakewordAssetsInstalled(),
    },
    200,
  );
});

// A fixed allow-list, never a path built from the request: `:file` only
// ever selects one of the pinned assets this module already knows about,
// so there is no path-traversal surface here regardless of what a caller
// sends.
const ASSET_BY_FILE = new Map(WAKEWORD_ALL_ASSETS.map((a) => [a.file, a]));

const wakewordFileRoute = createRoute({
  method: "get",
  path: "/wakeword/:file",
  tags: ["Voice"],
  summary: "Download a wake-word asset file",
  description:
    "Serves the bytes of one pinned wake-word asset by file name. " +
    "`:file` only ever selects one of the fixed assets this module knows about; " +
    "there is no path-traversal surface.",
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ file: z.string() }),
  },
  responses: {
    200: {
      content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } },
      description: "The raw asset file bytes.",
    },
    ...errorResponses({ 401: "Not signed in", 404: "Unknown wake-word asset", 503: "Asset unavailable" }),
  },
});

voiceRoutes.openapi(wakewordFileRoute, async (c) => {
  const file = c.req.valid("param").file;
  const asset = ASSET_BY_FILE.get(file);
  if (!asset) return c.json({ error: `unknown wake-word asset: ${file}` }, 404);

  try {
    await ensureWakewordAssets();
  } catch (err) {
    console.error("[voice] wake-word asset preparation failed", err);
    return c.json({ error: "Wake-word assets are unavailable. Try again later, or check Repairs." }, 503);
  }

    const bunFile = Bun.file(wakewordAssetPath(asset.file));
  return new Response(bunFile, { status: 200, headers: { "content-type": "application/octet-stream" } });
});

// The full community voice catalog (2026-09-04, item 3 of the Pocket TTS
// follow-ups): every real file in `kyutai/tts-voices`, not just the 26
// bundled presets. ~2,069 short path strings - small enough to hand back
// in one response and let the browser search/group client-side rather
// than build server-side pagination for it.
const voiceCatalogRoute = createRoute({
  method: "get",
  path: "/catalog",
  tags: ["Voice"],
  summary: "List the community voice catalog",
  description:
    "Every real file in the kyutai/tts-voices Hugging Face repo, not just the " +
    "bundled presets. Returns path strings the browser can search and group client-side.",
  middleware: [requireAuth] as const,
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            entries: z.array(
              z.object({
                path: z.string(),
                collection: z.string(),
              }),
            ),
          }),
        },
      },
      description: "The list of voice catalog entries.",
    },
    ...errorResponses({ 401: "Not signed in", 403: "Only owner or admin may manage household voices", 503: "Voice catalog unavailable" }),
  },
});

voiceRoutes.openapi(voiceCatalogRoute, async (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return c.json({ error: "only an owner or admin can manage the household voice catalog" }, 403);
  try {
    const entries = await getVoiceCatalog();
    return c.json({ entries }, 200);
  } catch (err) {
    console.error("[voice] catalog load failed", err);
    return c.json({ error: "The voice catalog is unavailable. Try again later, or check Repairs." }, 503);
  }
});

const libraryVoiceSchema = z.object({
  id: z.string(), name: z.string(), detail: z.string(), gender: z.enum(["woman", "man", "neutral"]),
  language: z.literal("en"), languageName: z.literal("English"), country: z.string().nullable(), countryName: z.string().nullable(),
  quality: z.enum(["good", "great", "best"]), sizeMb: z.number().nullable(), attribution: z.string(), licence: z.literal("CC BY 4.0"), sampleUrl: z.string(),
});
const voiceLibrarySourceSchema = z.object({ id: z.string(), corpus: z.string(), licence: z.string(), attribution: z.string(), count: z.number().int() });
const voiceLibraryRoute = createRoute({
  method: "get", path: "/library", tags: ["Voice"], summary: "List browseable library voices",
  description: "Lists every voice source the hub has (the community VCTK collection and each installed voice package) as `entries`, one shared shape whatever the source (`VoiceLibraryEntry`, commons spec). Optional filters: q, gender, country, tone. `voices` is the older VCTK-only list, kept for existing callers; new code reads `entries`. A source that cannot list is skipped, so installed packages still list offline.",
  middleware: [requireAuth] as const,
  request: { query: z.object({ q: z.string().optional(), gender: z.string().optional(), country: z.string().optional(), tone: z.string().optional() }) },
  responses: {
    200: { content: { "application/json": { schema: z.object({ entries: z.array(VoiceLibraryEntry), sources: z.array(voiceLibrarySourceSchema), voices: z.array(libraryVoiceSchema), attribution: z.string() }) } }, description: "Library voices, their sources and attribution." },
    ...errorResponses({ 401: "Not signed in", 403: "Only owner or admin may manage household voices", 503: "No voice source is available" }),
  },
});
voiceRoutes.openapi(voiceLibraryRoute, async (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return c.json({ error: "only an owner or admin can manage the household voice catalog" }, 403);
  const filters = c.req.valid("query");
  try {
    const listing = await listVoiceLibrary();
    const entries = searchVoiceLibrary(listing.entries, filters);
    // The older shape, for callers written before the shared entry: the VCTK rows only.
    const voices: LibraryVoice[] = listing.entries.some((e) => e.source.id === "vctk") ? buildVoiceLibrary(await getVoiceCatalog()) : [];
    return c.json({ entries, sources: listing.sources, voices, attribution: VCTK_ATTRIBUTION }, 200);
  } catch (err) {
    console.error("[voice] library load failed", err);
    return c.json({ error: "The voice library is unavailable. Try again later, or check Repairs." }, 503);
  }
});

const voiceLibrarySampleRoute = createRoute({
  method: "get", path: "/library/sample", tags: ["Voice"], summary: "Play a library voice's clip",
  description: "Returns the clip of one library voice by its entry id (`path`): a packaged file for an installed voice package, or a VCTK sample fetched after the person asks to hear it.",
  middleware: [requireAuth] as const,
  request: { query: z.object({ path: z.string().min(1) }) },
  responses: {
    200: { content: { "audio/*": { schema: z.string().openapi({ format: "binary" }) } }, description: "The clip." },
    ...errorResponses({ 400: "Invalid sample path", 401: "Not signed in", 403: "Only owner or admin may manage household voices", 404: "Sample not in the library", 502: "Sample unavailable", 503: "Voice catalog unavailable" }),
  },
});
voiceRoutes.openapi(voiceLibrarySampleRoute, async (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return c.json({ error: "only an owner or admin can manage the household voice catalog" }, 403);
  try {
    const clip = await voiceLibraryClip(c.req.valid("query").path);
    return new Response(clip.bytes as Uint8Array<ArrayBuffer>, { status: 200, headers: { "content-type": clip.mediaType, "cache-control": "private, max-age=86400" } });
  } catch (err) {
    if (err instanceof VoiceSourceError) return c.text(err.message, err.status);
    console.error("[voice] sample failed", err);
    return c.text("That sample could not be loaded. Try again in a minute.", 502);
  }
});

// Sets the signed-in person's OWN tts.voice_id to a catalog pick -
// never another person's, `actor` comes from the session, not the
// request body. `path` is checked against the REAL, live-fetched
// catalog (not just a shape check) before it's ever written: this is
// the one place `tts.voice_id` can hold something outside its normal
// 26-name option list, so the validation that matters has to happen
// here, not in the generic PUT /api/settings route (which would reject
// it outright - see lib/settings.ts's setPersonTtsVoiceUnchecked() for
// why that's deliberate).
const catalogSelectRoute = createRoute({
  method: "post",
  path: "/catalog/select",
  tags: ["Voice"],
  summary: "Select a voice from the community catalog",
  description:
    "Sets the signed-in person's own tts.voice_id to a voice picked from the " +
    "community catalog. The path is validated against the live-fetched catalog " +
    "before it is written.",
  middleware: [requireAuth] as const,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ path: z.string().min(1) }),
        },
      },
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: ResolvedSettingSchema } },
      description: "The updated person record.",
    },
    ...errorResponses({ 400: "Invalid or unknown path, or unknown settings key", 401: "Not signed in", 403: "Not allowed", 503: "Voice catalog unavailable" }),
  },
});

voiceRoutes.openapi(catalogSelectRoute, async (c) => {
  const actor = c.get("person");
  if (!isOwnerOrAdmin(actor)) return c.json({ error: "only an owner or admin can manage the household voice catalog" }, 403);
  const body = c.req.valid("json");
  const path = body.path;
  // VOICES-10: a voice from any source but VCTK (an installed voice package) is picked through the voice source seam: the packaged clip becomes the
  // same home voice record a recording does (`saveClonedVoice`), once; picking it again reuses that record.
  if (!path.startsWith("vctk/")) {
    let found;
    try { found = await findVoiceEntry(path); } catch { found = null; }
    if (!found) return c.json({ error: `not a real voice library entry: ${path}` }, 400);
    let chosen = found.render.voice_id ?? "";
    if (found.render.kind === "clip") {
      const existing = listClonedVoices().find((voice) => voice.label === found.name);
      if (existing) chosen = existing.id;
      else {
        let clip;
        try { clip = await voiceLibraryClip(path); }
        catch (err) { return c.json({ error: err instanceof VoiceSourceError ? err.message : "That voice's clip could not be read. Try again." }, 400); }
        const saved = saveClonedVoice(actor, found.name, clip.bytes, clip.mediaType);
        if (!saved.ok) return saved.status === 400 ? c.json({ error: saved.error }, 400) : c.json({ error: saved.error }, 403);
        chosen = saved.value.id;
      }
    }
    if (!chosen) return c.json({ error: "That voice has nothing to play with. Pick another." }, 400);
    const picked = setPersonTtsVoiceUnchecked(actor, chosen);
    if (!picked.ok) return picked.status === 400 ? c.json({ error: picked.error }, 400) : c.json({ error: picked.error }, 403);
    return c.json(picked.value, 200);
  }
  let entries;
  try {
    entries = await getVoiceCatalog();
  } catch (err) {
    console.error("[voice] catalog selection failed", err);
    return c.json({ error: "The voice catalog is unavailable. Try again later, or check Repairs." }, 503);
  }
  if (!isVoiceCatalogPath(entries, path)) {
    return c.json({ error: `not a real voice catalog entry: ${path}` }, 400);
  }
  // WHISPER-01 (owner rule, 2026-11-13): the live engine (Chatterbox Turbo) cannot use an hf:// voice, so a library voice would speak in
  // its default voice. A library voice is therefore saved as a home voice from its 13-second sample; that makes it sound like the voice it
  // names and gives it a whisper sample behind the scenes (lib/whisperSample.ts), which is removed with the voice.
  let chosen = `hf://kyutai/tts-voices/${path}`;
  if (LIBRARY_SAMPLE_PATH.test(path)) {
    const library = buildVoiceLibrary(entries).find((voice) => voice.id === path);
    const label = library?.name ?? "Library voice";
    const existing = listClonedVoices().find((voice) => voice.label === label);
    if (existing) chosen = existing.id;
    else {
      try {
        const response = await fetchVoiceSample(voiceSampleUrl(path));
        const saved = saveClonedVoice(actor, label, new Uint8Array(await response.clone().arrayBuffer()), "audio/wav");
        if (saved.ok) chosen = saved.value.id;
      } catch (err) {
        console.error("[voice] library voice sample could not be saved as a home voice", err);
      }
    }
  }
  const result = setPersonTtsVoiceUnchecked(actor, chosen);
  if (!result.ok) {
    return result.status === 400 ? c.json({ error: result.error }, 400) : c.json({ error: result.error }, 403);
  }
  return c.json(result.value, 200);
});

// The Stack owns the speech engine and its token.
const hfTokenRoute = createRoute({
  method: "post",
  path: "/hf-token",
  tags: ["Voice"],
  summary: "Save a Hugging Face API token",
  description:
    "Saves the household's voice.hf_token and restarts the TTS backend so the " +
    "new token takes effect on the next TTS call.",
  middleware: [requireAuth] as const,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ token: z.string().min(1) }),
        },
      },
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: ResolvedSettingSchema } },
      description: "The updated setting record.",
    },
    ...errorResponses({ 400: "Token is required", 401: "Not signed in", 403: "Not allowed", 503: "The Stack is required or did not answer" }),
  },
});

voiceRoutes.openapi(hfTokenRoute, async (c) => {
  const actor = c.get("person");
  const body = c.req.valid("json");
  const token = body.token.trim();
  if (!token) {
    return c.json({ error: "token is required" }, 400);
  }

  // The Stack owns the speech engine and its token. Check authority before
  // probing the remote link so an unreachable engine reveals no state.
  if (!isOwnerOrAdmin(actor)) return c.json({ error: "only owner or admin may change household settings" }, 403);
  try {
    if (getStackUrl()) {
      await getStackClient().applySettings({ "stack.engines.tts.hf_token": token });
      return c.json(resolveForResponse(getRegistryKey("voice.hf_token")!, token, "user"), 200);
    }
    if (!isStackConfigured()) return c.json({ error: "the MaiPai Stack is required for text to speech" }, 503);
    await getStackClient().applySettings({ "stack.engines.tts.hf_token": token });
    return c.json(resolveForResponse(getRegistryKey("voice.hf_token")!, token, "user"), 200);
  } catch (err) {
    const failure = stackFailureResult(err, "tts");
    return c.json({ error: failure.error, next: "Check the engine computer in Repairs, then save the token again." }, failure.status);
  }
});

const hfTokenRemoveRoute = createRoute({
  method: "post",
  path: "/hf-token/remove",
  tags: ["Voice"],
  summary: "Remove the Hugging Face API token",
  description: "Removes the Stack's text to speech Hugging Face token.",
  middleware: [requireAuth] as const,
  responses: {
    200: {
      content: { "application/json": { schema: ResolvedSettingSchema } },
      description: "The updated setting record.",
    },
    ...errorResponses({ 400: "Unknown settings key", 401: "Not signed in", 403: "Not allowed", 503: "The Stack is required or did not answer" }),
  },
});

voiceRoutes.openapi(hfTokenRemoveRoute, async (c) => {
  const actor = c.get("person");
  if (!isOwnerOrAdmin(actor)) return c.json({ error: "only owner or admin may change household settings" }, 403);
  try {
    if (getStackUrl()) {
      await getStackClient().applySettings({ "stack.engines.tts.hf_token": "" });
      return c.json(resolveForResponse(getRegistryKey("voice.hf_token")!, "", "default"), 200);
    }
    return c.json({ error: "the MaiPai Stack is required for text to speech" }, 503);
  } catch (err) {
    const failure = stackFailureResult(err, "tts");
    return c.json({ error: failure.error, next: "Check the engine computer in Repairs, then save the token again." }, failure.status);
  }
});

// Voice cloning (2026-09-04, the follow-up to voice.hf_token): a real
// audio sample household members can select. Listing stays household-wide;
// the signed-in person's selected voice setting remains personal.
const clonedListRoute = createRoute({
  method: "get",
  path: "/cloned",
  tags: ["Voice"],
  summary: "List cloned voices",
  description:
    "The household's cloned voices, each with its label, file size, " +
    "MIME type, and creation timestamp.",
  middleware: [requireAuth] as const,
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            voices: z.array(
              z.object({
                id: z.string(),
                label: z.string(),
                creatorId: z.string(),
                creatorName: z.string(),
                bytes: z.number().int().nonnegative(),
                createdAt: z.string(),
                temperature: z.number().optional(),
                pitchSemitones: z.number().optional(),
                hasConversion: z.boolean().optional(),
              }),
            ),
          }),
        },
      },
      description: "The list of cloned voices.",
    },
    ...errorResponses({ 401: "Not signed in" }),
  },
});

voiceRoutes.openapi(clonedListRoute, async (c) => {
  return c.json({ voices: listClonedVoices() }, 200);
});

const CONVERSION_MODEL_MAX = 200 * 1024 * 1024;
const CONVERSION_INDEX_MAX = 500 * 1024 * 1024;
voiceRoutes.post("/cloned/:id/conversion", requireAuth, bodyLimit({ maxSize: CONVERSION_MODEL_MAX + CONVERSION_INDEX_MAX + 64 * 1024 }), async (c) => {
  if (!mayUseClipVoices(c.get("person"))) return c.json({ error: "A guest cannot change a voice. Ask the person who manages Home to add you as a member first." }, 403);
  const body = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
  const model = body.model;
  const index = body.index;
  if (!(model instanceof File)) return c.json({ error: "Choose a .pth model file." }, 400);
  if (!model.name.toLowerCase().endsWith(".pth")) return c.json({ error: "Choose a .pth model file." }, 400);
  if (model.size > CONVERSION_MODEL_MAX) return c.json({ error: "The model file must be 200 MB or smaller." }, 400);
  if (index !== undefined && !(index instanceof File)) return c.json({ error: "Choose an .index file for the optional index." }, 400);
  if (index instanceof File && !index.name.toLowerCase().endsWith(".index")) return c.json({ error: "Choose an .index file, or leave the optional index empty." }, 400);
  if (index instanceof File && index.size > CONVERSION_INDEX_MAX) return c.json({ error: "The index file must be 500 MB or smaller." }, 400);
  const result = saveVoiceConversion(c.get("person"), c.req.param("id"), new Uint8Array(await model.arrayBuffer()), index instanceof File ? new Uint8Array(await index.arrayBuffer()) : undefined);
  if (!result.ok) return c.json({ error: result.error }, result.status);
  dropHouseholdPreview(c.req.param("id"));
  return c.json({ success: true }, 200);
});
voiceRoutes.post("/cloned/:id/conversion/delete", requireAuth, async (c) => {
  const result = deleteVoiceConversion(c.get("person"), c.req.param("id"));
  if (!result.ok) return c.json({ error: result.error }, result.status);
  dropHouseholdPreview(c.req.param("id"));
  return c.json({ success: true }, 200);
});
voiceRoutes.get("/cloned/:id/conversion/:kind", async (c) => {
  const id = c.req.param("id"), kind = c.req.param("kind");
  if (kind !== "model" && kind !== "index") return c.json({ error: "not found" }, 404);
  if (!isConversionTokenValid(id, kind, c.req.query("t"))) return c.json({ error: "This voice link has expired. Open the voice again to refresh it." }, 403);
  const path = getVoiceConversionFile(id, kind);
  return path ? new Response(Bun.file(path), { status: 200, headers: { "content-type": "application/octet-stream" } }) : c.json({ error: "not found" }, 404);
});

// MAKE-VOICE-01: make a converted voice from recordings. The Stack cleans the clips and trains the converter; Home passes the
// request through, then saves the finished converter as a household voice (the same files the attach route above stores).
const MAKE_CLIPS_MAX = 40, MAKE_CLIP_BYTES = 60 * 1024 * 1024;
const makeGuard = (c: Context<AppEnv>) => mayUseClipVoices(c.get("person")) ? null : c.json({ error: "A guest cannot make a voice. Ask the person who manages Home to add you as a member first." }, 403);
const makeReply = (c: Context<AppEnv>, result: Awaited<ReturnType<typeof stackMake>>) => {
  if (!result.ok) return c.json({ error: result.error }, result.status);
  const { status, json } = result.value;
  return c.json(json ?? { error: "The Stack answered in a way Home cannot read. Try again." }, (status >= 200 && status < 600 ? status : 502) as 200);
};
voiceRoutes.post("/make/prepare", requireAuth, bodyLimit({ maxSize: MAKE_CLIPS_MAX * MAKE_CLIP_BYTES + 64 * 1024 }), async (c) => {
  const guard = makeGuard(c); if (guard) return guard;
  const body = await c.req.parseBody({ all: true }).catch(() => ({} as Record<string, unknown>));
  const files = ([] as unknown[]).concat(body.file ?? []).filter((entry): entry is File => entry instanceof File);
  if (!files.length) return c.json({ error: "Choose at least one recording." }, 400);
  if (files.length > MAKE_CLIPS_MAX || files.some((file) => file.size > MAKE_CLIP_BYTES)) return c.json({ error: `Choose at most ${MAKE_CLIPS_MAX} recordings of 60 MB or less.` }, 400);
  const form = new FormData();
  for (const file of files) form.append("file", file, file.name);
  form.append("isolate", body.isolate_voice === "1" ? "true" : "false");
  return makeReply(c, await stackMake("POST", "/v1/voice/prepare", form, 30 * 60_000));
});
voiceRoutes.delete("/make/prepare/:id", requireAuth, async (c) => { const guard = makeGuard(c); return guard ?? makeReply(c, await stackMake("DELETE", `/v1/voice/prepare/${encodeURIComponent(c.req.param("id"))}`)); });
voiceRoutes.post("/make/train", requireAuth, async (c) => {
  const guard = makeGuard(c); if (guard) return guard;
  const body = await c.req.json().catch(() => null) as { dataset?: unknown } | null;
  if (typeof body?.dataset !== "string") return c.json({ error: "dataset is required" }, 400);
  return makeReply(c, await stackMake("POST", "/v1/voice/train", { dataset: body.dataset }));
});
voiceRoutes.get("/make/train/:job", requireAuth, async (c) => { const guard = makeGuard(c); return guard ?? makeReply(c, await stackMake("GET", `/v1/voice/train/${encodeURIComponent(c.req.param("job"))}`)); });
voiceRoutes.delete("/make/train/:job", requireAuth, async (c) => { const guard = makeGuard(c); return guard ?? makeReply(c, await stackMake("DELETE", `/v1/voice/train/${encodeURIComponent(c.req.param("job"))}`)); });
voiceRoutes.post("/make/finish", requireAuth, async (c) => {
  const body = await c.req.json().catch(() => null) as { job?: unknown; dataset?: unknown; label?: unknown } | null;
  if (typeof body?.job !== "string" || typeof body.dataset !== "string" || typeof body.label !== "string") return c.json({ error: "job, dataset and label are required" }, 400);
  const result = await finishConvertedVoice(c.get("person"), { job: body.job, dataset: body.dataset, label: body.label });
  return result.ok ? c.json(result.value, 201) : c.json({ error: result.error }, result.status);
});

// bodyLimit rejects an oversized request as its bytes arrive (checking
// Content-Length up front when present, otherwise counting a streamed
// body chunk by chunk) rather than after: a code review (2026-09-04)
// found the route buffered the WHOLE upload into memory via parseBody()
// and file.arrayBuffer() before saveClonedVoice()'s own 20MB check ever
// ran, so that check only ever bounded disk usage, not the memory a
// hostile or mistaken multi-gigabyte upload could consume first - and
// this route has no role gate, so any signed-in household member
// (including a child) could trigger it. A margin over the real cap
// (multipart boundaries and the label field add a little overhead) so a
// legitimate MAX_CLONED_VOICE_BYTES file is never rejected here only to
// pass saveClonedVoice()'s own check moments later.
const clonedUploadRoute = createRoute({
  method: "post",
  path: "/cloned",
  tags: ["Voice"],
  summary: "Upload a cloned voice",
  description:
    "Uploads a real audio sample as a new cloned voice. Accepts a multipart " +
    "form with a file field (the audio) and a label field (a display name). " +
    "The upload is bounded by bodyLimit to prevent multi-gigabyte memory use.",
  middleware: [requireAuth, bodyLimit({ maxSize: MAX_CLONED_VOICE_BYTES * 5 + 64 * 1024 })] as const,
  request: {
    body: {
      content: {
        "multipart/form-data": {
          schema: z.unknown(),
        },
      },
    },
  },
  responses: {
    201: {
      content: {
        "application/json": {
          schema: z.object({
            id: z.string(),
            label: z.string(),
            creatorId: z.string(),
            creatorName: z.string(),
            bytes: z.number().int().nonnegative(),
            createdAt: z.string(),
            temperature: z.number().optional(),
            pitchSemitones: z.number().optional(),
            kind: z.literal("inspired").optional(),
            inspiredLevel: z.enum(["much_lower", "lower", "different", "very_different"]).optional(),
            inspiredBaseId: z.string().optional(),
            samples: z.array(z.object({ name: z.string(), score: z.number(), reason: z.string() })).optional(),
          }),
        },
      },
      description: "The newly saved cloned voice record.",
    },
    ...errorResponses({ 400: "Missing file or label", 401: "Not signed in", 403: "Not allowed", 404: "Unknown voice" }),
  },
});

voiceRoutes.openapi(clonedUploadRoute, async (c) => {
  const actor = c.get("person");
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const file = body.file;
  const label = body.label;
  if (!(file instanceof File)) return c.json({ error: "an audio file is required" }, 400);
  if (typeof label !== "string") return c.json({ error: "label is required" }, 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const options = { temperature: optionalNumber(body.temperature), pitchSemitones: optionalNumber(body.pitch_semitones) };
  // V5 "Inspired voice": an inspired_level field (much_lower, lower, different or very_different) makes a new voice based on the clip instead of a copy.
  const inspiredLevel = typeof body.inspired_level === "string" && body.inspired_level ? body.inspired_level : null;
  if (inspiredLevel && (options.temperature !== null || options.pitchSemitones !== null)) return c.json({ error: "An Inspired voice has no liveliness or pitch setting. Make it without them." }, 400);
  const cleanOptions = { noise: body.reduce_noise === "1", echo: body.reduce_echo === "1", isolate: body.isolate_voice === "1" };
  // VOICE-SAMPLES-01: up to three recordings (file, file2, file3) are cleaned and joined into one reference clip.
  let saveBytes: Uint8Array<ArrayBuffer> = bytes, saveType = file.type;
  let voiceNotice: string | undefined;
  let sampleReport: { name: string; score: number; reason: string }[] | undefined;
  if (!inspiredLevel) {
    const extra = [body.file2, body.file3].filter((item): item is File => item instanceof File);
    const all = [file, ...extra];
    const extensionOf = (item: File) => (/\.([a-z0-9]+)$/i.exec(item.name)?.[1] ?? (item.type.includes("mpeg") ? "mp3" : item.type.includes("flac") ? "flac" : "wav")).toLowerCase();
    // VOICE-SAMPLE-RANK-01: with more than one recording, each is scored before joining so the best one leads and the
    // answer can say what to fix about the rest. A recording that cannot be read ranks last instead of breaking the upload.
    const uploads = await Promise.all(all.map(async (item) => ({ item, bytes: new Uint8Array(await item.arrayBuffer()), extension: extensionOf(item) })));
    // COMP-11: one long recording with a chosen span (span_start and span_end, in seconds): only that stretch is used.
    const spanStart = optionalNumber(body.span_start), spanEnd = optionalNumber(body.span_end);
    if (all.length === 1 && spanStart !== null && spanEnd !== null) {
      const cut = await cutVoiceSpan(uploads[0]!.bytes, uploads[0]!.extension, spanStart, spanEnd);
      if (!cut) return c.json({ error: "That stretch of the recording is empty or cannot be read. Choose a start and end inside the recording." }, 400);
      uploads[0] = { ...uploads[0]!, bytes: cut as Uint8Array<ArrayBuffer>, extension: "wav" };
    }
    let ordered = uploads;
    if (all.length > 1) {
      const measured = await Promise.all(uploads.map(async (upload) => ({ upload, clip: await readClipPcm(upload.bytes, upload.extension) })));
      const readable = measured.filter((row) => row.clip !== null);
      const ranked = rankVoiceSamples(readable.map((row) => ({ id: row.upload.item.name, samples: row.clip!.samples, rate: row.clip!.sampleRate })));
      const rows = [
        ...ranked.map((row) => ({ upload: readable.find((candidate) => candidate.upload.item.name === row.id)!.upload, score: row.score, reason: row.reason })),
        ...measured.filter((row) => row.clip === null).map((row) => ({ upload: row.upload, score: 0, reason: "Could not be read." })),
      ];
      sampleReport = rows.map((row) => ({ name: row.upload.item.name, score: row.score, reason: row.reason }));
      ordered = rows.map((row) => row.upload);
    }
    const joined = await joinReferenceClips(ordered, cleanOptions);
    if (joined.ok) { saveBytes = joined.wav as Uint8Array<ArrayBuffer>; saveType = "audio/wav"; voiceNotice = joined.notice; }
    else if (extra.length > 0) return c.json({ error: joined.error }, 400);
  }
  // VOICE-STYLES-01: an optional whisper and an optional angry recording, checked before anything is saved.
  const styleClips: { style: "whisper" | "anger"; wav: Uint8Array }[] = [];
  if (!inspiredLevel) {
    for (const [field, style] of [["whisper_file", "whisper"], ["anger_file", "anger"]] as const) {
      const item = body[field];
      if (!(item instanceof File)) continue;
      const ext = (/\.([a-z0-9]+)$/i.exec(item.name)?.[1] ?? "wav").toLowerCase();
      const prepared = await prepareStyleClip(new Uint8Array(await item.arrayBuffer()), ext, style, cleanOptions);
      if (!prepared.ok) return c.json({ error: prepared.error }, 400);
      styleClips.push({ style, wav: prepared.wav });
    }
  }
  const result = inspiredLevel ? await saveInspiredVoice(actor, label, bytes, file.type, inspiredLevel, typeof body.base_voice_id === "string" && body.base_voice_id ? body.base_voice_id : null) : saveClonedVoice(actor, label, saveBytes, saveType, options);
  if (!result.ok) {
    if (result.status === 404) return c.json({ error: result.error }, 404);
    return result.status === 400 ? c.json({ error: result.error }, 400) : c.json({ error: result.error }, 403);
  }
  for (const item of styleClips) saveStyleSample(result.value.id, item.style, item.wav);
  // COMP-11: words the person checked or fixed are the reference transcript; the automatic one only fills an empty field.
  if (!inspiredLevel && typeof body.transcript === "string") setClonedVoiceTranscript(result.value.id, body.transcript);
  // The engine measures the clip and refuses one outside 6 to 30 seconds; such a voice is not kept.
  const check = await renderHouseholdVoice(result.value.id, c.req.raw.signal);
  if (!check.ok) {
    deleteClonedVoice(actor, result.value.id);
    return c.json({ error: check.error }, 400);
  }
  if (check.audio && check.audio.byteLength > 44) cacheHouseholdPreview(result.value.id, check.audio);
  if (voiceNotice) c.header("x-voice-notice", voiceNotice);
  return c.json(sampleReport ? { ...result.value, samples: sampleReport } : result.value, 201);
});

// COMP-11: the person gives several recordings (or one long one) and sees them ranked, with the best stretch chosen, before a voice is made.
// Everything is measured on this machine; nothing is saved and nothing is sent anywhere.
const SAMPLE_BODY_MAX = MAX_CLONED_VOICE_BYTES * 5 + 64 * 1024;
const sampleExtension = (item: File) => (/\.([a-z0-9]+)$/i.exec(item.name)?.[1] ?? (item.type.includes("mpeg") ? "mp3" : item.type.includes("flac") ? "flac" : "wav")).toLowerCase();
voiceRoutes.post("/cloned/rank", requireAuth, bodyLimit({ maxSize: SAMPLE_BODY_MAX }), async (c) => {
  const guard = makeGuard(c);
  if (guard) return guard;
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const files = [body.file, body.file2, body.file3].filter((item): item is File => item instanceof File);
  if (files.length === 0) return c.json({ error: "Add at least one recording." }, 400);
  const report = await analyseVoiceSamples(await Promise.all(files.map(async (item) => ({ name: item.name, bytes: new Uint8Array(await item.arrayBuffer()), extension: sampleExtension(item) }))));
  return c.json(report);
});

// The first draft of the words in the chosen stretch, from the speech engine already installed. The person fixes it before it is used.
voiceRoutes.post("/cloned/span-text", requireAuth, bodyLimit({ maxSize: MAX_CLONED_VOICE_BYTES + 64 * 1024 }), async (c) => {
  const guard = makeGuard(c);
  if (guard) return guard;
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const file = body.file;
  const start = optionalNumber(body.start), end = optionalNumber(body.end);
  if (!(file instanceof File) || start === null || end === null) return c.json({ error: "file, start and end are required" }, 400);
  const cut = await cutVoiceSpan(new Uint8Array(await file.arrayBuffer()), sampleExtension(file), start, end);
  if (!cut) return c.json({ error: "That stretch of the recording is empty or cannot be read. Choose a start and end inside the recording." }, 400);
  return c.json({ text: await transcribeSpanDraft(cut, "audio/wav") });
});

// VOICE-INSPIRED-02: a short shifted sample of an upload, so the person hears a level before keeping it. Saves nothing.
const clonedPreviewRoute = createRoute({
  method: "post",
  path: "/cloned/preview",
  tags: ["Voice"],
  summary: "Preview an Inspired voice level",
  description: "Takes the same multipart form as creating a voice (file, inspired_level, optional base_voice_id) and returns about four seconds of the shifted clip as WAV audio. Nothing is saved.",
  middleware: [requireAuth, bodyLimit({ maxSize: MAX_CLONED_VOICE_BYTES + 64 * 1024 })] as const,
  request: { body: { content: { "multipart/form-data": { schema: z.unknown() } } } },
  responses: {
    200: { content: { "audio/wav": { schema: z.unknown() } }, description: "A short WAV sample." },
    ...errorResponses({ 400: "Missing file or level", 401: "Not signed in", 403: "Not allowed", 404: "Unknown voice to blend with" }),
  },
});

voiceRoutes.openapi(clonedPreviewRoute, async (c) => {
  const actor = c.get("person");
  if (!mayUseClipVoices(actor)) return c.json({ error: "A guest cannot make a voice. Ask the person who manages Home to add you as a member first." }, 403);
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const file = body.file;
  if (!(file instanceof File)) return c.json({ error: "an audio file is required" }, 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await previewInspiredVoice(actor, bytes, file.type, body.inspired_level, typeof body.base_voice_id === "string" && body.base_voice_id ? body.base_voice_id : null);
  if (!result.ok) return result.status === 404 ? c.json({ error: result.error }, 404) : result.status === 400 ? c.json({ error: result.error }, 400) : c.json({ error: result.error }, 403);
  return new Response(Buffer.from(result.value), { status: 200, headers: { "content-type": "audio/wav", "cache-control": "no-store" } }) as never;
});

// Sets the signed-in person's OWN tts.voice_id, the same
// setPersonTtsVoiceUnchecked() escape hatch the catalog's own select
// route uses - `clonedVoiceExists()` is this route's equivalent of that
// route's live-catalog check, proving the id is real before it's ever
// written into a person's setting.
const clonedSelectRoute = createRoute({
  method: "post",
  path: "/cloned/:id/select",
  tags: ["Voice"],
  summary: "Select a cloned voice as the person's TTS voice",
  description:
    "Sets the signed-in person's own tts.voice_id to the given cloned voice.",
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      content: { "application/json": { schema: ResolvedSettingSchema } },
      description: "The updated person record.",
    },
    ...errorResponses({ 400: "Unknown settings key", 401: "Not signed in", 403: "Not allowed", 404: "Cloned voice not found" }),
  },
});

voiceRoutes.openapi(clonedSelectRoute, async (c) => {
  const actor = c.get("person");
  const id = c.req.valid("param").id;
  if (!clonedVoiceExists(id)) return c.json({ error: `cloned voice not found: ${id}` }, 404);
  if (!mayUseClipVoices(actor)) return c.json({ error: "This voice is not available for your account. Ask the person who manages Home to choose a voice." }, 403);
  const result = setPersonTtsVoiceUnchecked(actor, id);
  if (!result.ok) {
    return result.status === 400 ? c.json({ error: result.error }, 400) : c.json({ error: result.error }, 403);
  }
  return c.json(result.value, 200);
});

// POST, not DELETE: no route anywhere in this app uses the DELETE verb
// (settings' own reset and memory's own archive are both POST too) -
// matching that rather than introducing the one exception.
const clonedDeleteRoute = createRoute({
  method: "post",
  path: "/cloned/:id/delete",
  tags: ["Voice"],
  summary: "Delete a cloned voice",
  description:
    "Deletes a cloned voice uploaded by the signed-in person, or any household voice for an owner/admin.",
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({ success: z.literal(true) }),
        },
      },
      description: "Confirmation of deletion.",
    },
    ...errorResponses({ 401: "Not signed in", 403: "Only the creator or an owner/admin can delete", 404: "Cloned voice not found" }),
  },
});

voiceRoutes.openapi(clonedDeleteRoute, async (c) => {
  const actor = c.get("person");
  const id = c.req.valid("param").id;
  const result = deleteClonedVoice(actor, id);
  if (!result.ok) {
    if (result.status === 404) return c.json({ error: result.error }, 404);
    return c.json({ error: result.error }, 403);
  }
  dropHouseholdPreview(id);
  return c.json({ success: true } as { success: true }, 200);
});

const ClonedVoiceSchema = z.object({
  id: z.string(), label: z.string(), creatorId: z.string(), creatorName: z.string(), bytes: z.number().int().nonnegative(), createdAt: z.string(),
  temperature: z.number().optional(), pitchSemitones: z.number().optional(),
});

const clonedUpdateRoute = createRoute({
  method: "post",
  path: "/cloned/:id/update",
  tags: ["Voice"],
  summary: "Edit a cloned voice in place",
  description: "Multipart form, every field optional: file, file2, file3 (new normal recordings, joined), whisper_file, anger_file, reduce_noise and reduce_echo (\"1\"; with no new file they clean the existing recording), temperature and pitch_semitones. The voice keeps its id, so anyone and any robot using it keeps it.",
  middleware: [requireAuth, bodyLimit({ maxSize: MAX_CLONED_VOICE_BYTES * 5 + 64 * 1024 })] as const,
  request: { params: z.object({ id: z.string() }), body: { content: { "multipart/form-data": { schema: z.unknown() } } } },
  responses: {
    200: { content: { "application/json": { schema: ClonedVoiceSchema } }, description: "The edited voice." },
    ...errorResponses({ 400: "A recording or setting was refused", 401: "Not signed in", 403: "Only the creator or an owner/admin can edit", 404: "Cloned voice not found" }),
  },
});

voiceRoutes.openapi(clonedUpdateRoute, async (c) => {
  const actor = c.get("person");
  const id = c.req.valid("param").id;
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const cleanOptions = { noise: body.reduce_noise === "1", echo: body.reduce_echo === "1", isolate: body.isolate_voice === "1" };
  const extensionOf = (item: File) => (/\.([a-z0-9]+)$/i.exec(item.name)?.[1] ?? "wav").toLowerCase();
  const files = [body.file, body.file2, body.file3].filter((item): item is File => item instanceof File);
  let clip: Uint8Array | undefined; let voiceNotice: string | undefined;
  if (files.length > 0) {
    const joined = await joinReferenceClips(await Promise.all(files.map(async (item) => ({ bytes: new Uint8Array(await item.arrayBuffer()), extension: extensionOf(item) }))), cleanOptions);
    if (!joined.ok) return c.json({ error: joined.error }, 400);
    clip = joined.wav; voiceNotice = joined.notice;
  } else if (cleanOptions.noise || cleanOptions.echo || cleanOptions.isolate) {
    const existing = readClonedVoiceClip(id);
    if (!existing) return c.json({ error: "cloned voice not found" }, 404);
    const ext = existing.mimeType.includes("mpeg") ? "mp3" : existing.mimeType.includes("flac") ? "flac" : "wav";
    const joined = await joinReferenceClips([{ bytes: existing.bytes, extension: ext }], cleanOptions);
    if (!joined.ok) return c.json({ error: joined.error }, 400);
    clip = joined.wav; voiceNotice = joined.notice;
  }
  const styleClips: { style: "whisper" | "anger"; wav: Uint8Array }[] = [];
  for (const [field, style] of [["whisper_file", "whisper"], ["anger_file", "anger"]] as const) {
    const item = body[field];
    if (!(item instanceof File)) continue;
    const prepared = await prepareStyleClip(new Uint8Array(await item.arrayBuffer()), extensionOf(item), style, cleanOptions);
    if (!prepared.ok) return c.json({ error: prepared.error }, 400);
    styleClips.push({ style, wav: prepared.wav });
  }
  const result = updateClonedVoice(actor, id, { ...(clip ? { clip } : {}), ...(typeof body.temperature === "string" && body.temperature !== "" ? { temperature: Number(body.temperature) } : {}), ...(typeof body.pitch_semitones === "string" && body.pitch_semitones !== "" ? { pitchSemitones: Number(body.pitch_semitones) } : {}) });
  if (!result.ok) return result.status === 404 ? c.json({ error: result.error }, 404) : result.status === 403 ? c.json({ error: result.error }, 403) : c.json({ error: result.error }, 400);
  if (clip) {
    const check = await renderHouseholdVoice(id, c.req.raw.signal);
    if (!check.ok) { result.value.undo(); dropHouseholdPreview(id); return c.json({ error: check.error }, 400); }
    if (check.audio && check.audio.byteLength > 44) cacheHouseholdPreview(id, check.audio);
  } else dropHouseholdPreview(id);
  for (const item of styleClips) saveStyleSample(id, item.style, item.wav);
  if (voiceNotice) c.header("x-voice-notice", voiceNotice);
  return c.json(result.value.info, 200);
});


const clonedRenameRoute = createRoute({
  method: "post",
  path: "/cloned/:id/rename",
  tags: ["Voice"],
  summary: "Rename a cloned voice",
  description: "Changes the name of a voice made at home. Owner or admin only. The voice's id and recording do not change.",
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ id: z.string() }),
    body: { content: { "application/json": { schema: z.object({ label: z.string() }) } }, required: true },
  },
  responses: {
    200: { content: { "application/json": { schema: ClonedVoiceSchema } }, description: "The renamed voice." },
    ...errorResponses({ 400: "Empty or too long name", 401: "Not signed in", 403: "Only an owner or an admin can rename", 404: "Cloned voice not found" }),
  },
});

voiceRoutes.openapi(clonedRenameRoute, async (c) => {
  const result = renameClonedVoice(c.get("person"), c.req.valid("param").id, c.req.valid("json").label);
  if (result.ok) return c.json(result.value, 200);
  if (result.status === 404) return c.json({ error: result.error }, 404);
  if (result.status === 400) return c.json({ error: result.error }, 400);
  return c.json({ error: result.error }, 403);
});

// Deliberately NOT behind requireAuth: the Stack fetches `voice_url` by plain HTTP
// GET (spec/voice/ts/client.ts) - it has no session cookie to send and
// never will. Safe because `id` is an unguessable 83-bit token
// (lib/id.ts's newClonedVoiceId()) checked against the real table, the
// same "unguessable, not merely hidden" posture session tokens use for
// the identical problem (an unauthenticated bearer of a capability).
const clonedFileRoute = createRoute({
  method: "get",
  path: "/cloned/:id/file",
  tags: ["Voice"],
  summary: "Download a cloned voice file",
  description:
    "Serves the raw audio file of a cloned voice. Deliberately NOT behind " +
    "requireAuth: the Stack fetches voice_url by plain " +
    "HTTP GET with no session cookie. Safe because the id is an unguessable " +
    "83-bit token.",
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      content: { "audio/wav": { schema: z.string().openapi({ format: "binary" }) } },
      description: "The raw cloned voice audio file.",
    },
    ...errorResponses({ 404: "Cloned voice not found" }),
  },
});

voiceRoutes.openapi(clonedFileRoute, async (c) => {
  const id = c.req.valid("param").id;
  if (!isClonedVoiceTokenValid(id, c.req.query("t"))) return c.json({ error: "This voice link has expired. Open the voice again to refresh it." }, 403);
  // WHISPER-01: the engine's built-in voice has no row; only its whisper sample is served, under the id "default".
  if (id === "default" && c.req.query("w") === "1") {
    const whisper = whisperSamplePath("default");
    return existsSync(whisper) ? new Response(Bun.file(whisper), { status: 200, headers: { "content-type": "audio/wav" } }) : c.json({ error: "not found" }, 404);
  }
  if (!clonedVoiceExists(id)) return c.json({ error: "not found" }, 404);
  const file = getClonedVoiceFile(id);
  if (!file) return c.json({ error: "not found" }, 404);
  // WHISPER-01: `w=1` asks for the voice's whisper sample instead of its clip.
  if (c.req.query("w") === "1") {
    const whisper = whisperSamplePath(id);
    if (!existsSync(whisper)) return c.json({ error: "not found" }, 404);
    return new Response(Bun.file(whisper), { status: 200, headers: { "content-type": "audio/wav" } });
  }
  return new Response(Bun.file(file.path), { status: 200, headers: { "content-type": file.mimeType } });
});
