import { afterEach, describe, expect, test, mock, spyOn } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { api, type CameraAlertRule } from "@/lib/api";
import { CameraAlertsSettings } from "@/apps/settings/CameraAlertsSettings";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

// The component's `role` prop is a person role, not an ARIA role; a spread keeps jsx-a11y/aria-role from reading it as one.
const asRole = (role: string) => ({ role }) as { role: never };

afterEach(() => { cleanup(); mock.restore(); });

const rule: CameraAlertRule = { id: "alert-rule-delivery", name: "Delivery", enabled: true, rearm_seconds: 600, cameras: [], match: { kind: "carrier", carriers: ["amazon"] }, zones: [], when: { windows: [], home_mode: "any" }, min_confidence: .7, cooldown: { seconds: 600, scope: "camera" }, recipients: ["adult-1"], channels: ["in_app"], wording: "narration" };
const person = { id: "adult-1", display_name: "Alex", role: "adult", age_band: "adult" } as never;

describe("CameraAlertsSettings", () => {
  test("is hidden for a non-admin", () => {
    const view = renderWithQueryClient(<CameraAlertsSettings {...asRole("adult")} />);
    expect(view.queryByText("Camera alerts")).toBeNull();
  });

  test("lists rules and turns one off", async () => {
    const update = spyOn(api, "updateCameraAlertRule").mockResolvedValue({ ...rule, enabled: false });
    spyOn(api, "cameraAlertRules").mockResolvedValue([rule]);
    spyOn(api, "people").mockResolvedValue([person]);
    const view = renderWithQueryClient(<CameraAlertsSettings {...asRole("owner")} />);
    await view.findByText("Delivery");
    fireEvent.click(view.getByRole("switch", { name: "Delivery" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(rule.id, { ...rule, enabled: false }));
  });

  test("saves selected carriers and previews send and hold verdicts", async () => {
    const create = spyOn(api, "createCameraAlertRule").mockImplementation(async (value) => value);
    spyOn(api, "cameraAlertRules").mockResolvedValue([]);
    spyOn(api, "people").mockResolvedValue([person]);
    spyOn(api, "previewCameraAlertRule").mockResolvedValue([{ result: 0, send: true, reason: "match", text: "A delivery arrived." }, { result: 1, send: false, reason: "outside window", text: "" }]);
    const view = renderWithQueryClient(<CameraAlertsSettings {...asRole("admin")} />);
    fireEvent.click(await view.findByRole("button", { name: "Add rule" }));
    fireEvent.change(view.getByLabelText("Name"), { target: { value: "Carrier" } });
    fireEvent.click(view.getByRole("combobox", { name: "Match" }));
    fireEvent.click(await view.findByRole("option", { name: "Delivery carrier" }));
    fireEvent.click(view.getByLabelText("UPS"));
    fireEvent.click(view.getByLabelText("Amazon"));
    fireEvent.click(view.getByLabelText("Alex"));
    fireEvent.click(view.getByRole("button", { name: "Test against recent events" }));
    await view.findByText("Would send: A delivery arrived.");
    await view.findByText("Would not send: outside window");
    fireEvent.click(view.getByRole("button", { name: "Save rule" }));
    await waitFor(() => expect(create.mock.calls[0]?.[0].match).toEqual({ kind: "carrier", carriers: ["ups", "amazon"] }));
  });

  test("shows the API error text", async () => {
    spyOn(api, "cameraAlertRules").mockResolvedValue([]);
    spyOn(api, "people").mockResolvedValue([person]);
    spyOn(api, "createCameraAlertRule").mockRejectedValue(new Error("A recipient does not exist. Choose an existing adult person."));
    const view = renderWithQueryClient(<CameraAlertsSettings {...asRole("owner")} />);
    fireEvent.click(await view.findByRole("button", { name: "Add rule" }));
    fireEvent.change(view.getByLabelText("Name"), { target: { value: "Carrier" } });
    fireEvent.click(view.getByLabelText("Alex"));
    fireEvent.click(view.getByRole("button", { name: "Save rule" }));
    await view.findByText("A recipient does not exist. Choose an existing adult person.");
  });
});
