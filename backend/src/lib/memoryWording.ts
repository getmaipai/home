// memory-r4 B4: an explicit save ("remember that my sister's name is Lena") is stored with the speaker named in it, so the
// Memory page and the card read "Sage's sister's name is Lena", not a sentence about nobody. Conservative: only the forms that
// rewrite without a verb to conjugate; any other first person gets a "<Name> says:" prefix. No memory text is logged here.
export function nameTheSpeaker(text: string, name: string): string {
  const possessive = `${name}'s`;
  let out = text.replace(/\bmy\b/gi, possessive);
  out = out.replace(/\bI(?:'m| am)\b/g, `${name} is`).replace(/\bI(?:'ve| have)\b/g, `${name} has`);
  out = out.replace(/\bI live\b/g, `${name} lives`).replace(/\bI work\b/g, `${name} works`).replace(/\bI own\b/g, `${name} owns`);
  if (/\b(?:I|me|myself)\b/.test(out)) out = `${name} says: ${text}`;
  return out;
}
