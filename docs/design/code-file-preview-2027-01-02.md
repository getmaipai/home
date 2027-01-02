# Code file panel: previewing pictures, PDF and HTML (2027-01-02)

The Code file panel shows text only. It now also shows pictures, PDF pages and a still copy of an HTML page. The files are written by an agent, so every one is treated as hostile.

## The route

`GET /api/code/sessions/{id}/file/preview?path=`

- Gate: the same as the text view (Coding access, which covers the age grant; the person's own session; not a paired computer).
- Fence: the same link-safe reader as the text view. A path outside the folder, a link and anything inside `.git` are refused.
- Types (closed list): PNG, JPEG, GIF, WebP, PDF, HTML. The name's ending picks the type and the first bytes must agree. SVG is not on the list; it opens as source.
- Size: 10 MB for a picture or PDF, 1 MB for HTML.
- Headers: the listed `Content-Type`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Cross-Origin-Resource-Policy: same-origin`, and a `Content-Security-Policy` with `sandbox`.

## How each is drawn

- Picture: an `<img>` from the route.
- PDF: the kit `Reader` (pdf.js on a canvas, `isEvalSupported: false`). No browser PDF plugin, no frame.
- HTML: the hub removes scripts, frames, forms' targets, every link address and page refreshes, removes credentials, and adds its own policy. The page puts the text in `<iframe sandbox="" srcdoc>`: no scripts, no same origin, no navigation. The app page's `frame-src 'none'` also stops that frame from going anywhere.

## Limits

Credentials cannot be removed from a picture or a PDF, so they show what the file shows. This is the person's own folder.
