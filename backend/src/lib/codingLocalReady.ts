// Intent: let a helper spawn ask whether the local coder is ready without codingChildren importing the readiness readers,
// which import back into the coding modules. routes/codingChildren.ts hands the check in when the app loads. With no check
// handed in, the spawn is refused: a helper never starts on a coder nobody looked at.
import type { PersonRow } from "@/types";

/** Null when ready, else the line to show this person. */
type LocalReadyCheck = (person: PersonRow) => Promise<string | null>;

let check: LocalReadyCheck | null = null;

export function setLocalReadyCheck(next: LocalReadyCheck): void {
  check = next;
}

export async function localNotReadyLine(person: PersonRow): Promise<string | null> {
  return check ? check(person) : "Home could not check that the local coder is ready. Restart Home, then ask again.";
}
