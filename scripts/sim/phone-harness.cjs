/**
 * SIMULATION ONLY. An Electron app that opens N hidden "phone" windows running
 * the REAL built mobile app, with Chromium's fake camera device, so genuine
 * RTCPeerConnections encode and send video. It is driven by JSON lines on stdin
 * and answers on stdout. This is not a physical Android device.
 */
const { app, BrowserWindow, session } = require("electron");
const readline = require("node:readline");
const fs = require("node:fs");

app.commandLine.appendSwitch("use-fake-device-for-media-stream");
app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
// Let loopback ICE use real host addresses instead of mDNS names.
app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");

const windows = new Map();



function out(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function load(win, url) {
  return new Promise((resolve, reject) => {
    win.webContents.once("did-finish-load", () => resolve());
    win.webContents.once("did-fail-load", (_e, code, description) => reject(new Error(`${code} ${description}`)));
    win.loadURL(url);
  });
}

async function handle(command) {
  const { id, cmd, name } = command;
  try {
    switch (cmd) {
      case "open": {
        const win = new BrowserWindow({
          show: false,
          width: 390,
          height: 800,
          webPreferences: {
            backgroundThrottling: false,
            contextIsolation: false,
            nodeIntegration: false,
            sandbox: false,
            preload: require("node:path").join(__dirname, "phone-preload.cjs"),
          },
        });
        windows.set(name, win);
        await load(win, command.url);
        return out({ id, ok: true });
      }
      case "eval": {
        const win = windows.get(name);
        if (!win) return out({ id, ok: false, error: `no window ${name}` });
        const value = await win.webContents.executeJavaScript(command.js, true);
        return out({ id, ok: true, value });
      }
      case "reload": {
        const win = windows.get(name);
        if (!win) return out({ id, ok: false, error: `no window ${name}` });
        const done = new Promise((resolve) => win.webContents.once("did-finish-load", resolve));
        win.webContents.reload();
        await done;
        return out({ id, ok: true });
      }
      case "screenshot": {
        const win = windows.get(name);
        if (!win) return out({ id, ok: false, error: `no window ${name}` });
        const image = await win.webContents.capturePage();
        fs.writeFileSync(command.path, image.toPNG());
        return out({ id, ok: true, size: image.getSize() });
      }
      case "close": {
        const win = windows.get(name);
        if (win) {
          windows.delete(name);
          win.destroy();
        }
        return out({ id, ok: true });
      }
      case "quit":
        out({ id, ok: true });
        return app.quit();
      default:
        return out({ id, ok: false, error: `unknown command ${cmd}` });
    }
  } catch (error) {
    return out({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(true));
  session.defaultSession.setPermissionCheckHandler(() => true);
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    try {
      void handle(JSON.parse(line));
    } catch {
      // ignore malformed control lines
    }
  });
  out({ event: "ready" });
});

app.on("window-all-closed", () => {
  // Stay alive: the orchestrator opens and closes windows on demand.
});
