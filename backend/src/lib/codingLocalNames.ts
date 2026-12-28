// Display names only: what the Stack calls the coding worker, never a raw model id, is what a person reads under the composer.
/** The model's name as the Stack lists it, else the worker's own display label; the raw id only when the Stack sent no label at all. */
export function localDisplayName(role: { label?: unknown } | undefined, id: string): string {
  const label = typeof role?.label === "string" ? role.label.trim() : "";
  return label || id;
}
