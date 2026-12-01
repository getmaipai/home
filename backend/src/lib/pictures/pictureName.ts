/** The Library title of a made picture: the person's own words (the prompt's first 60 characters, one line), not "Generated picture". A job that made several pictures numbers them. */
export function pictureName(prompt: string, index = 0, count = 1): string {
  const line = prompt.replace(/\s+/g, " ").trim();
  // A prompt Home wrote around the person's words ("Create a head-and-shoulders portrait of X, ...") is named after X.
  const wrapped = /^Create an? [^,]{0,60}? of (.+?)(?:,|\.|$)/i.exec(line) ?? /^An establishing view of (.+?)(?:,|\.|$)/.exec(line) ?? /^(.+?), shown alone and centered/.exec(line);
  const words = (wrapped?.[1] ?? line).trim();
  const title = words.length > 60 ? `${words.slice(0, 59).trimEnd()}…` : words;
  if (!title) return "Generated picture";
  return count > 1 ? `${title} (${index + 1})` : title;
}
