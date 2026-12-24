import { i18n } from "@lingui/core";
import { errorLine } from "@/lib/hubReachability";

const networkError = () => i18n._({ id: "Could not reach Home. Check your connection and try again.", message: "Could not reach Home. Check your connection and try again." });
/** The line a person reads when a companion that is a link is asked to change what belongs to its synth (Home answers 403 with this refusal). */
export const synthOwnedLine = () => i18n._({ id: "Only the synth's maker or an admin can change its look and animations. You can still change your companion's name, voice and personality.", message: "Only the synth's maker or an admin can change its look and animations. You can still change your companion's name, voice and personality." });
/** The refusal of a photo for a synth that is for everyone (Home answers with this English sentence): it names the audience and the two ways forward. */
export const audiencePhotoLine = () => i18n._({ id: "This synth is for everyone, so it can't use a photo. Make it for adults only first, or pick a drawn character.", message: "This synth is for everyone, so it can't use a photo. Make it for adults only first, or pick a drawn character." });
/** One plain sentence for any failure: Home's own sentence when it sent one, otherwise what to check. The synth-only refusal becomes the plain card line. */
export const flowErrorText = (error: unknown) => {
  const line = errorLine(error, networkError());
  if (line.startsWith("This synth is for everyone, so it can't use a photo")) return audiencePhotoLine();
  return line.startsWith("That is part of the synth") ? synthOwnedLine() : line;
};
