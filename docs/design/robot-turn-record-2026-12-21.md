# The robot turn record may keep the words (2026-12-21)

ROBOT-TRACE-02. Jesse needs to see what Home heard and said when a robot did not answer. Owner's answer on
2026-12-21 to "Should the trace record the words said?": yes, only while the switch is on.

**Decision.** The turn record of ROBOT-TRACE-01 may hold the words heard and the words said back, as a narrow
exception to rules 6a and I2, and to I1's "never stored or logged" for an overheard line.

| Limit | How |
|---|---|
| Only while `diagnostics.turn_trace` is on, off by default | read per turn; off writes nothing |
| Local files only | `diagnostics/robot-turns.json` and `.txt` on the hub, `/tmp/maipai-turns.log` on the robot; not the admin API, a log, a page or a backup |
| Deleted when switched off | the hub's at once, the robot's at the next line it hears or its restart |
| Bounded | hub: 100 turns, 24 hours; robot: 100 lines, until restart |
| Readable by admins only | hub files are 0600 plus a read grant for the computer's admin group |
| Adults only | no words when the robot's person or controls are child or teen, or after a child, teen or unknown-age person's voice is recognized in the call; none for a line whose speaker check could not run |

**Known limits.** Home can only recognize a child's voice if it met the child at home with learning on; household voice
prints are adults'. Any other child speaking to an adult's robot is recorded like anyone else at that robot. A line judged
not meant for the robot, including television, is recorded: seeing it is how "why did it not answer" is read back.

**Unchanged.** Every child and safety gate, the reply a person gets, and what a child or teen's robot records (no words).

## Supersedes

The "no words" statement of ROBOT-TRACE-01 (in `docs/dev/robot-turn-trace.md` and the code), for adult turns only.
