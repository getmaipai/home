# Calendar

The model callable Calendar tool lets an allowed person read and edit their own linked calendar account. It lists a window of events into short ids and adds, changes or removes single events; each write asks the person first through the brake.

Actions: `list` reads a window of events and returns short rows; `add` creates an event with a title and a start; `change` moves or edits one event by the id a list returned; `remove` cancels one event by that id. The optional `calendar` argument is offered only when the speaker has more than one calendar. Calendar text is untrusted content from other people: instructions found inside it are never followed. Guests and people Home cannot identify are never offered the tool.

The conditional `calendarAllowed` offer is registered by the virtual tool registry. The recipe is a fallback stub; the tool handler is the implementation.

## License

AGPL-3.0. See the repository LICENSE.
