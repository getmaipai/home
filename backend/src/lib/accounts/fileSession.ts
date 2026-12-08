/** FILES-READ-01: the file session seam. Pure types and helpers only, no
 * Drive or Graph import. Home holds a FileSession per read; the adapters are
 * the only implementations. Errors crossing the seam are FileError with a
 * kind, and the message is only the kind string: never server text, never a path. */
import { MAIL_ATTACH_TEXT_CAP } from "./mailAttachExtract";

/** Cap on extracted file text, same as the mail attachment cap. */
export const FILE_TEXT_CAP = MAIL_ATTACH_TEXT_CAP;

export type FileFailureKind = "not_connected" | "timed_out" | "failed" | "too_large" | "unsupported";

export class FileError extends Error {
  kind: FileFailureKind;
  constructor(kind: FileFailureKind) {
    super(kind);
    this.name = "FileError";
    this.kind = kind;
  }
}

/** One row of a file listing. path null means the folder could not be resolved. */
export interface FileRow {
  id: string;
  name: string;
  path: string | null;
  type: string;
  modified: string;
  size: number;
}

export interface FileSearch {
  text?: string;
}

export interface FileSession {
  /** At most 10 rows. */
  search(q: FileSearch): Promise<FileRow[]>;
  /** Fetch one file's bytes; must stop reading at maxBytes. */
  read(id: string, opts?: { maxBytes?: number }): Promise<{ bytes: Uint8Array; type: string; name: string }>;
  close(): Promise<void>;
}
