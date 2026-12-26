// S12-THUMBS: the coding composer's attachment adapter. The kit draws the chip row (a thumbnail for a picture, a file tile otherwise, a spinner while
// uploading, a remove button); this file only uploads and reports. A removed chip is gone from the composer, so it never reaches sendPayload.
import type { AttachmentAdapter, PendingAttachment } from "@assistant-ui/react";

export const CODE_ATTACHMENT_ACCEPT = ".txt,.md,.json,.csv,.log,.yml,.yaml,.toml,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.rb,.go,.rs,.java,.kt,.swift,.c,.h,.cpp,.cs,.php,.sh,.sql,.png,.jpg,.jpeg,.gif,.webp,.pdf";

export function codeAttachmentAdapter({ upload, onRefused }: { upload: (file: File) => Promise<{ path: string }>; onRefused: (sentence: string) => void }): AttachmentAdapter {
  // The chip keeps one id from "uploading" to "ready" (the composer lists attachments by id, so a new id would draw a second chip and leave the first spinning); where the upload landed is kept here until send.
  const paths = new Map<string, string>();
  return {
    accept: CODE_ATTACHMENT_ACCEPT,
    async *add({ file }) {
      const base = { id: `pending-${file.name}-${file.size}-${file.lastModified}`, type: file.type.startsWith("image/") ? "image" : "document", name: file.name, contentType: file.type || "text/plain", file } as const;
      yield { ...base, status: { type: "running", reason: "uploading", progress: 0 } } as PendingAttachment;
      try {
        const done = await upload(file);
        onRefused("");
        paths.set(base.id, done.path);
        yield { ...base, status: { type: "requires-action", reason: "composer-send" } } as PendingAttachment;
      } catch (error) {
        // The server's own sentence (ApiError.message) says what went wrong and what to do; the chip is dropped by the throw.
        const { message } = error as Error; // ApiError.message is the hub's own plain `error` sentence
        onRefused(message || String(error));
        throw error;
      }
    },
    remove: async (attachment) => { paths.delete(attachment.id); },
    send: async (attachment) => ({ ...attachment, status: { type: "complete" }, content: [{ type: "text", text: paths.get(attachment.id) ?? attachment.id }] }),
  };
}

/** Where a sent attachment's upload landed: the text the adapter put in its content at send. */
export function uploadedPath(attachment: { id: string; content?: readonly { type: string; text?: string }[] | undefined }): string {
  return attachment.content?.find((part) => part.type === "text")?.text ?? attachment.id;
}
