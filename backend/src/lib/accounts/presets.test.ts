/** PRESET-01: the preset list and the admin-defined other server. Tests use
 * an in-memory PresetStore, so no DB and no settings registration needed. */

import { expect, test } from "bun:test";

import { ICLOUD_CALDAV_PRESET } from "./caldav";
import { GOOGLE_CALDAV_PRESET, GOOGLE_IMAP_PRESET, GOOGLE_SMTP_PRESET } from "./google";
import { ICLOUD_PRESET, ICLOUD_SMTP_PRESET } from "./imap";
import {
  FASTMAIL_CALDAV_PRESET,
  FASTMAIL_IMAP_PRESET,
  FASTMAIL_SMTP_PRESET,
  PresetError,
  resolvePreset,
  setOtherServerPreset,
  validateOtherServer,
  type PresetStore,
} from "./presets";

/** In-memory store; value stays undefined until a write. */
function memoryStore(): PresetStore & { current: unknown } {
  const store = {
    current: undefined as unknown,
    read() {
      return store.current;
    },
    write(value: unknown) {
      store.current = value;
    },
  };
  return store;
}

const OWNER = { role: "owner" };
const ADMIN = { role: "admin" };

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    imapHost: "mail.example.com",
    imapPort: 993,
    smtpHost: "mail.example.com",
    smtpPort: 465,
    ...overrides,
  };
}

function expectKind(fn: () => unknown, kind: PresetError["kind"]): void {
  try {
    fn();
    expect("no throw").toBe(`expected ${kind}`);
  } catch (err) {
    expect(err).toBeInstanceOf(PresetError);
    expect((err as PresetError).kind).toBe(kind);
    // The message is the kind only: never echo input.
    expect((err as Error).message).toBe(kind);
  }
}

test("a member, a teen and a child cannot set the other server; owner and admin can", () => {
  for (const role of ["adult", "teen", "child"]) {
    const store = memoryStore();
    expectKind(() => setOtherServerPreset({ role }, validInput(), store), "forbidden");
    // The store stays empty.
    expect(store.read()).toBeUndefined();
  }
  const store = memoryStore();
  setOtherServerPreset(OWNER, validInput(), store);
  expect(store.read()).toBeDefined();
  setOtherServerPreset(ADMIN, validInput({ smtpPort: 587 }), store);
  expect(store.read()).toEqual(validateOtherServer(validInput({ smtpPort: 587 })));
});

test("plain-text ports and tls false are refused", () => {
  expectKind(() => validateOtherServer(validInput({ imapPort: 143 })), "plain_text");
  expectKind(() => validateOtherServer(validInput({ smtpPort: 25 })), "plain_text");
  expectKind(() => validateOtherServer(validInput({ smtpPort: 143 })), "plain_text");
  expectKind(() => validateOtherServer(validInput({ imapPort: 80, smtpPort: 80 })), "plain_text");
  expectKind(() => validateOtherServer(validInput({ imapPort: 110 })), "plain_text");
  expectKind(() => validateOtherServer(validInput({ tls: false })), "plain_text");
  // The implicit-TLS/STARTTLS ports are accepted.
  expect(validateOtherServer(validInput({ smtpPort: 587 })).smtpPort).toBe(587);
});

test("fastmail resolves to the fastmail presets with password auth", () => {
  const resolved = resolvePreset("fastmail", memoryStore());
  expect(resolved).not.toBeNull();
  const preset = resolved!;
  expect(preset.imap).toEqual(FASTMAIL_IMAP_PRESET);
  expect(preset.imap.host).toBe("imap.fastmail.com");
  expect(preset.imap.port).toBe(993);
  expect(preset.imap.secure).toBe(true);
  expect(preset.smtp).toEqual(FASTMAIL_SMTP_PRESET);
  expect(preset.smtp.host).toBe("smtp.fastmail.com");
  expect(preset.smtp.port).toBe(465);
  expect(preset.smtp.secure).toBe(true);
  expect(preset.caldav).toEqual(FASTMAIL_CALDAV_PRESET);
  expect(preset.caldav?.serverUrl).toBe("https://caldav.fastmail.com/dav/");
  expect(preset.auth).toBe("password");
});

test("other: unset resolves null; an admin-set host resolves with TLS on; bad hosts and http caldav are refused", () => {
  const store = memoryStore();
  expect(resolvePreset("other", store)).toBeNull();

  setOtherServerPreset(ADMIN, validInput(), store);
  const preset = resolvePreset("other", store);
  expect(preset).not.toBeNull();
  expect(preset!.imap).toEqual({ host: "mail.example.com", port: 993, secure: true });
  expect(preset!.smtp.secure).toBe(true);
  expect(preset!.smtp.smtpSavesSent).toBe(false);
  expect(preset!.smtp.sentFolder).toBe("Sent");
  expect(preset!.caldav).toBeNull();
  expect(preset!.auth).toBe("password");

  // A host with a scheme or a slash is refused.
  expectKind(() => setOtherServerPreset(ADMIN, validInput({ imapHost: "https://mail.example.com" }), store), "invalid_host");
  expectKind(() => setOtherServerPreset(ADMIN, validInput({ smtpHost: "mail.example.com/inbox" }), store), "invalid_host");
  // An http caldav url is refused.
  expectKind(() => setOtherServerPreset(ADMIN, validInput({ caldavUrl: "http://caldav.example.com/dav/" }), store), "invalid_url");
  // An https caldav url is kept.
  setOtherServerPreset(ADMIN, validInput({ caldavUrl: "https://caldav.example.com/dav/" }), store);
  expect(resolvePreset("other", store)!.caldav).toEqual({ serverUrl: "https://caldav.example.com/dav/" });
});

test("icloud and google resolve to the existing constants", () => {
  const icloud = resolvePreset("icloud", memoryStore());
  expect(icloud).not.toBeNull();
  expect(icloud!.imap).toBe(ICLOUD_PRESET);
  expect(icloud!.smtp).toBe(ICLOUD_SMTP_PRESET);
  expect(icloud!.caldav).toBe(ICLOUD_CALDAV_PRESET);
  expect(icloud!.auth).toBe("password");

  const google = resolvePreset("google", memoryStore());
  expect(google).not.toBeNull();
  expect(google!.imap).toBe(GOOGLE_IMAP_PRESET);
  expect(google!.smtp).toBe(GOOGLE_SMTP_PRESET);
  expect(google!.caldav).toBe(GOOGLE_CALDAV_PRESET);
  expect(google!.auth).toBe("oauth");
});
