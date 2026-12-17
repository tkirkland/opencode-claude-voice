// One dictation over the speech service Claude Code uses.
// Protocol confirmed live against the service on 2026-12-17:
//   client: {"type":"KeepAlive"}, binary PCM s16le 16 kHz mono, {"type":"CloseStream"}
//   server: {"type":"TranscriptText","data":"<whole transcript so far>"} repeatedly,
//           then {"type":"TranscriptEndpoint"}, {"type":"TranscriptStreamEnd",...}, close 1000
import { connect } from "./wslite.js";

const BASE = "wss://api.anthropic.com/api/ws/speech_to_text/voice_stream";
const KEEPALIVE_MS = 8000;
const FINALIZE_TIMEOUT_MS = 6000;

export function openSession({ token, version, language = "en", onText = () => {}, log = () => {} }) {
  const qs = new URLSearchParams({
    encoding: "linear16", sample_rate: "16000", channels: "1",
    endpointing_ms: "300", utterance_end_ms: "1000", language,
    use_conversation_engine: "true",
  });
  const ws = connect(`${BASE}?${qs}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      "User-Agent": `claude-cli/${version} (external, cli)`,
      "x-app": "cli",
    },
  });

  let committed = ""; // text closed by an endpoint
  let full = "";      // whole transcript so far
  let keepAlive;
  let ended = false;
  let failure;
  let resolveEnd;
  const end = new Promise((r) => { resolveEnd = r; });
  const finishEnd = () => { if (!ended) { ended = true; clearInterval(keepAlive); resolveEnd(); } };

  const opened = new Promise((resolve, reject) => {
    ws.on("open", () => {
      ws.send(JSON.stringify({ type: "KeepAlive" }));
      keepAlive = setInterval(() => ws.send(JSON.stringify({ type: "KeepAlive" })), KEEPALIVE_MS);
      resolve();
    });
    ws.on("reject", (status, headers, body) => {
      log(`upgrade refused: HTTP ${status} ${body.slice(0, 200)}`);
      const err = new Error(status === 401 ? "Claude login was refused (401)" : `Speech service refused the connection (HTTP ${status})`);
      err.status = status;
      reject(err);
    });
    ws.on("error", (err) => reject(err));
  });
  opened.catch(() => {});

  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    switch (msg.type) {
      case "TranscriptInterim":
      case "TranscriptText": {
        const text = String(msg.data ?? "");
        if (!committed || text.startsWith(committed)) full = text;
        else full = `${committed} ${text}`.trim();
        onText(full);
        break;
      }
      case "TranscriptEndpoint":
        committed = full;
        break;
      case "TranscriptStreamEnd":
        finishEnd();
        break;
      case "TranscriptError":
        failure = new Error(msg.description || msg.error_code || "transcription error");
        log(`TranscriptError: ${failure.message}`);
        finishEnd();
        break;
      case "error":
        failure = new Error(msg.message || "speech service error");
        log(`server error: ${failure.message}`);
        finishEnd();
        break;
      default:
        log(`unhandled message type ${msg.type}`);
    }
  });
  ws.on("close", (code) => { log(`socket closed ${code}`); finishEnd(); });

  return {
    opened,
    sendAudio(chunk) { return ws.send(chunk); },
    text() { return full; },
    // Tell the service the audio is over and wait for the last text.
    async finish() {
      if (!ended) {
        ws.send(JSON.stringify({ type: "CloseStream" }));
        await Promise.race([end, new Promise((r) => setTimeout(r, FINALIZE_TIMEOUT_MS))]);
      }
      clearInterval(keepAlive);
      ws.close();
      if (failure && !full) throw failure;
      return full;
    },
    abort() { clearInterval(keepAlive); ended = true; ws.close(); },
  };
}
