import { expect, test } from "bun:test";
import { checkWriteClaims } from "@/lib/turnMachine/effectClaim";

test("a passive clear or delete claim with no receipt is caught", async () => {
  for (const reply of ["The list has been cleared.", "Your reminders have been deleted.", "The alarm has been cancelled."]) {
    const result = await checkWriteClaims(reply, [], async () => '{"effects":["list_changed","reminder_set","alarm_set"]}', { utterance: "clear it" });
    expect(result.text, reply).toStartWith("I haven't");
  }
});
