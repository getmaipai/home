export type PanePlacement = "column" | "sheet" | "hidden";

export function companionPaneLayout(width: number): { chat: "column"; artifacts: PanePlacement; companion: PanePlacement } {
  if (width < 480) return { chat: "column", artifacts: "sheet", companion: "sheet" };
  if (width < 768) return { chat: "column", artifacts: "sheet", companion: "hidden" };
  if (width < 1280) return { chat: "column", artifacts: "column", companion: "sheet" };
  return { chat: "column", artifacts: "column", companion: "column" };
}
