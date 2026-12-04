/**
 * SIMULATION ONLY. Plain Chromium loopback ICE check with NO application code:
 * N RTCPeerConnection pairs in one hidden page, in-memory signaling, a data
 * channel. Tells us whether this machine/environment alone makes some loopback
 * ICE connections fail. Usage: electron ice-selftest.cjs [pairs] [useStun]
 */
const { app, BrowserWindow } = require("electron");

app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");
const pairs = Number(process.argv[2] ?? 30);
const useStun = process.argv[3] !== "nostun";

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadURL("data:text/html,<title>ice</title>");
  const source = `(async () => {
    const config = ${JSON.stringify(useStun)} ? { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] } : { iceServers: [] };
    const results = [];
    for (let i = 0; i < ${pairs}; i += 1) {
      const a = new RTCPeerConnection(config);
      const b = new RTCPeerConnection(config);
      a.onicecandidate = (e) => e.candidate && b.addIceCandidate(e.candidate).catch(() => {});
      b.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate).catch(() => {});
      a.createDataChannel("x");
      const started = Date.now();
      const connected = new Promise((resolve) => {
        const check = () => { if (a.iceConnectionState === "connected" || a.iceConnectionState === "completed") resolve(Date.now() - started); };
        a.oniceconnectionstatechange = check;
      });
      const offer = await a.createOffer();
      await a.setLocalDescription(offer);
      await b.setRemoteDescription(offer);
      const answer = await b.createAnswer();
      await b.setLocalDescription(answer);
      await a.setRemoteDescription(answer);
      const outcome = await Promise.race([connected, new Promise((r) => setTimeout(() => r(-1), 6000))]);
      results.push(outcome);
      a.close(); b.close();
    }
    return results;
  })()`;
  const results = await win.webContents.executeJavaScript(source, true);
  const ok = results.filter((ms) => ms >= 0);
  console.log(JSON.stringify({
    pairs, useStun, connected: ok.length, failed: results.length - ok.length,
    medianMs: ok.sort((x, y) => x - y)[Math.floor(ok.length / 2)] ?? null,
  }));
  app.quit();
});
