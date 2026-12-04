/**
 * SIMULATION ONLY. Runs before the phone page's scripts (contextIsolation is off
 * for these test windows) and installs the shared RTCPeerConnection recorder.
 */
const fs = require("node:fs");
const path = require("node:path");

(0, eval)(fs.readFileSync(path.join(__dirname, "pc-hook.js"), "utf8"));
