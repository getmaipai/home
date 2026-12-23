import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { QuietSavingOffNotice } from "@/shell/pages/settings/QuietSavingOffNotice";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";

// MEM-05: Memory settings show why quiet saving is off, and stop showing it once the person turns it back on.
afterEach(cleanup);
const LINE = "Turned off because you kept deleting what I learned. Turn it back on any time.";

function serve(bodies: Array<{ autoOffAt: string | null; message: string | null }>) {
  const original = globalThis.fetch;
  let i = 0;
  globalThis.fetch = mock(() => Promise.resolve(new Response(JSON.stringify(bodies[Math.min(i++, bodies.length - 1)]), { status: 200, headers: { "content-type": "application/json" } }))) as unknown as typeof fetch;
  return () => { globalThis.fetch = original; };
}

test("shows the line while quiet saving is auto-off, and hides it after it is turned back on", async () => {
  const restore = serve([{ autoOffAt: "2026-12-23T10:00:00.000Z", message: "x" }, { autoOffAt: null, message: null }]);
  try {
    const view = renderWithQueryClient(<QuietSavingOffNotice />);
    await waitFor(() => expect(view.getByText(LINE)).toBeTruthy());
    await waitFor(() => expect(view.queryByText(LINE)).toBeNull(), { timeout: 4000 });
  } finally { restore(); }
});

test("draws nothing when saving was never switched off automatically", async () => {
  const restore = serve([{ autoOffAt: null, message: null }]);
  try {
    const view = renderWithQueryClient(<QuietSavingOffNotice />);
    await new Promise((r) => setTimeout(r, 100));
    expect(view.queryByText(LINE)).toBeNull();
  } finally { restore(); }
});
