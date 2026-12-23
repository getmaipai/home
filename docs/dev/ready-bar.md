# Ready bar and what still works when a part is missing

Developer reference. Seven checks that must pass before anyone calls a change ready, each with its command, and a table of what Home does when a part is missing, read from the code. Run the commands from your own worktree.

## Ready bar

Nothing is called ready until every line below is true. A check that was not run counts as failed, and "it compiles" is not one of them.

| Check | Command | Passes when |
|---|---|---|
| The checkout is current | `bash scripts/fresh-check.sh` | It prints one line and exits 0. STALE means start a new worktree before reading code. |
| The change is proven | `bash scripts/verify.sh code` (or `ui`, or `docs`) | It prints one result line and exits 0. Name the mode in the commit. |
| The tests beside the change pass | `bash scripts/test-changed.sh` | It exits 0 on the files you changed. |
| The hub starts on this commit | `bash scripts/boot-check.sh` | It exits 0 after "Home server ready." (about 30 seconds, scratch data, never the live hub). |
| A UI change was opened and looked at | `bun run dev`, then `bash scripts/dev.sh url` | You opened the screen at desktop and phone width and judged the screenshot. |
| The change is landed | `bash scripts/land.sh` | The lander fast-forwards `main`. Then `bash scripts/pipeline.sh status` shows no failure. |
| You can say where it is | `bash scripts/where.sh` | It names local, GitHub `main`, release tag and live hub separately. |

For a live hub, also run `bash scripts/ship.sh status` before saying the hub is up, down or healthy. A ship stops the hub for a few minutes while it installs; that is not an outage.

## What still works when a part is missing

Each row cites the code the words come from. A row is left out when the code does not settle it. The person sees the adult wording; teens and children get shorter lines in the same file.

| Part missing | What still works | What stops | What the person sees |
|---|---|---|---|
| Chat engine down (Stack answers, the engine is stopped or failed to start) | Home itself keeps answering and reports the state in health; the other Stack roles are read separately (`backend/src/lib/roleHealth.ts`, `healthSnapshot.ts`) | Chat replies. Send is held | Under the box: "Your message is saved. Back soon." If the engine was never installed: "The AI isn't installed. Ask an owner." A reply cut off mid-way: "That reply didn't finish. Send it again in a moment." (`backend/src/lib/failureCopy.ts`) |
| Stack down (Home cannot reach it) | Home keeps running. Admins are told, and Home asks the system service manager to start the Stack after 60 seconds (`backend/src/lib/stackSelfHeal.ts`) | Chat, pictures, video, songs and voices | First minute: "One moment. Back soon." After 60 seconds: "The AI isn't answering." with a **Check Repairs** link. A reply that was in flight: "I can't reach the AI on this computer. Check it's running, then try again." (`healthSnapshot.ts`, `failureCopy.ts`) |
| Search engine down (the SearXNG address does not answer) | The answer. A failed tool never fails the reply (`docs/design/RULES.md`, rule 6). For adults, search falls back to Wikipedia (`backend/src/lib/packageHost.ts`) | Live web results | Nothing in the chat for the fallback. Admins get a Repairs row: "Web search can't reach your SearXNG instance" (`backend/src/lib/searchHealthState.ts`) |
| Speech model missing or failing (listening) | Typing a message. Spoken replies are a separate part | Listening to the microphone | "Home can't hear you right now. Type your message instead, or open Repairs to check it." (`backend/src/routes/stt.ts`, `backend/src/lib/sttSession.ts`, `failureCopy.ts`) |
| Robot offline | The hub and every person's chat. Pairing is kept | Anything sent to that robot, such as a self-test | After 10 minutes with no check-in, admins get "{name} has been offline for 10 minutes." once. A command answers 409: "This robot is offline. Check that it is on and on your Wi-Fi, then try again." (`backend/src/lib/robotOfflineWatch.ts`, `notificationTypes.ts`, `backend/src/routes/devices.ts`, `apiErrorCopy.ts`) |
| Disk full (the Stack reports disk level critical) | Chat is not switched off by this reading. Spoken voices keep working | Making pictures, video and songs | The control is disabled with: "That could not finish. Ask an admin for help, then try again." Teens and children: "That is paused for now." (`roleHealth.ts` `makingHealth`, `failureCopy.ts`) |

Camera offline is not a row: the code reads a robot's camera only as part of the robot, so the robot row covers it.

If you add a fallback, add its row here in the same commit and cite the file.

## Related

- [Break-glass](break-glass.md): sign-in broken, restoring a backup, stopping a runaway job.
- [Dev jobs](dev-jobs.md) and [delivery pipeline](delivery-pipeline.md).
