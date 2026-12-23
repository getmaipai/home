// INTEG-P1: the shape of one connector type's definition (design 2026-12-22 section 2.1). A type adds one file in this
// folder and one import line in `index.ts`; the setup framework (discovery, confirm, test, reauth, options) reads only this.
import type { ConnectorType } from "@/lib/connectors/instances";

/** The closed list of things Test can say is wrong. Each maps to plain copy in `problemCopy`. */
export type Problem = "unreachable" | "bad_login" | "needs_2fa" | "tls_unpinned" | "too_old" | "over_privileged" | "no_access";
export const PROBLEMS: readonly Problem[] = ["unreachable", "bad_login", "needs_2fa", "tls_unpinned", "too_old", "over_privileged", "no_access"];

/** What a probe of an address learns, before any instance exists. `uniqueId` is the service's own id (never the IP). */
export type Identity = { uniqueId: string; version: string; label: string };

/** What Test returns. `ok` is false only when Home cannot use the service; a warning (over_privileged) keeps `ok` true. */
export type TestResult = { ok: boolean; role: string; overPrivileged?: string; features: string[]; problem?: Problem; /** The signed-in account's name, for the Test line. */ account?: string; version?: string; /** The server certificate's SHA-256 fingerprint, offered when it is not pinned yet. */ fingerprint?: string };

/** A service seen on the network, before the person confirms it. `uniqueId` is the dedupe key; `address` may change. */
export type Announce = { uniqueId: string; label: string; address: string; version: string };

export type Discovery =
  | { kind: "zeroconf"; serviceType: string; /** Reads the announce's TXT record into an Announce, or null to skip it. */ parse: (service: ZeroconfService) => Announce | null }
  | { kind: "ssdp"; match: (reply: SsdpReply) => Announce | null }
  | { kind: "gdm"; parse: (reply: GdmReply) => Announce | null }
  | { kind: "none" };

export type ZeroconfService = { name: string; host: string; port: number; addresses: string[]; txt: Record<string, string> };
export type SsdpReply = { usn: string; location: string; server: string; headers: Record<string, string> };
export type GdmReply = { address: string; fields: Record<string, string> };

/** What a type's own network calls need. Production fills these in; tests pass fakes. */
// INTEG-P9: over https the certificate is trusted only by its stored SHA-256 fingerprint (`pin`). `peerFingerprint` reads what
// the server offers now, uppercase colon-separated, or null when it cannot.
export type Connection = { address: string; token: string; fetch?: typeof fetch; pin?: string; peerFingerprint?: (address: string) => Promise<string | null> };

export type SetupStep = { id: string; kind: "address" | "token" | "login" | "choose"; title: string };

export type ConnectorDefinition = {
  type: ConnectorType;
  name: string;
  discovery: Discovery[];
  auth: "token" | "ha_oauth" | "login" | "plex_pin" | "dsm_login";
  setup: SetupStep[];
  /** Asks the service who it is. Throws nothing: a failure is `{ problem, fingerprint? }`. */
  identify(conn: Connection): Promise<Identity | { problem: Problem; fingerprint?: string }>;
  test(conn: Connection): Promise<TestResult>;
  reauth?: SetupStep[];
  options?: SetupStep[];
  capabilities: { read: string[]; control: string[]; answer: string[] };
  /** The secret household setting (registered with `secret: true`) that holds this type's token or login; set on confirm and reauth, never returned. */
  credentialKey?: string;
  /** The household setting that holds this type's address, kept in step with confirm and a discovered move. */
  addressKey?: string;
};
