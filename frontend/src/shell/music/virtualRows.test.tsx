import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { VIRTUAL_MIN_ROWS, VirtualRows, visibleRange } from "./virtualRows";

afterEach(cleanup);

describe("virtualized rows (MUSIC-PLAYBACK-01-f)", () => {
  test("the window is the rows in view plus an overscan, with spacers for the rest", () => {
    expect(visibleRange(1000, 46, 0, 460, 4)).toEqual({ start: 0, end: 14, before: 0, after: 986 * 46 });
    const mid = visibleRange(1000, 46, 46 * 100, 460, 4);
    expect(mid).toEqual({ start: 96, end: 114, before: 96 * 46, after: 886 * 46 });
    expect(visibleRange(1000, 46, 46 * 5000, 460, 4).end).toBe(1000);
    expect(visibleRange(3, 46, 0, 460, 4)).toEqual({ start: 0, end: 3, before: 0, after: 0 });
    expect(visibleRange(0, 46, 0, 460, 4)).toEqual({ start: 0, end: 0, before: 0, after: 0 });
  });

  test("a long list draws a few rows, a short one draws them all", () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}` }));
    const long = render(<VirtualRows rows={rows(2000)} rowHeight={46} className="list" renderRow={(row) => <li key={row.key} data-testid="row">{row.key}</li>} />);
    expect(long.queryAllByTestId("row").length).toBeLessThan(40);
    expect(long.queryAllByTestId("row")[0]!.textContent).toBe("k0");
    cleanup();
    const short = render(<VirtualRows rows={rows(VIRTUAL_MIN_ROWS - 1)} rowHeight={46} className="list" renderRow={(row) => <li key={row.key} data-testid="row">{row.key}</li>} />);
    expect(short.queryAllByTestId("row").length).toBe(VIRTUAL_MIN_ROWS - 1);
  });
});
