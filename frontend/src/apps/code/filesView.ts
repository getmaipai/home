// The Code file panel's pure logic: the filter, the Changed tree, and what counts as outside the session's folder.
import type { FileTreeNode } from "@maipai/ui/src/elements/file-tree";
import type { ChangedFile } from "./codeApi";
import { fileTreeOf } from "./codeTranscript";

/** An absolute path, or one that steps up with "..": the hub refuses it, and drawing it as a path inside the folder would mislead. */
export const leavesFolder = (path: string): boolean => path.startsWith("/") || path.split("/").includes("..");

/** Keeps the files whose path matches, with the folders that hold them. */
export function filterNodes<T extends FileTreeNode>(nodes: readonly T[], query: string): readonly T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return nodes;
  const kept = new Set<string>();
  for (const node of nodes) {
    if (node.kind !== "file" || !node.path.toLowerCase().includes(needle)) continue;
    const parts = node.path.split("/");
    parts.forEach((_, at) => kept.add(parts.slice(0, at + 1).join("/")));
    kept.add(node.path);
  }
  return nodes.filter((node) => kept.has(node.path));
}

/** The changed files as a tree with their line counts. A path outside the folder stays whole, on its own row. */
export function changedNodes(changed: readonly ChangedFile[], written: readonly string[]): FileTreeNode[] {
  const counts = new Map(changed.map((file) => [file.path, file]));
  const inside = [...changed.map((file) => file.path), ...written.filter((path) => !leavesFolder(path))];
  const outside = [...new Set(written.filter(leavesFolder))].sort();
  return [
    ...fileTreeOf(inside).map((node) => {
      const file = node.kind === "file" ? counts.get(node.path) : undefined;
      return file ? { ...node, additions: file.additions, deletions: file.deletions } : node;
    }),
    ...outside.map((path): FileTreeNode => ({ path, name: path, depth: 0, kind: "file" })),
  ];
}

/** The message with "@path" added at its end, ready for the person to keep typing. */
export const mentionText = (text: string, path: string): string => `${text}${text === "" || /\s$/.test(text) ? "" : " "}@${path} `;

export type PreviewKind = "picture" | "pdf" | "html";
/** What the panel can draw, by the name's ending; the hub holds the same list and checks the bytes. */
export function previewKind(path: string): PreviewKind | null {
  if (/\.(png|jpe?g|gif|webp)$/i.test(path)) return "picture";
  if (/\.pdf$/i.test(path)) return "pdf";
  return null; // HTML is source only for now (lib/codingFilePreview.ts on the hub).
}
