// One definition of how a quoted selection travels inside a sent message, for Chat and Code.
export function withQuote(quote: unknown, typed: string): string {
  const text = typeof quote === "object" && quote !== null && "text" in quote && typeof quote.text === "string" ? quote.text : "";
  if (!text.trim()) return typed;
  const quoted = `> ${text.replace(/\r\n?/g, "\n").split("\n").join("\n> ")}`;
  return [quoted, typed].filter(Boolean).join("\n\n");
}

/** The reverse, for a stored message: the leading quoted lines apart from the words typed under them. */
export function splitQuote(message: string): { text: string; quote?: { text: string; messageId: string } } {
  const found = /^((?:> .*\n)*> .*)\n\n([\s\S]+)$/.exec(message);
  if (!found) return { text: message };
  // The stored words do not say which message was quoted, so the id is empty.
  return { text: found[2]!, quote: { text: found[1]!.replace(/^> /gm, ""), messageId: "" } };
}
