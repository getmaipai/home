/** Escapes source labels for the generated data-context header expression. */
export function escapeSourceLabel(label: string): string { return label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
