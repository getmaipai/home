import { expect, test } from "bun:test";
import { mandatoryConfirm } from "@/lib/mandatoryConfirm";

test("some actions always need a click", () => {
  for (const action of ["push", "pull_request", "delete_session", "host_new", "purchase", "send_money", "buy", "shop", "create_errand", "submit", "send", "reply", "email", "mail.send"]) expect(mandatoryConfirm(action)).toBe(true);
  for (const action of ["add_item", "create_reminder", "add_items", "create_item", "watch_add", "create_watch", ""]) expect(mandatoryConfirm(action)).toBe(false);
  expect(mandatoryConfirm("add_items", "lists")).toBe(false);
  expect(mandatoryConfirm("send", "mail")).toBe(true);
  expect(mandatoryConfirm("create_errand", "assistant")).toBe(true);
});

test("an unknown or uncategorized name is mandatory; only known plain adds may earn the offer", () => {
  const names: Array<[string, string?]> = [["pay"], ["order"], ["transfer"], ["book"], ["post"], ["send_sms"], ["submit_form"], ["checkout"], ["", "mcp__x__buy_thing"], ["checkout", "shop"], ["shop.checkout"], ["send_email", "mail"], ["mail.send_email"], ["reply"], ["send"], ["submit"], ["create_errand"], ["purchase"], ["send_money"], ["buy"], ["shop"], ["buy_item", "lists"], ["lists.buy_item"], ["buy_item", "remind"], ["mystery", "mystery_tool"], ["shop.add", "lists"], ["MAIL.Send_Email"], ["PAY", "Lists"], ["add", ""], ["add"]];
  for (const [action, tool] of names) expect(mandatoryConfirm(action, tool)).toBe(true);
  for (const [action, tool] of [["add", "lists"], ["add_items", "lists"], ["add_items", "remind"], ["create_item", "lists"], ["watch_add", "assistant"], ["lists.add_items"], ["lists.add_items", "lists"], ["Lists.Add", "LISTS"], ["add_item"], ["create_reminder"]] as Array<[string, string?]>) expect(mandatoryConfirm(action, tool)).toBe(false);
});
