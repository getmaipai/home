import { afterEach, expect, test } from "bun:test";
import { ApiError } from "@/lib/api";
import { codeApi } from "./codeApi";
import { sendApproval } from "./approvalAnswer";

const real = { answer: codeApi.answer, view: codeApi.view };
afterEach(() => Object.assign(codeApi, real));
const answering = (error: unknown, waiting: string[] | Error) => {
  codeApi.answer = (async () => { throw error; }) as typeof codeApi.answer;
  codeApi.view = (async () => { if (waiting instanceof Error) throw waiting; return { requests: waiting.map((request_id) => ({ request_id })) }; }) as unknown as typeof codeApi.view;
};

test("a lost reply is checked: still waiting reads lost, gone reads sent", async () => {
  answering(new TypeError("Failed to fetch"), ["creq-1"]);
  expect(await sendApproval("s", "creq-1", "allow", "once")).toBe("lost");
  answering(new ApiError("Home did not answer", 0, "timeout"), []);
  expect(await sendApproval("s", "creq-1", "allow", "once")).toBe("sent");
  answering(new ApiError("bad gateway", 502), new TypeError("Failed to fetch"));
  expect(await sendApproval("s", "creq-1", "allow", "once")).toBe("lost");
});

test("a refusal from Home is not a lost answer", async () => {
  answering(new ApiError("That request is no longer waiting.", 404), []);
  await expect(sendApproval("s", "creq-1", "allow", "once")).rejects.toThrow("no longer waiting");
});
