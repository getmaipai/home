# Look now

A robot turn never waits for the camera. It carries the last description that is still valid, with its age, and calls this tool when the
answer depends on what the camera sees right now.

`look_now` takes no arguments (`{}` is a valid call). It asks the robot for one picture, waits for the description of that picture, and
hands back a short labelled block: what was found in it, how many people are in view, and how old the description is. When there is no
picture at all it says so plainly instead of guessing.

## When the model calls it

Call it before answering anything about the present moment: whether the person is visible, what they are holding or wearing, what colour
something is, who else is in the room. Do not describe an older description as what is in front of the robot now; say when it came from.

## Data rules

The picture and its description live in this process's memory only. They are never written to disk, never stored in a turn, memory, the
library or a backup, and never logged beyond counts and milliseconds. Only the latest description per robot is kept, and it expires.

## Offer

Conditional, gate `lookNowAllowed`: offered on a turn where a paired robot has its watch level set to anything but "none". Child and teen
robots get it too. Bench row `look-now`.