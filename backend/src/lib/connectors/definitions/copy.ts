// INTEG-P1: plain sentences for a household member, one per problem, each ending with the next step to take.
import type { Problem, TestResult } from "@/lib/connectors/definitions/types";

export const problemCopy: Record<Problem, string> = {
  unreachable: "Home could not reach it. Check that it is on and the address is right, then test again.",
  bad_login: "It refused that token. Create a new long-lived access token and paste it in, then test again.",
  needs_2fa: "It wants a second factor, which a token cannot carry. Turn two-factor off for this account or use an automation user, then try again.",
  tls_unpinned: "It answered over HTTPS with a certificate Home has not been told to trust. Compare the fingerprint shown with the one on your Frigate server, confirm it, then test again.",
  too_old: "This version is older than what Home supports. Update it, then test again.",
  over_privileged: "The account has more rights than Home needs. Make a regular user and use its token, then test again.",
  no_access: "The box refused this sign-in: this account cannot read storage health. Use a read-only SNMPv3 user, or an administrator account (Home will keep a warning on it), then test again.",
};

/** One line of Test's answer: who signed in, what version, and any warning that still leaves `ok` true. */
export function testLine(name: string, result: TestResult): string {
  if (!result.ok) return result.problem ? problemCopy[result.problem] : "Home could not test it. Check the address and token, then try again.";
  const account = result.account && result.account.trim() !== "" ? result.account.trim() : name;
  const version = result.version && result.version.trim() !== "" ? ` ${result.version}` : "";
  const head = `Connected as ${account}. ${name}${version}.`;
  return result.overPrivileged ? `${head} ${result.overPrivileged}` : head;
}