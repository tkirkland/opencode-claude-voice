// Minimal WebSocket client (RFC 6455) over node:tls.
// Exists because the global WebSocket in Node takes no request headers, and
// this plugin must send Authorization. Works the same under Node and Bun.
import tls from "node:tls";
import crypto from "node:crypto";

export function connect(url, { headers = {}, handshakeTimeoutMs = 10000 } = {}) {
  const u = new URL(url);
  if (u.protocol !== "wss:") throw new Error("wslite: only wss:// is supported");
  const port = Number(u.port || 443);
  const handlers = { open: [], message: [], close: [], error: [], reject: [] };
  const emit = (name, ...args) => { for (const fn of handlers[name]) { try { fn(...args); } catch {} } };

  let state = "connecting"; // connecting | open | closing | closed
  let buf = Buffer.alloc(0);
  let fragments = [];
  let fragmentOpcode = 0;
  let closeEmitted = false;

  const socket = tls.connect({ host: u.hostname, port, servername: u.hostname, ALPNProtocols: ["http/1.1"] });
  socket.setNoDelay(true);

  const timer = setTimeout(() => {
    if (state === "connecting") fail(new Error("WebSocket handshake timed out"));
  }, handshakeTimeoutMs);

  function finish(code, reason) {
    clearTimeout(timer);
    if (closeEmitted) return;
    closeEmitted = true;
    state = "closed";
    emit("close", code, reason);
    try { socket.destroy(); } catch {}
  }
  function fail(err) {
    if (state === "closed") return;
    emit("error", err);
    finish(1006, String(err && err.message || err));
  }

  socket.on("secureConnect", () => {
    const key = crypto.randomBytes(16).toString("base64");
    const lines = [
      `GET ${u.pathname}${u.search} HTTP/1.1`,
      `Host: ${u.host}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${key}`,
      "Sec-WebSocket-Version: 13",
    ];
    for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
    socket.write(lines.join("\r\n") + "\r\n\r\n");
  });

  socket.on("data", (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    if (state === "connecting") {
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const head = buf.subarray(0, end).toString("latin1").split("\r\n");
      const rest = buf.subarray(end + 4);
      const status = Number((head[0].match(/^HTTP\/1\.\d (\d{3})/) || [])[1] || 0);
      const resHeaders = {};
      for (const line of head.slice(1)) {
        const i = line.indexOf(":");
        if (i > 0) resHeaders[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      }
      if (status !== 101) {
        clearTimeout(timer);
        // Give the body a moment to arrive, then report the refusal.
        let body = rest;
        const done = () => {
          if (state === "closed") return;
          emit("reject", status, resHeaders, body.toString("utf8").slice(0, 2000));
          finish(1006, `HTTP ${status}`);
        };
        socket.removeAllListeners("data");
        socket.on("data", (c) => { body = Buffer.concat([body, c]); });
        socket.on("end", done);
        setTimeout(done, 500);
        return;
      }
      clearTimeout(timer);
      state = "open";
      buf = rest;
      emit("open");
    }
    parseFrames();
  });
  socket.on("error", (err) => fail(err));
  socket.on("close", () => finish(1006, "socket closed"));

  function parseFrames() {
    while (state === "open" || state === "closing") {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2)); off = 10;
      }
      let mask;
      if (masked) {
        if (buf.length < off + 4) return;
        mask = buf.subarray(off, off + 4); off += 4;
      }
      if (buf.length < off + len) return;
      let payload = Buffer.from(buf.subarray(off, off + len));
      buf = buf.subarray(off + len);
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];

      if (opcode === 0x8) { // close
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const reason = payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
        if (state === "open") { try { sendFrame(0x8, payload.subarray(0, 2)); } catch {} }
        finish(code, reason);
        return;
      }
      if (opcode === 0x9) { try { sendFrame(0xA, payload); } catch {} continue; } // ping
      if (opcode === 0xA) continue; // pong
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) { deliver(opcode, payload); continue; }
        fragmentOpcode = opcode; fragments = [payload]; continue;
      }
      if (opcode === 0x0) {
        fragments.push(payload);
        if (fin) { const all = Buffer.concat(fragments); fragments = []; deliver(fragmentOpcode, all); }
      }
    }
  }
  function deliver(opcode, payload) {
    if (opcode === 0x1) emit("message", payload.toString("utf8"), false);
    else emit("message", payload, true);
  }

  function sendFrame(opcode, payload) {
    const len = payload.length;
    let header;
    if (len < 126) { header = Buffer.alloc(2); header[1] = 0x80 | len; }
    else if (len < 65536) { header = Buffer.alloc(4); header[1] = 0x80 | 126; header.writeUInt16BE(len, 2); }
    else { header = Buffer.alloc(10); header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(len), 2); }
    header[0] = 0x80 | opcode;
    const mask = crypto.randomBytes(4);
    const out = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
    socket.write(Buffer.concat([header, mask, out]));
  }

  return {
    get state() { return state; },
    on(name, fn) { handlers[name].push(fn); return this; },
    send(data) {
      if (state !== "open") return false;
      if (typeof data === "string") sendFrame(0x1, Buffer.from(data, "utf8"));
      else sendFrame(0x2, Buffer.isBuffer(data) ? data : Buffer.from(data));
      return true;
    },
    close(code = 1000) {
      if (state === "closed") return;
      if (state === "open") {
        state = "closing";
        const p = Buffer.alloc(2); p.writeUInt16BE(code, 0);
        try { sendFrame(0x8, p); } catch {}
        setTimeout(() => finish(code, "closed by client"), 1500);
      } else finish(1006, "closed before open");
    },
  };
}
