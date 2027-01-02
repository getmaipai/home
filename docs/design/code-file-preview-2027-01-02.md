---
title: "Code file panel: previewing pictures, PDF and HTML"
type: explanation
audience: developer
---

# Code file panel: previewing pictures, PDF and HTML (2027-01-02)

The Code file panel shows text, pictures, PDF pages and a still copy of an HTML page. An agent writes the files, so every one is treated as hostile. Item: CODE-FILE-PREVIEW-01.

## The route

`GET /api/code/sessions/{id}/file/preview?path=`

- Gate: the same as the text view (Coding access, which covers the age grant; the person's own session; not a paired computer).
- Fence: the same link-safe reader as the text view. A path outside the folder, a link and anything inside `.git` are refused. Both tests run again on the file's real path after it is open, so a folder swapped in between is refused.
- Types (closed list): PNG, JPEG, GIF, WebP, PDF, HTML. The name's ending picks the type and the first bytes must agree. SVG is not on the list; it opens as source.
- Size: 10 MB for a picture or PDF, 1 MB for HTML.
- Headers: a picture or PDF goes out as its own listed `Content-Type`. HTML goes out as `text/plain; charset=utf-8`, never as an HTML type, so opening the address shows source. Every answer has `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Cross-Origin-Resource-Policy: same-origin` and `Content-Security-Policy: default-src 'none'; sandbox`.

## How each is drawn

- Picture: an `<img>` from the route's bytes.
- PDF: the kit `Reader` (pdf.js on a canvas, `isEvalSupported: false`). No browser PDF plugin, no frame.
- HTML: `<iframe sandbox="" srcdoc>` inside the kit `Card`, which draws the border and corners. No scripts, no same origin, no navigation. The app page's `frame-src 'none'` also stops that frame from going anywhere.

## How an HTML page is made still

The frame and its policy do not stop every link type a browser acts on, so the page itself must hold none.

- `parse5` reads the page by the HTML standard, as a browser does. `codingStillPage.ts` then writes a new page from a list of tags and attributes. Nothing of the source's markup is copied.
- Not on the list: links, `meta`, scripts, frames, SVG, MathML, forms, media, templates, event handlers and every address. A picture stays only when its PNG, JPEG, GIF, WebP, AVIF or BMP data is inside the file.
- Styles stay without `@import` and without outside addresses. A sheet that hides an address behind CSS escapes is dropped.
- The finished page is parsed again. If anything is off the list, Home shows no preview.
- Credentials are removed before the clean-up, and again from the joined text after it, because a removed tag can join two halves of a key.
- The work runs in a worker that is ended after 3 seconds, since a page can be written to hold a parser for much longer.

## Reuse check

| Part | Used | Why |
|---|---|---|
| Kit `Reader` | Yes | Draws PDF on a canvas already |
| Kit `Card` | Yes | Has the border, corners and clipping the frame needs; no new kit part |
| Kit `SafeImage` and image Elements | No | They draw a generated cover, a gallery or an editor. A file that fails to draw must say so in words |
| Kit `web-preview` Element | No | It adds an address bar, reload and open in a new tab. This page has no address and must not open in a tab. Row ED-041; CODE-UX-07 is its use |
| `parse5` | Yes | Maintained, follows the HTML standard, already in the lockfile |
| `hast-util-sanitize` | No | Has a tag and attribute list, but does not clean styles or join split keys, and needs two more packages around the same parser |
| `linkedom` (in Home) and `HTMLRewriter` | No | Neither builds the tree a browser builds. That gap was the defect |
| A browser-side cleaner | No | The hub would send the page uncleaned, and the hub has no browser DOM to run one |

## Limits

- Credentials cannot be removed from a picture or a PDF, so they show what the file shows. A page can also place the halves of a key side by side with styles. This is the person's own folder.
- A page that needs scripts or outside styles looks plain.

## Supersedes

The first version of this note (2027-01-02), which cleaned HTML by matching tags in the source text. Nothing else.
