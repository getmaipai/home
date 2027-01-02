// The HTML preview's cleaner (security review of 2027-01-02): whatever a page holds, what leaves is listed parts only, when read the way a browser reads it.
import { describe, expect, test } from "bun:test";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { stillCss, stillHtml, STILL_POLICY } from "@/lib/codingStillPage";

/** Every element and attribute a browser would see past Home's own opening lines, as "tag" and "tag name=value". */
function seen(page: string): string[] {
  const out: string[] = [];
  const walk = (node: DefaultTreeAdapterTypes.Node) => {
    if ("tagName" in node) { out.push(node.tagName); for (const a of node.attrs) out.push(`${node.tagName} ${a.name}=${a.value}`); }
    if ("childNodes" in node) node.childNodes.forEach(walk);
  };
  expect(page.startsWith(STILL_POLICY)).toBe(true);
  walk(parse(page, { scriptingEnabled: false }));
  const own = ["meta", "meta charset=utf-8", "meta", "meta http-equiv=Content-Security-Policy"];
  return out.filter((line) => !own.includes(line) && !line.startsWith("meta content=default-src 'none'"));
}
const HARMFUL = /^(?:link|meta|script|iframe|object|embed|base|svg|math|set|animate\w*|form|input|button|template|noscript|audio|video|source)\b|^\S+ (?:on\w+|href|xlink:href|src|srcset|action|formaction|ping|srcdoc|background|http-equiv|attributename|poster)=/i;
const harmful = (page: string) => seen(stillHtml(page)).filter((line) => HARMFUL.test(line));
const OUT = "http://192.0.2.9/collect?data=x";

describe("nothing that acts gets through", () => {
  const link = `<link rel=prerender href="${OUT}">`;
  const cases: Record<string, string> = {
    "a style opened inside nested SVG and MathML": `<svg><math><mtext><style></svg><p>x</p>${link}`,
    "the same with a title": `<svg><desc><title></svg><p>x</p>${link}</title>`,
    "a style inside SVG": `<svg><style><!--</style>${link}--></svg>`,
    "a comment inside a MathML style": `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">`,
    "CDATA in foreign markup": `<svg><![CDATA[><img src=x onerror=x()>]]>${link}</svg>`,
    "an annotation that holds HTML": `<math><annotation-xml encoding="text/html"><style></math>${link}`,
    "a noscript that closes inside an attribute": `<noscript><p title="</noscript>${link.replaceAll('"', "&quot;")}"></noscript>${link}`,
    "text-only tags": `<noembed><p title="</noembed>${link}"></noembed><xmp><p title="</xmp>${link}"></xmp><textarea></textarea>${link}<title></title>${link}`,
    "a select and a template": `<select><template><style></template></select>${link}<template>${link}</template>`,
    "plaintext": `<plaintext>${link}`,
    "a half-open tag": `${link}<link rel=prerender href="${OUT}" `,
    "an animated link address": `<svg><a><set attributeName="href" to="${OUT}"/><animate attributeName="href" values="${OUT}"/><text>go</text></a></svg>`,
    "ordinary links, handlers and forms": `<a href="${OUT}" ping="${OUT}" onclick="x()">go</a><form action="${OUT}"><input autofocus onfocus=x()><button formaction="${OUT}">s</button></form>`,
    "loads": `<img src="${OUT}" srcset="${OUT} 2x"><picture><source srcset="${OUT}"></picture><video poster="${OUT}" src="${OUT}"></video><table background="${OUT}"><tr><td>c</table><meta http-equiv=refresh content="0;url=${OUT}"><base href="${OUT}"><iframe srcdoc="<script>x()</script>"></iframe>`,
    "an SVG picture": `<img src="data:image/svg+xml,<svg/>">`,
  };
  for (const [name, page] of Object.entries(cases)) test(name, () => {
    expect(harmful(page)).toEqual([]);
    expect(stillHtml(page)).not.toContain(`="${OUT}`);
  });

  test("any order of the pieces that confuse a parser", () => {
    const parts = ["<svg>", "</svg>", "<math>", "</math>", "<mtext>", "<style>", "</style>", "<title>", "</title>", "<table>", "<select>", "<noscript>", "</noscript>", "<!--", "-->", "<p>", "<desc>", "<foreignObject>", "<![CDATA[", "]]>", "<template>", "</template>", "<form>", "<textarea>", "</textarea>", "<xmp>", "'", "\""];
    let seed = 7; const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 3000; round++) {
      const head = Array.from({ length: 1 + next(7) }, () => parts[next(parts.length)]).join("");
      const page = `${head}${link}<a href="${OUT}" onclick=x()>a</a>`;
      expect([page, harmful(page)]).toEqual([page, []]);
    }
  });
});

describe("styles fetch nothing", () => {
  test("addresses go, pictures and fonts inside the file stay", () => {
    for (const css of [`@import "${OUT}";`, `@import url(${OUT};a) screen;`, `p{background:url(${OUT})}`, `p{background:URL( "${OUT}" )}`, `p{background:url('${OUT}`,
      `p{background:\\75 rl(${OUT})}`, `@imp\\6frt "${OUT}";`, `p{background:u\\rl(${OUT})}`, `p{background:url("data:image/png;x\\"),url(${OUT})}`, `/* */@import/**/"${OUT}";`, `p{background:url(//192.0.2.9/collect)}`, `p{background:url("data:image/svg+xml,<svg/>")}`]) {
      expect([css, /192\.0\.2\.9|svg/.test(stillCss(css))]).toEqual([css, false]);
      expect([css, /192\.0\.2\.9|svg/.test(stillHtml(`<style>${css}</style>`).slice(STILL_POLICY.length))]).toEqual([css, false]);
    }
    // The address stays as a plain string here, inside a function no browser knows.
    expect(stillCss(`p{background:image-set("${OUT}" 1x)} p{background:-webkit-image-set("${OUT}" 1x)} p{background:image("${OUT}")}`)).not.toMatch(/image-set|image\(/);
    const kept = `p>a{color:red;background:url("data:image/png;base64,AAAA")} @font-face{src:url(data:font/woff2;base64,AAAA)} @media (width < 600px){p{margin:0}}`;
    expect(stillCss(kept)).toBe(kept);
  });
  test("a sheet cannot close its own tag", () => { expect(stillCss(`p::after{content:"</style><link>"}`)).not.toMatch(/<[a-z/!?]/i); });
});

describe("credentials", () => {
  const halves = ["mai", `pai_${"a1B2".repeat(6)}`] as const;
  for (const [name, between] of Object.entries({ "a removed tag": "<script></script>", "a removed link": "<link>", "a bold tag": "<b></b>", "a bold half": "<b>", "a comment": "<!-- -->", "an unlisted tag": "<x-y></x-y>" })) {
    test(`a key split by ${name} is gone`, () => {
      const still = stillHtml(`<p>before ${halves[0]}${between}${halves[1]} after</p>`);
      const shown = still.slice(STILL_POLICY.length).replace(/<[^>]*>/g, "");
      expect(shown.replace(/\s+/g, " ").trim()).toBe("before [credential removed] after");
    });
  }
  test("a key written with entities, in an attribute or in a style is gone", () => {
    const entity = `&#109;ai${halves[1]}`;
    const still = stillHtml(`<p title="${entity}">${entity}</p><style>p::after{content:"mai/**/";}</style><td>x</td><style>b::after{content:"mai${halves[1]}"}</style>`);
    expect(still).not.toContain("a1B2a1B2");
  });
});

test("an ordinary page keeps its look", () => {
  const still = stillHtml(`<!doctype html><html lang="en" data-theme="x"><head><title>T</title><style>p{color:red}</style></head><body class="b"><h1 id="t">A &lt; B &amp; C</h1><form><p style="color: blue">Hi <em>you</em><br>x</p></form><table><tr><td colspan="2">c</td></tr></table><img alt="dot" src="data:image/png;base64,AAAA"></body></html>`);
  expect(still).toBe(`${STILL_POLICY}<html lang="en" data-theme="x"><style>p{color:red}</style><body class="b"><h1 id="t">A &lt; B &amp; C</h1><p style="color: blue">Hi <em>you</em><br>x</p><table><tbody><tr><td colspan="2">c</td></tr></tbody></table><img alt="dot" src="data:image/png;base64,AAAA"></body></html>`);
});

test("very deep nesting is cleaned, not a crash", () => { expect(stillHtml(`${"<div>".repeat(20_000)}x`)).toContain("x"); });
