export function isReadOnlyTool(
  manifest: { read_only?: boolean; consequential?: boolean; permissions?: readonly string[] } | undefined,
): boolean {
  if (!manifest) return false;
  if (manifest.read_only !== true) return false;
  if (manifest.consequential === true) return false;
  const permissions = manifest.permissions ?? [];
  return !permissions.some((permission) => permission.endsWith(":write"));
}