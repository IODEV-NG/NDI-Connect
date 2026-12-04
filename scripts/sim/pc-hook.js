/**
 * SIMULATION ONLY. Evaluated in a page (desktop renderer or phone window) before
 * any RTCPeerConnection exists. Remembers each connection with a timestamped
 * state log and a stats dump so a failed connection can be explained. Reads only.
 */
(() => {
  if (window.__pcs) return;
  window.__pcs = [];
  const Original = window.RTCPeerConnection;

  window.RTCPeerConnection = function (...args) {
    const pc = new Original(...args);
    const t0 = Date.now();
    const log = [];
    const stamp = (message) => log.push("+" + (Date.now() - t0) + "ms " + message);
    pc.addEventListener("iceconnectionstatechange", () => stamp("ice:" + pc.iceConnectionState));
    pc.addEventListener("connectionstatechange", () => stamp("conn:" + pc.connectionState));
    pc.addEventListener("icegatheringstatechange", () => stamp("gather:" + pc.iceGatheringState));
    pc.addEventListener("signalingstatechange", () => stamp("sig:" + pc.signalingState));
    pc.addEventListener("icecandidate", (event) => {
      if (!event.candidate) return stamp("localcand:end");
      const type = / typ (\w+)/.exec(event.candidate.candidate);
      const proto = /^candidate:\S+ \d+ (\w+)/.exec(event.candidate.candidate);
      stamp("localcand:" + (type && type[1]) + "/" + (proto && proto[1]));
    });
    pc.__log = log;
    window.__pcs.push(pc);
    return pc;
  };
  window.RTCPeerConnection.prototype = Original.prototype;

  const ufrag = (description) => {
    const match = description && /a=ice-ufrag:(\S+)/.exec(description.sdp);
    return match ? match[1] : null;
  };

  window.__dumpPcs = async () =>
    Promise.all(
      window.__pcs.map(async (pc) => {
        const report = await pc.getStats();
        const rows = [];
        report.forEach((v) => {
          if (["local-candidate", "remote-candidate", "candidate-pair", "transport"].includes(v.type)) {
            rows.push({
              type: v.type, id: v.id, state: v.state, nominated: v.nominated,
              bytesSent: v.bytesSent, bytesReceived: v.bytesReceived,
              requestsSent: v.requestsSent, responsesReceived: v.responsesReceived,
              requestsReceived: v.requestsReceived, dtlsState: v.dtlsState, iceState: v.iceState,
              address: v.address || v.ip, port: v.port, protocol: v.protocol,
              candidateType: v.candidateType, localCandidateId: v.localCandidateId,
              remoteCandidateId: v.remoteCandidateId,
            });
          }
        });
        return {
          log: pc.__log, localUfrag: ufrag(pc.localDescription), remoteUfrag: ufrag(pc.remoteDescription),
          connection: pc.connectionState, ice: pc.iceConnectionState, gathering: pc.iceGatheringState,
          signaling: pc.signalingState, rows,
        };
      })
    );
})();
true;
