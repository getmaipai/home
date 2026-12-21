/** One line naming the data packages that stay off while Deno is missing (DENO-NOTICE-01). */
export function denoMissingNotice(names: string[]): string | null {
  if (names.length === 0) return null;
  const list =
    names.length === 1
      ? names[0]!
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const verb = names.length === 1 ? "is" : "are";
  return `${list} ${verb} off until Deno is installed. Run the installer again; it installs Deno.`;
}