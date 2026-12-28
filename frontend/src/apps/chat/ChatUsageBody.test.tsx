import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, within } from "@testing-library/react";
import { Dialog, DialogContent } from "@maipai/ui/src/ui/dialog";
import { ChatUsageBody } from "@/apps/chat/ChatUsageBody";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const sum = { turns: 1, calls: 2, input_tokens: 300, cache_read_tokens: 1800, output_tokens: 80, total_tokens: 2180, unmeasured_calls: 0 };

test("shows the chat's and the project's real counts, and no price", async () => {
  globalThis.fetch = mock(async () => Response.json({ chat: sum, project: { ...sum, total_tokens: 9999, name: "Garden", chats: 2 } })) as unknown as typeof fetch;
  renderWithQueryClient(<Dialog open><DialogContent><ChatUsageBody conversationId="conv-abc123" /></DialogContent></Dialog>);
  const body = within(document.body);
  expect(within(await body.findByRole("region", { name: "This chat" })).getByText("2,180")).toBeTruthy();
  expect(within(body.getByRole("region", { name: "Project Garden" })).getByText("9,999")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/\$|cost|price/i);
});
