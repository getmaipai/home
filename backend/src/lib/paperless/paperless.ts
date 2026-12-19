import { z } from "zod";
import { instanceLanFetch, type ConnectorInstance, type InstanceDeps } from "@/lib/connectors/instances";

export type PaperlessResult = { ok: true; value: unknown } | { ok: false; kind: "not_configured" | "unreachable" | "unauthorized" | "bad_response" };
const SearchSchema = z.object({ results: z.array(z.object({ id: z.number(), title: z.string(), created: z.string().optional(), created_date: z.string().optional(), correspondent: z.union([z.string(), z.object({ name: z.string() }), z.null()]).optional() })).optional() });
const ReadSchema = z.object({ title: z.string(), created: z.string().optional(), created_date: z.string().optional(), tags: z.array(z.union([z.string(), z.object({ name: z.string() })])).optional(), content: z.string().optional() });

export async function fetchPaperless(instance: ConnectorInstance, action: "search" | "read", value: string | number, deps: InstanceDeps = {}): Promise<PaperlessResult> {
  const connection = instanceLanFetch(instance, deps);
  if (!connection.ok) return { ok: false, kind: "not_configured" };
  const path = action === "search" ? `/api/documents/?query=${encodeURIComponent(String(value))}` : `/api/documents/${encodeURIComponent(String(value))}/`;
  const response = await connection.lanFetch(path, { headers: { Authorization: `Token ${connection.token}` } });
  if (!response.ok) return { ok: false, kind: "unreachable" };
  if (response.status === 401 || response.status === 403) return { ok: false, kind: "unauthorized" };
  if (response.status < 200 || response.status > 299 || response.truncated) return { ok: false, kind: "bad_response" };
  try {
    const raw: unknown = JSON.parse(response.text);
    if (action === "search") { const parsed = SearchSchema.safeParse(raw); return parsed.success ? { ok: true, value: (parsed.data.results ?? []).slice(0, 10).map((doc) => ({ id: doc.id, title: doc.title, created: doc.created ?? doc.created_date ?? "", correspondent: typeof doc.correspondent === "string" ? doc.correspondent : doc.correspondent?.name ?? "" })) } : { ok: false, kind: "bad_response" }; }
    const parsed = ReadSchema.safeParse(raw);
    return parsed.success ? { ok: true, value: { title: parsed.data.title, created: parsed.data.created ?? parsed.data.created_date ?? "", tags: (parsed.data.tags ?? []).map((tag) => typeof tag === "string" ? tag : tag.name), content: (parsed.data.content ?? "").slice(0, 4000) } } : { ok: false, kind: "bad_response" };
  } catch { return { ok: false, kind: "bad_response" }; }
}
