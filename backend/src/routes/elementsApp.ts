// ELEMENTS-HOME-03: the Elements app's one action, `POST /api/plugins/elements/actions/make` ("Make an element, from words").
import { apiRouter } from "@/lib/openapi";
import { jsonBody } from "@/lib/validation";
import { appRouteAllowed } from "@/lib/apps";
import { requireAuth } from "@/middleware/auth";
import { gateMediaApp } from "@/middleware/mediaAppGate";
import { getPictureJob } from "@/lib/pictures/jobs";
import { makeElementFromWords } from "@/lib/elementsMake";
import { canEditElement, entryFor } from "@/lib/elementsDetail";
import { captureLook } from "@/lib/castLook";
import { deleteMediaSubject, setSubjectVoice, updateMediaSubject } from "@/lib/mediaSubjects";
import { elementVoices } from "@/lib/elementsDetail";
import { runSheetJob } from "@/lib/elementSheets";
import { pickSheetTake } from "@/lib/characterSheet";

export const elementsAppRoutes = apiRouter();
gateMediaApp(elementsAppRoutes, "elements", ["/actions/make", "/actions/capture-look", "/actions/delete", "/actions/voice", "/actions/rename", "/actions/sheet", "/actions/pick-sheet"]);
elementsAppRoutes.post("/actions/make", requireAuth, async (c, next) => {
  const person = c.get("person");
  if (!appRouteAllowed(person, "elements", "actions", "make")) return next();
  const made = await makeElementFromWords(person, await jsonBody(c));
  return made.ok
    ? c.json({ ok: true as const, id: made.ids[0], ids: made.ids, state: getPictureJob(person, made.ids[0]!)?.state ?? "queued", notice: made.notice }, 200)
    : c.json({ error: made.error, code: made.code }, made.status as never);
});

// ELEMENTS-HOME-02: the detail page's two actions. "Capture the look" is the app's own plugin call to the existing look capture (`captureLook`, the one sheet builder);
// Delete is for the owner's own saved elements only (a companion or household member is one personality record).
elementsAppRoutes.post("/actions/capture-look", requireAuth, async (c, next) => {
  const person = c.get("person");
  if (!appRouteAllowed(person, "elements", "actions", "capture-look")) return next();
  const body = await jsonBody(c);
  const entry = typeof body.id === "string" ? entryFor(person, body.id) : null;
  if (!entry?.subject_id) return c.json({ error: "That element is not available. Open it from the list and try again.", code: "not_found" }, 404);
  const made = await captureLook(person, entry.subject_id, { force: true });
  return made.ok ? c.json({ ok: true as const, line: made.reused ? "The look was already up to date." : "The look sheet is ready." }, 200) : c.json({ error: made.line, code: "refused" }, 400);
});
elementsAppRoutes.post("/actions/delete", requireAuth, async (c, next) => {
  const person = c.get("person");
  if (!appRouteAllowed(person, "elements", "actions", "delete")) return next();
  const body = await jsonBody(c);
  const entry = typeof body.id === "string" ? entryFor(person, body.id) : null;
  if (!entry?.subject_id || !canEditElement(person, entry.id)) return c.json({ error: "That element cannot be deleted here. A companion or household member is edited where that record lives.", code: "not_allowed" }, 403);
  return deleteMediaSubject(person, entry.subject_id) ? c.json({ ok: true as const, line: "Deleted." }, 200) : c.json({ error: "That element could not be deleted. Try again.", code: "failed" }, 400);
});

// ELEMENTS-HOME-05: pick the voice an element speaks in, from the voices the engine in use offers for it (never a recording or a clone).
elementsAppRoutes.post("/actions/voice", requireAuth, async (c, next) => {
  const person = c.get("person");
  if (!appRouteAllowed(person, "elements", "actions", "voice")) return next();
  const body = await jsonBody(c);
  const id = typeof body.element_id === "string" ? body.element_id : "";
  const offered = elementVoices(person, id).find((voice) => voice.id === body.id);
  const entry = entryFor(person, id);
  if (!entry?.subject_id || !offered) return c.json({ error: "That voice is not available for this element. Pick one from the list and try again.", code: "not_allowed" }, 403);
  return setSubjectVoice(person, entry.subject_id, offered.id) ? c.json({ ok: true as const, line: "Voice saved." }, 200) : c.json({ error: "The voice could not be saved. Try again.", code: "failed" }, 400);
});

// ELEMENTS-HOME-02: Rename, for the owner's own saved elements only (a companion or household member is renamed where that record lives).
elementsAppRoutes.post("/actions/rename", requireAuth, async (c, next) => {
  const person = c.get("person");
  if (!appRouteAllowed(person, "elements", "actions", "rename")) return next();
  const body = await jsonBody(c);
  const entry = typeof body.id === "string" ? entryFor(person, body.id) : null;
  if (!entry?.subject_id || !canEditElement(person, entry.id)) return c.json({ error: "That element cannot be renamed here. A companion or household member is edited where that record lives.", code: "not_allowed" }, 403);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 80) return c.json({ error: "Give it a name of 1 to 80 letters, then try again.", code: "bad_arguments" }, 422);
  return updateMediaSubject(person, entry.subject_id, { name }) ? c.json({ ok: true as const, line: "Renamed." }, 200) : c.json({ error: "The name could not be saved. Try again.", code: "failed" }, 400);
});

// FILM-SHEETS-04: Make sheet starts four takes in the background; Use this one makes a take the element's sheet.
elementsAppRoutes.post("/actions/sheet", requireAuth, async (c, next) => {
  const person = c.get("person");
  if (!appRouteAllowed(person, "elements", "actions", "sheet")) return next();
  const body = await jsonBody(c);
  const takes = Number.parseInt(String(body.takes ?? ""), 10);
  const result = await runSheetJob(person, typeof body.id === "string" ? body.id : "", Number.isFinite(takes) && takes > 0 ? { takes } : {});
  return result.ok ? c.json({ ok: true as const, line: result.line }, 200) : c.json({ error: result.line, code: "refused" }, 400);
});
elementsAppRoutes.post("/actions/pick-sheet", requireAuth, async (c, next) => {
  const person = c.get("person");
  if (!appRouteAllowed(person, "elements", "actions", "pick-sheet")) return next();
  const body = await jsonBody(c);
  const entry = typeof body.element_id === "string" ? entryFor(person, body.element_id) : null;
  if (!entry?.subject_id || typeof body.id !== "string") return c.json({ error: "That element is not available. Open it from the list and try again.", code: "not_found" }, 404);
  const picked = await pickSheetTake(person, entry.subject_id, body.id);
  return picked.ok ? c.json({ ok: true as const, line: "That is now its sheet." }, 200) : c.json({ error: picked.line, code: "refused" }, 400);
});
