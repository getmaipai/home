import { i18n } from "@lingui/core";

/**
 * The plain sentence for a failed music card, in the person's language. The Hub sends `error_code` beside `error_line`
 * (an English sentence): a code worded here is translated, an unknown code shows the Hub's line unchanged.
 */
export function musicErrorLine(code: string | null | undefined, fallback: string | null | undefined): string | undefined {
  switch (code) {
    case "storage_full": return i18n._({ id: "I couldn't make that song. Your storage is full. Delete some files in Settings, System, Storage and backups, then try again.", message: "I couldn't make that song. Your storage is full. Delete some files in Settings, System, Storage and backups, then try again." });
    case "not_installed": return i18n._({ id: "I couldn't make that song. No music model is installed. An admin can add one in Settings, AI and media, AI and models.", message: "I couldn't make that song. No music model is installed. An admin can add one in Settings, AI and media, AI and models." });
    case "not_available_on_this_computer": return i18n._({ id: "I couldn't make that song. This computer can't run the music model. Try on a computer that can.", message: "I couldn't make that song. This computer can't run the music model. Try on a computer that can." });
    case "source_not_made_here": return i18n._({ id: "I can only edit a song made here in this chat. Ask me to make one first.", message: "I can only edit a song made here in this chat. Ask me to make one first." });
    case "bad_range": return i18n._({ id: "I couldn't make that song. That part is outside the song. Give the start and end in seconds.", message: "I couldn't make that song. That part is outside the song. Give the start and end in seconds." });
    case "too_long": return i18n._({ id: "I couldn't make that song. That song is too long for this computer. Ask for a shorter one.", message: "I couldn't make that song. That song is too long for this computer. Ask for a shorter one." });
    case "timeout": return i18n._({ id: "I couldn't make that song. It took longer than expected. Try again, or ask for a shorter song.", message: "I couldn't make that song. It took longer than expected. Try again, or ask for a shorter song." });
    case "already_making": return i18n._({ id: "You already have a song being made. Wait for it to finish, or stop it first.", message: "You already have a song being made. Wait for it to finish, or stop it first." });
    case "voice_swap": return i18n._({ id: "The voice could not be changed. Try again in a minute.", message: "The voice could not be changed. Try again in a minute." });
    case "stems_failed":
    case "stems_unavailable": return i18n._({ id: "The stems could not be made. Try again in a minute.", message: "The stems could not be made. Try again in a minute." });
    default: return fallback ?? undefined;
  }
}

export type MusicRecovery = { label: string; to: string } | { label: string; remake: "quick" };

/** A button that fixes the cause: a full disk opens Storage, a missing model opens the models settings, a song that was too long or too heavy for this computer is made again as a shorter one. */
export function musicRecovery(code: string | null | undefined): MusicRecovery | null {
  switch (code) {
    case "storage_full": return { label: i18n._({ id: "Open storage", message: "Open storage" }), to: "/settings/home/storage" };
    case "not_installed": return { label: i18n._({ id: "Open model settings", message: "Open model settings" }), to: "/settings/models" };
    case "too_long":
    case "timeout":
    case "no_memory": return { label: i18n._({ id: "Make a shorter song", message: "Make a shorter song" }), remake: "quick" };
    default: return null;
  }
}
