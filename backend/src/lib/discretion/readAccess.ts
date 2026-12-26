import type { DiscretionItem } from "./types";

export interface Viewer {
  viewer: string;
  role: "adult" | "teen" | "child";
  admin: boolean;
  signedIn: boolean;
}

/** The owner reading their own signed-in session gets the full items. Everyone else gets a count. */
export function itemView(viewer: Viewer, owner: string, items: DiscretionItem[]): { kind: "items"; items: DiscretionItem[] } | { kind: "count"; count: number; canDelete: boolean } {
  const isOwner = viewer.viewer === owner;
  if (isOwner && viewer.signedIn) return { kind: "items", items };
  // An owner who has not signed in sees only how much is stored, and may not delete from there.
  const canDelete = isOwner ? false : viewer.admin || viewer.role === "adult";
  return { kind: "count", count: items.length, canDelete };
}
