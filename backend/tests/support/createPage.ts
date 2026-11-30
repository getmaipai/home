// Test helper: the Video and Image Create pages put the composer and the results in one split_view.

/** Create keeps its composer and its results side by side in one split; flatten it back to [composer, ...results] so tests read nodes in page order. */
export const flatBody = (body: any[]): any[] => body.flatMap((n) => n?.type === "split_view" ? [...flatBody(n.aside), ...flatBody(n.main)] : [n]);
