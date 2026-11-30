// Test helper: the Video and Image Create pages put the composer and the results in one split_view, and the results in History and How it works tabs.
/** Flatten the split back to [composer, ...History nodes] so tests read nodes in page order; a page with no split is returned as it is. */
export const flatBody = (body: any[]): any[] => body.flatMap((n) => n?.type === "split_view" ? [...n.aside, ...n.main.flatMap((m: any) => m?.type === "tabs" ? m.tabs[0].body : [m])] : [n]);
