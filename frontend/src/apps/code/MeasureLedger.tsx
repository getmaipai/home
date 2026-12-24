// CODE-14: a measure-first session's ledger (what was measured, changed and checked) and the list of fixes nothing proved. Shown in the Changes tab.
import { i18n } from "@lingui/core";
import type { CodeSession } from "./codeApi";
import { Stack } from "./layout";

type Ledger = NonNullable<CodeSession["ledger"]>;
type Pending = NonNullable<CodeSession["not_verified"]>;

const verbWord = (verb: Ledger["entries"][number]["verb"]): string => {
  switch (verb) {
    case "measure": return i18n._({ id: "Measured", message: "Measured" });
    case "fix": return i18n._({ id: "Changed", message: "Changed" });
    case "verify": return i18n._({ id: "Checked", message: "Checked" });
    default: return i18n._({ id: "Noted", message: "Noted" });
  }
};

export function MeasureLedger({ ledger, notVerified }: { ledger: Ledger; notVerified: Pending }) {
  return (
    <Stack gap="tight" data-slot="code-ledger">
      <h3 className="text-body font-semibold">{i18n._({ id: "Ledger", message: "Ledger" })}</h3>
      {ledger.entries.length === 0
        ? <p className="text-body text-muted-foreground">{i18n._({ id: "Nothing was measured yet, so nothing is verified.", message: "Nothing was measured yet, so nothing is verified." })}</p>
        : <Stack as="ol" gap="tight">{ledger.entries.map((entry) => <li key={entry.n} className="text-body">{`${entry.n}. ${verbWord(entry.verb)}: ${entry.text}`}{entry.evidence ? <span className="text-muted-foreground">{` (${entry.evidence})`}</span> : null}</li>)}</Stack>}
      {notVerified.length ? <>
        <h3 className="text-body font-semibold">{i18n._({ id: "Not verified", message: "Not verified" })}</h3>
        <Stack as="ul" gap="tight">{notVerified.map((item) => <li key={item.n} className="text-body">{`${item.text}: ${item.reason}`}</li>)}</Stack>
      </> : null}
    </Stack>
  );
}
