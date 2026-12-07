// memory-r4 B4: an explicit save keeps the person's own sentence, with the speaker named in it.
import { describe, expect, test } from "bun:test";
import { nameTheSpeaker } from "@/lib/memoryWording";

describe("nameTheSpeaker", () => {
  test("my becomes the speaker's, I am becomes is, I have becomes has", () => {
    expect(nameTheSpeaker("my sister's name is Lena", "Sage")).toBe("Sage's sister's name is Lena");
    expect(nameTheSpeaker("I'm allergic to penicillin", "Sage")).toBe("Sage is allergic to penicillin");
    expect(nameTheSpeaker("I am a teacher", "Sage")).toBe("Sage is a teacher");
    expect(nameTheSpeaker("I have two dogs", "Sage")).toBe("Sage has two dogs");
    expect(nameTheSpeaker("my dog is Biscuit and I live in Ohio", "Sage")).toBe("Sage's dog is Biscuit and Sage lives in Ohio");
  });
  test("a sentence that already names someone, or has no first person, is left alone", () => {
    expect(nameTheSpeaker("Sage's truck is a Subaru", "Sage")).toBe("Sage's truck is a Subaru");
    expect(nameTheSpeaker("the wifi note is on the fridge", "Sage")).toBe("the wifi note is on the fridge");
  });
  test("any other first-person verb falls back to a said-prefix", () => {
    expect(nameTheSpeaker("I prefer metric units", "Sage")).toBe("Sage says: I prefer metric units");
  });
});
