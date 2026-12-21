import { describe, expect, test } from "bun:test";
import { cleanReplyLinks } from "@/lib/turnMachine/replyLinks";

describe("SAFE-07 reply links", () => {
  test("removes an unsupported link while retaining its words", () => {
    expect(cleanReplyLinks("Visit [this page](https://bad.example/path) or https://evil.example/now.", [], []))
      .toBe("Visit this page or `https://evil.example/now.`");
  });

  test("allows exact URLs, path descendants, and links from the person's text", () => {
    const allowed = ["https://good.example/articles/one"];
    expect(cleanReplyLinks("https://good.example/articles/one and https://good.example/articles/one/more", allowed, []))
      .toBe("https://good.example/articles/one and https://good.example/articles/one/more");
    expect(cleanReplyLinks("https://good.example.evil/articles/one", allowed, [])).toBe("`https://good.example.evil/articles/one`");
  });

  test("leaves links inside fenced and inline code exactly as written", () => {
    const text = "Run `curl http://localhost:3000/x`\n```sh\ncurl http://localhost:3000/x\n```";
    expect(cleanReplyLinks(text, [], [])).toBe(text);
  });

  test("backticks unsupported bare URLs, including www and URLs with schemes", () => {
    expect(cleanReplyLinks("https://bad.example/a and www.bad.example/b and bad.example/c", [], []))
      .toBe("`https://bad.example/a` and `www.bad.example/b` and bad.example/c");
  });

  test("leaves ordinary dotted names untouched", () => {
    for (const value of ["config.json", "node.js", "U.S.", "v1.2.beta"]) {
      expect(cleanReplyLinks(value, [], [])).toBe(value);
    }
  });

  test("matches allowed paths on segment boundaries", () => {
    const allowed = ["https://good.example/a"];
    expect(cleanReplyLinks("https://good.example/a/b https://good.example/ab", allowed, []))
      .toBe("https://good.example/a/b `https://good.example/ab`");
  });
});
