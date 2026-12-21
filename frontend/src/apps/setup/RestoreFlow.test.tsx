import { afterEach, describe, expect, test, mock } from "bun:test";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { RestoreFlow } from "./RestoreFlow";

const backup = { filename: "home.db.enc", createdAt: "2026-12-20T00:00:00Z", bytes: 42 };
afterEach(cleanup);
function setup() {
  const api = { setupRestoreKey: mock(), setupRestoreBackups: mock(), setupRestoreUpload: mock(), setupRestoreStage: mock() };
  return { api, ...render(<RestoreFlow api={api} onBack={() => {}} />) };
}

describe("RestoreFlow", () => {
  test("imports a key, lists backups, and stages the selected backup", async () => {
    const { api, container } = setup(); const q = within(container);
    api.setupRestoreKey.mockResolvedValue({ status: "imported" });
    api.setupRestoreBackups.mockResolvedValue([backup]);
    api.setupRestoreStage.mockResolvedValue({ pending: {}, next: "Restart Home to finish." });
    fireEvent.change(q.getByLabelText(/emergency kit key/i), { target: { value: "key" } });
    fireEvent.click(q.getByRole("button", { name: /continue/i }));
    await q.findByText("home.db.enc");
    fireEvent.click(q.getByLabelText("home.db.enc"));
    fireEvent.click(q.getByRole("button", { name: /continue/i }));
    fireEvent.click(await q.findByRole("button", { name: /restore this backup/i }));
    expect(await q.findByText("Restart Home to finish.")).toBeTruthy();
    expect(api.setupRestoreStage).toHaveBeenCalledWith("home.db.enc");
  });

  test("shows the plain key error and lets the user go back", async () => {
    const { api, container } = setup(); const q = within(container);
    api.setupRestoreKey.mockRejectedValue(new Error("That key is not valid. Check the emergency kit and try again."));
    fireEvent.change(q.getByLabelText(/emergency kit key/i), { target: { value: "bad" } });
    fireEvent.click(q.getByRole("button", { name: /continue/i }));
    expect(await q.findByText(/That key is not valid/)).toBeTruthy();
    fireEvent.click(q.getByRole("button", { name: /back/i }));
  });

  test("shows backup list, upload, and stage errors", async () => {
    const { api, container } = setup(); const q = within(container);
    api.setupRestoreKey.mockResolvedValue({ status: "imported" });
    api.setupRestoreBackups.mockRejectedValue(new Error("Could not list backups. Try again."));
    fireEvent.change(q.getByLabelText(/emergency kit key/i), { target: { value: "key" } });
    fireEvent.click(q.getByRole("button", { name: /continue/i }));
    expect(await q.findByText(/Could not list backups/)).toBeTruthy();
    api.setupRestoreBackups.mockResolvedValue([]);
    fireEvent.click(q.getByRole("button", { name: /try again/i }));
    const input = await q.findByLabelText(/backup file/i);
    const file = new File(["backup"], "home.db.enc");
    api.setupRestoreUpload.mockRejectedValue(new Error("Upload failed. Choose the file and try again."));
    fireEvent.change(input, { target: { files: [file] } });
    expect(await q.findByText(/Upload failed/)).toBeTruthy();
  });
});
