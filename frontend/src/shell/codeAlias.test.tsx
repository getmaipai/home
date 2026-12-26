import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { CodeAlias } from "./codeAlias";

afterEach(cleanup);
const Where = () => <p data-testid="at">{useLocation().pathname}</p>;
const open = (path: string) => render(<MemoryRouter initialEntries={[path]}><Routes><Route path="code" element={<CodeAlias />} /><Route path="code/*" element={<CodeAlias />} /><Route path="chat" element={<Where />} /></Routes></MemoryRouter>).getByTestId("at").textContent;

describe("/code", () => {
  test("is not a dead page: it opens the one chat screen", () => {
    expect(open("/code")).toBe("/chat");
    cleanup();
    expect(open("/code/anything")).toBe("/chat");
  });
});
