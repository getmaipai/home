import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, respond } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import {
  TRACKER_CELL_MAX, TRACKER_COLUMNS_MAX, TRACKER_KINDS, TRACKER_ROWS_MAX, TRACKER_STARTERS,
  addRow, createTracker, deleteRow, deleteTracker, getTracker, listTicks, listTrackers, restoreRow, trackerCsv, updateRow, updateTracker,
} from "@/lib/trackerStore";

// HOME-11: household mini apps that keep data. lib/trackerStore.ts holds every rule; this is the HTTP edge. A household tracker is read by
// everyone signed in; a personal one only by its owner (anyone else gets 404). A child or guest reads and checks things off, nothing more.
export const trackersRoutes = apiRouter();

const Kind = z.enum(TRACKER_KINDS).describe("What a column holds: text, number, check (a yes or no box), date (YYYY-MM-DD) or person (one of the household).");
const Column = z.object({ id: z.string().describe("The column's id; a cell is stored under it."), name: z.string(), kind: Kind });
const ColumnInput = z.object({ id: z.string().optional().describe("An existing column's id, to keep it when renaming or reordering. Leave out for a new column."), name: z.string().describe(`Up to 40 characters.`), kind: Kind });
const Cells = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
const CellsInput = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).describe(`Column id (or column name) to value; null clears a cell. Text is up to ${TRACKER_CELL_MAX} characters.`);
const Scope = z.enum(["household", "person"]).describe("household: everyone reads it. person: only you.");
const TrackerView = z.object({
  id: z.string(), scope: Scope, owner_person_id: z.string(), title: z.string(), columns: z.array(Column), row_count: z.number().int(), repeat: z.enum(["daily", "weekly"]).nullable().describe("How often the check boxes start again; null never."),
  can_edit: z.boolean().describe("You may change this tracker's columns and text. False for a child or guest."),
  can_check: z.boolean().describe("You may tick its check cells."),
  provenance: z.string(), created_at: z.string(), updated_at: z.string(),
}).describe("One tracker.");
const RowView = z.object({ id: z.string(), position: z.number().int(), cells: Cells, created_at: z.string(), updated_at: z.string() }).describe("One row.");
const DetailView = TrackerView.extend({ rows: z.array(RowView) }).describe("A tracker with its rows, in order.");
const Params = z.object({ id: z.string().describe("The tracker's id.").openapi({ example: "tracker-a1b2c3d4e5" }) });
const RowParams = Params.extend({ rowId: z.string().describe("The row's id.").openapi({ example: "trow-a1b2c3d4e5" }) });
const body = <T extends z.ZodTypeAny>(schema: T) => ({ content: { "application/json": { schema } } });
const refusals = { 400: "A cap or a value is wrong (the answer says which, in plain words)", 401: "Sign in first", 403: "A child or guest may only check things off", 404: "No such tracker or row, or it is another person's personal tracker" } as const;

const listRoute = createRoute({
  method: "get", path: "/", tags: ["Trackers"], summary: "Every tracker I can see: the household's, plus my own personal ones", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(TrackerView) } }, description: "The trackers, oldest first." }, ...errorResponses({ 401: "Sign in first" }) },
});
trackersRoutes.openapi(listRoute, (c) => c.json(listTrackers(c.get("person")), 200));

const startersRoute = createRoute({
  method: "get", path: "/starters", tags: ["Trackers"], summary: "The ready-made trackers (a chore chart and a habit tracker)", middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.array(z.object({ id: z.string(), title: z.string(), scope: Scope, columns: z.array(z.object({ name: z.string(), kind: Kind })) })) } }, description: "The starters." },
    ...errorResponses({ 401: "Sign in first" }),
  },
});
trackersRoutes.openapi(startersRoute, (c) => c.json(TRACKER_STARTERS.map((s) => ({ id: s.id, title: s.title, scope: s.scope, columns: s.columns.map((col) => ({ name: col.name, kind: col.kind })) })), 200));

const createRoute_ = createRoute({
  method: "post", path: "/", tags: ["Trackers"], summary: "Make a tracker, from columns or from a starter", middleware: [requireAuth] as const,
  request: {
    body: body(z.object({
      title: z.string().optional().describe("Up to 80 characters. A starter supplies its own when left out."),
      columns: z.array(ColumnInput).max(TRACKER_COLUMNS_MAX).optional().describe(`1 to ${TRACKER_COLUMNS_MAX} columns. A starter supplies its own when left out.`),
      scope: Scope.optional(),
      starter: z.enum(["chore_chart", "habit_tracker"]).optional(),
    })),
  },
  responses: { 201: { content: { "application/json": { schema: TrackerView } }, description: "The new tracker." }, ...errorResponses({ ...refusals }) },
});
trackersRoutes.openapi(createRoute_, (c) => respond(c, createTracker(c.get("person"), c.req.valid("json")), 201));

const getRoute = createRoute({
  method: "get", path: "/{id}", tags: ["Trackers"], summary: "One tracker with its rows", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: { content: { "application/json": { schema: DetailView } }, description: "The tracker." }, ...errorResponses({ 401: refusals[401], 404: refusals[404] }) },
});
trackersRoutes.openapi(getRoute, (c) => respond(c, getTracker(c.get("person"), c.req.valid("param").id)));

const patchRoute = createRoute({
  method: "patch", path: "/{id}", tags: ["Trackers"], summary: "Rename a tracker or change its columns", middleware: [requireAuth] as const,
  request: { params: Params, body: body(z.object({ title: z.string().optional(), repeat: z.enum(["daily", "weekly"]).nullable().optional().describe("Start the check boxes again every day or every week (Monday)."), columns: z.array(ColumnInput).max(TRACKER_COLUMNS_MAX).optional().describe("The whole column list in order. A column left out is dropped with its cells; a column's kind cannot change.") })) },
  responses: { 200: { content: { "application/json": { schema: TrackerView } }, description: "The tracker after the change." }, ...errorResponses({ ...refusals }) },
});
trackersRoutes.openapi(patchRoute, (c) => respond(c, updateTracker(c.get("person"), c.req.valid("param").id, c.req.valid("json"))));

const deleteRoute = createRoute({
  method: "delete", path: "/{id}", tags: ["Trackers"], summary: "Delete a tracker", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: { content: { "application/json": { schema: z.object({ id: z.string() }) } }, description: "Deleted." }, ...errorResponses({ 401: refusals[401], 403: refusals[403], 404: refusals[404] }) },
});
trackersRoutes.openapi(deleteRoute, (c) => respond(c, deleteTracker(c.get("person"), c.req.valid("param").id)));

const addRowRoute = createRoute({
  method: "post", path: "/{id}/rows", tags: ["Trackers"], summary: `Add a row (up to ${TRACKER_ROWS_MAX})`, middleware: [requireAuth] as const,
  request: { params: Params, body: body(z.object({ cells: CellsInput })) },
  responses: { 201: { content: { "application/json": { schema: RowView } }, description: "The new row." }, ...errorResponses({ ...refusals }) },
});
trackersRoutes.openapi(addRowRoute, (c) => respond(c, addRow(c.get("person"), c.req.valid("param").id, c.req.valid("json").cells), 201));

const patchRowRoute = createRoute({
  method: "patch", path: "/{id}/rows/{rowId}", tags: ["Trackers"], summary: "Change cells of a row (a child or guest may only set check cells)", middleware: [requireAuth] as const,
  request: { params: RowParams, body: body(z.object({ cells: CellsInput })) },
  responses: { 200: { content: { "application/json": { schema: RowView } }, description: "The row after the change." }, ...errorResponses({ ...refusals }) },
});
trackersRoutes.openapi(patchRowRoute, (c) => { const p = c.req.valid("param"); return respond(c, updateRow(c.get("person"), p.id, p.rowId, c.req.valid("json").cells)); });

const deleteRowRoute = createRoute({
  method: "delete", path: "/{id}/rows/{rowId}", tags: ["Trackers"], summary: "Delete a row (restore brings it back)", middleware: [requireAuth] as const, request: { params: RowParams },
  responses: { 200: { content: { "application/json": { schema: z.object({ id: z.string() }) } }, description: "Deleted." }, ...errorResponses({ 401: refusals[401], 403: refusals[403], 404: refusals[404] }) },
});
trackersRoutes.openapi(deleteRowRoute, (c) => { const p = c.req.valid("param"); return respond(c, deleteRow(c.get("person"), p.id, p.rowId)); });

const restoreRoute = createRoute({
  method: "post", path: "/{id}/rows/{rowId}/restore", tags: ["Trackers"], summary: "Undo a row delete", middleware: [requireAuth] as const, request: { params: RowParams },
  responses: { 200: { content: { "application/json": { schema: RowView } }, description: "The row, back in its place." }, ...errorResponses({ ...refusals }) },
});
trackersRoutes.openapi(restoreRoute, (c) => { const p = c.req.valid("param"); return respond(c, restoreRow(c.get("person"), p.id, p.rowId)); });

const exportRoute = createRoute({
  method: "get", path: "/{id}/export.csv", tags: ["Trackers"], summary: "Download a tracker as CSV", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: { content: { "text/csv": { schema: z.string() } }, description: "A CSV file (Content-Disposition: attachment), a header row of the column names and one line per row." }, ...errorResponses({ 401: refusals[401], 404: refusals[404] }) },
});
trackersRoutes.openapi(exportRoute, (c) => {
  const result = trackerCsv(c.get("person"), c.req.valid("param").id);
  if (!result.ok) return respond(c, result);
  c.header("Content-Type", "text/csv; charset=utf-8");
  c.header("Content-Disposition", `attachment; filename="${result.value.filename}"`);
  c.header("Cache-Control", "no-store");
  return c.body(result.value.csv, 200);
});

const Tick = z.object({
  id: z.string().openapi({ example: "tick-a1b2c3d4e5" }), row_id: z.string(), column_id: z.string(),
  value: z.union([z.boolean(), z.number(), z.string()]).describe("What the cell held after this tick: true or false for a check."),
  person_id: z.string().describe("Who ticked it. The hub sets it from the signed-in session, never from the request."), person_name: z.string(),
  provenance: z.object({ source_kind: z.string(), engine: z.string() }),
  clock: z.object({ created_at: z.string(), updated_at: z.string(), hlc: z.string() }),
}).describe("One TrackerTick: a check was ticked or unticked.");
const ticksRoute = createRoute({
  method: "get", path: "/{id}/ticks", tags: ["Trackers"], summary: "Who ticked what and when, newest first (an untick is its own entry)", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: { content: { "application/json": { schema: z.array(Tick) } }, description: "The tick history. A child or guest sees only the ticks on their own rows." }, ...errorResponses({ 401: refusals[401], 404: refusals[404] }) },
});
trackersRoutes.openapi(ticksRoute, (c) => respond(c, listTicks(c.get("person"), c.req.valid("param").id)));
