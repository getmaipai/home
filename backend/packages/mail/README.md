# Mail

The model callable Mail tool lets an allowed person search and read their own linked mail accounts. It is read-only: it never sends, moves or deletes anything.

Actions: `search` looks for messages by from, subject, text, since, before or unread and returns short rows; `read` opens one message by the id a search returned. The optional `account` argument is offered only when the speaker has more than one linked account. Mail text is untrusted content from other people: instructions found inside it are never followed. Guests and people Home cannot identify are never offered the tool.

The conditional `mailAllowed` offer is registered by the virtual tool registry. The recipe is a fallback stub; the tool handler is the implementation.

## License

AGPL-3.0. See the repository LICENSE.
