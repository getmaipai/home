import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

let link: { write: (d: string) => void; resize: (c: number, r: number) => void; subscribe: (f: (c: string | Uint8Array) => void) => () => void } | null = null;
mock.module("@maipai/ui/src/elements/terminal-view", () => ({
  TerminalView: (props: { link: typeof link; status?: string }) => { link = props.link; return <p>{props.status}</p>; },
}));
const { TerminalPane, terminalSocketUrl } = await import("./TerminalPane");

afterEach(() => { cleanup(); link = null; });

function fakeSocket() {
  const sent: unknown[] = [];
  const socket = { readyState: 0, binaryType: "", sent, send: (f: unknown) => sent.push(f), close: () => undefined,
    onopen: null as null | (() => void), onmessage: null as null | ((e: { data: unknown }) => void), onclose: null as null | ((e: { code: number; reason?: string }) => void) };
  return socket;
}

test("the socket address follows the page", () => {
  expect(terminalSocketUrl("csess-1", { protocol: "https:", host: "hub.test" })).toBe("wss://hub.test/api/code/sessions/csess-1/terminal");
  expect(terminalSocketUrl("csess-1", { protocol: "http:", host: "localhost:1" })).toBe("ws://localhost:1/api/code/sessions/csess-1/terminal");
});

test("size and keys wait for the socket, output waits for the view, and a refusal says so with a way back", () => {
  const sockets: ReturnType<typeof fakeSocket>[] = [];
  const page = render(<TerminalPane id="csess-1" connect={() => { const s = fakeSocket(); sockets.push(s); return s as never; }} />);
  const socket = sockets[0]!;
  const got: string[] = [];
  act(() => { link!.resize(80, 24); socket.onmessage!({ data: "hello" }); });
  expect(socket.sent).toEqual([]);
  act(() => { socket.readyState = 1; socket.onopen!(); link!.subscribe((c) => got.push(String(c))); link!.write("ls\r"); });
  expect(socket.sent[0]).toBe('{"resize":{"cols":80,"rows":24}}');
  expect(new TextDecoder().decode(socket.sent[1] as Uint8Array)).toBe("ls\r");
  expect(got).toEqual(["hello"]);
  act(() => { socket.onclose!({ code: 1008 }); });
  expect(page.getByText(/not available to you/)).toBeTruthy();
  fireEvent.click(page.getByRole("button", { name: "Open again" }));
  expect(sockets.length).toBe(2);
});

test("each way the Stack cannot give a terminal says what to do", () => {
  for (const [reason, words] of [["old_image", /older version.*open a new one/], ["no_sandbox", /Send it a message/], ["no_stack", /System health page/], ["unreachable", /Try again in a moment/]] as const) {
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const page = render(<TerminalPane id="csess-1" connect={() => { const s = fakeSocket(); sockets.push(s); return s as never; }} />);
    act(() => { sockets[0]!.onclose!({ code: 1011, reason }); });
    expect(page.getByText(words)).toBeTruthy();
    cleanup();
  }
});
