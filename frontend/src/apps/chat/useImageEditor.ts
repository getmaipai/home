// IMGTOOLS-05: the data side of the chat canvas's picture editor. The kit's
// ImageEditor Element draws everything (rule 9); this hook only knows which
// picture is open and turns Home's `/api/image-edit` answers into the
// Element's props. No JSX here.
import { useCallback, useMemo, useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useLocation } from "react-router-dom";
import type { ImageEditContextValue, ImageEditTarget } from "@maipai/ui/src/elements/attachment.aui";
import type { ImageEditorOperation, ImageEditorPending, ImageEditorProps, ImageEditorVersion } from "@maipai/ui/src/elements/image-editor";
import { imageEditApi, type EditRequest, type ImageEditStatus, type PictureVersion } from "@/lib/imageEditApi";
import { mediaDemoOf } from "@/shell/composer/composerModes";

export interface OpenImage { id: string; conversationId: string; name: string }

/** A picture Home can edit: a chat attachment or a version the editor saved, addressed with its conversation. Anything else (a web picture an answer shows, with its own licence) is not the person's picture and gets no Edit button. */
export function editTargetFrom(target: ImageEditTarget): OpenImage | null {
  let url: URL;
  try { url = new URL(target.src, "http://home.invalid"); } catch { return null; }
  const conversationId = url.searchParams.get("conversation_id");
  if (!conversationId) return null;
  if (!url.pathname.startsWith("/api/attachments/") && !url.pathname.startsWith("/api/image-edit/pictures/")) return null;
  return { id: target.id, conversationId, name: target.name };
}

function toVersion(version: PictureVersion): ImageEditorVersion {
  return { id: version.id, url: version.url, label: version.label, createdAt: version.created_at, ...(version.width ? { width: version.width } : {}), ...(version.height ? { height: version.height } : {}) };
}
/** The chat editor lists no Crop, Adjust or More, so those never arrive here; if one does, say where it lives instead of sending it. */
function toRequest(op: ImageEditorOperation): EditRequest {
  if (op.operation === "crop" || op.operation === "adjust" || op.operation === "custom") throw new Error(i18n._({ id: "That tool is in the Studio. Open this picture in Images, then choose Studio.", message: "That tool is in the Studio. Open this picture in Images, then choose Studio." }));
  return op;
}
function pictureUrl(open: OpenImage, id: string): string { return `/api/image-edit/pictures/${encodeURIComponent(id)}?conversation_id=${encodeURIComponent(open.conversationId)}`; }

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException("Cancelled", "AbortError")); return; }
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(new DOMException("Cancelled", "AbortError")); };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface UseImageEditor {
  /** The open picture, or null. */
  open: OpenImage | null;
  /** For the kit's attachment Edit button (ImageEditContext). */
  editContext: ImageEditContextValue;
  /** Same handler for an answer block's pictures (kit AnswerBlock onImageEdit). */
  editFromSrc: (target: ImageEditTarget) => void;
  close: () => void;
  /** The Element's props, or null while nothing is open. */
  props: ImageEditorProps | null;
}

export function useImageEditor(options: { canShare: boolean; onShare: (versionId: string) => void; onOpen?: () => void; devHub?: boolean }): UseImageEditor {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<OpenImage | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const location = useLocation();
  const demoEdit = mediaDemoOf(location.search, options.devHub ?? import.meta.env.DEV) === "edit-result";
  const { canShare, onShare, onOpen } = options;

  const statusQuery = useQuery<ImageEditStatus>({
    queryKey: ["image-edit", "status"],
    queryFn: () => imageEditApi.status(),
    enabled: open !== null && !demoEdit,
    refetchInterval: (query) => (query.state.data?.state === "preparing" ? 4000 : false),
    staleTime: 10_000,
  });
  // EDITOR-07: a picture that is also a Library file opens in the Studio; one that is not (a temporary chat's) gets no button.
  const navigate = useNavigate();
  const inLibrary = useQuery<boolean>({ queryKey: ["image-edit", "library-file", currentId], queryFn: () => imageEditApi.inLibrary(currentId!), enabled: open !== null && currentId !== null, staleTime: 30_000 });
  const versionsKey = useMemo(() => ["image-edit", "versions", open?.conversationId, open?.id] as const, [open]);
  const versionsQuery = useQuery<PictureVersion[]>({
    queryKey: versionsKey,
    queryFn: () => imageEditApi.versions(open!.conversationId, open!.id),
    enabled: open !== null,
    staleTime: 0,
  });

  const editFromSrc = useCallback((target: ImageEditTarget) => {
    const next = editTargetFrom(target);
    if (!next) return;
    setOpen(next);
    setCurrentId(next.id);
    onOpen?.();
  }, [onOpen]);
  const editContext = useMemo<ImageEditContextValue>(() => ({
    canEdit: (target) => editTargetFrom(target) !== null,
    onEdit: editFromSrc,
    label: "Edit picture",
  }), [editFromSrc]);
  const close = useCallback(() => { setOpen(null); setCurrentId(null); }, []);

  const props = useMemo<ImageEditorProps | null>(() => {
    if (!open || !currentId) return null;
    const loaded = versionsQuery.data?.map(toVersion);
    const fallback: ImageEditorVersion[] = [{ id: open.id, url: pictureUrl(open, open.id), label: "Original" }];
    const versions = loaded && loaded.length > 0 ? loaded : fallback;
    const status = statusQuery.data;
    const loadingReason = "Checking the editing tools.";
    const tool = (key: keyof ImageEditStatus["tools"]) => demoEdit ? { enabled: true } : status?.tools[key] ?? { enabled: false, reason: statusQuery.isError ? "The editing tools aren't reachable right now. Close the editor and try again." : loadingReason };
    const sourceId = currentId;
    const downloadBase = open.name.replace(/\.[^.]+$/, "") || "picture";
    return {
      variant: "pane",
      title: open.name,
      versions,
      currentVersionId: versions.some((version) => version.id === currentId) ? currentId : versions[0]!.id,
      onSelectVersion: setCurrentId,
      tools: { markup: tool("markup"), comment: tool("comment"), remove_background: tool("remove_background"), erase: tool("erase"), resize: tool("resize") },
      // One upscaler (MAKE-CLEARER-2026-11-13): the Resize bar draws no Upscale buttons; Make clearer in the Studio is the upscaler.
      resizeUpscale: false,
      statusNote: status?.note ?? null,
      downloadName: `${downloadBase}-edited.png`,
      onClose: close,
      ...(canShare ? { onShare: (version: ImageEditorVersion) => onShare(version.id) } : {}),
      ...(inLibrary.data === true ? { onOpenInStudio: (version: ImageEditorVersion) => navigate("/apps/image/studio", { state: { pageState: { file: version.id } } }) } : {}),
      onRunOperation: async (operation, ctl): Promise<ImageEditorPending> => {
        ctl.onProgress({ percent: null, label: "Starting" });
        let progress = await imageEditApi.run(open.conversationId, sourceId, toRequest(operation), ctl.signal);
        while (progress.state === "queued" || progress.state === "running") {
          ctl.onProgress({ percent: progress.percent, label: progress.label });
          try { await wait(700, ctl.signal); } catch (error) { void imageEditApi.cancel(progress.job).catch(() => undefined); throw error; }
          progress = await imageEditApi.poll(progress.job, ctl.signal);
        }
        if (progress.state === "done") {
          const { token, url, width, height, transparent } = progress.preview;
          return { token, previewUrl: url, width, height, transparent };
        }
        throw new Error(progress.state === "failed" || progress.state === "cancelled" ? progress.error : "The edit did not finish. Try again.");
      },
      onApplyPending: async (pending, label) => {
        if (demoEdit && pending.token === "demo-image-edit") {
          const version: ImageEditorVersion = { id: "demo-image-version", url: pending.previewUrl, label, createdAt: new Date().toISOString(), width: pending.width, height: pending.height };
          queryClient.setQueryData<PictureVersion[]>(versionsKey, (old) => [...(old ?? []), { id: version.id, url: version.url, label: version.label, created_at: version.createdAt ?? new Date().toISOString(), op: "edit", width: version.width ?? null, height: version.height ?? null, media_type: "image/svg+xml", source: sourceId, source_sha256: null }]);
          setCurrentId(version.id);
          return version;
        }
        const version = toVersion(await imageEditApi.apply(pending.token, label));
        queryClient.setQueryData<PictureVersion[]>(versionsKey, (old) => [...(old ?? []), { id: version.id, url: version.url, label: version.label, created_at: version.createdAt ?? new Date().toISOString(), op: "edit", width: version.width ?? null, height: version.height ?? null, media_type: "image/png", source: sourceId, source_sha256: null }]);
        setCurrentId(version.id);
        return version;
      },
      onSaveMarkup: async (png) => {
        const version = toVersion(await imageEditApi.saveMarkup(open.conversationId, sourceId, png));
        queryClient.setQueryData<PictureVersion[]>(versionsKey, (old) => [...(old ?? []), { id: version.id, url: version.url, label: version.label, created_at: version.createdAt ?? new Date().toISOString(), op: "markup", width: version.width ?? null, height: version.height ?? null, media_type: "image/png", source: sourceId, source_sha256: null }]);
        setCurrentId(version.id);
        return version;
      },
      onComment: async (request, ctl): Promise<{ message: string; pending?: ImageEditorPending }> => {
        if (demoEdit) {
          ctl.onProgress({ percent: null, label: "Making a demo preview" });
          return { message: "Demo preview ready. Keep it to make a local demo version, or Undo to discard it.", pending: { token: "demo-image-edit", previewUrl: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="100%" height="100%" fill="var(--color-muted)"/><circle cx="320" cy="210" r="100" fill="var(--color-secondary)"/><text x="320" y="390" text-anchor="middle" font-family="sans-serif" font-size="28" fill="var(--color-foreground)">Demo edit preview</text></svg>')}`, width: 640, height: 480 } };
        }
        ctl.onProgress({ percent: null, label: "Sending your change" });
        // The start request is not aborted with Stop: the server may already have a job, and its id is what Stop needs.
        let progress = await imageEditApi.comment(open.conversationId, sourceId, request);
        const stop = (job: string) => { void imageEditApi.cancel(job).catch(() => undefined); };
        while (progress.state === "queued" || progress.state === "running") {
          const job = progress.job;
          if (ctl.signal.aborted) { stop(job); throw new DOMException("Cancelled", "AbortError"); }
          ctl.onProgress({ percent: progress.percent, label: progress.label });
          try { await wait(700, ctl.signal); } catch (error) { stop(job); throw error; }
          try { progress = await imageEditApi.poll(job, ctl.signal); } catch (error) { if (ctl.signal.aborted) stop(job); throw error; }
        }
        if (progress.state === "done") {
          const { token, url, width, height } = progress.preview;
          return { message: "Here is the change. Apply it to keep it as a new version, or discard it.", pending: { token, previewUrl: url, width, height } };
        }
        throw new Error(progress.state === "failed" || progress.state === "cancelled" ? progress.error : "The change did not finish. Try again.");
      },
    };
  }, [open, currentId, versionsQuery.data, statusQuery.data, statusQuery.isError, canShare, onShare, close, queryClient, versionsKey, inLibrary.data, navigate, demoEdit]);

  return { open, editContext, editFromSrc, close, props };
}
