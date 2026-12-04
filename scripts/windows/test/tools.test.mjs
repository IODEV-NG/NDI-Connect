import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { compare } from "../firewall-compare.mjs";
import { probe } from "../reach-check.mjs";

const rule = (over) => ({
  name: "r1", displayName: "Some Rule", group: "", enabled: "True", direction: "Inbound",
  action: "Allow", profile: "Private", program: "", protocol: "TCP", localPort: "80", ...over,
});
const snap = (rules, profiles = [{ name: "Private", enabled: "True", defaultInboundAction: "Block" }]) => ({ rules, profiles });

test("an install that adds only NDI Connect rules is clean", () => {
  const before = snap([rule()]);
  const after = snap([rule(), rule({ name: "n1", displayName: "IODEV NDI Connect", program: "C:\\x\\IODEV NDI Connect.exe" })]);
  const diff = compare(before, after);
  assert.equal(diff.added.ours.length, 1);
  assert.equal(diff.othersTouched, 0);
});

test("touching a rule that is not ours is detected (added, removed, changed, profile)", () => {
  const before = snap([rule(), rule({ name: "r2", displayName: "Other App" })]);
  const after = snap(
    [rule({ action: "Block" }), rule({ name: "r3", displayName: "New Thing" })],
    [{ name: "Private", enabled: "False", defaultInboundAction: "Allow" }]
  );
  const diff = compare(before, after);
  assert.equal(diff.changed.others.length, 1);
  assert.deepEqual(diff.changed.others[0].differences, ["action"]);
  assert.equal(diff.removed.others.length, 1);
  assert.equal(diff.added.others.length, 1);
  assert.equal(diff.profileChanges.length, 1);
  assert.equal(diff.othersTouched, 4);
});

test("an uninstall that removes exactly our rules passes; leftover is visible", () => {
  const ours = rule({ name: "n1", displayName: "IODEV NDI Connect (TCP)", program: "C:\\p\\IODEV NDI Connect.exe" });
  const clean = compare(snap([rule(), ours]), snap([rule()]));
  assert.equal(clean.removed.ours.length, 1);
  assert.equal(clean.othersTouched, 0);
  const leftover = compare(snap([rule(), ours]), snap([rule(), ours]));
  assert.equal(leftover.removed.ours.length, 0, "a rule that stayed is not 'removed'");
});

test("reach-check tells open from refused from timeout", async (t) => {
  const server = net.createServer((s) => s.end());
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { port } = server.address();
  assert.equal(await probe("127.0.0.1", port, 1000), "open");

  const closed = net.createServer();
  await new Promise((r) => closed.listen(0, "127.0.0.1", r));
  const { port: closedPort } = closed.address();
  await new Promise((r) => closed.close(r));
  assert.equal(await probe("127.0.0.1", closedPort, 1000), "refused");

  // A black-holed address (TEST-NET-1) never answers: the firewall-drop signature.
  const state = await probe("192.0.2.1", 8080, 300);
  assert.ok(state === "timeout" || state === "unreachable" || state.startsWith("error:"), state);
});
