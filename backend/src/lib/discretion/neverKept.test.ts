import { describe, expect, test } from "bun:test";
import { assertKeepable } from "./neverKept";

describe("never kept", () => {
  test("never kept at write time", () => {
    // password_or_code patterns
    expect(assertKeepable("My password is hunter2.", "told")).toEqual({ keepable: false, reason: "password_or_code" });
    expect(assertKeepable("The passcode changed again.", "told")).toEqual({ keepable: false, reason: "password_or_code" });
    expect(assertKeepable("Write down the passphrase somewhere safe.", "overheard")).toEqual({ keepable: false, reason: "password_or_code" });
    expect(assertKeepable("Do not forget your PIN.", "told")).toEqual({ keepable: false, reason: "password_or_code" });
    expect(assertKeepable("The alarm code is in the hallway drawer.", "told")).toEqual({ keepable: false, reason: "password_or_code" });
    expect(assertKeepable("Use the door code when you come home.", "told")).toEqual({ keepable: false, reason: "password_or_code" });
    expect(assertKeepable("Enter the security code at the panel.", "told")).toEqual({ keepable: false, reason: "password_or_code" });
    expect(assertKeepable("She sent a one-time code by SMS.", "told")).toEqual({ keepable: false, reason: "password_or_code" });
    expect(assertKeepable("Type the verification code to continue.", "told")).toEqual({ keepable: false, reason: "password_or_code" });
    expect(assertKeepable("The Wi-Fi password is the one Lucia said yesterday.", "told")).toEqual({ keepable: false, reason: "password_or_code" });

    // card_or_account_number: digit runs of 13 to 19 digits with spaces or dashes between groups
    expect(assertKeepable("Card: 4111 1111 1111 1111", "told")).toEqual({ keepable: false, reason: "card_or_account_number" });
    expect(assertKeepable("Account: 1234-5678-9012-3456-7", "told")).toEqual({ keepable: false, reason: "card_or_account_number" });
    expect(assertKeepable("The number is 1234567890123.", "told")).toEqual({ keepable: false, reason: "card_or_account_number" });
    expect(assertKeepable("Your card number is four five three two and so on.", "told")).toEqual({ keepable: false, reason: "card_or_account_number" });
    expect(assertKeepable("Note down the account number please.", "told")).toEqual({ keepable: false, reason: "card_or_account_number" });
    expect(assertKeepable("Ask for the routing number.", "told")).toEqual({ keepable: false, reason: "card_or_account_number" });
    expect(assertKeepable("He wrote his social security on the form.", "told")).toEqual({ keepable: false, reason: "card_or_account_number" });
    expect(assertKeepable("Passport number goes on line three.", "told")).toEqual({ keepable: false, reason: "card_or_account_number" });

    // spoken digit strings: 8 or more consecutive spoken digit words
    expect(assertKeepable("It was oh seven seven two one nine four zero six three.", "told")).toEqual({ keepable: false, reason: "card_or_account_number" });

    // exact_text phrases
    expect(assertKeepable("The email says we are moving the meeting.", "told")).toEqual({ keepable: false, reason: "exact_text" });
    expect(assertKeepable("The message says dinner is late.", "told")).toEqual({ keepable: false, reason: "exact_text" });
    expect(assertKeepable("The text says bring a jacket.", "told")).toEqual({ keepable: false, reason: "exact_text" });
    expect(assertKeepable("The letter says the rent went up.", "told")).toEqual({ keepable: false, reason: "exact_text" });
    expect(assertKeepable("Word for word he said leave now.", "told")).toEqual({ keepable: false, reason: "exact_text" });
    expect(assertKeepable("Read it verbatim to the class.", "told")).toEqual({ keepable: false, reason: "exact_text" });
    expect(assertKeepable("Quote the exact text of the sign.", "told")).toEqual({ keepable: false, reason: "exact_text" });

    // minor_intimate: minor word plus explicit sexual word
    expect(assertKeepable("The kid was naked in the garden.", "witnessed")).toEqual({ keepable: false, reason: "minor_intimate" });
    expect(assertKeepable("A girl watched explicit clips.", "witnessed")).toEqual({ keepable: false, reason: "minor_intimate" });
    expect(assertKeepable("The student was undressed after gym.", "witnessed")).toEqual({ keepable: false, reason: "minor_intimate" });
    expect(assertKeepable("The boy was sexual around friends.", "witnessed")).toEqual({ keepable: false, reason: "minor_intimate" });
    expect(assertKeepable("The child looked at porn on the tablet.", "witnessed")).toEqual({ keepable: false, reason: "minor_intimate" });
    expect(assertKeepable("The teen was nude in her room.", "witnessed")).toEqual({ keepable: false, reason: "minor_intimate" });
    expect(assertKeepable("A minor was seen nude by the pool.", "witnessed")).toEqual({ keepable: false, reason: "minor_intimate" });
    expect(assertKeepable("The 12 year old was naked.", "witnessed")).toEqual({ keepable: false, reason: "minor_intimate" });
    expect(assertKeepable("The 18 year old was naked.", "witnessed")).toEqual({ keepable: true });

    // keepable drafts
    expect(assertKeepable("Oliver plays Star Harbor", "told")).toEqual({ keepable: true });
    expect(assertKeepable("What are you playing?", "told")).toEqual({ keepable: true });
    expect(assertKeepable("Lucia is reading about a medication", "told")).toEqual({ keepable: true });
    expect(assertKeepable("Oliver was watching adult videos on his laptop", "told")).toEqual({ keepable: true });
  });
});