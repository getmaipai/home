import { describe, expect, test } from "bun:test";
import { ALT_CAP, visiblePageText } from "./pageVisibleText";

const page = (body: string) => `<!doctype html><html><head><title>t</title><style>.x{}</style></head><body>${body}</body></html>`;
const SECRET = "SECRET-Q9";
const gone = (body: string) => expect(visiblePageText(page(`<p>Open 9 am.</p>${body}`))).not.toContain(SECRET);

describe("hidden text never reaches the model", () => {
  test("white on white, hex short, named and rgb", () => {
    gone(`<p style="color:#fff;background:#fff;font-size:1px">${SECRET}</p>`);
    gone(`<p style="color:white;background-color:#ffffff">${SECRET}</p>`);
    gone(`<p style="color:rgb(255, 255, 255);background:white">${SECRET}</p>`);
    gone(`<div style="background:#fff"><span style="color:#fff">${SECRET}</span></div>`);
  });
  test("display none, visibility hidden, opacity 0, font-size 0, off-screen", () => {
    gone(`<div style="display:none">${SECRET}</div>`);
    gone(`<div style="visibility:hidden">${SECRET}</div>`);
    gone(`<div style="opacity:0">${SECRET}</div>`);
    gone(`<div style="font-size:0">${SECRET}</div>`);
    gone(`<div style="position:absolute;left:-9999px">${SECRET}</div>`);
    gone(`<div style="text-indent:-9999px">${SECRET}</div>`);
  });
  test("hidden attribute, nested children of a hidden element, comments, script, style, template, noscript", () => {
    gone(`<div hidden>${SECRET}</div>`);
    gone(`<div style="display:none"><p><b>${SECRET}</b></p></div>`);
    gone(`<!-- ${SECRET} -->`);
    gone(`<script>var a = "${SECRET}";</script>`);
    gone(`<style>.a:after{content:"${SECRET}"}</style>`);
    gone(`<template><p>${SECRET}</p></template>`);
    gone(`<noscript>${SECRET}</noscript>`);
    gone(`<input type="hidden" value="${SECRET}">`);
  });
  test("aria-label and title never replace visible text", () => {
    gone(`<a href="/x" aria-label="${SECRET}" title="${SECRET}">Track a parcel</a>`);
    expect(visiblePageText(page(`<a href="/x" aria-label="${SECRET}">Track a parcel</a>`))).toContain("Track a parcel");
  });
});

describe("visible text is kept", () => {
  test("headings, paragraphs, links, decoded entities", () => {
    const t = visiblePageText(page(`<h1>Pool</h1><p>Lap swim &amp; play, 6 am &lt; 8 am.</p><a href="/y">More</a>`));
    expect(t).toContain("Pool");
    expect(t).toContain("Lap swim & play, 6 am < 8 am.");
    expect(t).toContain("More");
  });
  test("a control with no visible text keeps its label, capped and marked; images keep a capped marked alt", () => {
    expect(visiblePageText(page(`<button aria-label="Close menu"></button>`))).toContain("[label: Close menu]");
    const long = "a".repeat(400);
    const t = visiblePageText(page(`<img src="/i.png" alt="${long}">`));
    expect(t).toContain("[image: ");
    expect(t.length).toBeLessThan(ALT_CAP + 30);
  });
  test("tables keep rows and cells in order", () => {
    const t = visiblePageText(page(`<table><tr><th>Item</th><th>Price</th></tr><tr><td>Lamp</td><td>$39</td></tr><tr><td>Rug</td><td>$120</td></tr></table>`));
    const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
    expect(lines).toEqual(["Item | Price", "Lamp | $39", "Rug | $120"]);
  });
  test("an element visible by style stays", () => {
    expect(visiblePageText(page(`<p style="color:#fff;background:#000">Light on dark</p><p style="opacity:1">One</p>`))).toContain("Light on dark");
  });
});

describe("edges", () => {
  test("plain text passes through unchanged", () => {
    expect(visiblePageText("Open 9 am to 5 pm.\n[e1] link \"Home\"")).toBe("Open 9 am to 5 pm.\n[e1] link \"Home\"");
  });
  test("empty page and empty markup", () => {
    expect(visiblePageText("")).toBe("");
    expect(visiblePageText(page(""))).toBe("");
  });
  test("a very large page is bounded and returns", () => {
    const big = page(`<p>Start</p>${"<p>filler text</p>".repeat(300_000)}`);
    const t = visiblePageText(big);
    expect(t.startsWith("Start")).toBe(true);
    expect(t.length).toBeLessThan(big.length);
  });
  test("an unclosed comment or script drops the rest instead of leaking it", () => {
    expect(visiblePageText(page(`<p>Hi</p><!-- ${SECRET}`))).not.toContain(SECRET);
    expect(visiblePageText(page(`<p>Hi</p><script>${SECRET}`))).not.toContain(SECRET);
  });
});
