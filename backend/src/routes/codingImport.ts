// H1 of docs/plans/hub-folder-picker-safety-2026-12-16.md: GET /api/code/import/browse (rule 10). Thin: every rule (the coding grant, the projects root,
// the deny list, the link-safe walk) lives in lib/codingImportRoots.ts. The person id comes from the session, never the request. No log line here holds a
// name or a path (rule 6a). Every error says what went wrong and what to do next.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { codingSessionRefusal } from "@/lib/codingSessions";
import { tryConsume } from "@/lib/rateLimiter";
import { listBrowseFolders, resolveBrowseTarget } from "@/lib/codingImportRoots";
import { IMPORT_LIMITS, ImportRefusal, uploadIntoProjects } from "@/lib/codingImport";
import { appendLogLine } from "@/lib/log";
import { secretCheckTrouble } from "@/lib/codingGitleaks";

export const codingImportRoutes = apiRouter();

const BROWSE_RATE_LIMIT = { capacity: 30, refillPerSecond: 5 };

const BrowseResponse = z.object({
  host_id: z.string().describe("Always \"hub\" today; a second computer adds a root with its own host id."),
  path: z.string().describe("The relative path that was listed, empty for the projects folder itself."),
  folders: z.array(z.object({ name: z.string(), has_git: z.boolean() })).describe("Subfolders only, dot folders hidden, links skipped, at most 500."),
});
const browseR = createRoute({
  method: "get", path: "/browse", tags: ["Code"], summary: "List the subfolders of your projects folder, relative paths only", middleware: [requireAuth] as const,
  request: { query: z.object({ path: z.string().optional().describe("A relative path such as \"thermostat/firmware\"; empty lists the projects folder itself.") }) },
  responses: {
    200: { content: { "application/json": { schema: BrowseResponse } }, description: "The listing." },
    ...errorResponses({ 400: "The path is not valid", 401: "Not signed in", 403: "Not allowed", 404: "That folder is not there any more", 429: "Too many requests" }),
  },
});
codingImportRoutes.openapi(browseR, async (c) => {
  const person = c.get("person");
  if (!tryConsume(`code-import-browse:${person.id}`, BROWSE_RATE_LIMIT)) {
    return c.json({ error: "Too many requests. Wait a moment and browse again." }, 429);
  }
  const refusal = codingSessionRefusal(person);
  if (refusal) return c.json({ error: refusal }, 403);
  const { path } = c.req.valid("query");
  const target = resolveBrowseTarget(person.id, path);
  if (!target.ok) return c.json({ error: target.error }, target.status);
  return c.json({ host_id: "hub", path: target.relative, folders: listBrowseFolders(target.dir, person.id) }, 200);
});

const UPLOAD_RATE_LIMIT = { capacity: 12, refillPerSecond: 1 };

const UploadResponse = z.object({
  host_id: z.string().describe("Always \"hub\" today."),
  path: z.string().describe("Where the upload landed, relative to the projects folder: projects/<folder>."),
  files: z.number().describe("How many files landed."),
  bytes: z.number().describe("How many bytes they hold."),
  skipped: z.number().describe("How many entries were left out: links, hard links, other disks."),
  scan: z.string().describe("What the secret check said: clean."),
});
const uploadR = createRoute({
  method: "post", path: "/upload", tags: ["Code"], summary: "Upload a folder or one .zip / .tar.gz archive into a new subfolder of your projects folder", middleware: [requireAuth] as const,
  request: {
    body: {
      content: {
        "multipart/form-data": {
          schema: z.object({
            folder: z.string().describe("The name of the new subfolder, such as thermostat."),
            files: z.any().optional().describe("The folder's files, each with its path in the file name."),
            archive: z.any().optional().describe("Or one .zip or .tar.gz archive instead of loose files."),
          }),
        },
      },
    },
  },
  responses: {
    200: { content: { "application/json": { schema: UploadResponse } }, description: "The upload landed in a new subfolder." },
    ...errorResponses({ 400: "The upload is not valid", 401: "Not signed in", 403: "Not allowed", 409: "A folder of that name is already there", 429: "Too many requests", 503: "The secret check is not installed" }),
  },
});
codingImportRoutes.openapi(uploadR, async (c) => {
  const person = c.get("person");
  if (!tryConsume(`code-import-upload:${person.id}`, UPLOAD_RATE_LIMIT)) {
    return c.json({ error: "Too many requests. Wait a moment and upload again." }, 429);
  }
  const refusal = codingSessionRefusal(person);
  if (refusal) return c.json({ error: refusal }, 403);

  // Refused before the body is read into memory: an upload is at most the import limit plus its form wrapping (rule 12).
  if (Number(c.req.header("content-length") ?? 0) > IMPORT_LIMITS.max_bytes + 10 * 1024 * 1024) return c.json({ error: "That upload is over 500 MB. Leave some files out, then upload again." }, 400);
  const form = await c.req.formData();
  const folder = typeof form.get("folder") === "string" ? (form.get("folder") as string) : "";
  const files: { name: string; bytes: Uint8Array }[] = [];
  for (const entry of form.getAll("files")) {
    if (entry instanceof File) files.push({ name: entry.name, bytes: new Uint8Array(await entry.arrayBuffer()) });
  }
  const archiveEntry = form.get("archive");
  const archive = archiveEntry instanceof File ? { filename: archiveEntry.name, bytes: new Uint8Array(await archiveEntry.arrayBuffer()) } : undefined;

  try {
    const result = await uploadIntoProjects(person.id, { folder, files, archive });
    return c.json({ host_id: "hub", path: `projects/${result.path}`, files: result.files, bytes: result.bytes, skipped: result.skipped, scan: result.scan }, 200);
  } catch (e) {
    if (secretCheckTrouble(e)) { appendLogLine(`coding.folder_refused person=${person.id} reason=secret_check_${secretCheckTrouble(e)!.secretCheck}`); return c.json({ error: secretCheckTrouble(e)!.message }, 503); }
    if (!(e instanceof ImportRefusal)) throw e;
    appendLogLine(`coding.folder_refused person=${person.id} reason=${e.reason}`);
    return c.json({ error: e.message }, e.reason === "already_exists" ? 409 : 400);
  }
});