import { asc } from "drizzle-orm";
import { db } from "@/db";
import { robotAddressedDecisions } from "@/db/schema";

export interface AddressedReplayRow {
  step: string;
  label: string | null;
}

export interface AddressedReplayScore {
  addressed: number;
  answeredAddressed: number;
  notAddressed: number;
  answeredNotAddressed: number;
  answeredOfAddressed: number;
  answeredOfNot: number;
  verdict: "PASS" | "FAIL";
}

export function scoreRows(rows: AddressedReplayRow[]): AddressedReplayScore {
  // The log labels two kinds of mistake: a silence the person repeated through ("miss": it was aimed at the robot and
  // the robot ignored it) and a reply the person pushed back on ("false_reply": it was not aimed at the robot).
  // Unlabeled answers count as aimed; unlabeled silences count as not aimed. Both are estimates from stored decisions.
  const addressedRows = rows.filter((row) => (row.step === "answer" && row.label !== "false_reply") || (row.step === "ignore" && row.label === "miss"));
  const notAddressedRows = rows.filter((row) => row.label === "false_reply" || (row.step === "ignore" && row.label === null));
  const answeredAddressed = addressedRows.filter((row) => row.step === "answer").length;
  const answeredNotAddressed = notAddressedRows.filter((row) => row.step === "answer").length;
  const answeredOfAddressed = addressedRows.length ? answeredAddressed / addressedRows.length : 0;
  const answeredOfNot = notAddressedRows.length ? answeredNotAddressed / notAddressedRows.length : 0;
  return {
    addressed: addressedRows.length,
    answeredAddressed,
    notAddressed: notAddressedRows.length,
    answeredNotAddressed,
    answeredOfAddressed,
    answeredOfNot,
    verdict: answeredOfAddressed >= 0.90 && answeredOfNot <= 0.05 ? "PASS" : "FAIL",
  };
}

export function addressedReplayReport(score: AddressedReplayScore): string {
  return [
    "Scored stored decisions only: rows carry no input text to replay.",
    `Answered of addressed: ${(score.answeredOfAddressed * 100).toFixed(1)}% (${score.answeredAddressed}/${score.addressed})`,
    `Answered of not addressed: ${(score.answeredOfNot * 100).toFixed(1)}% (${score.answeredNotAddressed}/${score.notAddressed})`,
    `Verdict: ${score.verdict}`,
  ].join("\n");
}

if (import.meta.main) {
  const rows = db.select({ step: robotAddressedDecisions.step, label: robotAddressedDecisions.label })
    .from(robotAddressedDecisions).orderBy(asc(robotAddressedDecisions.at)).all();
  console.log(addressedReplayReport(scoreRows(rows)));
}
