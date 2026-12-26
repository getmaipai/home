// S12: a picture sent with a message comes back on that message's row; other files and other texts do not.
import { afterEach, describe, expect, test } from "bun:test";
import type { ThreadMessageLike } from "@assistant-ui/react";
import { rememberSentFiles, resetSentFiles, sentFor, withSentFiles as withSent } from "./codeSentFiles";

afterEach(() => resetSentFiles());
const withSentFiles = (id: string, rows: ThreadMessageLike[]) => withSent(sentFor(id), rows);
const user = (id: string, text: string): ThreadMessageLike => ({ id, role: "user", content: [{ type: "text", text }] });
const picture = { name: "pic.png", contentType: "image/png", src: "blob:sent-1" };

describe("pictures on sent messages", () => {
  test("the sent picture is put on the user row with the same text", () => {
    rememberSentFiles("s1", "Look at this", [picture]);
    const rows = withSentFiles("s1", [user("m1", "Fix it."), user("m2", "Look at this")]);
    expect(rows[0]!.attachments).toBeUndefined();
    const attachment = rows[1]!.attachments![0]!;
    expect(attachment.type).toBe("image");
    expect(attachment.name).toBe("pic.png");
    expect(attachment.content).toEqual([{ type: "image", image: "blob:sent-1" }]);
  });
  test("a file that is not a picture is not remembered, and another session sees nothing", () => {
    rememberSentFiles("s1", "Read this", [{ name: "a.txt", contentType: "text/plain", src: "" }]);
    expect(withSentFiles("s1", [user("m1", "Read this")])[0]!.attachments).toBeUndefined();
    rememberSentFiles("s1", "Look", [picture]);
    expect(withSentFiles("s2", [user("m1", "Look")])[0]!.attachments).toBeUndefined();
  });
  test("two sends of the same words each get their own picture, newest to newest", () => {
    rememberSentFiles("s1", "Again", [{ ...picture, src: "blob:a" }]);
    rememberSentFiles("s1", "Again", [{ ...picture, src: "blob:b" }]);
    const rows = withSentFiles("s1", [user("m1", "Again"), user("m2", "Again")]);
    expect(rows[0]!.attachments![0]!.content).toEqual([{ type: "image", image: "blob:a" }]);
    expect(rows[1]!.attachments![0]!.content).toEqual([{ type: "image", image: "blob:b" }]);
  });
});
