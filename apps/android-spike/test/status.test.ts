import { test } from "node:test";
import assert from "node:assert/strict";
import { addressError, connectionError, infoStatus, statusPresentation } from "../src/native/status";

test("information is a polite status without an error prefix", () => {
  const view = statusPresentation(infoStatus("Checking the desktop…"));
  assert.deepEqual(view, {
    role: "status",
    className: "phone-banner connect-info",
    text: "Checking the desktop…",
    invalidField: false,
  });
});

test("an invalid address is an alert, says Error in words, and marks the field", () => {
  const view = statusPresentation(addressError("Use the IP address shown on the desktop."));
  assert.equal(view.role, "alert");
  assert.equal(view.className, "phone-banner phone-banner--bad");
  assert.equal(view.text, "Error: Use the IP address shown on the desktop.");
  assert.equal(view.invalidField, true);
});

test("a connection failure is an alert but does not call the typed address invalid", () => {
  const view = statusPresentation(connectionError("Could not reach the desktop."));
  assert.equal(view.role, "alert");
  assert.equal(view.text, "Error: Could not reach the desktop.");
  assert.equal(view.invalidField, false);
});
